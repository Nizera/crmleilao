import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import * as zod from 'zod';
const compile = path => ts.transpileModule(fs.readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
function module(path, require = () => ({})) {const exports={};vm.runInNewContext(compile(path),{exports,require,Date,AbortSignal});return exports;}
const collections = module('src/lib/envelope-collections.ts');

test('a vitrine da simulação inclui Natal a R$25 junto aos três pacotes antigos',()=>{
 const demo=module('src/lib/envelope-demo.ts');
 const jsx={jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props}),Fragment:'fragment'};
 const react={useEffect:()=>{},useState:value=>[typeof value==='function'?value():value,()=>{}],useMemo:fn=>fn(),useRef:()=>({current:null}),useSyncExternalStore:()=> '[]'};
 const component=module('src/components/client/envelope-collection.tsx',name=>name==='react'?react:name==='react/jsx-runtime'?jsx:name==='zod'?zod:name==='@/lib/envelope-demo'?demo:name==='@/lib/envelope-collections'?collections:{});
 const tree=component.ClientEnvelopeCollection({customerId:'preview-only'});const labels=[];
 function walk(node){if(Array.isArray(node))return node.forEach(walk);if(!node?.props)return;if(node.type==='button'&&node.props['aria-label']?.startsWith('Ver pacotinho'))labels.push(node.props['aria-label']);walk(node.props.children)}walk(tree);
 assert.equal(labels.length,4);assert.ok(labels.includes('Ver pacotinho Natal das Legends, R$ 25,00'));assert.ok(labels.some(label=>label.startsWith('Ver pacotinho Lendas,')));
});

test('o verso acompanha a edição e não aceita URLs externas do snapshot',()=>{
 assert.equal(collections.envelopeCardBack('natal'),'/envelopes/card-back-natal-v1.webp');
 for(const id of ['lendas','estrelas','desafiante',null])assert.equal(collections.envelopeCardBack(id),'/envelopes/card-back-v1.webp');
 assert.equal(collections.envelopeCardBack('lendas',{card_back_image:'https://example.com/untrusted.png'}),'/envelopes/card-back-v1.webp');
 assert.equal(collections.envelopeCardBack('old',{card_back_image:'/envelopes/card-back-natal-v1.webp'}),'/envelopes/card-back-natal-v1.webp');
 assert.equal(collections.envelopeCollectionOf({order:null}),'live');
 assert.equal(collections.envelopeCollectionOf({order:{catalog_id:'natal'}}),'natal');
});

test('filtrar e paginar busca toda a coleção do dono, incluindo prêmios sem pedido',async()=>{
 const rows=Array.from({length:65},(_,i)=>({id:String(i),customer_id:i===64?'other':'owner',order_id:i===63?null:'order-'+i,opened_at:i===62?null:'now',player:'Messi',rarity:'Prata',order:i===63?null:{catalog_id:i%2?'natal':'lendas'}}));
 const calls=[];
 const db={rpc:async(name,args)=>{assert.equal(name,'envelope_catalog_customer_access');assert.equal(args.p_customer,'owner');assert.equal(args.p_catalog,'natal');return {data:true,error:null}},from(){let fields='',filters=[],start=0,end=23;const q={
  select(f){fields=f;return q},eq(k,v){filters.push([k,v]);return q},not(k,op,v){filters.push(['not:'+k,v]);return q},is(k,v){filters.push([k,v]);return q},order(){return q},or(term){calls.push(term);return q},range(a,b){start=a;end=b;return q},
  then(resolve){let result=rows.filter(r=>filters.every(([k,v])=>k==='not:opened_at'?r.opened_at!==null:k==='order.catalog_id'?(fields.includes('!inner(')?r.order?.catalog_id===v:true):r[k]===v));return Promise.resolve({data:result.slice(start,end+1),count:result.length,error:null}).then(resolve)}
 };return q;}};
 const server=module('src/lib/envelopes-server.ts',name=>name==='@/lib/envelope-collections'?collections:name==='@/lib/supabase/admin'?{createAdminClient:()=>db}:name==='@/lib/envelope-access-server'?{canUseEnvelopeSimulation:async()=>true}:{});
 const first=await server.loadEnvelopeCollectionPage('owner',0,'','natal');
 const second=await server.loadEnvelopeCollectionPage('owner',24,'','natal');
 assert.equal(first.total,31);assert.equal(first.items.length,24);assert.equal(second.items.length,7);
 assert.ok([...first.items,...second.items].every(r=>r.customer_id==='owner'&&r.order.catalog_id==='natal'));
 assert.equal(new Set([...first.items,...second.items].map(r=>r.id)).size,31);
 const live=await server.loadEnvelopeCollectionPage('owner',0,'','live');assert.equal(live.total,1);assert.equal(live.items[0].order,null);
 const all=await server.loadEnvelopeCollectionPage('owner',0);assert.equal(all.total,63);
 await assert.rejects(()=>server.loadEnvelopeCollectionPage('owner',0,'','natal),customer_id.eq.other'),/Coleção inválida/);
 await server.loadEnvelopeCollectionPage('owner',0,'Messi),customer_id.eq.other','natal');assert.ok(!calls.at(-1).includes(')'));
});

test('virar a carta troca as faces e os rótulos sem chamar servidor ou sortear novamente',()=>{
 let state=false;const jsx={jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props}),Fragment:'fragment'};
 const card=module('src/components/client/envelope-collection-card.tsx',name=>name==='react'?{useState:()=>[state,fn=>{state=fn(state)}]}:name==='react/jsx-runtime'?jsx:name==='@/lib/envelope-collections'?collections:{});
 const nodes=tree=>{const found=[];function walk(n){if(Array.isArray(n))return n.forEach(walk);if(!n?.props)return;found.push(n);walk(n.props.children)}walk(tree);return found};
 const render=()=>nodes(card.EnvelopeCollectionCard({player:'Lionel Messi',rarity:'Prata',catalogId:'natal'}));
 let tree=render();const button=tree.find(n=>n.type==='button');assert.equal(button.props['aria-label'],'Ver verso de Lionel Messi');assert.equal(button.props['aria-pressed'],false);
 button.props.onClick();tree=render();assert.ok(tree.some(n=>n.props.src==='/envelopes/card-back-natal-v1.webp'));assert.ok(tree.some(n=>n.props.alt==='Verso natalino da carta de Lionel Messi'));assert.equal(tree.find(n=>n.type==='button').props['aria-label'],'Ver frente de Lionel Messi');
 tree.find(n=>n.type==='button').props.onClick();assert.equal(state,false);
});
