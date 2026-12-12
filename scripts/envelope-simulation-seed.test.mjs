import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const exports={};vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/envelope-simulation-seed.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports});
test('administrative simulation starts with 100 unopened packs of each type',()=>{
 const units=exports.envelopeSimulationSeed(100);assert.equal(units.length,400);assert.equal(new Set(units.map(u=>u.id)).size,400);
 for(const pack of ['lendas','estrelas','desafiante','natal'])assert.equal(units.filter(u=>u.pack===pack&&u.openedAt===null).length,100);
 assert.ok(units.every(u=>!('order_id' in u)&&!('logistics_id' in u)&&!('reward' in u)));
});

test('existing admin stock receives Natal once without losing opened packs',()=>{
 const previous=exports.envelopeSimulationSeed(100).filter(item=>item.pack!=='natal');
 previous[0]={...previous[0],openedAt:'2026-12-12T10:00:00.000Z',reward:{player:'Lionel Messi',rarity:'Dourada'}};
 const updated=exports.addNatalSimulationSeed(previous);
 assert.equal(previous.length,300);assert.equal(updated.length,400);assert.equal(updated[0],previous[0]);
 assert.equal(updated.filter(item=>item.pack==='natal'&&!item.openedAt).length,100);
 assert.equal(exports.addNatalSimulationSeed(updated),updated);
 updated[300]={...updated[300],openedAt:'2026-12-12T10:01:00.000Z',reward:{player:'Mohamed Salah',rarity:'Prata'}};
 assert.equal(exports.addNatalSimulationSeed(updated),updated);
 assert.equal(updated.filter(item=>item.pack==='natal'&&!item.openedAt).length,99);
 assert.ok(updated.every(item=>!('order_id' in item)&&!('logistics_id' in item)));
});
test('simulation seeds cannot create arbitrary quantities',()=>{
 assert.equal(exports.envelopeSimulationSeed(0).length,0);for(const n of [-1,101,1.5])assert.throws(()=>exports.envelopeSimulationSeed(n));
});
