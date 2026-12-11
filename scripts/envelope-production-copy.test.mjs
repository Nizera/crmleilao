import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import {renderToStaticMarkup} from "react-dom/server";
const exports={};
const code=ts.transpileModule(fs.readFileSync("src/components/concepts/envelope-studio.tsx","utf8"),{
 compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}
}).outputText;
vm.runInNewContext(code,{exports,require(name){
 if(name==="react")return React;
 if(name==="react/jsx-runtime")return jsx;
 if(name==="next/image")return {default:props=>{const imageProps={...props};delete imageProps.unoptimized;delete imageProps.fill;return React.createElement("img",imageProps);}};
 if(name==="next/link")return {default:"a"};
 if(name==="lucide-react")return new Proxy({},{get:()=>()=>null});
 return {useEnvelopeSound:()=>[true,()=>{}],envelopePackImage:x=>x,envelopeRewardImage:()=>"/card.webp"};
}});
for(const batch of [false,true])test(batch?"abertura em lote usa texto de produção":"abertura individual usa texto de produção",()=>{
 const html=renderToStaticMarkup(React.createElement(exports.EnvelopeStudio,{
 embedded:true,packName:"Lendas",packCount:batch?3:1,
 reward:batch?undefined:{player:"Lionel Messi",rarity:"Dourada"},
 onReveal:batch?undefined:()=>{},onBatchOpen:batch?async()=>{}:undefined,onCollection:()=>{}
 }));
 assert.match(html,/SEUS PACOTINHOS/);
 assert.doesNotMatch(html,/demonstração|prévia|EXPERIMENTE|EXEMPLO|ESTÚDIO VISUAL|BIBLIOTECA INICIAL|No produto final/i);
});
