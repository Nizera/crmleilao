import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import * as zod from 'zod';
const compile = path => ts.transpileModule(fs.readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
function module(path, require = () => ({})) {const exports={};vm.runInNewContext(compile(path),{exports,require,Date,AbortSignal});return exports;}
const collections = module('src/lib/envelope-collections.ts');

test('ADM abre, vê nova e repetida, entra no álbum local e abre em lote',async()=>{
 const saved=new Map(),slots=[];
 let cursor=0;
 const jsx={jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})};
 const react={useEffect(){},useMemo:f=>f(),useRef:()=>({current:null}),useSyncExternalStore:(_,read)=>read(),
   useState(start){const i=cursor++;if(!(i in slots))slots[i]=typeof start==='function'?start():start;return [slots[i],v=>{slots[i]=v}]}};
 const demo=module('src/lib/envelope-demo.ts');
 const modules={'react':react,'react/jsx-runtime':jsx,zod,'@/lib/envelope-demo':{...demo,drawEnvelopeReward:()=>({player:'Lionel Messi',rarity:'Prata'})},
   '@/lib/envelope-album':module('src/lib/envelope-album.ts'),'@/lib/envelope-collections':collections,
   '@/lib/envelope-simulation-seed':module('src/lib/envelope-simulation-seed.ts'),'./envelope-stack':{EnvelopeStack:'stack'},
   './envelope-albums':{EnvelopeAlbums:'albums'},'@/components/concepts/envelope-studio':{EnvelopeStudio:'studio'}};
 const exports={};
 vm.runInNewContext(compile('src/components/client/envelope-collection.tsx'),{exports,require:n=>modules[n]??{},window:{dispatchEvent(){}},Event,
   localStorage:{getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v)}});
 function render(type){
   cursor=0;
   function find(node){
     if(Array.isArray(node))return node.map(find).find(Boolean);
     if(node?.props)return node.type===type?node.props:find(node.props.children);
   }
   return find(exports.ClientEnvelopeCollection({customerId:'admin',administrativeSimulation:true}));
 }
 const stack=render('stack');
 stack.single(stack.items[0].id);
 render('studio').onReveal();
 assert.equal(render('studio').reward.discovery,'new');
 render('studio').onOpenNext();
 render('studio').onReveal();
 assert.equal(render('studio').reward.discovery,'duplicate');
 render('studio').onExit();
 const remaining=render('stack');
 const rewards=await remaining.batch(remaining.items.slice(0,2).map(i=>i.id));
 assert.ok(rewards.every(r=>r.discovery==='duplicate'));
 remaining.onViewAlbum('lendas');
 const albums=render('albums');
 assert.ok(albums.simulation);
 assert.equal(albums.albums[albums.initial].owned,1);
 assert.equal(albums.albums[albums.initial].extras,3);
 assert.deepEqual([...saved.keys()],['ocdl:envelope-admin-simulation:100:v1:admin']);
});

test('a vitrine da simulação inclui Natal a R$25 junto aos três pacotes antigos',()=>{
 const demo=module('src/lib/envelope-demo.ts');
 const jsx={jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props}),Fragment:'fragment'};
 const react={useEffect:()=>{},useState:value=>[typeof value==='function'?value():value,()=>{}],useMemo:fn=>fn(),useRef:()=>({current:null}),useSyncExternalStore:()=> '[]'};
 const component=module('src/components/client/envelope-collection.tsx',name=>name==='react'?react:name==='react/jsx-runtime'?jsx:name==='zod'?zod:name==='@/lib/envelope-demo'?demo:name==='@/lib/envelope-collections'?collections:{});
 const tree=component.ClientEnvelopeCollection({customerId:'preview-only'});const labels=[];
 function walk(node){if(Array.isArray(node))return node.forEach(walk);if(!node?.props)return;if(node.type==='button'&&node.props['aria-label']?.startsWith('Ver pacotinho'))labels.push(node.props['aria-label']);walk(node.props.children)}walk(tree);
 assert.equal(labels.length,4);assert.ok(!labels.some(label=>label.includes('Ano Novo')));assert.ok(labels.includes('Ver pacotinho Natal das Legends, R$ 25,00'));assert.ok(labels.some(label=>label.startsWith('Ver pacotinho Lendas,')));
});

