import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const code=ts.transpileModule(readFileSync("src/lib/raffle-report.ts","utf8"),{
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}
}).outputText;
const {filterReport,groupReport,stageOf}=await import("data:text/javascript;base64,"+Buffer.from(code).toString("base64"));
const all={from:"",to:"",customer:"",campaign:"",kind:"",status:"",q:""};
const row={id:"a",customer:"1",name:"José",campaign:"fr",title:"França",prize:"Brasão",code:"PEN-1",quotas:["000"],date:"2026-12-22",kind:"main",status:"unmoved",quantity:1};

test("Filtro por envio, campanha, destinatário, prêmio e cota zero",()=>{
  const list=[row,{...row,date:"2026-12-23"},{...row,customer:"2"},{...row,campaign:"br"},{...row,status:"boxed"}];
  for(const q of ["0","000","brasao","JOSE","franca","PEN-1"]){
    assert.deepEqual(filterReport(list,{...all,from:row.date,to:row.date,customer:"1",campaign:"fr",status:"unmoved",kind:"main",q}),[row]);
  }
  assert.equal(filterReport(list,{...all,status:"moved"}).length,1);
  assert.equal(stageOf(null,null),"unmoved");
  assert.equal(stageOf("now","id","delivered"),"delivered");
  assert.equal(stageOf("now","id","cancelled"),"boxed");
});
test("Todos os registros, nomes iguais separados por ID e soma só dos pagamentos",()=>{
  const rows=Array.from({length:1551},(_,i)=>({...row,id:String(i),customer:i%2?"1":"2",status:i<2?"paid":"pending",cents:2999}));
  const result=groupReport(filterReport(rows,all));
  assert.equal(result.groups.length,2);
  assert.equal(result.quantity,1551);
  assert.equal(result.paid,5998);
  assert.equal(groupReport([rows[0],rows[2]]).paid,2999);
  assert.equal(groupReport([rows[0],rows[2]]).quantity,2);
});
