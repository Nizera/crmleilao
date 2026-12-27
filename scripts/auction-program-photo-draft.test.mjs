import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import ts from 'typescript';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
async function loadLib() {
  const source = (await readFile('src/lib/auction-programming.ts', 'utf8'))
    .replace('"zod"', JSON.stringify(pathToFileURL(require.resolve('zod')).href));
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
  return import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
}
const AGENT = 'agent/851a3f0b0683d374dcc2d1624b8e0da5cdbb3b24b63e5255d3e27bf6367c798d/55c30b14f8ae54fa3341bad608d4f2b34e12a64eb168673396724d1b0aa017d4.jpg';
const PRIZM = 'catalogo/prizm/COL20.webp?v=silver20261217';
const GOLD = 'catalogo/gold-crumple/AUT4.webp';
const LEGENDS = 'loyalty-rewards/af628c7d-3a11-53e4-8b14-f1be6ece7e1c/612ab6e0-5cd7-565c-89ab-b514820bb750.webp';

test('foto: todas as origens reais de 27/12 são aceitas; caminho inventado não', async () => {
  const { PROGRAM_IMAGE_PATH_RE, programLotSchema, programValidationMessage } = await loadLib();
  for (const path of [AGENT, PRIZM, GOLD, LEGENDS,
    'programming/916befb2-c0d6-478c-a075-7cb6a9cd3f9d/a6c84097d4fb0c189e100217e7c2f2352e9fbab46d221d5cc6f5d588d92c848b.jpg',
    '3aa75c5b-c05f-41a3-9544-c5e798631501/9968dc90-05d1-4d28-a8d8-f469b9f09220.webp'])
    assert.equal(PROGRAM_IMAGE_PATH_RE.test(path), true, path);
  for (const path of ['../segredo.jpg', '/etc/passwd', 'catalogo/../segredo.jpg', 'catalogo/prizm/../../x.jpg', 'https://evil.example/x.jpg'])
    assert.equal(PROGRAM_IMAGE_PATH_RE.test(path), false, path);
  const lot = { id: '11111111-1111-4111-8111-111111111111', title: 'PRIZM COL20', startCents: 500, incrementCents: 1000, buyNowCents: null, optionCents: [500, 1500] };
  assert.equal(programLotSchema.safeParse({ ...lot, imagePath: PRIZM, imagePaths: [PRIZM] }).success, true);
  // Erro de foto lista TODOS os lotes afetados, não só o primeiro.
  const bad = programLotSchema.safeParse({ ...lot, imagePath: '../x.jpg' });
  assert.equal(bad.success, false);
  assert.match(programValidationMessage([
    { path: ['lots', 11, 'imagePath'], message: 'x' },
    { path: ['lots', 13, 'imagePaths', 0], message: 'x' },
    { path: ['lots', 11, 'imagePaths', 0], message: 'x' },
  ]), /lotes: 12, 14/);
});

