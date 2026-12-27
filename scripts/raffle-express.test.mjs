import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { loadCommerceDb, migration } from "./fixtures/commerce-db.mjs";
import { ticket, readTicket, challengeCode, matches, paymentPath, expressEnabled } from "../src/lib/raffle-express.mjs";
import { notification, raffleReply, processRaffleMessages } from "../src/lib/raffle-whatsapp-worker.mjs";

const id=()=>crypto.randomUUID();
Object.assign(process.env,{RAFFLE_EXPRESS_ENABLED:"true",RAFFLE_WHATSAPP_ENABLED:"true",
  RAFFLE_EXPRESS_SECRET:id(),NEXT_PUBLIC_SITE_URL:"https://crm.example.invalid"});
test("link assinado por reserva, validade e separação de finalidade",()=>{
  const order=id(),expires=Date.now()+50000,link=ticket("order",order,expires);
  assert.equal(readTicket("order",link),order);
  for(const bad of [link.replace(order,id()),link+"A",link.replace(String(expires),"1234567890123"),null])
    assert.equal(readTicket("order",bad),null);
  assert.equal(readTicket("guest",link),null);
  assert.equal(readTicket("order",link,expires),null);
  assert.match(challengeCode(order,"+5511999990001"),/^\d{6}$/);
  assert.equal(matches("000000","000001"),false);
  process.env.RAFFLE_EXPRESS_ENABLED="false";
  assert.equal(expressEnabled(),false);assert.equal(readTicket("order",link),null);
  process.env.RAFFLE_EXPRESS_ENABLED="true";
});
test("worker não entrega lembrete pago, vencido ou em análise e a consulta não divulga dados",()=>{
  const order={id:id(),reservation_expires_at:new Date(Date.now()+120000).toISOString(),numbers:[2],code:"RF-X",
    campaign:{title:"Teste"},amount:10,status:"pending"};
  assert.match(notification("reminder",order),/rifas\/pagar#/);
  assert.equal(notification("paid",order),null);
  assert.equal(notification("reminder",order,Date.now()+180000),null);
  for(const status of ["paid","review","expired","cancelled"])
    assert.equal(notification("reminder",{...order,status}),null);
  assert.match(raffleReply("Quais são meus números?"),/minhas-cotas/);
  assert.equal(raffleReply("quais os números do 1227"),null);
  assert.equal(paymentPath(order).split("#")[0],"/rifas/pagar");
});
test("código só sai uma vez por desafio e não aparece no resumo",async()=>{
  let claimed=false;
  const row={id:id(),phone:"+5511999990001"};
  const query={select(){return this;},is(){return this;},gt(){return this;},eq(){return this;},order(){return this;},
    limit(){return {data:[row]};},update(){return this;},maybeSingle(){const data=claimed?null:row;claimed=true;return {data};}};
  const fake={from:()=>query,rpc:()=>({data:[]})};
  const messages=[];
  const tick=()=>processRaffleMessages(fake,async m=>messages.push(m));
  assert.deepEqual(await tick(),{codes:1,sent:0,skipped:0,uncertain:0});
  await tick();
  assert.equal(messages.length,1);
  assert.ok(messages[0].text.includes(challengeCode(row.id,row.phone)));
});

test("banco isolado: checkout, cadastro, permissões, bloqueio, preço, fila e alocação",async()=>{
  const db=new PGlite(),campaign=id(),admin=id(),viewer=id(),buyer=id(),key=id();
  const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
  const reserve=(changes={})=>{
    const args={campaign,key,numbers:[0,1],qty:null,unit:8,total:16,actor:null,selected:null,name:"Teste",
      phones:["+5511999990001","+551199990001"],email:"guest@example.invalid",notify:true,...changes};
    return scalar("select reserve_raffle_express($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",Object.values(args));
  };
  try{
    await loadCommerceDb(db);
    await db.exec("alter table customers alter column id set default gen_random_uuid();alter table raffle_campaigns add column if not exists archived_at timestamptz;create table customer_access_state(customer_id uuid primary key,blocked_at timestamptz);grant all on customers,admin_profiles,customer_access_state,logistics_pending to service_role");
    for(const name of ["0056_raffle_reservation_ten_minutes.sql","0071_raffle_quantity_promotions.sql","20261227194456_raffle_express.sql"])
      await db.exec(await migration(name));
    await db.query("insert into admin_profiles values($1,'owner'),($2,'viewer')",[admin,viewer]);
    await db.query("insert into customers(id,name,email,phone_e164) values($1,'Cliente','buyer@example.invalid','+5511999990002')",[buyer]);
    await db.query(`insert into raffle_campaigns(id,title,description,total_numbers,unit_price,selection_mode,draw_method,draw_rules,
      min_quantity,max_quantity,status,price_tiers,created_by) values($1,'Teste','Uma descrição válida',100,10,'both','external','Regras detalhadas',1,100,'open','[{"min_quantity":2,"unit_price":8}]',$2)`,[campaign,admin]);
    for(const role of ["anon","authenticated"]){
      await db.exec("set role "+role);
      await assert.rejects(reserve(),/permission denied/);
      await assert.rejects(db.query("select consume_raffle_challenge($1,$2)",[id(),"+5511999990001"]),/permission denied/);
      await assert.rejects(db.query("select * from raffle_challenges"),/permission denied/);
      await assert.rejects(db.query("select * from raffle_guest_orders($1,$2,0)",[["+5511999990001"],"guest@example.invalid"]),/permission denied/);
      await assert.rejects(db.query("select * from raffle_dispatch()"),/permission denied/);
      await db.exec("reset role");
    }
    await db.exec("set role service_role");
    await assert.rejects(reserve(),/liberadas/);
    await db.exec("update raffle_settings set purchases_enabled=true");
    await assert.rejects(reserve({actor:viewer}),/negado/);
    await assert.rejects(reserve({selected:buyer}),/negado/);
    await assert.rejects(reserve({total:1}),/Preço/);
    await assert.rejects(reserve({numbers:[0,0]}),/repetidas/);
    assert.equal(await scalar("select count(*)::int from customers where name='Teste'"),0);
    const order=await reserve();
    assert.equal(await reserve(),order);
    assert.equal(await scalar("select count(*)::int from raffle_allocations where order_id=$1",[order]),2);
    assert.equal(await scalar("select email from customers where name='Teste'"),null);
    const stored=await scalar("select customer_id from raffle_orders where id=$1",[order]);
    assert.equal(await scalar("select raffle_identity($1,$2)",[["+5511999990001"],"guest@example.invalid"]),stored);
    await assert.rejects(scalar("select raffle_identity($1,$2)",[["+5511999990001"],"wrong@example.invalid"]),/IDENTITY/);
    const history=()=>scalar("select id from raffle_guest_orders($1,$2,0)",[["+5511999990001"],"guest@example.invalid"]);
    assert.equal(await history(),order);
    await assert.rejects(scalar("select raffle_identity($1,$2)",[["+551199990001","+5511999990001"],"guest@example.invalid"]),/IDENTITY/);
    await assert.rejects(reserve({key:id(),numbers:[3,4]}),/aberta/);
    const assisted={key:id(),actor:admin,selected:buyer,phones:["+5511999990002"],email:"",notify:false};
    await assert.rejects(reserve(assisted),/reservadas/);
    const second=await reserve({...assisted,numbers:null,qty:2});
    assert.equal(await scalar("select customer_id from raffle_orders where id=$1",[second]),buyer);
    assert.equal(await scalar("select actor from raffle_express where order_id=$1",[second]),admin);
    assert.equal(await scalar("select count(*)::int from raffle_origin_stats($1)",[campaign]),2);
    assert.equal(await scalar("select kind from raffle_dispatch()"),"reservation");
    assert.equal(await scalar("select count(*)::int from raffle_dispatch()"),0);
    await db.query("update raffle_orders set status='paid',paid_at=now() where id=$1",[order]);
    assert.equal(await scalar("select kind from raffle_dispatch()"),"paid");
    assert.equal(await scalar("select count(*)::int from raffle_dispatch()"),0);
    await db.query("insert into customer_access_state values($1,now())",[stored]);
    await assert.rejects(reserve({key:id()}),/IDENTITY/);
    await assert.rejects(history(),/IDENTITY/);
  }finally{await db.close();}
});

test("OTP no banco: desafio substituído, número incorreto, corrida, reuso e expiração",async()=>{
  const db=new PGlite();
  try{
    await loadCommerceDb(db);
    await db.exec("alter table customers alter column id set default gen_random_uuid();alter table raffle_campaigns add column if not exists archived_at timestamptz;create table customer_access_state(customer_id uuid primary key,blocked_at timestamptz)");
    for(const name of ["0056_raffle_reservation_ten_minutes.sql","0071_raffle_quantity_promotions.sql","20261227194456_raffle_express.sql"])
      await db.exec(await migration(name));
    await db.exec("set role service_role");
    const phone="+5511999990001", old=id(), current=id();
    const consume=async(challenge,recipient=phone)=>(await db.query("select consume_raffle_challenge($1,$2) as expires",[challenge,recipient])).rows[0].expires;
    await db.query("insert into raffle_challenges(id,phone) values($1,$2)",[old,phone]);
    await db.query("update raffle_challenges set id=$1 where id=$2",[current,old]);
    assert.equal(await consume(old),null);
    assert.equal(await consume(current,"+5511999990002"),null);
    const results=await Promise.all([consume(current),consume(current)]);
    assert.equal(results.filter(Boolean).length,1);
    assert.ok(Number(results.find(Boolean))>Date.now());
    assert.equal(await consume(current),null);
    await db.exec("update raffle_challenges set used_at=null,expires_at=now()-interval '1 second'");
    assert.equal(await consume(current),null);
  }finally{await db.close();}
});
