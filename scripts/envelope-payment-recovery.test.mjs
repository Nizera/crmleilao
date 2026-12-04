import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const source=ts.transpileModule(fs.readFileSync('src/components/client/use-envelope-payment.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const id='11111111-1111-4111-8111-111111111111';
const second='22222222-2222-4222-8222-222222222222';
const order=(status='pending',orderId=id)=>({id:orderId,status,kind:'pack',qr_code:'private-qr',customer_id:'customer-a'});
function harness({saved=null,blocked=false,customer='customer-a'}={}) {
 const slots=[],effects=new Map(),storage=new Map(),timers=new Map();
 const win=new EventTarget(),doc=new EventTarget();doc.visibilityState='visible';
 const calls=[],confirmations=[];let index=0,dirty=false,result,clock=10000,remote=order(),panelOk=true,request=null;
 if(saved)storage.set(`envelope-payment:${customer}`,JSON.stringify(saved));
 const react={
  useState(initial){const i=index++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return [slots[i],value=>{const next=typeof value==='function'?value(slots[i]):value;if(next!==slots[i]){slots[i]=next;dirty=true;}}];},
  useRef(initial){const i=index++;return slots[i]??(slots[i]={current:initial});},
  useEffect(fn,deps){const i=index++;const previous=effects.get(i);if(!deps||!previous||deps.some((value,j)=>value!==previous.deps?.[j]))effects.set(i,{deps,fn,changed:true,cleanup:previous?.cleanup});}
 };
 const actions={getEnvelopePaymentAction:async value=>{calls.push(value);if(request)return request;return {ok:true,data:remote};},getEnvelopePanelAction:async()=>panelOk?{ok:true,data:{units:['ready']}}:{ok:false,error:'offline'}};
 const exports={};
 vm.runInNewContext(source,{exports,require:name=>name==='react'?react:actions,document:doc,window:win,Date:{now:()=>clock},queueMicrotask,
  sessionStorage:{getItem:key=>{if(blocked)throw Error('blocked');return storage.get(key)??null;},setItem:(key,value)=>{if(blocked)throw Error('blocked');storage.set(key,value);},removeItem:key=>storage.delete(key)},
  setInterval:fn=>{const timer=timers.size+1;timers.set(timer,fn);return timer;},clearInterval:timer=>timers.delete(timer)
 });
 function render(){index=0;dirty=false;result=exports.useEnvelopePayment(customer,state=>confirmations.push(state));for(const effect of effects.values())if(effect.changed){effect.changed=false;effect.cleanup?.();effect.cleanup=effect.fn();}}
 async function flush(){for(let i=0;i<12;i++){await Promise.resolve();if(dirty)render();}return result;}
 render();
 return {get current(){return result;},storage,calls,confirmations,flush,doc,
  setRemote(value){remote=value;},setRequest(value){request=value;},setPanelOk(value){panelOk=value;},
  async event(name){clock+=3000;(name==='visibilitychange'?doc:win).dispatchEvent(new Event(name));return flush();},
  async poll(){clock+=5000;for(const fn of timers.values())fn();return flush();},
  dispose(){for(const effect of effects.values())effect.cleanup?.();}
 };
}
test('reload restores the purchase and confirms a payment already approved while at the bank',async()=>{
 const h=harness({saved:{id,dismissed:false}});h.setRemote(order('paid'));await h.flush();
 assert.equal(h.current.payment.status,'paid');assert.equal(h.current.showPayment,true);assert.equal(h.confirmations.length,1);assert.equal(h.calls[0],id);
 assert.deepEqual(JSON.parse(h.storage.get('envelope-payment:customer-a')),{id,dismissed:false});h.dispose();
});
test('returning to the browser checks immediately, coalesces simultaneous events and pauses in background',async()=>{
 const h=harness();h.current.openPayment(order());await h.flush();h.doc.visibilityState='hidden';await h.poll();assert.equal(h.calls.length,0);
 h.setRemote(order('paid'));h.doc.visibilityState='visible';let resolve;h.setRequest(new Promise(r=>resolve=r));
 const focus=h.event('focus');const visibility=h.event('visibilitychange');await Promise.all([focus,visibility]);assert.equal(h.calls.length,1);assert.equal(h.current.checking,true);
 resolve({ok:true,data:order('paid')});await h.flush();assert.equal(h.current.payment.status,'paid');assert.equal(h.confirmations.length,1);h.dispose();
});
test('regular polling preserves the QR screen while checking in the background',async()=>{
 const h=harness();h.current.openPayment(order());await h.flush();let resolve;h.setRequest(new Promise(r=>resolve=r));await h.poll();
 assert.equal(h.current.checking,false);assert.equal(h.current.payment.qr_code,'private-qr');resolve({ok:true,data:order()});await h.flush();h.dispose();
});
test('closing payment retains a recoverable purchase without reopening the dialog on focus',async()=>{
 const h=harness();h.current.openPayment(order());await h.flush();h.current.closePayment();await h.flush();await h.event('focus');
 assert.equal(h.current.showPayment,false);assert.equal(h.current.payment,null);assert.equal(h.current.recoverable,true);
 h.setRemote(order('paid'));h.current.resumePayment();await h.flush();assert.equal(h.current.payment.status,'paid');
 h.current.closePayment();await h.flush();assert.equal(h.storage.size,0);h.dispose();
});
test('network failure retains the purchase and a manual retry recovers inventory',async()=>{
 const h=harness();h.current.openPayment(order());await h.flush();h.setRequest(Promise.resolve({ok:false,error:'sensitive sql error'}));await h.current.checkPayment();await h.flush();
 assert.match(h.current.error,/preservado/);assert.doesNotMatch(h.current.error,/sql/);assert.equal(h.current.recoverable,true);
 h.setRequest(null);h.setRemote(order('paid'));h.setPanelOk(false);await h.current.checkPayment();await h.flush();assert.match(h.current.error,/Pagamento confirmado/);assert.equal(h.confirmations.length,0);
 h.setPanelOk(true);await h.current.checkPayment();await h.flush();assert.equal(h.confirmations.length,1);assert.equal(h.current.error,'');h.dispose();
});
test('storage contains only an identifier and is scoped per customer; blocked storage still permits payment',async()=>{
 const h=harness();h.current.openPayment(order());await h.flush();assert.doesNotMatch([...h.storage.values()].join(''),/private-qr|customer_id/);
 const other=harness({customer:'customer-b'});await other.flush();assert.equal(other.calls.length,0);other.dispose();h.dispose();
 const blocked=harness({blocked:true});blocked.current.openPayment(order());await blocked.flush();blocked.setRemote(order('paid'));await blocked.event('focus');assert.equal(blocked.current.payment.status,'paid');blocked.dispose();
});
test('a delayed response from an earlier purchase cannot replace the current purchase',async()=>{
 const h=harness();h.current.openPayment(order());await h.flush();let resolve;h.setRequest(new Promise(r=>resolve=r));const checking=h.current.checkPayment();await h.flush();
 h.current.openPayment(order('pending',second));await h.flush();resolve({ok:true,data:order('paid')});await checking;await h.flush();
 assert.equal(h.current.payment.id,second);assert.equal(h.current.payment.status,'pending');assert.equal(h.confirmations.length,0);h.dispose();
});
test('automatic polling is bounded and manual verification restarts it',async()=>{
 const h=harness();h.current.openPayment(order());await h.flush();for(let i=0;i<48;i++)await h.poll();assert.equal(h.calls.length,45);assert.equal(h.current.paused,true);
 await h.current.checkPayment();await h.flush();await h.poll();assert.equal(h.calls.length,47);assert.equal(h.current.paused,false);h.dispose();
});
test('closing a payment discards its in-flight inventory response',async()=>{
 const h=harness();h.current.openPayment(order());await h.flush();let resolve;
 h.setRequest(new Promise(r=>resolve=r));const pending=h.current.checkPayment();await h.flush();
 h.current.closePayment();await h.flush();resolve({ok:true,data:order('paid')});await pending;await h.flush();
 assert.equal(h.current.showPayment,false);assert.equal(h.current.payment,null);assert.equal(h.confirmations.length,0);h.dispose();
});