test('editar/reordenar/clonar preserva foto (inclusive final_image_path) e lista sem foto', async () => {
  const { programLotInputFromDb, moveProgramLot, cloneProgramLots, lotsMissingPhoto, missingPhotoMessage, canReopenProgramAsDraft } = await loadLib();
  const dbLot = { id: '11111111-1111-4111-8111-111111111111', position: 12, title: '4 PACOTES BUGADOS', description: '',
    image_path: null, image_paths: [], final_image_path: AGENT, display_image_path: AGENT,
    start_cents: 500, increment_cents: 1000, buy_now_cents: null, option_cents: [500, 1500],
    execution_status: 'scheduled', opened_at: null, cutoff: null, closed_at: null, close_reason: null,
    leader_cents: null, crm_lot_id: null, sync_status: 'pending', catalogo_ids: [], updated_at: '' };
  const input = programLotInputFromDb(dbLot);
  assert.deepEqual(input.imagePaths, [AGENT]); assert.equal(input.imagePath, AGENT);
  const other = { ...input, id: '22222222-2222-4222-8222-222222222222', title: 'PRIZM COL20', imagePath: PRIZM, imagePaths: [PRIZM] };
  const moved = moveProgramLot([input, other], 0, 1);
  assert.deepEqual(moved.map(l => [l.title, l.imagePath]), [['PRIZM COL20', PRIZM], ['4 PACOTES BUGADOS', AGENT]]);
  let n = 0;
  const clone = cloneProgramLots(moved, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`);
  assert.deepEqual(clone.map(l => l.imagePaths), [[PRIZM], [AGENT]]);
  assert.deepEqual(clone.map(l => l.engineLotId), ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa-1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa-2']);
  assert.notEqual(clone[0].id, moved[0].id);
  const semFoto = [{ ...input, imagePath: null, imagePaths: [] }, other, { ...input, id: '33333333-3333-4333-8333-333333333333', title: 'KIT FWC', imagePath: null, imagePaths: [] }];
  assert.deepEqual(lotsMissingPhoto(semFoto).map(l => l.position), [1, 3]);
  assert.match(missingPhotoMessage(semFoto), /01 — 4 PACOTES BUGADOS; 03 — KIT FWC/);
  assert.equal(missingPhotoMessage(moved), null);
  assert.equal(canReopenProgramAsDraft({ status: 'cancelled', auction_program_lots: [{ execution_status: 'cancelled', leader_cents: null, crm_lot_id: null, opened_at: null }] }), true);
  assert.equal(canReopenProgramAsDraft({ status: 'review', auction_program_lots: [{ execution_status: 'scheduled', leader_cents: null, crm_lot_id: null, opened_at: null }] }), true);
  assert.equal(canReopenProgramAsDraft({ status: 'cancelled', auction_program_lots: [{ execution_status: 'closed', leader_cents: 1000, crm_lot_id: null, opened_at: 'x' }] }), false);
  assert.equal(canReopenProgramAsDraft({ status: 'running', auction_program_lots: [] }), false);
});

async function freshDb() {
  const db = new PGlite();
  await db.exec(`create role anon;create role authenticated;create role service_role;
   create function is_admin() returns boolean language sql as $$select false$$;
   create table lots(id uuid primary key default gen_random_uuid());
   create table catalogo_figurinhas(id uuid primary key default gen_random_uuid(),ativo boolean not null default true,imagem_url text);`);
  for (const file of [
    'supabase/migrations/20261204210905_auction_programming.sql',
    'supabase/migrations/20261212160000_auction_programming_poll.sql',
    'supabase/migrations/20261212190000_auction_program_pause.sql',
    'supabase/migrations/20261213160000_enquete_aprovacao_crm.sql',
    'supabase/migrations/20261219150000_lote_multiplas_fotos.sql',
  ]) await db.exec(await readFile(file, 'utf8'));
  await db.exec(`alter table public.auction_program_lots add column if not exists catalogo_ids uuid[] not null default '{}';`);
  await db.exec(await readFile('supabase/migrations/20261226220000_variedades_programacao_embalagem.sql', 'utf8'));
  await db.exec(await readFile('supabase/migrations/20261227180000_foto_obrigatoria_rascunho_direto.sql', 'utf8'));
  return db;
}
const head = (group, extra = {}) => ({ title: 'Leilão 27/12', startsAt: '2099-12-27T16:00:00Z', modality: 'poll',
  endsAt: '2099-12-27T19:00:00Z', instance: 'test', groupJid: group, source: 'crm', ...extra });
const lot = (n, title, imagePath, extra = {}) => ({ id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  title, description: '', startCents: 500, incrementCents: 1000, buyNowCents: null,
  optionCents: [500, 1500, 2500], imagePath, imagePaths: imagePath ? [imagePath] : [], catalogoIds: [], ...extra });

test('banco: publica com agent/catalogo/loyalty, cancela e republica o mesmo rascunho direto', async () => {
  const db = await freshDb(); try {
    const pid = '916befb2-c0d6-478c-a075-7cb6a9cd3f9d';
    const save = async (id, rev, header, lots, publish = false) =>
      (await db.query('select save_auction_program($1,$2,$3::jsonb,$4::jsonb,$5,$6) result',
        [id, rev, JSON.stringify(header), JSON.stringify(lots), publish, 'admin'])).rows[0].result;
    await save(pid, 0, head('grupo@g.us'), [lot(1, '4 PACOTES BUGADOS', null), lot(2, 'PRIZM COL20', null), lot(3, 'MESSI BRONZE', null)]);
    await db.query('insert into auction_program_images(path,program_id) values($1,$2)', [AGENT, pid]);
    await db.query(`insert into catalogo_figurinhas(imagem_url) values
      ('https://x.supabase.co/storage/v1/object/public/lot-images/'||$1),
      ('https://x.supabase.co/storage/v1/object/public/lot-images/'||$2)`, [PRIZM, LEGENDS]);
    const lots = [lot(1, '4 PACOTES BUGADOS', AGENT), lot(2, 'PRIZM COL20', PRIZM), lot(3, 'MESSI BRONZE', LEGENDS)];
    const published = await save(pid, 1, head('grupo@g.us'), lots, true);
    assert.equal(published.status, 'pending');
    // Cancela antes da abertura e o agente confirma: volta cancelled.
    await db.query('select cancel_auction_program($1,$2,$3)', [pid, published.revision, 'admin']);
    let row = (await db.query('select status,revision from auction_programs where id=$1', [pid])).rows[0];
    assert.equal(row.status, 'cancelling');
    const cancelCmd = (await db.query("select id from auction_program_commands where program_id=$1 and kind='cancel' and status='pending'", [pid])).rows[0].id;
    await db.query('select ack_auction_program($1,$2)', [cancelCmd, 'worker']);
    row = (await db.query('select status,revision from auction_programs where id=$1', [pid])).rows[0];
    assert.equal(row.status, 'cancelled');
    // Republicação direta no MESMO id, sem clonar e sem re-upload de foto.
    const again = await save(pid, row.revision, head('grupo@g.us', { startsAt: '2099-12-27T17:00:00Z' }), lots, true);
    assert.equal(again.status, 'pending');
    const stored = (await db.query('select position,title,image_path,execution_status from auction_program_lots where program_id=$1 order by position', [pid])).rows;
    assert.deepEqual(stored.map(l => l.image_path), [AGENT, PRIZM, LEGENDS]);
    assert.deepEqual(stored.map(l => l.execution_status), ['scheduled', 'scheduled', 'scheduled']);
    const commands = (await db.query("select kind,status from auction_program_commands where program_id=$1 order by created_at,revision", [pid])).rows;
    assert.deepEqual(commands.filter(c => c.kind === 'publish').map(c => c.status), ['cancelled', 'pending']);
    const manifest = (await db.query("select manifest from auction_program_commands where program_id=$1 and kind='publish' and status='pending'", [pid])).rows[0].manifest;
    assert.deepEqual(manifest.lots.map(l => l.imagePath), [AGENT, PRIZM, LEGENDS]);
  } finally { await db.close(); }
});

test('banco: reordenar/editar não apaga foto, clone vincula sem re-upload, sem foto lista os lotes', async () => {
  const db = await freshDb(); try {
    const pid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const save = async (id, rev, header, lots, publish = false) =>
      (await db.query('select save_auction_program($1,$2,$3::jsonb,$4::jsonb,$5,$6) result',
        [id, rev, JSON.stringify(header), JSON.stringify(lots), publish, 'admin'])).rows[0].result;
    await db.query(`insert into catalogo_figurinhas(imagem_url) values
      ('https://x.supabase.co/storage/v1/object/public/lot-images/'||$1)`, [GOLD]);
    await save(pid, 0, head('a@g.us'), [lot(1, '4 PACOTES BUGADOS', null), lot(2, 'GOLD CRUMPLE AUT4', GOLD)]);
    await db.query('insert into auction_program_images(path,program_id) values($1,$2)', [AGENT, pid]);
    await save(pid, 1, head('a@g.us'), [lot(1, '4 PACOTES BUGADOS', AGENT), lot(2, 'GOLD CRUMPLE AUT4', GOLD)]);
    await db.query('update auction_program_lots set final_image_path=$1 where program_id=$2 and position=1', [LEGENDS, pid]);
    // Reordena e edita mandando o lote 1 SEM foto no payload: a foto salva fica.
    const reordered = [lot(2, 'GOLD CRUMPLE AUT4', GOLD), lot(1, '4 PACOTES BUGADOS (editado)', null)];
    await save(pid, 2, head('a@g.us'), reordered);
    let stored = (await db.query('select position,title,image_path,final_image_path from auction_program_lots where program_id=$1 order by position', [pid])).rows;
    assert.deepEqual(stored.map(l => [l.title, l.image_path]), [['GOLD CRUMPLE AUT4', GOLD], ['4 PACOTES BUGADOS (editado)', AGENT]]);
    assert.equal(stored[1].final_image_path, LEGENDS);
    // Clone: programa novo, lotes novos, MESMAS fotos e engineLotId repetido.
    const cloneId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const cloneLots = [lot(11, 'GOLD CRUMPLE AUT4', GOLD, { engineLotId: `${pid}-1` }),
      lot(12, '4 PACOTES BUGADOS', AGENT, { engineLotId: `${pid}-2` })];
    const cloned = await save(cloneId, 0, head('b@g.us'), cloneLots, true);
    assert.equal(cloned.status, 'pending');
    stored = (await db.query('select image_path,engine_lot_id from auction_program_lots where program_id=$1 order by position', [cloneId])).rows;
    assert.deepEqual(stored.map(l => l.image_path), [GOLD, AGENT]);
    assert.deepEqual(stored.map(l => l.engine_lot_id), [`${cloneId}-1`, `${cloneId}-2`]);
    assert.equal((await db.query('select count(*)::int n from auction_program_images where program_id=$1', [cloneId])).rows[0].n, 2);
    // Publicar sem foto: bloqueia listando os dois lotes, rascunho intacto.
    const draftId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    await save(draftId, 0, head('c@g.us'), [lot(21, '4 PACOTES BUGADOS', null), lot(22, 'KIT FWC', null)]);
    await assert.rejects(save(draftId, 1, head('c@g.us'),
      [lot(21, '4 PACOTES BUGADOS', null), lot(22, 'KIT FWC', GOLD), lot(23, 'SEM FOTO TAMBÉM', null)], true),
      /Foto obrigatória nos lotes: 01 — 4 PACOTES BUGADOS; 03 — SEM FOTO TAMBÉM/);
    assert.equal((await db.query('select status from auction_programs where id=$1', [draftId])).rows[0].status, 'draft');
    // Foto inventada continua recusada, dizendo o lote.
    await assert.rejects(save(draftId, 1, head('c@g.us'),
      [lot(21, '4 PACOTES BUGADOS', 'programming/cccccccc-cccc-4ccc-8ccc-cccccccccccc/inventada.jpg')], false),
      /Foto não vinculada a esta programação \(lote 1\)/);
    // Cancelado que já abriu NÃO reabre.
    await db.query(`update auction_programs set status='cancelled' where id=$1`, [cloneId]);
    await db.query(`update auction_program_lots set execution_status='closed',leader_cents=1000,opened_at=now() where program_id=$1 and position=1`, [cloneId]);
    const rev = (await db.query('select revision from auction_programs where id=$1', [cloneId])).rows[0].revision;
    await assert.rejects(save(cloneId, rev, head('b@g.us'), cloneLots, true), /já foi enviada ao agente/);
  } finally { await db.close(); }
});

test('tela: formulário lista lotes sem foto, bloqueia revisar e avisa republicação direta', async () => {
  const form = await readFile('src/components/admin/auction-program-form.tsx', 'utf8');
  assert.match(form, /programLotInputFromDb/);
  assert.match(form, /missingPhotoMessage\(lots\)/);
  assert.match(form, /publicar este mesmo rascunho direto, sem clonar/);
  const page = await readFile('src/app/(admin)/admin/programacao/[id]/page.tsx', 'utf8');
  assert.match(page, /canReopenProgramAsDraft\(p\)/);
  const server = await readFile('src/lib/auction-programming-server.ts', 'utf8');
  assert.match(server, /missingPhotoMessage\(p\.lots\)/);
  assert.match(server, /onConflict:"path,program_id"/);
});