test('o verso acompanha a edição e não aceita URLs externas do snapshot',()=>{
 assert.equal(collections.envelopeCardBack('natal'),'/envelopes/card-back-natal-v1.webp');
 for(const id of ['lendas','estrelas','desafiante',null])assert.equal(collections.envelopeCardBack(id),'/envelopes/card-back-v1.webp');
 assert.equal(collections.envelopeCardBack('lendas',{card_back_image:'https://example.com/untrusted.png'}),'/envelopes/card-back-v1.webp');
 assert.equal(collections.envelopeCardBack('old',{card_back_image:'/envelopes/card-back-natal-v1.webp'}),'/envelopes/card-back-natal-v1.webp');
 assert.equal(collections.envelopeCollectionOf({order:null}),null);
 assert.equal(collections.envelopeCollectionOf({order:{catalog_id:'natal'}}),'natal');
});

test('filtrar e paginar busca toda a coleção do dono, excluindo brindes e sorteios',async()=>{
 const rows=Array.from({length:65},(_,i)=>({id:String(i),customer_id:i===64?'other':'owner',order_id:i===63?null:'order-'+i,opened_at:i===62?null:'now',player:'Messi',rarity:'Prata',order:i===63?null:{customer_id:'owner',status:'paid',kind:'pack',paid_at:'now',amount_cents:100,refunded_cents:0,grant_logistics_id:null,admin_grant_batch:null,catalog_id:i%2?'natal':'lendas'}}));
 rows.push({...rows[0],id:'gift',order:{...rows[0].order,admin_grant_batch:'x'}},{...rows[0],id:'zero',order:{...rows[0].order,amount_cents:0}});
 assert.equal(collections.isPurchasedPack(rows[0]),true);
 for(const row of [rows[63],...rows.slice(65)])assert.equal(collections.isPurchasedPack(row),false);
 const calls=[];
 const db={rpc:async(name,args)=>{assert.equal(name,'envelope_catalog_customer_access');assert.equal(args.p_customer,'owner');assert.equal(args.p_catalog,'natal');return {data:true,error:null}},from(){let fields='',filters=[],start=0,end=23;const q={
  select(f){fields=f;return q},gt(k,v){filters.push(['gt:'+k,v]);return q},eq(k,v){filters.push([k,v]);return q},not(k,op,v){filters.push(['not:'+k,v]);return q},is(k,v){filters.push([k,v]);return q},order(){return q},or(term){calls.push(term);return q},range(a,b){start=a;end=b;return q},
  then(resolve){assert.ok(fields.includes('envelope_orders!inner('));let result=rows.filter(r=>filters.every(([k,v])=>{
    const val=k.replace(/^(not|gt):/,'').split('.').reduce((o,p)=>o?.[p],r);
    return k.startsWith('not:')?val!==v:k.startsWith('gt:')?val>v:val===v;
  }));return Promise.resolve({data:result.slice(start,end+1),count:result.length,error:null}).then(resolve)}
 };return q;}};
 const server=module('src/lib/envelopes-server.ts',name=>name==='@/lib/envelope-collections'?collections:name==='@/lib/supabase/admin'?{createAdminClient:()=>db}:name==='@/lib/envelope-access-server'?{canUseEnvelopeSimulation:async()=>true}:{});
 const first=await server.loadEnvelopeCollectionPage('owner',0,'','natal');
 const second=await server.loadEnvelopeCollectionPage('owner',24,'','natal');
 assert.equal(first.total,31);assert.equal(first.items.length,24);assert.equal(second.items.length,7);
 assert.ok([...first.items,...second.items].every(r=>r.customer_id==='owner'&&r.order.catalog_id==='natal'));
 assert.equal(new Set([...first.items,...second.items].map(r=>r.id)).size,31);
 await assert.rejects(()=>server.loadEnvelopeCollectionPage('owner',0,'','live'),/Coleção inválida/);
 const all=await server.loadEnvelopeCollectionPage('owner',0);assert.equal(all.total,62);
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
