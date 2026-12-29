import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

const source = fs.readFileSync(new URL('../src/lib/envelope-demo.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
const { packs, drawEnvelopeReward } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
const rarities = ['Lilás', 'Bronze', 'Prata', 'Dourada'];
for (const [id, pack] of Object.entries(packs)) {
  if (id === 'ano-novo') {
    test('Ano Novo exige reserva individual em vez de sorteio por raridade', () => {
      assert.ok(fs.existsSync('public'+pack.image));
      assert.throws(()=>drawEnvelopeReward(id), /Reserva de teste ausente/);
    });
    continue;
  }
  test(`${id}: all rarity boundaries, players and real images`, () => {
    assert.equal(pack.chances.reduce((a,b) => a+b,0),100);
    assert.ok(fs.existsSync('public'+pack.image));
    let start=0;
    for (const [index, chance] of pack.chances.entries()) {
      for (const point of [start/100, (start+chance-0.000001)/100]) {
        for (let player=0;player<pack.players.length;player++) {
          let turn=0;
          const reward=drawEnvelopeReward(id, () => turn++ === 0 ? point : (player+0.5)/pack.players.length);
          assert.equal(reward.rarity,rarities[index]);
          assert.equal(reward.player,pack.players[player]);
        }
      }
      start+=chance;
    }
  });
  test(`${id}: 100,000 draws match published rarity and equal player probabilities`, () => {
    let seed=327;
    const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
    const counts=Object.fromEntries(rarities.map(r=>[r,0]));
    const players=Object.fromEntries(pack.players.map(p=>[p,0]));
    for(let i=0;i<100000;i++){const r=drawEnvelopeReward(id,random);counts[r.rarity]++;players[r.player]++;}
    rarities.forEach((r,i)=>assert.ok(Math.abs(counts[r]/1000-pack.chances[i])<0.65,`${r}: ${counts[r]/1000}%`));
    for(const count of Object.values(players)) assert.ok(Math.abs(count/100000-1/pack.players.length)<0.0065);
    console.log(id,JSON.stringify(counts));
  });
}

test('all four packs reuse the existing 80 unique store images', async () => {
  const imageSource=fs.readFileSync(new URL('../src/lib/envelope-images.ts',import.meta.url),'utf8');
  const code=ts.transpileModule(imageSource,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText;
  const {envelopeImage}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
  let checked=0;const unique=new Set();
  for(const pack of Object.values(packs))for(const player of pack.players)for(const rarity of rarities){
    const file=envelopeImage(player,rarity);
    assert.ok(file,`${player} ${rarity}`);assert.match(file,/\/storage\/v1\/object\/public\/lot-images\/loyalty-rewards\//);checked++;unique.add(file);
  }
  assert.equal(checked,160);assert.equal(unique.size,80);
});
