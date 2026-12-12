import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as React from 'react';
import * as jsx from 'react/jsx-runtime';
import {renderToStaticMarkup} from 'react-dom/server';
const exports={};let expired=false;
const source=ts.transpileModule(fs.readFileSync('src/components/client/envelope-payment-view.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
vm.runInNewContext(source,{exports,require(name){
 if(name==='react')return React;
 if(name==='react/jsx-runtime')return jsx;
 if(name==='next/image')return {default:props=>{const imageProps={...props};delete imageProps.unoptimized;return React.createElement('img',imageProps);}};
 if(name==='lucide-react')return new Proxy({},{get:()=>()=>null});
 if(name==='./use-payment-expired')return {usePaymentExpired:()=>expired};
 if(name==='@/lib/envelope-pack-image')return {envelopePackImage:image=>image};
 return {envelopeMoney:cents=>`R$ ${(cents/100).toFixed(2)}`,envelopePaymentLabels:{pending:'Aguardando pagamento',expired:'Expirado'}};
}});
const order={status:'pending',kind:'pack',snapshot:{name:'Desafiante',image:'/pack.webp'},quantity:1,amount_cents:3490,code:'PAC-EXAMPLE',qr_code:'pix',qr_code_base64:'qr',expires_at:'2030-01-01T00:00:00Z'};
const render=props=>renderToStaticMarkup(React.createElement(exports.EnvelopePaymentView,{order,checking:false,paused:false,error:'',available:0,verify(){},open(){},continueShopping(){},...props}));
test('pending payment presents QR and automatic verification; resuming displays progress',()=>{
 const waiting=render();assert.match(waiting,/QR Code do Pix/);assert.match(waiting,/Copiar código Pix/);assert.match(waiting,/automaticamente/);assert.doesNotMatch(waiting,/Abrir pacotinho/);
 const checking=render({checking:true});assert.match(checking,/Conferindo seu pagamento/);assert.doesNotMatch(checking,/QR Code do Pix/);assert.match(checking,/disabled=""/);
});
test('approved purchases offer the correct action and never display another QR',()=>{
 for(const available of [1,3]){
  const html=render({order:{...order,status:'paid',quantity:available},available});
  assert.match(html,/Pagamento confirmado!/);assert.match(html,available===1?/>Abrir pacotinho</:/>Abrir pacotinhos</);assert.doesNotMatch(html,/QR Code do Pix|Copiar código Pix/);
 }
 assert.doesNotMatch(render({order:{...order,status:'paid'}}),/>Abrir pacotinho/);
});
test('freight confirmation has no pack opening action and expired QR cannot be copied',()=>{
 const freight=render({order:{...order,status:'paid',kind:'freight'}});assert.match(freight,/frete das suas figurinhas está pago/);assert.doesNotMatch(freight,/Abrir pacotinho|alt="Pacotinho/);
 expired=true;const html=render();assert.doesNotMatch(html,/Copiar código Pix|QR Code do Pix/);assert.match(html,/validade deste Pix terminou/);expired=false;
});
