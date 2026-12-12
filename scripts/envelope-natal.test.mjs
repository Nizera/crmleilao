import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { PGlite } from '@electric-sql/pglite';

test('Natal custa R$25, mantém catálogos antigos, oferece 20 jogadores e preserva snapshots',async()=>{
 const db=new PGlite();
 try {
  const base=fs.readFileSync('supabase/migrations/20261201170000_envelope_commerce.sql','utf8');
  await db.exec(base.slice(base.indexOf('create table public.envelope_catalog'),base.indexOf('create table public.envelope_orders')));
  const before=(await db.query('select * from envelope_catalog order by id')).rows;
  await db.exec(`create table envelope_orders(snapshot jsonb);insert into envelope_orders values ('{"id":"lendas","chances":[45,35,14,6],"price_cents":5990}');`);
  const release=fs.readFileSync('supabase/releases/envelope_natal_2026.sql','utf8');
  assert.equal((await db.query('select count(*)::int n from envelope_catalog')).rows[0].n,3);
  await db.exec(release);await db.exec(release);
  const natal=(await db.query("select * from envelope_catalog where id='natal'")).rows[0];
  assert.equal(natal.active,false);assert.equal(natal.price_cents,2500);assert.deepEqual(natal.chances,[45,35,15,5]);
  await db.exec(`insert into envelope_orders values ('{"id":"natal","chances":[45,35,15,5],"price_cents":2500}');`);
  const oddsUpdate=fs.readFileSync('supabase/releases/envelope_natal_odds.sql','utf8');
  await db.exec(oddsUpdate);await db.exec(oddsUpdate);
  const updated=(await db.query("select * from envelope_catalog where id='natal'")).rows[0];
  assert.deepEqual(updated.chances,[45,35,15,5]);
  assert.deepEqual({...updated,chances:natal.chances},natal);
  await db.exec("alter table envelope_catalog add column pilot_only boolean not null default false; update envelope_catalog set pilot_only=true where id='natal';");
  const publicRelease=fs.readFileSync('supabase/releases/envelope_natal_public.sql','utf8');
  await db.exec(publicRelease);await db.exec(publicRelease);
  const launched=(await db.query("select * from envelope_catalog where id='natal'")).rows[0];
  assert.equal(launched.pilot_only,false);assert.equal(launched.active,true);assert.equal(launched.price_cents,2500);
  assert.deepEqual(launched.chances,[45,35,15,5]);

  assert.deepEqual((await db.query("select snapshot from envelope_orders where snapshot->>'id'='natal'")).rows[0].snapshot,{id:'natal',chances:[45,35,15,5],price_cents:2500});
  const demoExports={};vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/envelope-demo.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports:demoExports});
  assert.deepEqual(Array.from(demoExports.packs.natal.chances),updated.chances);
  assert.equal(natal.players.length,20);assert.equal(new Set(natal.players).size,20);
  const normalize=name=>name.normalize('NFKD').replace(/[\u0300-\u036f]/g,'');
  const expected=before.flatMap(c=>c.players);assert.deepEqual(new Set(natal.players.map(normalize)),new Set(expected.map(normalize)));
  for(const row of (await db.query("select * from envelope_catalog where id<>'natal' order by id")).rows){delete row.card_back_image;delete row.pilot_only;assert.deepEqual(row,before.find(old=>old.id===row.id));}
  assert.deepEqual((await db.query('select snapshot from envelope_orders')).rows[0].snapshot,{id:'lendas',chances:[45,35,14,6],price_cents:5990});
  const imageExports={};vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/envelope-images.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports:imageExports,process:{env:{NEXT_PUBLIC_SUPABASE_URL:'https://hpfiuyzdyojnqfkdqyql.supabase.co'}}});
  for(const player of natal.players)for(const rarity of ['Lilás','Bronze','Prata','Dourada'])assert.ok(imageExports.envelopeImage(player,rarity),`${player} ${rarity}`);
  assert.ok(fs.existsSync('public'+natal.image));assert.ok(fs.existsSync('public'+natal.card_back_image));
 } finally {await db.close();}
});
