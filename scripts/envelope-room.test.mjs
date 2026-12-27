import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import * as jsx from "react/jsx-runtime";
import {z} from "zod";

function load(path,mocks,globals={}){
  const exports={};
  const code=ts.transpileModule(readFileSync(path,"utf8"),{compilerOptions:{
    module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022
  }}).outputText;
  runInNewContext(code,{exports,require:key=>mocks[key]??{},...globals});
  return exports;
}
for(const reduced of [true,false])test("verso aguarda o toque e a abertura não se repete · movimento "+(reduced?"reduzido":"normal"),async()=>{
  const timings=[];
  let cursor=0,calls=0,finish,reveals=0;
  const slots=[];
  function useRef(value){return slots[cursor++]??={current:value};}
  const react={useRef,useEffect(){},useState(initial){
    const slot=useRef(initial);return [slot.current,value=>{slot.current=value;}];
  }};
  const {EnvelopeStudio}=load("src/components/concepts/envelope-studio.tsx",{
    react,"react/jsx-runtime":jsx,"@/components/client/envelope-sound-preference":{useEnvelopeSound:()=>[false,()=>{}]},
    "@/lib/envelope-reward-image":{envelopeRewardImage:()=>"/card.webp"},"@/lib/envelope-pack-image":{envelopePackImage:x=>x}
  },{window:{matchMedia:()=>({matches:reduced})},setTimeout(fn,delay){timings.push(delay);finish=fn;return 1;},clearTimeout(){}});
  function render(){
    cursor=0;
    const nodes=[];
    function walk(n){
      if(Array.isArray(n))return n.forEach(walk);
      if(!n?.props)return;
      nodes.push(n.props);walk(n.props.children);
    }
    walk(EnvelopeStudio({embedded:true,reward:{player:"Messi",rarity:"Prata"},onExit(){},onCommit:async()=>{
      if(++calls===1)throw new Error("offline");
      return "Prata";
    },onReveal:()=>reveals++}));
    return nodes;
  }
  const button=render().find(p=>p["aria-label"]==="Abrir pacotinho");
  assert.equal(calls,0);
  await Promise.all([button.onClick(),button.onClick()]);
  assert.equal(calls,1);
  assert.ok(render().some(p=>p.role==="alert"));
  await render().find(p=>p["aria-label"]==="Abrir pacotinho").onClick();
  finish();
  assert.equal(reveals,0);
  const turn=render().find(p=>String(p.children?.[0]).trim()==="Revelar figurinha");
  assert.equal(turn,undefined);
  assert.ok(!render().some(p=>p.className==="room-motion"));
  finish();
  assert.equal(calls,2);
  const spinner=render().find(p=>p.className==="envelope-cardSpinner");
  const element={};
  spinner.onAnimationEnd({target:{},currentTarget:element,animationName:"room-turn"});
  assert.equal(reveals,0);
  spinner.onAnimationEnd({target:element,currentTarget:element,animationName:"room-turn"});
  assert.equal(reveals,1);
  finish();
  assert.deepEqual(timings,[3000,1600,4500]);
  assert.equal(reveals,1);
  assert.equal(calls,2);
});

test("extras respeitam o dono, o período, a oferta publicada e a missão configurada",async()=>{
  const unitId="ce042094-f45f-4a9e-a974-19327fae0677";
  const items=[{item:null,token:"friend",listing:"public",title:"Oferta publicada",kind:"Pacotinho"}];
  const panel={day:null,items};
  const tables={
    envelope_units:{logistics_id:"mine",opened_at:"2026-12-10",order:{amount_cents:1000}},
    club_seasons:{id:1,starts_on:"2026-12-01",config:{xp:{discovery:70}}},
    club_tasks:[],logistics_pending:{shipping_date:"2026-12-20"}
  };
  const filters=[];
  const db={from(table){
    const query={data:tables[table],eq(...args){filters.push([table,...args]);return query;}};
    for(const key of ["not","select","lte","gte","maybeSingle"])query[key]=()=>query;
    return query;
  },rpc(name,args){assert.equal(name,"club_trade_panel");assert.equal(args.p_me,"me");return {data:panel};}};
  const {openingExtras}=load("src/app/actions/envelope-extras.ts",{
    zod:{z},"@/lib/club-server":{clubEnabled:true,clubAccount:()=>({db,id:"me"}),clubDate:()=>"2026-12-10"}
  },{process:{env:{SUBSCRIBER_TRADES_RELEASED:"true",CLUB_TRADE_ROUTES:"true"}}});
  const closed=await openingExtras(unitId,true);
  assert.ok(filters.some(([table,key,value])=>table==="envelope_units"&&key==="customer_id"&&value==="me"));
  assert.equal(closed.mission.xp,70);
  assert.equal(closed.trade.item,undefined);
  assert.match(closed.trade.reason,/terça/);
  panel.day="2026-12-20";
  assert.equal((await openingExtras(unitId,true)).trade.item,undefined);
  items.push({item:"mine",listing:null});
  tables.club_tasks.push({mission:"discovery",xp:70});
  const current=await openingExtras(unitId,true);
  assert.equal(current.trade.item,"mine");
  assert.equal(current.trade.friends,1);
  assert.equal(current.trade.suggestion.title,"Oferta publicada");
  assert.equal(current.mission,null);
  assert.equal((await openingExtras(unitId,false)).trade,null);
  tables.envelope_units=null;
  assert.equal(await openingExtras(unitId,true),null);
});
