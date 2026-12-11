import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { performance } from 'node:perf_hooks';
import ts from 'typescript';

function load(file, dependencies = {}, globals = {}, suffix = '') {
  const exports = {};
  const code = ts.transpileModule(readFileSync(file, 'utf8') + suffix, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    exports, require: name => dependencies[name] ?? {},
    console: { error() {}, warn() {} }, AbortSignal, Date, ...globals,
  });
  return exports;
}

test('rate limit só autoriza confirmação booleana explícita; erro ou resposta vazia bloqueia', async () => {
  let response;
  const { allow } = load('src/lib/ratelimit.ts', {
    '@/lib/supabase/admin': { createAdminClient: () => ({ rpc: async () => {
      if (response instanceof Error) throw response;
      return response;
    } }) },
  });
  for (const data of [null, undefined, false, 0, 'true', [], {}]) {
    response = { data, error: null };
    assert.equal(await allow('customer-signin', 'test-customer'), false, `data=${JSON.stringify(data)}`);
  }
  response = { data: true, error: null };
  assert.equal(await allow('customer-signin', 'test-customer'), true);
  response = { data: true, error: { message: 'fixture failure' } };
  assert.equal(await allow('customer-signin', 'test-customer'), false);
  response = new Error('network failure');
  assert.equal(await allow('customer-signin', 'test-customer'), false);
});

test('limite público exige autorização explícita da conta e do IP', async () => {
  const calls=[];let account=true,ip=true;
  const {allowPublic}=load('src/lib/ratelimit.ts',{
    'next/headers':{headers:async()=>new Headers({'x-forwarded-for':'192.0.2.10'})},
    '@/lib/supabase/admin':{createAdminClient:()=>({rpc:async(name,args)=>{
      assert.equal(name,'bump_rate_limit');calls.push(args);
      return {data:args.p_key.startsWith('ip-only|')?ip:account,error:null};
    }})},
  });
  assert.equal(await allowPublic('customer-signin','test-customer'),true);
  assert.deepEqual(Array.from(calls,row=>[row.p_key,row.p_limit,row.p_window_seconds]),[
    ['customer-signin|test-customer|192.0.2.10',5,900],['ip-only|192.0.2.10',30,900],
  ]);
  ip=false;assert.equal(await allowPublic('customer-signin','test-customer'),false);
  calls.length=0;account=null;
  assert.equal(await allowPublic('customer-signin','test-customer'),false);
  assert.equal(calls.length,1);
});

function customerShipments(error) {
  const tree = ts.createSourceFile('dal.ts', readFileSync('src/lib/dal.ts', 'utf8'), ts.ScriptTarget.Latest, true);
  const names = ['isMissingTable', 'listCustomerShipments', 'countCustomerShipments', 'getCustomerNextShipment'];
  const source = tree.statements.filter(node => ts.isVariableStatement(node) &&
    node.declarationList.declarations.some(item => names.includes(item.name.getText(tree))))
    .map(node => node.getText(tree)).join('\n');
  const result = {};
  const queries = [];
  const createClient = async () => ({ from(table) {
    const filters = [];
    queries.push({ table, filters });
    const q = { select: () => q, order: () => q, limit: () => q,
      eq(key, value) { filters.push([key, value]); return q; }, in: () => q,
      maybeSingle: async () => ({ data: null, error }),
      then: resolve => Promise.resolve({ data: [], count: 0, error }).then(resolve) };
    return q;
  } });
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, {
    exports: result, createClient, cache: fn => fn, SHIPMENT_COLUMNS: 'id', attachLots: async rows => rows,
    console: { error() {} },
  });
  return { ...result, queries };
}

