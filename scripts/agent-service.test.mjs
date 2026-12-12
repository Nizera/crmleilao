import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';

async function setup(t,provision=true){
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`create role anon;create role authenticated;create role service_role;
 create schema auth;create function auth.uid() returns uuid language sql as $$select null::uuid$$;
 create function is_owner() returns boolean language sql as $$select false$$;
 create function is_admin() returns boolean language sql as $$select false$$;
 create function has_staff_write() returns boolean language sql as $$select false$$;
 create table admin_profiles(id uuid primary key default gen_random_uuid(),name text,role text);
 create table customers(id uuid primary key default gen_random_uuid(),phone_e164 text unique,name text,email text,auth_user_id uuid,updated_at timestamptz default now());
 create table customer_invites(id uuid primary key default gen_random_uuid(),customer_id uuid references customers,token text,token_hash text,expires_at timestamptz,used_at timestamptz,created_at timestamptz default now());
 create table app_settings(shipping_weekday integer);insert into app_settings values(2);
 create table lots(id uuid primary key default gen_random_uuid(),code text default gen_random_uuid()::text,customer_id uuid references customers,title text,description text,images text[],arremate_value numeric,status text,auction_date date,shipping_date date,created_by uuid,updated_at timestamptz default now(),charge_id uuid,paid_at timestamptz,shipped_at timestamptz,moved_at timestamptz,auction_voucher_id uuid,voucher_amount numeric default 0,payment_due_at timestamptz,pix_paused_at timestamptz);
 create table lot_items(lot_id uuid);create table shipment_lots(lot_id uuid);
 create type charge_status as enum('pending','in_process','approved','cancelled','expired','rejected');create table charges(code text,customer_id uuid,amount numeric,status charge_status,paid_at timestamptz,expires_at timestamptz,created_at timestamptz default now(),updated_at timestamptz default now());
 create table shipments(code text,customer_id uuid,status text,batch_date date,posted_at timestamptz,tracking_code text,tracking_url text,carrier text);
 create table raffle_campaigns(id uuid primary key default gen_random_uuid(),title text,description text,total_numbers integer,unit_price numeric,selection_mode text,draw_method text,draw_rules text,shipping_date date,image_url text,hide_winning_numbers boolean,min_quantity integer,max_quantity integer,created_by uuid,status text default 'draft',archived_at timestamptz,created_at timestamptz default now());
 create table raffle_events(campaign_id uuid,actor uuid,action text);
 create table raffle_prizes(id uuid primary key default gen_random_uuid(),campaign_id uuid,title text,kind text);
 create table raffle_awards(prize_id uuid,campaign_id uuid,customer_id uuid,number integer,created_at timestamptz);
 create table players(id uuid,name text);create table stock_items(player_id uuid,color text,qty_on_hand integer);
 insert into admin_profiles(name,role)values('Daniel','owner'),('Josafá','owner'),('Luis','owner');
 insert into customers(phone_e164,name)values('+5511988887777','Carlos'),('+5511977776666','Maria');`);
 await db.exec(await readFile('supabase/migrations/20261204021224_agent_auction_bridge.sql','utf8'));
 if(provision) await db.query("select set_config('app.agent_operator_bindings',$1,false)",[JSON.stringify([{phone:'5511999990001',name:'Daniel'},{phone:'5511999990002',name:'Josafá'},{phone:'5511999990003',name:'Luis'}])]);
 await db.exec(await readFile('supabase/migrations/20261205013856_agent_service.sql','utf8'));
 await db.exec(await readFile('supabase/migrations/20261205014248_agent_service_report_compatibility.sql','utf8'));
 const actor=(await db.query("select id from admin_profiles where name='Daniel'")).rows[0].id;
 const clients=(await db.query('select id,name,updated_at from customers order by name')).rows;
 const op=async(kind,payload,options={})=>(await db.query(`insert into agent_service_operations(request_key,phone,profile_id,kind,payload,preview,token_hash,expires_at) values(gen_random_uuid()::text,'5511999990001',$1,$2,$3,'preview','hash',coalesce($4::timestamptz,now()+interval '5 minutes'))returning id`,[actor,kind,JSON.stringify(payload),options.expires??null])).rows[0].id;
 const execute=async(id,phone='5511999990001',hash='hash')=>(await db.query('select execute_agent_operation($1,$2,$3) result',[id,phone,hash])).rows[0].result;
 return {db,actor,clients,op,execute};
}
test('relatórios isolam cliente, totalizam todo o período e paginam dez registros',async t=>{
 const {db,clients}=await setup(t);const [a,b]=clients;
 await db.query(`insert into lots(customer_id,title,arremate_value,status,auction_date,payment_due_at) select $1,'Davies',10,'pending_payment','2026-12-01',now()-interval '1 day' from generate_series(1,13)`,[a.id]);
 await db.query("insert into lots(customer_id,title,arremate_value,status,auction_date)values($1,'Privado Maria',999,'paid','2026-12-01')",[b.id]);
 const query=async(...args)=>(await db.query('select agent_service_report($1,$2,$3,$4,$5,$6,$7,$8) result',args)).rows[0].result;
 let r=await query(a.id,'lots','2026-12-01','2026-12-04',1,null,'',null);assert.equal(r.count,13);assert.equal(r.amount,130);assert.equal(r.items.length,10);assert.ok(!JSON.stringify(r).includes('Privado Maria'));
 r=await query(a.id,'lots',null,null,2,null,'',null);assert.equal(r.items.length,3);
 await assert.rejects(query(null,'lots',null,null,1,null,'',null),/Acesso negado/);
 r=await query(null,'pending',null,null,1,'overdue','','5511999990001');assert.equal(r.count,13);
 await db.exec('update lots set pix_paused_at=now()');r=await query(null,'pending',null,null,1,'overdue','','5511999990001');assert.equal(r.count,0);
 await assert.rejects(db.exec("set role anon;select agent_service_report(null,'revenue');"),/permission denied/);await db.exec('reset role');
 await db.exec('set role authenticated');assert.equal((await db.query('select count(*)::int n from agent_operator_bindings')).rows[0].n,0);
 await assert.rejects(db.query("insert into agent_operator_bindings(phone,profile_id)values('5511999990001',$1)",[clients[0].id]),/row-level security/);
 await assert.rejects(db.exec('select payload from agent_service_operations'),/permission denied/);await db.exec('reset role');
});
test('convite para cadastro antigo sem acesso é reutilizado, deduplicado e ativo não recebe convite',async t=>{
 const {db,clients}=await setup(t);const id=clients[0].id;
 await db.query("insert into customer_invites(customer_id,token,token_hash,expires_at)values($1,'existing-token','existing-hash',now()+interval '7 days')",[id]);
 const issue=async(request)=>(await db.query("select issue_agent_access($1,$2,'candidate','hash') result",[id,request])).rows[0].result;
 const one=await issue('one');assert.equal(one.inviteToken,'existing-token');assert.equal((await issue('one')).deliveryId,one.deliveryId);assert.equal((await issue('two')).state,'already_prepared');
 await db.query("update agent_access_deliveries set status='uncertain' where id=$1",[one.deliveryId]);assert.equal((await issue('one')).state,'uncertain');
 assert.equal((await db.query('select count(*)::int n from customer_invites')).rows[0].n,1);
 await db.query('update customers set auth_user_id=gen_random_uuid()where id=$1',[id]);assert.equal((await issue('three')).state,'active');
});
test('confirmação exige vínculo atual, token, versão e validade; execução não duplica lote',async t=>{
 const {db,clients,op,execute}=await setup(t);const client=clients[0];
 const payload={customerId:client.id,customerUpdatedAt:client.updated_at,title:'Davies',description:'Prata',amountCents:4500,auctionDate:'2026-12-04',imagePath:'agent-service/photo.png',shippingWeekday:2,inviteToken:'invite',inviteHash:'hash'};
 const id=await op('create_lot',payload);await assert.rejects(execute(id,undefined,'wrong'),/Confirmação inválida/);
 await assert.rejects(execute(id,'5511999990002'),/Confirmação inválida/);
 await db.exec("update admin_profiles set role='viewer'where name='Daniel'");await assert.rejects(execute(id),/não permite/);await db.exec("update admin_profiles set role='owner'where name='Daniel'");
 await db.exec('update agent_operator_bindings set active=false');await assert.rejects(execute(id),/não permite/);await db.exec('update agent_operator_bindings set active=true');
 const result=await execute(id);assert.equal(result.kind,'create_lot');assert.equal(result.customerId,client.id);assert.deepEqual(await execute(id),result);assert.equal((await db.query('select count(*)::int n from lots')).rows[0].n,1);
 const expired=await op('edit_customer',{targetId:client.id,expectedUpdatedAt:client.updated_at,name:'Novo'},{expires:'2020-01-01'});await assert.rejects(execute(expired),/expirou/);
 const edit=await op('edit_customer',{targetId:client.id,expectedUpdatedAt:client.updated_at,name:'Novo'});await db.query("update customers set updated_at=now()+interval '1 minute' where id=$1",[client.id]);await assert.rejects(execute(edit),/cadastro mudou/);
 await db.query('update lots set charge_id=gen_random_uuid()where id=$1',[result.id]);const row=(await db.query('select updated_at from lots where id=$1',[result.id])).rows[0];const cancel=await op('cancel_lot',{targetId:result.id,expectedUpdatedAt:row.updated_at});await assert.rejects(execute(cancel),/pagamento, estoque ou envio/);
});
test('rifa nasce rascunho; publicação exige revisão atual e prêmio principal',async t=>{
 const {db,op,execute}=await setup(t);
 const id=await op('create_raffle',{raffle:{title:'Rifa teste',description:'Descrição completa',total_numbers:100,unit_price:5,selection_mode:'both',draw_method:'external',draw_rules:'Sorteio externo com regras',min_quantity:1,max_quantity:100},prizeTitle:'Davies'});
 const result=await execute(id);assert.equal(result.status,'draft');assert.deepEqual(await execute(id),result);
 const campaign=(await db.query('select to_jsonb(r) r from raffle_campaigns r where id=$1',[result.id])).rows[0].r;
 const stale=await op('publish_raffle',{targetId:result.id,expectedCampaign:campaign});await db.query("update raffle_campaigns set title='Mudou'where id=$1",[result.id]);await assert.rejects(execute(stale),/rifa mudou/);
 const current=(await db.query('select to_jsonb(r) r from raffle_campaigns r where id=$1',[result.id])).rows[0].r;
 const publish=await op('publish_raffle',{targetId:result.id,expectedCampaign:current});
 await db.exec('create table raffle_all_winners(campaign_id uuid)');await db.query('insert into raffle_all_winners values($1)',[result.id]);await assert.rejects(execute(publish),/restrito/);await db.exec('delete from raffle_all_winners');
 assert.equal((await execute(publish)).status,'open');
 assert.equal((await db.query('select count(*)::int n from raffle_events')).rows[0].n,2);
});
test('recebimentos usam aprovação em São Paulo; filtro administrativo de cliente não mistura dados',async t=>{
 const {db,clients}=await setup(t);const [a,b]=clients;
 await db.query("insert into charges(code,customer_id,amount,status,created_at,paid_at)values('CA',$1,55,'approved','2026-11-01T12:00:00Z','2026-12-02T01:00:00Z'),('CB',$2,900,'approved','2026-11-01T12:00:00Z','2026-12-02T04:00:00Z')",[a.id,b.id]);
 const revenue=(await db.query("select agent_service_report(null,'revenue','2026-12-01','2026-12-01',1,null,'','5511999990001') r")).rows[0].r;assert.equal(revenue.received,55);assert.equal(revenue.sold,0);assert.equal(revenue.refunded,null);assert.equal(revenue.refundTrackingAvailable,false);
 const payments=(await db.query("select agent_service_report(null,'payments',null,null,1,'paid','Carlos','5511999990001') r")).rows[0].r;assert.equal(payments.count,1);assert.equal(payments.amount,55);
});

test('a fresh installation without private provisioning grants no operator access',async t=>{
 const {db}=await setup(t,false);
 assert.equal((await db.query('select count(*)::int n from agent_operator_bindings')).rows[0].n,0);
 await assert.rejects(db.query("select agent_service_report(null,'revenue',null,null,1,null,'','5511999990001')"),/Acesso negado/);
});
