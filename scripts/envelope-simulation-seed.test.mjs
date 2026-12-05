import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const exports={};vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/envelope-simulation-seed.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports});
test('administrative simulation starts with 100 unopened packs of each type',()=>{
 const units=exports.envelopeSimulationSeed(100);assert.equal(units.length,300);assert.equal(new Set(units.map(u=>u.id)).size,300);
 for(const pack of ['lendas','estrelas','desafiante'])assert.equal(units.filter(u=>u.pack===pack&&u.openedAt===null).length,100);
 assert.ok(units.every(u=>!('order_id' in u)&&!('logistics_id' in u)&&!('reward' in u)));
});
test('simulation seeds cannot create arbitrary quantities',()=>{
 assert.equal(exports.envelopeSimulationSeed(0).length,0);for(const n of [-1,101,1.5])assert.throws(()=>exports.envelopeSimulationSeed(n));
});
