import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("integração cria cliente e arremate uma vez, preserva prazo e bloqueia acesso público", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table customers(id uuid primary key default gen_random_uuid(),phone_e164 text unique not null);
      create table lots(id uuid primary key default gen_random_uuid(),code text default gen_random_uuid()::text,
        customer_id uuid references customers,title text,description text,images text[],arremate_value numeric,
        status text,auction_date date,shipping_date date,payment_due_at timestamptz);
      create table customer_invites(customer_id uuid references customers,token text,token_hash text,expires_at timestamptz);
      create table app_settings(shipping_weekday integer);
      insert into app_settings values(2);
      create function deadline() returns trigger language plpgsql as $$begin
        new.payment_due_at:=now()+interval '12 hours';return new;end$$;
      create trigger deadline before insert on lots for each row execute function deadline();
    `);
    await db.exec(await readFile("supabase/migrations/20261204021224_agent_auction_bridge.sql", "utf8"));
    const payload = {
      title: "Davies Prata", description: "Foto de teste", status: "closed",
      openedAt: "2026-12-04T01:00:00Z", winner: { cents: 4500 }, imagePath: "agent/photo.jpg",
    };
    const run = async (source, phones, values = payload) => (await db.query(
      "select import_agent_auction_lot($1,$2::jsonb,$3::text[],$4,$5) result",
      [source, JSON.stringify(values), phones, "token-" + source, "a".repeat(64)],
    )).rows[0].result;
    const phones = ["+5511999990001", "+551199990001"];
    const first = await run("one", phones);
    assert.equal(first.state, "registered");
    assert.equal(first.inviteToken, "token-one");
    const again = await run("one", phones);
    assert.equal(first.lotId, again.lotId);
    assert.equal(first.inviteToken, again.inviteToken);
    const saved = (await db.query("select * from lots")).rows[0];
    assert.equal(Number(saved.arremate_value), 45);
    assert.deepEqual(saved.images, ["agent/photo.jpg"]);
    assert.ok(saved.payment_due_at);
    assert.equal(saved.auction_date.toISOString().slice(0,10), "2026-12-03");
    assert.equal(saved.shipping_date.toISOString().slice(0,10), "2026-12-08");
    const second = await run("two", phones.toReversed());
    assert.equal(second.state, "registered");
    assert.equal(second.inviteToken, null);
    assert.equal((await db.query("select count(*)::int n from customers")).rows[0].n, 1);
    assert.equal((await db.query("select count(*)::int n from customer_invites")).rows[0].n, 1);
    await db.query("insert into customers(phone_e164) values($1)", [phones[1]]);
    assert.deepEqual(await run("conflict", phones), { state: "review", reason: "phone_conflict" });
    assert.deepEqual(await run("lid", []), { state: "review", reason: "winner_identity" });
    assert.deepEqual(await run("empty", [], { ...payload, winner: null }), { state: "synced" });
    assert.equal((await db.query("select count(*)::int n from lots")).rows[0].n, 2);
    const grants = (await db.query(`select
      has_function_privilege('anon','import_agent_auction_lot(text,jsonb,text[],text,text)','EXECUTE') anon,
      has_table_privilege('authenticated','agent_auction_lots','SELECT') client,
      has_function_privilege('service_role','import_agent_auction_lot(text,jsonb,text[],text,text)','EXECUTE') agent`)).rows[0];
    assert.deepEqual(grants, { anon: false, client: false, agent: true });
  } finally { await db.close(); }
});