test('falha de permissão ou timeout em shipments não aparece como zero envios', async () => {
  for (const error of [
    { code: '42501', message: 'permission denied for table shipments' },
    { code: '57014', message: 'shipments query timeout' },
    { code: '42P01', message: 'relation "shipment_lots" does not exist' },
    { code: '42P01', message: 'relation "shipments_archive" does not exist' },
    { code: 'PGRST205', message: "Could not find the table 'public.shipment_lots' in the schema cache" },
    { code: 'PGRST204', message: "Could not find the 'price' column of 'shipments' in the schema cache" },
    { code: 'PGRST301', message: 'JWT expired while reading shipments' },
  ]) {
    const api = customerShipments(error);
    await assert.rejects(api.listCustomerShipments('customer-a'), /carregar seus envios/);
    await assert.rejects(api.countCustomerShipments('customer-a'), /carregar seus envios/);
    await assert.rejects(api.getCustomerNextShipment('customer-a'), /carregar o próximo envio/);
    assert.ok(api.queries.every(q => q.filters.some(([key, value]) => key === 'customer_id' && value === 'customer-a')));
  }
});

test('módulo shipments realmente ausente mantém fallback compatível', async () => {
  for (const error of [
    { code: '42P01', message: 'relation "public.shipments" does not exist' },
    { code: '42P01', message: 'relation "shipments" does not exist' },
    { code: 'PGRST205', message: "Could not find the table 'public.shipments' in the schema cache" },
  ]) {
    const api = customerShipments(error);
    assert.equal((await api.listCustomerShipments('customer-a')).length, 0);
    assert.equal(await api.countCustomerShipments('customer-a'), 0);
    assert.equal(await api.getCustomerNextShipment('customer-a'), null);
  }
});

