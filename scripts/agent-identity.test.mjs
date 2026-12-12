import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const require = createRequire(import.meta.url);
const source = (await readFile("src/lib/agent-auction.ts", "utf8"))
  .replace('"zod"', JSON.stringify(pathToFileURL(require.resolve("zod")).href))
  .replace('"./phone"', JSON.stringify(new URL("../src/lib/phone.ts", import.meta.url).href));
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
const schemaUrl = "data:text/javascript;base64," + Buffer.from(javascript).toString("base64");
const { agentAuthorized, agentWinnerCandidates, agentLotSchema, agentCustomerSchema } =
  await import(schemaUrl);

test("credencial obrigatória, identidade LID sem telefone e conflitos falham fechados", () => {
  assert.equal(agentAuthorized(null, undefined), false);
  assert.equal(agentAuthorized("Bearer weak", "weak"), false);
  assert.equal(agentAuthorized("Bearer " + "x".repeat(32), "x".repeat(32)), true);
  assert.equal(agentAuthorized("Bearer " + "y".repeat(32), "x".repeat(32)), false);
  assert.deepEqual(agentWinnerCandidates({ cents: 1, participant: "123456789@lid" }), []);
  assert.deepEqual(agentWinnerCandidates({
    cents: 1, participant: "123@lid", participantAlt: "5511999990001@s.whatsapp.net",
  }), ["+5511999990001", "+551199990001"]);
  assert.deepEqual(agentWinnerCandidates({
    cents: 1, participant: "5511999990001@s.whatsapp.net", participantAlt: "5511988887777@s.whatsapp.net",
  }), []);
});

test("contrato recusa consulta arbitrária e lote encerrado sem hora de abertura", () => {
  assert.equal(agentCustomerSchema.safeParse({
    instance: "test", participant: "100@lid", topic: "payments", customerId: "arbitrary",
  }).success, false);
  assert.equal(agentLotSchema.safeParse({
    instance: "test", groupJid: "123@g.us", id: "one", title: "Teste", status: "closed",
    startsAt: "2026-12-03T20:00:00Z", startCents: 2000, incrementCents: 500, winner: null,
  }).success, false);
});

test("API privada consulta somente o cliente identificado e exige segredo e instância", async () => {
  const routeSource = (await readFile("src/app/api/agent/customer/route.ts", "utf8"))
    .replace('"next/server"', JSON.stringify(pathToFileURL(require.resolve("next/server")).href))
    .replace('"@/lib/agent-auction"', JSON.stringify(schemaUrl))
    .replace('import { createAdminClient } from "@/lib/supabase/admin";', 'const createAdminClient = () => globalThis.__agentTestDb;')
    .replace('import { siteUrl } from "@/lib/lots";', 'const siteUrl = () => "https://crm.test";');
  assert.ok(!routeSource.includes("@/lib/supabase/admin"));
  const output = ts.transpileModule(routeSource, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
  const { POST } = await import("data:text/javascript;base64," + Buffer.from(output).toString("base64"));
  const previousSecret = process.env.CRM_AGENT_SECRET;
  const previousInstance = process.env.CRM_AGENT_INSTANCE;
  const lookups = [];
  process.env.CRM_AGENT_SECRET = "x".repeat(32);
  process.env.CRM_AGENT_INSTANCE = "test";
  globalThis.__agentTestDb = {
    from(table) {
      let id;
      return {
        select() { return this; },
        in(column, phones) {
          const customer = phones.includes("+5511999990001") ? "daniel" : phones.includes("+5511999990002") ? "joza" : null;
          return Promise.resolve({ data: customer ? [{ id: customer }] : [], error: null });
        },
        eq(column, value) { assert.equal(column, "customer_id"); id = value; return this; },
        order() { return this; },
        limit() {
          lookups.push({ table, id });
          return Promise.resolve({ data: [{ code: "LOT-" + id, title: id, arremate_value: 45 }], error: null });
        },
      };
    },
  };
  const request = (participant, secret = "x".repeat(32), extras = {}) => new Request("https://crm.test/api/agent/customer", {
    method: "POST", headers: { authorization: "Bearer " + secret },
    body: JSON.stringify({ instance: "test", participant, topic: "lots", ...extras }),
  });
  try {
    assert.equal((await POST(request("5511999990001@s.whatsapp.net", "bad"))).status, 401);
    assert.equal((await POST(request("5511999990001@s.whatsapp.net", undefined, { instance: "other" }))).status, 403);
    assert.equal((await POST(request("5511999990001@s.whatsapp.net", undefined, { customerId: "joza" }))).status, 400);
    const a = await (await POST(request("5511999990001@s.whatsapp.net"))).json();
    const b = await (await POST(request("5511999990002@s.whatsapp.net"))).json();
    assert.match(a.text, /LOT-daniel/);
    assert.ok(!a.text.includes("joza"));
    assert.match(b.text, /LOT-joza/);
    assert.deepEqual(lookups, [{ table: "lots", id: "daniel" }, { table: "lots", id: "joza" }]);
    const unknown = await (await POST(request("123456@lid"))).json();
    assert.match(unknown.text, /confirmar seu cadastro/);
    assert.equal(lookups.length, 2);
  } finally {
    delete globalThis.__agentTestDb;
    if (previousSecret === undefined) delete process.env.CRM_AGENT_SECRET; else process.env.CRM_AGENT_SECRET = previousSecret;
    if (previousInstance === undefined) delete process.env.CRM_AGENT_INSTANCE; else process.env.CRM_AGENT_INSTANCE = previousInstance;
  }
});
