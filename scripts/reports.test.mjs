import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const customer = id => ({ id, name: 'Cliente teste', phone_e164: '+5511000000000' });
const lot = (id, customerId, status = 'paid') => ({ id, code: id, title: 'Figurinha teste', status, arremate_value: 100, charge_id: null, shipping_date: '2026-11-03', created_at: '2026-10-29T12:00:00Z', customers: customer(customerId), customer_id: customerId, moved_at: null });

function reportLoader({ missing = true, queryError, lots = [], issues = [], freightError = false, freight = [], links = [], releases = [], charges = [], releaseError = false, orders = [], envelopeUnits = [], raffleAwards = [], customers = [] } = {}) {
  const calls = [];
  const db = { from(table) {
    const call = { table, select: '' };
    calls.push(call);
    let rows = [...({ lots, logistics_pending: issues, charges, lot_items: [], shipment_lots: links, external_prize_freight_releases: releases, store_orders:orders, envelope_units:envelopeUnits, raffle_awards:raffleAwards, customers }[table] ?? [])];
    const field = (row, key) => key.split('.').reduce((value, part) => value?.[part], row);
    return {
      select(value) { call.select = value; return this; },
      eq(key, value) { rows = rows.filter(row => field(row,key) === value); return this; },
      neq(key, value) { rows = rows.filter(row => field(row,key) !== value); return this; },
      lte(key, value) { rows = rows.filter(row => field(row,key) <= value); return this; },
      gte(key, value) { rows = rows.filter(row => field(row,key) >= value); return this; },
      lt(key, value) { rows = rows.filter(row => field(row,key) < value); return this; },
      is(key, value) { rows = rows.filter(row => (field(row,key) ?? null) === value); return this; },
      in(key, values) { rows = rows.filter(row => values.includes(field(row,key))); return this; },
      order() { return this; },
      range(from, to) { rows = rows.slice(from,to+1); return this; },
      then(resolve) {
        const error = table === 'logistics_pending' ? queryError ?? (missing ? { code: 'PGRST205' } : null) : table === 'external_prize_freight_releases' && releaseError ? {code:'42501'} : null;
        return Promise.resolve({ data: error ? null : rows, error }).then(resolve);
      },
    };
  }, async rpc(name) {
    return name === 'shipping_freight_states' ? { data: freight, error: freightError ? { message: 'unavailable' } : null } : { data: [], error: null };
  } };
  const exports = {};
  const storeShipping = {};
  vm.runInNewContext(ts.transpileModule(readFileSync('src/lib/store-shipping.ts','utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,
    {exports:storeShipping,require:()=>({})});
  const dependencies = {
    '@/lib/store-shipping': storeShipping,
    '@/lib/dates': {spToday:()=> '2026-11-11',spDayOf:date=>new Date(new Date(date).getTime()-3*3600000).toISOString().slice(0,10)},
    '@/lib/lots':{shippingDateForReceivedDate:day=>{const date=new Date(day+'T00:00:00Z');const delta=((2-date.getUTCDay()+7)%7||7)+(date.getUTCDay()===1?7:0);date.setUTCDate(date.getUTCDate()+delta);return date.toISOString().slice(0,10)}},
    'server-only': {}, '@/lib/notes': { loadNotes: async () => new Map() },
    '@/lib/supabase/admin': { createAdminClient: () => db },
    '@/lib/supabase/server': { createClient: async () => db },
    '@/lib/charges': { isChargeActive: charge => ['pending','in_process'].includes(charge.status) },
  };
  const source = ts.transpileModule(readFileSync('src/lib/reports-server.ts','utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(source, { exports, require: name => { if (!(name in dependencies)) throw new Error(name); return dependencies[name]; } });
  return { load: (day = '2026-11-03') => exports.getSeparationReport(day), calls };
}

test('Migration ausente não derruba relatório vazio e retorna aviso também para impressão', async () => {
  const { load, calls } = reportLoader();
  const report = await load();
  assert.equal(report.customers.length, 0);
  assert.equal(report.warnings.length, 1);
  assert.match(report.warnings[0], /migration 0035/);
  assert.equal(calls.filter(call => call.table === 'logistics_pending').length,1);
});

test('lotes pagos aparecem mesmo com outros pendentes; pendentes ficam fora e cliente recebe aviso', async () => {
  const { load } = reportLoader({ lots: [lot('paid','a'),lot('blocked','b'),lot('unpaid','b','pending_payment')], freight: [{ customer_id: 'a', status: 'paid' },{ customer_id: 'b', status: 'paid' }] });
  const report = await load();
  assert.equal(report.customers.length,2);
  assert.equal(report.customers.find(c=>c.customerId==='a').hasPendingPayment,false);
  const withPending=report.customers.find(c=>c.customerId==='b');
  assert.equal(withPending.hasPendingPayment,true);
  assert.deepEqual(Array.from(withPending.lots,l=>l.id),['blocked']);
  assert.equal(report.totals.excludedCustomers,0);
  assert.equal(report.warnings.length,1);
});

test('Falha de permissão ou frete não é confundida com migration ausente', async () => {
  await assert.rejects(reportLoader({ queryError: { code: '42501' } }).load(), /Não foi possível conferir/);
  await assert.rejects(reportLoader({ lots: [lot('paid','a')], freightError: true }).load(), /pagamentos e fretes/);
});

test('Com migration, reposições e lotes são agrupados no mesmo cliente sem aviso', async () => {
  const issue = { id: 'issue', code: 'PEN-TESTE', title: 'Reposição', quantity: 1, reason: 'Item faltante', shipping_date: '2026-11-03', cancelled_at: null, shipment_id: null, moved_at: null, customers: customer('a') };
  const report = await reportLoader({ missing: false, lots: [lot('paid','a')], issues: [issue], freight: [{ customer_id: 'a', status: 'paid' }] }).load();
  assert.equal(report.warnings.length,0);
  assert.equal(report.customers.length,1);
  assert.equal(report.customers[0].lots.length,1);
  assert.equal(report.customers[0].logisticsPending[0].code,'PEN-TESTE');
});

test('11 lotes do pacote liberado permanecem no relatório apesar de três pendências e frete de envio futuro', async () => {
  const selected=Array.from({length:11},(_,i)=>lot('paid-'+i,'a'));
  const future=Array.from({length:3},(_,i)=>({...lot('future-'+i,'a','pending_payment'),shipping_date:'2026-11-10',charge_id:'future-charge'}));
  const links=selected.map(l=>({lot_id:l.id,shipment:{batch_date:'2026-11-03',status:'released'}}));
  const report=await reportLoader({lots:[...selected,...future],links,
    charges:[{id:'future-charge',customer_id:'a',status:'pending'}],freight:[{customer_id:'a',status:'due'}]}).load();
  assert.equal(report.customers.length,1);
  assert.equal(report.customers[0].lots.length,11);
  assert.equal(report.totals.excludedCustomers,0);
  assert.ok(report.customers[0].lots.every(l=>l.id.startsWith('paid-')));
});

test('envio ainda sem etiqueta considera somente pendências até a data selecionada',async()=>{
  const paid=lot('paid','a');
  const future={...lot('future','a','pending_payment'),shipping_date:'2026-11-10',charge_id:'future-charge'};
  const report=await reportLoader({lots:[paid,future],charges:[{id:'future-charge',customer_id:'a',status:'pending'}],freight:[{customer_id:'a',status:'paid'}]}).load();
  assert.equal(report.customers.length,1);
  assert.equal(report.customers[0].lots[0].id,'paid');
  assert.equal(report.customers[0].hasPendingPayment,false);
});

test('zerados entram automaticamente sem liberação manual; lote com valor mantém bloqueio de frete',async()=>{
  const prize={...lot('prize','a'),arremate_value:0,paid_at:null};
  const ordinary=lot('ordinary','a');
  const noRelease={...lot('no-release','b'),arremate_value:0};
  const wrongCustomer={...lot('wrong-customer','c'),arremate_value:0};
  const report=await reportLoader({lots:[prize,ordinary,noRelease,wrongCustomer],
    releases:[{lot_id:'prize',customer_id:'a'},{lot_id:'ordinary',customer_id:'a'},{lot_id:'wrong-customer',customer_id:'a'}],
    freight:['a','b','c'].map(customer_id=>({customer_id,status:'none'}))}).load();
  assert.equal(report.customers.length,3);
  assert.deepEqual(Array.from(report.customers.flatMap(c=>c.lots.map(l=>l.id))).sort(),['no-release','prize','wrong-customer']);
});

test('liberação de outro pacote ou cancelamento não contorna a conferência dos lotes selecionados',async()=>{
  const selected=['released','posted','delivered','cancelled','other-date','unlinked'].map(id=>lot(id,'a'));
  const links=selected.filter(l=>l.id!=='unlinked').map(l=>({lot_id:l.id,
    shipment:{batch_date:l.id==='other-date'?'2026-11-10':'2026-11-03',status:l.id==='other-date'?'released':l.id}}));
  const report=await reportLoader({lots:selected,links,freight:[{customer_id:'a',status:'due'}]}).load();
  assert.equal(report.customers[0].lots.map(l=>l.id).join(','),'released,posted,delivered');
});

test('lote marcado pago permanece para separacao com cobranca aberta, sinalizando conferencia',async()=>{
  const report=await reportLoader({lots:[{...lot('paid','a'),charge_id:'charge'}],
    charges:[{id:'charge',customer_id:'a',status:'pending'}],freight:[{customer_id:'a',status:'paid'}]}).load();
  assert.equal(report.customers.length,1);
  assert.equal(report.customers[0].hasPendingPayment,true);
  assert.deepEqual(Array.from(report.customers[0].lots,l=>l.id),['paid']);
  assert.equal(report.totals.excludedCustomers,0);
});

test('relatório de zerados não depende mais da consulta de liberações manuais',async()=>{
  const loader=reportLoader({lots:[{...lot('zero','a'),arremate_value:0}],releaseError:true});
  assert.equal((await loader.load()).customers[0].lots[0].id,'zero');
  assert.ok(!loader.calls.some(c=>c.table==='external_prize_freight_releases'));
});


test('todas as datas mantém o mesmo histórico das datas específicas, inclusive itens enviados',async()=>{
 const old={...lot('old','a'),shipping_date:'2026-10-27',moved_at:'2026-10-28T10:00:00Z'};
 const future={...lot('future','a','pending_payment'),shipping_date:'2026-11-17'};
 const issued=lot('issued','b');
 const issue={id:'replacement',shipping_date:'2026-10-20',customers:customer('a'),shipment_id:null,cancelled_at:null};
 const report=await reportLoader({missing:false,lots:[old,future,issued],issues:[issue],
   freight:[{customer_id:'a',status:'paid'},{customer_id:'b',status:'paid'}],
   links:[{lot_id:'issued',shipment:{batch_date:'2026-11-03',status:'posted'}}]}).load('all');
 assert.equal(report.shippingDate,'all');
 assert.equal(report.customers.length,2);
 assert.equal(report.customers[0].lots.length,1);
 assert.equal(report.customers[0].lots[0].id,'old');
 assert.equal(report.customers[0].lots[0].shippingDate,'2026-10-27');
 assert.ok(report.customers[0].lots[0].movedAt);
 assert.equal(report.customers[0].logisticsPending.length,1,'reposição vencida não é duplicada entre datas');
});


test('prêmios e pendências previstos para 10/11 não aparecem nos dias 11, 12 e 13',async()=>{
 const issues=['raffle','replacement'].flatMap(kind=>[
   {id:`${kind}-10`,title:kind,source_kind:kind,shipping_date:'2026-11-10',customers:customer('cleber'),shipment_id:null,cancelled_at:null,moved_at:'2026-11-12T05:00:00Z'},
   {id:`${kind}-17`,title:kind,source_kind:kind,shipping_date:'2026-11-17',customers:customer('cleber'),shipment_id:null,cancelled_at:null,moved_at:null},
 ]);
 const {load}=reportLoader({missing:false,issues});
 for(const day of ['2026-11-11','2026-11-12','2026-11-13']){
   const report=await load(day);assert.equal(report.customers.length,0,day);
 }
 const day10=await load('2026-11-10');assert.equal(day10.customers[0].logisticsPending.length,2);
 assert.ok(day10.customers[0].logisticsPending.every(item=>item.shippingDate==='2026-11-10'));
 const day17=await load('2026-11-17');assert.equal(day17.customers[0].logisticsPending.length,2);
 assert.ok(day17.customers[0].logisticsPending.every(item=>item.shippingDate==='2026-11-17'));
 const all=await load('all');assert.equal(all.customers[0].logisticsPending.length,4,'Todas as datas mantém cada item uma vez');
});

test('etiqueta não faz o mesmo item aparecer novamente em outra data',async()=>{
 const issue={id:'linked',shipping_date:'2026-11-03',customers:customer('cleber'),shipment_id:'s',cancelled_at:null,shipment:{code:'ENV-TESTE',batch_date:'2026-11-10',status:'posted'}};
 const {load}=reportLoader({missing:false,issues:[issue]});
 assert.equal((await load('2026-11-03')).customers[0].logisticsPending[0].shipmentCode,'ENV-TESTE');
 assert.equal((await load('2026-11-10')).customers.length,0);
 assert.equal((await load('2026-11-11')).customers.length,0);
 assert.equal((await load('all')).customers[0].logisticsPending[0].dispatched,true);
});


test('vários clientes e datas: cada ID aparece uma única vez e na respectiva data',async()=>{
 const days=['2026-11-03','2026-11-10','2026-11-17'];
 const lots=[],issues=[];
 for(const customerId of ['cleber','cliente-b','cliente-c'])for(const day of days){
   lots.push({...lot(`${customerId}-${day}`,customerId),shipping_date:day});
   for(const source_kind of ['raffle','replacement'])issues.push({id:`${source_kind}-${customerId}-${day}`,shipping_date:day,source_kind,customers:customer(customerId),cancelled_at:null,shipment_id:null,moved_at:null});
 }
 // Defesa adicional contra repetição nos resultados de joins/leitura.
 lots.push(lots[0]);issues.push(issues[0]);
 const orders=[{id:'store-a',code:'LJ-A',customer_id:'cleber',payment_status:'paid',fulfillment_status:'processing',shipment_id:null,created_at:'2026-11-01T10:00:00Z',boxed_at:null,items:[{name:'Card',quantity:1,delivery_kind:'physical'}]}];
 orders.push(orders[0]);
 const {load}=reportLoader({missing:false,lots,issues,orders,freight:['cleber','cliente-b','cliente-c'].map(customer_id=>({customer_id,status:'paid'}))});
 for(const day of days){
   const report=await load(day);
   assert.equal(report.customers.length,3);
   assert.equal(report.totals.lots,3);
   for(const c of report.customers){
     assert.equal(c.lots.length,1);
     assert.ok(c.lots.every(l=>l.shippingDate===day));
     assert.equal(c.logisticsPending.length,2);
     assert.ok(c.logisticsPending.every(p=>p.shippingDate===day));
   }
 }
 const report=await load('all');
 assert.equal(report.customers.length,3);assert.equal(report.totals.lots,9);
 for(const c of report.customers){
   assert.equal(c.lots.length,3);assert.equal(c.logisticsPending.length,6);
   assert.equal(new Set(c.lots.map(l=>l.id)).size,3);
   assert.equal(new Set(c.logisticsPending.map(p=>p.id)).size,6);
   assert.equal(new Set(c.lots.map(l=>l.shippingDate)).size,3);
 }
 assert.equal(report.customers.find(c=>c.customerId==='cleber').storeOrders.length,1);
 assert.equal(report.customers.find(c=>c.customerId==='cleber').storeOrders[0].shippingDate,'2026-11-03');
 assert.equal((await load('2026-11-12')).customers.length,0);
});


test('Anderson: etiqueta emitida não oculta lote pago não movimentado em 03/11 nem Todas as datas',async()=>{
 const item={...lot('anderson-lot','anderson'),code:'16F9F792',moved_at:null};
 const report=reportLoader({missing:false,lots:[item],freight:[{customer_id:'anderson',status:'paid'}],links:[{lot_id:item.id,shipment:{batch_date:'2026-11-03',status:'released'}}]});
 for(const day of ['2026-11-03','all']){
   const result=await report.load(day);
   assert.equal(result.customers[0].lots[0].code,'16F9F792');
   assert.equal(result.customers[0].lots[0].movedAt,null);
   assert.equal(result.customers[0].lots.length,1);
 }
});

test('Todas as datas mantém histórico de envio sem confundir etiqueta com movimentação',async()=>{
 const issues=['pending','released','posted','delivered'].map(status=>({id:status,shipping_date:'2026-11-03',customers:customer('a'),cancelled_at:null,shipment_id:`s-${status}`,moved_at:null,shipment:{code:`ENV-${status}`,status,batch_date:'2026-11-03'}}));
 const result=await reportLoader({missing:false,issues}).load('all');
 assert.deepEqual(Array.from(result.customers[0].logisticsPending,item=>item.id),['pending','released','posted','delivered']);
 assert.deepEqual(Array.from(result.customers[0].logisticsPending,item=>item.dispatched),[false,false,true,true]);
});


test('data específica e Todas as datas produzem os mesmos conjuntos de movimentação, sem repetir itens enviados',async()=>{
 const helpers={};
 vm.runInNewContext(ts.transpileModule(readFileSync('src/lib/report-movement.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports:helpers});
 const {filterReportMovement}=helpers;
 const rows=[{...lot('new','a'),shipping_date:'2026-11-17'}, {...lot('moved','a'),shipping_date:'2026-11-17',moved_at:'2026-11-16T13:00:00Z'}, {...lot('sent','a','shipped'),shipping_date:'2026-11-17',moved_at:null}, {...lot('old','a'),shipping_date:'2026-11-10',moved_at:'2026-11-15T13:00:00Z'}];
 const issue={id:'prize',source_kind:'raffle',shipping_date:'2026-11-17',moved_at:null,cancelled_at:null,customers:customer('a'),shipment:{status:'posted',batch_date:'2026-11-17',code:'ENV'}};
 const {load}=reportLoader({missing:false,lots:rows,issues:[issue,issue],freight:[{customer_id:'a',status:'paid'}]});
 const day=await load('2026-11-17'),all=await load('all');
 const keys=customers=>Array.from(customers.flatMap(c=>[...c.lots,...c.logisticsPending].map(item=>item.id))).sort();
 for(const mode of ['unmoved','moved','all']){
  assert.deepEqual(keys(filterReportMovement(day.customers,'2026-11-17',mode)),keys(filterReportMovement(all.customers,'2026-11-17',mode)));
 }
 assert.deepEqual(keys(filterReportMovement(day.customers,'2026-11-17','unmoved')),['new']);
 assert.deepEqual(keys(filterReportMovement(day.customers,'2026-11-17','moved')),['moved','prize','sent']);
 assert.equal(all.customers[0].lots.find(l=>l.id==='sent').movedAt,null);
});

test('pedido da loja mantém data estável pelo cadastro e preserva histórico de entrega',async()=>{
 const order={id:'order',code:'LOJA',customer_id:'a',payment_status:'paid',fulfillment_status:'fulfilled',shipment_id:'s',shipment:{batch_date:'2026-11-10',status:'delivered'},created_at:'2026-11-01T10:00:00Z',boxed_at:'2026-11-09T12:00:00Z',items:[{name:'Card',delivery_kind:'physical',quantity:1}]};
 const {load}=reportLoader({missing:false,orders:[order],issues:[{id:'issue',shipping_date:'2026-11-10',customers:customer('a'),cancelled_at:null}],freight:[{customer_id:'a',status:'paid'}]});
 const report=await load('2026-11-10');
 assert.equal(report.customers[0].storeOrders[0].id,'order');
 assert.equal(report.customers[0].storeOrders[0].dispatched,true);
 assert.equal((await load('2026-11-17')).customers.length,0);
});

test('frete devido ainda bloqueia arremate pago, mesmo liberando separacao parcial por pagamento',async()=>{
 const report=await reportLoader({missing:false,lots:[lot('paid','a'),lot('unpaid','a','pending_payment')],freight:[{customer_id:'a',status:'due'}]}).load();
 assert.equal(report.customers.length,0);assert.equal(report.totals.excludedCustomers,1);
});
test('aviso de pagamentos pendentes persiste em Todas as datas e nos filtros de movimentacao',async()=>{
 const rows=[{...lot('old-paid','a'),shipping_date:'2026-10-27',moved_at:'2026-10-28T12:00:00Z'},lot('paid','a'),lot('unpaid','a','pending_payment')];
 const {load}=reportLoader({missing:false,lots:rows,freight:[{customer_id:'a',status:'paid'}]});
 const all=await load('all');assert.equal(all.customers[0].hasPendingPayment,true);
 assert.deepEqual(Array.from(all.customers[0].lots,l=>l.id).sort(),['old-paid','paid']);
 const helpers={};vm.runInNewContext(ts.transpileModule(readFileSync('src/lib/report-movement.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports:helpers});
 const filtered=helpers.filterReportMovement(all.customers,'2026-11-03','unmoved');
 assert.equal(filtered[0].hasPendingPayment,true);assert.deepEqual(Array.from(filtered[0].lots,l=>l.id),['paid']);
});
test('arremate integralmente coberto por voucher continua dependendo do frete',async()=>{
 const item={...lot('voucher','a'),arremate_value:0,voucher_amount:50};
 const blocked=await reportLoader({missing:false,lots:[item],freight:[{customer_id:'a',status:'due'}]}).load();assert.equal(blocked.customers.length,0);
 const ready=await reportLoader({missing:false,lots:[item,lot('pending','a','pending_payment')],freight:[{customer_id:'a',status:'paid'}]}).load();
 assert.equal(ready.customers[0].lots[0].id,'voucher');assert.equal(ready.customers[0].hasPendingPayment,true);
});

test('lote em etiqueta pendente da data aparece com vínculo para adiamento', async () => {
  const links = [{ lot_id: 'linked', shipment: { code: 'E-PEND', batch_date: '2026-11-03', status: 'pending' } }];
  const report = await reportLoader({
    lots: [lot('linked', 'a')], links,
    freight: [{ customer_id: 'a', status: 'due' }],
  }).load();
  assert.equal(report.customers.length, 1);
  assert.equal(report.customers[0].lots[0].shipmentCode, 'E-PEND');
  assert.equal(report.customers[0].lots[0].shipmentStatus, 'pending');
});

test('pedido da loja adiado aparece só na data explícita do próximo envio', async () => {
  const orders = [{ id: 'store-postponed', code: 'LJ-ADIADO', customer_id: 'a', payment_status: 'paid',
    fulfillment_status: 'awaiting', shipment_id: null, shipping_date: '2026-11-10',
    created_at: '2026-11-01T10:00:00Z', boxed_at: null,
    items: [{ name: 'Card', quantity: 1, delivery_kind: 'physical', unit_cash: 10, unit_coins: 0 }] }];
  const loader = reportLoader({ missing: false, orders,
    lots: [{ ...lot('lot-next', 'a'), shipping_date: '2026-11-10' }],
    freight: [{ customer_id: 'a', status: 'paid' }] });
  assert.equal((await loader.load('2026-11-03')).customers.length, 0);
  const next = await loader.load('2026-11-10');
  assert.equal(next.customers.length, 1);
  assert.equal(next.customers[0].storeOrders[0].shippingDate, '2026-11-10');
});

test('relatório exige confirmação antes de movimentar e separa Adiar de Movimentar', () => {
  const source = readFileSync('src/components/admin/reports/separation-report-view.tsx', 'utf8');
  const confirmStart = source.indexOf('const confirmMove = () => {');
  const confirmEnd = source.indexOf('const submitPostpone =', confirmStart);
  assert.ok(confirmStart >= 0 && confirmEnd > confirmStart);
  const confirmMove = source.slice(confirmStart, confirmEnd);
  const outsideConfirmMove = source.slice(0, confirmStart) + source.slice(confirmEnd);

  assert.match(source, /openMoveConfirmation\(\{ ids: selectedMoveIds, clearSelection: true/);
  assert.match(source, /openMoveConfirmation\(\{ ids: \[`issue:\$\{issue\.id\}`\]/);
  assert.match(source, /store: \{\s+orderId: order\.id/);
  assert.match(source, /Confirmar movimentação/);
  assert.match(source, /não altera o envio<\/strong> e não desvincula etiqueta/);
  assert.match(source, /onClick=\{\(\) => setMoveConfirmation\(null\)\}>Voltar<\/Button>/);
  assert.match(source, /onClick=\{confirmMove\}/);
  assert.match(source, /CalendarClock \/> Alterar envio/);
  assert.match(source, /changeDirection === "anticipate"/);
  assert.match(source, /Antecipar para o envio de/);
  assert.match(source, /PackageCheck \/> Movimentar para caixa/);
  assert.match(source, /Os itens ficarão sem movimentação para separação no novo envio/);

  // Abrir o modal ou voltar não pode chamar nenhuma action de movimentação:
  // as chamadas reais ficam somente dentro de confirmMove.
  assert.equal((confirmMove.match(/moveReportItemsToBoxesAction\(/g) ?? []).length, 1);
  assert.equal((confirmMove.match(/handleStoreOrderAction\(/g) ?? []).length, 1);
  assert.doesNotMatch(outsideConfirmMove, /moveReportItemsToBoxesAction\(/);
  assert.doesNotMatch(outsideConfirmMove, /handleStoreOrderAction\(/);
  assert.doesNotMatch(source, /onClick=\{moveSelected\}/);
});

test('Cléber: figurinha sem compra paga fica fora da movimentação sem bloquear elegíveis nem o adiamento', async () => {
  const base = { quantity: 1, reason: 'Teste', shipping_date: '2026-11-03', cancelled_at: null, shipment_id: null, moved_at: null, customers: customer('cleber') };
  const issues = [
    { ...base, id: 'mbappe-lilas', code: 'PEN-11A9B4672B', title: 'Kylian Mbappé · Lilás', source_kind: 'envelope', shipping_declared_value: 59.9 },
    { ...base, id: 'mbappe-prata', code: 'PEN-0FAE79230C', title: 'Kylian Mbappé — Prata', reason: 'Sorteio live', source_kind: 'envelope', shipping_declared_value: 0 },
    { ...base, id: 'cristiano', code: 'PEN-3BB86E2CD4', title: 'Cristiano Ronaldo · Prata', source_kind: 'envelope', shipping_declared_value: 59.9 },
    { ...base, id: 'rifa-sem-pagamento', code: 'PEN-RIFA', title: 'Prêmio sem cota paga', source_kind: 'raffle', shipping_declared_value: 0 },
    { ...base, id: 'reposicao', code: 'PEN-REPOSICAO', title: 'Reposição sem cobrança', source_kind: 'replacement', shipping_declared_value: 0 },
  ];
  const report = await reportLoader({
    missing: false,
    lots: [lot('lote-pago', 'cleber')],
    issues,
    freight: [{ customer_id: 'cleber', status: 'paid' }],
    envelopeUnits: [
      { logistics_id: 'mbappe-lilas', order: { status: 'paid' } },
      { logistics_id: 'cristiano', order: { status: 'paid' } },
    ],
  }).load();
  const byId = new Map(report.customers[0].logisticsPending.map(issue => [issue.id, issue]));
  assert.equal(byId.get('mbappe-lilas').moveBlockedReason, null);
  assert.match(byId.get('mbappe-prata').moveBlockedReason, /compra paga vinculada/);
  assert.equal(byId.get('cristiano').moveBlockedReason, null);
  assert.match(byId.get('rifa-sem-pagamento').moveBlockedReason, /cota paga vinculada/);
  assert.equal(byId.get('reposicao').moveBlockedReason, null);

  const source = readFileSync('src/components/admin/reports/separation-report-view.tsx', 'utf8');
  assert.match(source, /!issue\.moveBlockedReason/);
  assert.match(source, /Não entra na movimentação/);
  assert.match(source, /continua selecionável para Alterar envio/);
  assert.match(source, /selectedBlockedMoveItems\.length.*não serão movimentados/s);
});


test('pedido legado da loja criado na segunda só aparece no envio da semana seguinte', async () => {
  const orders = [{ id: 'store-mon', code: 'LJ-SEG', customer_id: 'a', payment_status: 'paid',
    fulfillment_status: 'awaiting', shipment_id: null, shipping_date: null,
    created_at: '2026-12-07T15:00:00Z', boxed_at: null,
    items: [{ name: 'Card', quantity: 1, delivery_kind: 'physical', unit_cash: 10, unit_coins: 0 }] }];
  const loader = reportLoader({ missing: false, orders, customers: [customer('a')], freight: [{ customer_id: 'a', status: 'paid' }] });
  assert.equal((await loader.load('2026-12-08')).customers.length, 0);
  const next = await loader.load('2026-12-15');
  assert.equal(next.customers[0].storeOrders[0].id, 'store-mon');
  assert.equal(next.customers[0].storeOrders[0].shippingDate, '2026-12-15');
});

test('adiamento tem trava síncrona contra duplo envio e usa snapshot da seleção', () => {
  const source = readFileSync('src/components/admin/reports/separation-report-view.tsx', 'utf8');
  assert.match(source, /postponeConfirming\.current/);
  assert.match(source, /setPostponeIds\(\[\.\.\.selectedPostponableIds\]\)/);
  assert.match(source, /const ids = \[\.\.\.postponeIds\]/);
});