test('painel de pacotinhos pagina históricos sem perder pacotes fechados nem misturar clientes', async t => {
  let active=0,maximum=0,failTable=null;
  const requests=[],rpcCalls=[];
  const owner='customer-a',day='2026-12-15';
  const orders=Array.from({length:1003},(_,i)=>({id:`order-${String(i).padStart(5,'0')}`,
    customer_id:owner,admin_grant_batch:null,created_at:'2026-12-01'}));
  orders.push({id:'gift-order',customer_id:owner,admin_grant_batch:'grant'},
    {id:'foreign-order',customer_id:'other',admin_grant_batch:null});
  const unit=(kind,i)=>({id:`${kind}-${String(i).padStart(5,'0')}`,customer_id:owner,
    order_id:orders[i%1003].id,order:{id:orders[i%1003].id,status:'paid'},
    created_at:'2026-12-01',opened_at:kind==='ready'?null:'2026-12-02'});
  const units=[...Array.from({length:1107},(_,i)=>unit('ready',i)),
    ...Array.from({length:57},(_,i)=>unit('collection',i)),
    {...unit('ready',9999),id:'foreign-unit',customer_id:'other'}];
  const tables={envelope_orders:orders,envelope_units:units,
    envelope_settings:[{id:true,enabled:true}],envelope_catalog:[{id:'lendas',active:true}],
    logistics_pending:[day,'2026-12-22'].map(shipping_date=>({id:shipping_date,customer_id:owner,
      shipping_date,source_kind:'envelope',shipment_id:null,cancelled_at:null}))};
  const value=(row,key)=>key.split('.').reduce((result,name)=>result?.[name],row);
  const db={rpc:async(name,args)=>{rpcCalls.push({name,args});return {data:{status:'due',shipping_date:args.p_day},error:null};},from(table){
    let from=0,to=Infinity,limit=Infinity,single=false,head=false;
    const filters=[],predicates=[],sort=[];
    const q={
      select(fields,options){head=Boolean(options?.head);return q;},
      eq(key,expected){filters.push([key,expected]);predicates.push(row=>value(row,key)===expected);return q;},
      is(key,expected){filters.push([key,expected]);predicates.push(row=>(value(row,key)??null)===expected);return q;},
      not(key,operator,expected){assert.equal(operator,'is');predicates.push(row=>(value(row,key)??null)!==expected);return q;},
      order(key,options){sort.push([key,options?.ascending!==false]);return q;},
      limit(n){limit=n;return q;},range(a,b){from=a;to=b;return q;},
      single(){single=true;return q;},
      then(resolve,reject){return (async()=>{
        active++;maximum=Math.max(maximum,active);
        try{
          await new Promise(done=>setTimeout(done,12));
          requests.push({table,filters,from,to,head});
          if(table===failTable)return {data:null,error:{code:'57014',message:'fixture timeout'}};
          const rows=(tables[table]??[]).filter(row=>predicates.every(filter=>filter(row))).sort((a,b)=>{
            for(const [key,ascending] of sort)if(value(a,key)!==value(b,key))return (value(a,key)<value(b,key)?-1:1)*(ascending?1:-1);
            return 0;
          });
          const page=rows.slice(from,Math.min(to+1,from+limit));
          return {data:head?null:single?page[0]??null:page,count:rows.length,error:null};
        }finally{active--;}
      })().then(resolve,reject);},
    };return q;
  }};
  const api=load('src/lib/envelopes-server.ts',{
    '@/lib/supabase/admin':{createAdminClient:()=>db},
    '@/lib/envelope-access-server':{requireEnvelopeAccess:async customerId=>{
      if(customerId!==owner)throw new Error('Pacotinhos indisponíveis para esta conta.');
      return {allowed:true,sales_enabled:true,pilot_only:false};
    }},
    '@/lib/lots':{nextShippingDate:()=>day,shippingDateForReceivedDate:()=>day},
    '@/lib/dates':{spToday:()=> '2026-12-10'},
  });
  const start=performance.now();
  const panel=await api.loadEnvelopePanel(owner);
  t.diagnostic(`fixture 12ms/request: ${(performance.now()-start).toFixed(1)}ms; max concurrent=${maximum}`);
  assert.equal(panel.orders.length,20);assert.equal(panel.ordersTotal,1003);
  assert.equal(panel.collectionTotal,57);assert.equal(panel.units.length,1107+24);
  assert.equal(panel.units.filter(row=>row.opened_at===null).length,1107);
  assert.equal(new Set(panel.units.map(row=>row.id)).size,panel.units.length);
  assert.equal(requests.length,9);assert.equal(maximum,3);
  assert.equal(requests.filter(row=>row.table==='envelope_orders').length,1);
  assert.deepEqual(Array.from(rpcCalls,row=>[row.name,row.args.p_customer,row.args.p_day]),[
    ['envelope_freight_quote',owner,day],['envelope_freight_quote',owner,'2026-12-22'],
  ]);
  const collected=[...panel.units.filter(row=>row.opened_at!==null)];
  for(let offset=24;offset<panel.collectionTotal;offset+=24){
    const page=await api.loadEnvelopeCollectionPage(owner,offset);
    assert.equal(page.total,57);collected.push(...page.items);
  }
  assert.equal(collected.length,57);assert.equal(new Set(collected.map(row=>row.id)).size,57);
  const history=[...panel.orders];
  for(let offset=20;offset<panel.ordersTotal;offset+=20){
    const page=await api.loadEnvelopeOrdersPage(owner,offset);
    assert.equal(page.total,1003);history.push(...page.items);
  }
  assert.equal(history.length,1003);assert.equal(new Set(history.map(row=>row.id)).size,1003);
  assert.ok([...history,...panel.units,...collected].every(row=>row.customer_id===owner));
  assert.ok(requests.filter(row=>['envelope_orders','envelope_units','logistics_pending'].includes(row.table))
    .every(row=>row.filters.some(([key,expected])=>key==='customer_id'&&expected===owner)));
  const before=requests.length;
  await assert.rejects(api.loadEnvelopePanel('denied-customer'),/indisponíveis/);
  assert.equal(requests.length,before);
  failTable='envelope_orders';
  await assert.rejects(api.loadEnvelopePanel(owner),{code:'57014',message:'fixture timeout'});
});
