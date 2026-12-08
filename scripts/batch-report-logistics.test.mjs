import {test} from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {PGlite} from '@electric-sql/pglite';
const sql=name=>readFile('supabase/migrations/'+name,'utf8');
test('relatório movimenta lotes, prêmios e reposições atomicamente sem pedir valor nem modificar etiqueta',async()=>{
 const db=new PGlite();const id=()=>crypto.randomUUID();const c=id(),a=id(),b=id(),sku=id(),player=id(),p=id(),p2=id(),rep=id(),order=id(),shipment=id();
 const scalar=async(q,args=[])=>Object.values((await db.query(q,args)).rows[0])[0];
 try{
 await db.exec(`create role anon;create role authenticated;create schema auth;
 create function auth.uid() returns uuid language sql stable as $$select '11111111-1111-4111-8111-111111111111'::uuid$$;
 create function has_staff_write() returns boolean language sql stable as $$select coalesce(current_setting('test.staff',true),'false')='true'$$;
 create type public.stock_move_kind as enum('lot_pick','lot_return','manual_adjust');
 create table lots(id uuid primary key,customer_id uuid,code text,title text,status text,shipping_date date);
 create table stock_items(id uuid primary key,player_id uuid,color text,qty_on_hand int);
 create table lot_items(lot_id uuid,stock_item_id uuid,player_id uuid,color text,qty int,applied boolean,primary key(lot_id,stock_item_id));
 create table stock_movements(id serial primary key,stock_item_id uuid,delta int,kind public.stock_move_kind,lot_id uuid,created_by uuid);
 create table shipments(id uuid primary key,customer_id uuid,status text,content_snapshot jsonb);
 create table logistics_pending(id uuid primary key,customer_id uuid,code text,title text,reason text,source_kind text,shipment_id uuid,cancelled_at timestamptz,cancelled_by uuid,moved_at timestamptz,moved_by uuid,shipping_date date,shipping_declared_value numeric); create table envelope_orders(id uuid primary key,status text); create table envelope_units(logistics_id uuid,order_id uuid); create function handle_envelope_logistics(p_id uuid,p_action text,p_day date default null) returns void language plpgsql as $$begin if not exists(select 1 from public.envelope_units u join public.envelope_orders o on o.id=u.order_id where u.logistics_id=p_id and o.status='paid') then raise exception 'Confira o pagamento desta figurinha antes de separar.'; end if; update public.logistics_pending set moved_at=coalesce(moved_at,now()),moved_by=auth.uid() where id=p_id; end$$;
 create table raffle_orders(id uuid primary key,status text);create table raffle_awards(logistics_id uuid,order_id uuid);
 grant usage on schema public,auth to authenticated;grant all on all tables in schema public to authenticated;grant usage,select on all sequences in schema public to authenticated;`);
 await db.exec(await sql('0021_lot_movement_workflow.sql'));await db.exec(await sql('0083_lot_movement_stock_type.sql'));await db.exec(await sql('0082_box_linked_logistics.sql'));await db.exec(await sql('0089_batch_report_logistics.sql'));
 await db.query("insert into lots(id,customer_id,status)values($1,$3,'paid'),($2,$3,'paid')",[a,b,c]);
 await db.query("insert into stock_items values($1,$2,'dourada',10)",[sku,player]);await db.query("insert into lot_items values($1,$2,$3,'dourada',2,false)",[a,sku,player]);
 await db.query("insert into shipments values($1,$2,'posted','{\"frozen\":true}')",[shipment,c]);
 for(const [issue,kind,value,linked]of [[p,'raffle',0,null],[p2,'raffle',15,shipment],[rep,'replacement',0,null]])await db.query('insert into logistics_pending(id,customer_id,source_kind,shipping_declared_value,shipment_id)values($1,$2,$3,$4,$5)',[issue,c,kind,value,linked]);
 await db.query("insert into raffle_orders values($1,'paid')",[order]);await db.query('insert into raffle_awards values($1,$3),($2,$3)',[p,p2,order]);
 const move=(lots,issues)=>db.query('select move_report_items_to_boxes($1::uuid[],$2::uuid[]) result',[lots,issues]);
 await db.exec("set role authenticated;select set_config('test.staff','false',false)");await assert.rejects(move([a],[p]),/Acesso negado/);
 await db.exec("select set_config('test.staff','true',false)");
 await assert.rejects(move([a],[p,p]),/diferentes/);await assert.rejects(move([a],[id()]),/não foi encontrado/);
 await db.exec('reset role');await db.query("update raffle_orders set status='review'");await db.exec('set role authenticated');
 await assert.rejects(move([a],[p]),/pagamento/);assert.equal(await scalar('select moved_at from lots where id=$1',[a]),null);assert.equal(await scalar('select qty_on_hand from stock_items where id=$1',[sku]),10);
 await db.exec('reset role');await db.query("update raffle_orders set status='paid'");await db.exec('set role authenticated');
 assert.deepEqual((await move([a],[p,p2,rep])).rows[0].result,{lots:1,logistics:3,moved:4});
 assert.equal(await scalar('select qty_on_hand from stock_items where id=$1',[sku]),8);assert.equal(await scalar('select count(*)::int from stock_movements'),1);
 assert.equal(Number(await scalar('select shipping_declared_value from logistics_pending where id=$1',[p])),0);
 assert.equal(Number(await scalar('select shipping_declared_value from logistics_pending where id=$1',[p2])),15);
 assert.deepEqual(await scalar('select content_snapshot from shipments where id=$1',[shipment]),{frozen:true});
 assert.ok((await db.query('select moved_at from logistics_pending')).rows.every(row=>row.moved_at));
 assert.equal((await move([],[p,p2,rep])).rows[0].result.moved,0,'não duplica movimento de prêmios');
 await db.exec('reset role');await db.query("update shipments set status='cancelled'");await db.exec('set role authenticated');await assert.rejects(move([b],[p2]),/situação da etiqueta/);assert.equal(await scalar('select moved_at from lots where id=$1',[b]),null);

 await db.exec('reset role');
 const envPaid=id(),envBlocked=id(),sorteio=id(),lotD=id(),envOrder=id();
 await db.query("insert into lots(id,customer_id,status)values($1,$2,'paid')",[lotD,c]);
 await db.query("insert into envelope_orders values($1,'paid')",[envOrder]);
 await db.query(`insert into logistics_pending(id,customer_id,code,title,reason,source_kind,shipping_declared_value) values
  ($1,$4,'PEN-PAGA','Kylian Mbappé · Lilás','Pacotinho pago','envelope',59.90),
  ($2,$4,'PEN-SEM-COMPRA','Figurinha sem compra','Sem vínculo','envelope',59.90),
  ($3,$4,'PEN-0FAE79230C','Kylian Mbappé — Prata','Sorteio live','envelope',0)`,[envPaid,envBlocked,sorteio,c]);
 await db.query('insert into envelope_units values($1,$2)',[envPaid,envOrder]);
 await db.exec(await sql('20261207202000_report_move_eligibility.sql'));
 await db.exec(`create role service_role; create table customers(id uuid primary key);
  create table shipment_lots(shipment_id uuid,lot_id uuid);
  create table store_orders(id uuid primary key,code text,customer_id uuid,payment_status text,fulfillment_status text,shipment_id uuid,boxed_at timestamptz,handled_by uuid,shipping_date date,created_at timestamptz,updated_at timestamptz);
  create table store_order_items(id uuid primary key,order_id uuid,delivery_kind text);
  create table report_shipment_postponements(id bigint generated always as identity primary key,batch_id uuid,item_kind text,item_id uuid,customer_id uuid,from_day date,to_day date,previous_shipment_id uuid,previous_shipment_code text,previous_shipment_status text,reason text,responsible_name text,created_by uuid,created_at timestamptz default now());
  alter table lots add column auction_date date, add column shipped_at timestamptz;
  alter table shipments add column code text, add column batch_date date, add column created_at timestamptz default now();
  alter table envelope_orders add column kind text, add column quantity int, add column amount_cents int, add column fee_cents int, add column refunded_cents int, add column created_at timestamptz, add column paid_at timestamptz;
  alter table envelope_units add column id uuid default gen_random_uuid(), add column rarity text, add column opened_at timestamptz;
  create function next_shipping_date(date) returns date language sql immutable as $$select $1+7$$;
  create function shipping_date_for_received_date(date) returns date language sql immutable as $$select $1+7$$;`);
 await db.exec(await sql('20261207210000_report_dashboard_bugfix.sql'));
 await db.exec(`alter table envelope_orders add column customer_id uuid;
  alter table envelope_units add column customer_id uuid;
  alter table raffle_orders add column customer_id uuid;
  alter table raffle_awards add column customer_id uuid;`);
 await db.query('update envelope_orders set customer_id=$1',[c]);
 await db.query('update envelope_units set customer_id=$1',[c]);
 await db.query('update raffle_orders set customer_id=$1',[c]);
 await db.query('update raffle_awards set customer_id=$1',[c]);
 await db.exec(await sql('20261207211000_report_movement_hardening.sql'));
 assert.equal(await scalar('select source_kind from logistics_pending where id=$1',[sorteio]),'replacement','sorteio sem compra é reclassificado sem cobrança');
 await db.exec('set role authenticated');
 assert.deepEqual((await move([b],[envPaid,sorteio])).rows[0].result,{lots:1,logistics:2,moved:3});
 await assert.rejects(move([lotD],[envBlocked]),/PEN-SEM-COMPRA.*compra paga vinculada.*Nenhum item foi alterado/);
 assert.equal(await scalar('select moved_at from lots where id=$1',[lotD]),null,'vizinho elegível não é movimentado quando a seleção é recusada');
 assert.equal(await scalar('select moved_at from logistics_pending where id=$1',[envBlocked]),null);
 await assert.rejects(move([lotD],[lotD]),/diferentes/,'mesmo UUID em lotes e pendências é duplicado');
 await db.exec('reset role');
 const envCancelled=id(),cancelledShipment=id(),otherCustomer=id(),envOther=id(),otherShipment=id();
 await db.query("insert into shipments(id,customer_id,status)values($1,$2,'cancelled'),($3,$4,'released')",[cancelledShipment,c,otherShipment,otherCustomer]);
 await db.query(`insert into logistics_pending(id,customer_id,code,title,reason,source_kind,shipping_declared_value,shipment_id) values
  ($1,$3,'PEN-CANCELADA','Figurinha','Pacotinho pago','envelope',59.90,$4),
  ($2,$3,'PEN-OUTRO','Figurinha','Pacotinho pago','envelope',59.90,$5)`,[envCancelled,envOther,c,cancelledShipment,otherShipment]);
 await db.query('insert into envelope_units(logistics_id,order_id,customer_id)values($1,$3,$4),($2,$3,$4)',[envCancelled,envOther,envOrder,c]);
 await db.exec('set role authenticated');
 await assert.rejects(move([],[envCancelled]),/situação da etiqueta/);
 await assert.rejects(move([],[envOther]),/situação da etiqueta/);
 assert.equal(await scalar('select moved_at from logistics_pending where id=$1',[envCancelled]),null);
 assert.equal(await scalar('select moved_at from logistics_pending where id=$1',[envOther]),null);
 await db.exec('reset role');
 const lotPosted=id(),lotCancelled=id(),lotOther=id(),lotShipped=id(),lotRetry=id();
 const shipPosted2=id(),shipCancelled2=id(),shipOther2=id();
 await db.query("insert into shipments(id,customer_id,status)values($1,$4,'posted'),($2,$4,'cancelled'),($3,$5,'released')",[shipPosted2,shipCancelled2,shipOther2,c,otherCustomer]);
 await db.query("insert into lots(id,customer_id,status)values($1,$5,'paid'),($2,$5,'paid'),($3,$5,'paid'),($4,$5,'paid')",[lotPosted,lotCancelled,lotOther,lotShipped,c]);
 await db.query('update lots set shipped_at=now() where id=$1',[lotShipped]);
 await db.query('insert into shipment_lots values($1,$2),($3,$4),($5,$6)',[shipPosted2,lotPosted,shipCancelled2,lotCancelled,shipOther2,lotOther]);
 await db.query("insert into lots(id,customer_id,status)values($1,$2,'paid')",[lotRetry,c]);
 await db.exec('set role authenticated');
 for(const badLot of [lotPosted,lotCancelled,lotOther,lotShipped]){
   await assert.rejects(move([badLot],[]),/não está disponível/);
   assert.equal(await scalar('select moved_at from lots where id=$1',[badLot]),null);
 }
 assert.equal((await move([a,lotRetry],[])).rows[0].result.moved,1,'retry com lote já movimentado não bloqueia vizinho');
 await db.exec('reset role');
 const envWrongOwner=id(),wrongOrder=id();
 await db.query("insert into envelope_orders(id,status,customer_id)values($1,'paid',$2)",[wrongOrder,otherCustomer]);
 await db.query(`insert into logistics_pending(id,customer_id,code,title,reason,source_kind,shipping_declared_value)
  values($1,$2,'PEN-DONO','Figurinha','Pacotinho pago','envelope',59.90)`,[envWrongOwner,c]);
 await db.query('insert into envelope_units(logistics_id,order_id,customer_id)values($1,$2,$3)',[envWrongOwner,wrongOrder,otherCustomer]);
 await db.exec('set role authenticated');
 await assert.rejects(move([],[envWrongOwner]),/compra paga vinculada/);
 assert.equal(await scalar('select moved_at from logistics_pending where id=$1',[envWrongOwner]),null);
 await db.exec('reset role;set role anon');await assert.rejects(move([],[p]),/permission denied/);
 }finally{await db.close();}
});
