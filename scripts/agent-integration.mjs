import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { PGlite } from '@electric-sql/pglite';
import ts from 'typescript';
import { openStore } from '../leilao-whatsapp-docker/src/store.mjs';
import { createCrmBridge } from '../leilao-whatsapp-docker/src/crm.mjs';

const require = createRequire(import.meta.url);
const moduleUrl = source => 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext },
}).outputText).toString('base64');
const schemaUrl = moduleUrl((await readFile('src/lib/agent-auction.ts', 'utf8'))
  .replace('"zod"', JSON.stringify(pathToFileURL(require.resolve('zod')).href))
  .replace('"./phone"', JSON.stringify(new URL('../src/lib/phone.ts', import.meta.url).href)));
const invitesUrl = moduleUrl(await readFile('src/lib/invites.ts', 'utf8'));

test('agente → HTTP do CRM → SQL: foto, clientes, convite e recuperação após resposta perdida', async t => {
  const db = new PGlite();
  const store = openStore(':memory:');
  const directory = await mkdtemp(join(tmpdir(), 'auction-crm-'));
  const envNames = ['CRM_AGENT_SECRET', 'CRM_AGENT_INSTANCE', 'CRM_AGENT_GROUP_JID', 'CRM_AGENT_SITE_URL'];
  const previous = Object.fromEntries(envNames.map(name => [name, process.env[name]]));
  Object.assign(process.env, {
    CRM_AGENT_SECRET: 'integration-test-secret-'.repeat(2),
    CRM_AGENT_INSTANCE: 'local-test', CRM_AGENT_GROUP_JID: '123@g.us', CRM_AGENT_SITE_URL: 'https://public-panel.test',
  });
  let server;
  t.after(async () => {
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    store.close(); await db.close(); await rm(directory, { recursive: true, force: true });
    delete globalThis.__agentIntegrationDb;
    delete globalThis.__agentIntegrationRevalidate;
    for (const name of envNames) {
      if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name];
    }
  });
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table customers(id uuid primary key default gen_random_uuid(), phone_e164 text unique not null);
    create table lots(id uuid primary key default gen_random_uuid(), code text unique not null default gen_random_uuid()::text,
      customer_id uuid not null references customers, title text not null, description text,
      images text[] not null default '{}', arremate_value numeric(10,2) not null,
      status text not null, auction_date date not null, shipping_date date, payment_due_at timestamptz,
      created_at timestamptz not null default now());
    create table customer_invites(customer_id uuid not null references customers,token text not null,
      token_hash text not null,expires_at timestamptz not null);
    create table app_settings(shipping_weekday integer); insert into app_settings values(2);
    insert into customers(phone_e164) values('+551199990001');
  `);
  // Load the actual first-auction payment rules, stopping before unrelated cron functions.
  const paymentMigration = await readFile('supabase/migrations/0088_first_auction_payment_terms.sql', 'utf8');
  const paymentRules = paymentMigration.slice(0, paymentMigration.indexOf('create or replace function public.notify_auction_payment_deadlines'));
  assert.ok(paymentRules.includes('set_lot_payment_deadline'));
  await db.exec(paymentRules + '\ncommit;');
  await db.exec(`
    create trigger deadline before insert or update on lots for each row execute function set_lot_payment_deadline();
    insert into customer_auction_terms(customer_id,first_auction_date,legacy_customer)
      select id,'2026-12-01',true from customers;
  `);
  await db.exec(await readFile('supabase/migrations/20261204021224_agent_auction_bridge.sql', 'utf8'));
  await db.exec('create function public.is_admin() returns boolean language sql as $$select false$$;');
  await db.exec(await readFile('supabase/migrations/20261204210905_auction_programming.sql', 'utf8'));
  const uploads = new Map();
  const invalidations = [];
  globalThis.__agentIntegrationRevalidate = (...args) => invalidations.push(args);
  globalThis.__agentIntegrationDb = {
    storage: { from(bucket) {
      assert.equal(bucket, 'lot-images');
      return { async upload(path, bytes, options) {
        assert.equal(options.contentType, 'image/png');
        uploads.set(path, Buffer.from(bytes)); return { error: null };
      }, async copy(from,to) { if(!uploads.has(from))return {error:{message:'Missing'}};uploads.set(to,uploads.get(from));return {error:null}; },
      async info(path){return {error:uploads.has(path)?null:{message:'Missing'}};} };
    } },
    from(table){
      assert.equal(table,'auction_program_lots');const filters={};
      return {select(){return this;},eq(key,value){filters[key]=value;return this;},async maybeSingle(){
        const result=await db.query('select l.image_path,l.engine_lot_id from auction_program_lots l join auction_programs p on p.id=l.program_id where l.program_id=$1 and l.id=$2 and l.engine_lot_id=$3 and p.instance=$4 and p.group_jid=$5',
          [filters.program_id,filters.id,filters.engine_lot_id,filters['auction_programs.instance'],filters['auction_programs.group_jid']]);
        return {data:result.rows[0]??null,error:null};
      }};
    },
    async rpc(name, args) {
      try {
        if(name==='record_auction_program_execution'){
          await db.query('select record_auction_program_execution($1,$2,$3::jsonb,$4)',[args.p_program,args.p_engine,JSON.stringify(args.p_state),args.p_lot]);
          return {data:null,error:null};
        }
        assert.equal(name, 'import_agent_auction_lot');
        const result = await db.query('select import_agent_auction_lot($1,$2::jsonb,$3::text[],$4,$5) result',
          [args.p_source, JSON.stringify(args.p_payload), args.p_candidates, args.p_token, args.p_token_hash]);
        return { data: result.rows[0].result, error: null };
      } catch (error) { return { data: null, error }; }
    },
  };
  const routeSource = (await readFile('src/app/api/agent/auction/route.ts', 'utf8'))
    .replace('"next/server"', JSON.stringify(pathToFileURL(require.resolve('next/server')).href))
    .replace('import { revalidatePath } from "next/cache";', 'const revalidatePath = globalThis.__agentIntegrationRevalidate;')
    .replace('"@/lib/agent-auction"', JSON.stringify(schemaUrl))
    .replace('import { createAdminClient } from "@/lib/supabase/admin";', 'const createAdminClient = () => globalThis.__agentIntegrationDb;')
    .replace('"@/lib/invites"', JSON.stringify(invitesUrl))
    .replace('import { siteUrl } from "@/lib/lots";', 'const siteUrl = () => "https://crm.test";')
    .replace('import { agentAccess } from "@/lib/agent-access-server";', 'const agentAccess = () => { throw new Error("Service gate must remain off in legacy integration"); };');
  assert.ok(!routeSource.includes('@/'));
  const { POST } = await import(moduleUrl(routeSource));
  server = createServer(async (request, response) => {
    try {
      const chunks = []; for await (const chunk of request) chunks.push(chunk);
      const result = await POST(new Request('http://localhost/api/agent/auction', {
        method: 'POST', headers: request.headers, body: Buffer.concat(chunks),
      }));
      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.end(await result.text());
    } catch { response.writeHead(500); response.end(); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  let now = Date.parse('2026-12-04T01:00:00Z');
  const config = {
    url: `http://127.0.0.1:${server.address().port}/api/agent/auction`,
    secret: process.env.CRM_AGENT_SECRET, since: new Date(now).toISOString(),
    instance: 'local-test', groupJid: '123@g.us',
  };
  const mediaPath = join(directory, 'photo.png');
  const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jbcQAAAAASUVORK5CYII=', 'base64');
  await writeFile(mediaPath, photo);
  const makeLot = (id, participant) => ({
    id, number: 1, source: 'whatsapp', title: id, description: 'Teste local', mediaPath,
    status: 'scheduled', startsAt: now, startCents: 2000, incrementCents: 500,
    leader: { cents: 2500, key: { participant } },
  });
  store.change(s => s.lots.push(makeLot('existing', '5511999990001@s.whatsapp.net')));
  const sent = [];
  let loseResponse = false;
  const mediaRequests=[];
  const transport = { async sendPrivate(jid, text) { sent.push({ jid, text }); } };
  const bridge = createCrmBridge({ store, transport, config, clock: () => now,
    async fetcher(...args) {
      const payload=JSON.parse(args[1].body);mediaRequests.push({id:payload.id,photo:Boolean(payload.imageBase64)});
      const response = await fetch(...args);
      if (loseResponse) { loseResponse = false; await response.text(); throw new Error('Resposta perdida após commit'); }
      return response;
    },
  });
  await bridge.tick();
  assert.equal(store.read().crmSync.existing.state, 'synced');
  assert.equal((await db.query('select count(*)::int n from lots')).rows[0].n, 0);
  store.change(s => { s.lots[0].status = 'closed'; s.lots[0].openedAt = now; });
  await bridge.tick();
  assert.equal(store.read().crmSync.existing.state, 'registered');
  assert.deepEqual(mediaRequests.filter(r=>r.id==='existing').map(r=>r.photo),[true,false]);
  assert.equal(sent.length, 0);
  assert.equal((await db.query('select count(*)::int n from customers')).rows[0].n, 1);
  const saved = (await db.query('select * from lots')).rows[0];
  assert.equal(Number(saved.arremate_value), 25);
  assert.equal(saved.auction_date.toISOString().slice(0,10), '2026-12-03');
  assert.ok(saved.payment_due_at);
  assert.equal(saved.payment_term_hours, 24);
  assert.deepEqual(uploads.get(saved.images[0]), photo);
  assert.ok(invalidations.some(([path]) => path === '/admin/lotes'));

  const newLot = { ...makeLot('new-customer', '5513988887777@s.whatsapp.net'), status: 'closed', openedAt: now };
  store.change(s => s.lots.push(newLot));
  loseResponse = true;
  await bridge.tick();
  assert.equal(store.read().crmSync['new-customer'].attempts, 1);
  now += 3000; await bridge.tick(); await bridge.tick(); await bridge.tick();
  assert.equal(store.read().crmSync['new-customer'].inviteStatus, 'sent');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].jid, '5513988887777@s.whatsapp.net');
  const invite = (await db.query('select * from customer_invites')).rows[0];
  assert.ok(sent[0].text.includes('/painel/convite?token=' + invite.token));
  assert.ok(sent[0].text.includes('https://public-panel.test/painel/convite?token='));
  assert.equal((await db.query('select count(*)::int n from customers')).rows[0].n, 2);
  assert.equal((await db.query('select count(*)::int n from lots')).rows[0].n, 2);
  const newCustomerLot = (await db.query("select * from lots where title='new-customer'")).rows[0];
  assert.equal(newCustomerLot.payment_term_hours, 12);
  assert.equal((newCustomerLot.payment_due_at - newCustomerLot.created_at) / 3_600_000, 12);
  assert.equal((await db.query('select count(*)::int n from customer_invites')).rows[0].n, 1);
  assert.equal(uploads.size, 2);

  const denied = await fetch(config.url, { method: 'POST', headers: { authorization: 'Bearer wrong' }, body: '{}' });
  assert.equal(denied.status, 401);
  const forbidden = await fetch(config.url, { method: 'POST', headers: {
    authorization: 'Bearer ' + config.secret, 'content-type': 'application/json',
  }, body: JSON.stringify({ instance: 'other', groupJid: '123@g.us', id: 'forbidden', title: 'No',
    status: 'scheduled', startsAt: new Date(now).toISOString(), startCents: 1, incrementCents: 1, winner: null }) });
  assert.equal(forbidden.status, 403);
  assert.equal((await db.query('select count(*)::int n from lots')).rows[0].n, 2);
  // A CRM-created program references its temporary image, then preserves a customer copy at closing.
  const pid='11111111-1111-4111-8111-111111111111',plid='22222222-2222-4222-8222-222222222222';
  const temp=`programming/${pid}/photo.png`;uploads.set(temp,photo);
  await db.query('select save_auction_program($1,0,$2::jsonb,$3::jsonb,false,$4)',[pid,JSON.stringify({title:'CRM',startsAt:'2099-12-04T20:00:00Z',instance:'local-test',groupJid:'123@g.us',source:'crm'}),JSON.stringify([{id:plid,title:'Imediato CRM',startCents:500,incrementCents:500,buyNowCents:2000}]),'admin']);
  await db.query('insert into auction_program_images(path,program_id)values($1,$2)',[temp,pid]);
  await db.query('update auction_program_lots set image_path=$1 where id=$2',[temp,plid]);
  now+=1000;
  const crmLot={...makeLot(pid+'-1','5511999990001@s.whatsapp.net'),title:'Imediato CRM',source:'crm',programId:pid,programLotId:plid,imagePath:temp,
    status:'closed',openedAt:now,closedAt:now+1000,closeReason:'buy_now',buyNowCents:2000,leader:{cents:2000,offeredCents:2500,key:{participant:'5511999990001@s.whatsapp.net'}}};
  store.change(s=>s.lots.push(crmLot));await bridge.tick();
  assert.equal(store.read().crmSync[crmLot.id].state,'registered');
  const programLot=(await db.query('select * from auction_program_lots where id=$1',[plid])).rows[0];
  assert.ok(programLot.final_image_path.startsWith('agent/'));
  assert.notEqual(programLot.final_image_path,temp);
  assert.deepEqual(uploads.get(programLot.final_image_path),photo);
  assert.equal(programLot.leader_cents,2000);assert.equal(programLot.offered_cents,2500);
  assert.equal((await db.query('select status from auction_programs where id=$1',[pid])).rows[0].status,'completed');
  assert.equal(Number((await db.query('select arremate_value from lots where id=$1',[programLot.crm_lot_id])).rows[0].arremate_value),20);
  assert.equal((await db.query('select count(*)::int n from lots')).rows[0].n,3);
});
