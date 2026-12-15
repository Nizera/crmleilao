import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
const eligible = "['raffle','envelope','replacement']";
test('cotação, tela e emissão aceitam pacote só de pendências', () => {
  for (const file of ['src/components/admin/shipments/shipment-form-sheet.tsx','src/app/actions/shipments.ts','src/lib/shipments-server.ts'])
    assert.ok(fs.readFileSync(file,'utf8').includes(eligible), file);
});
test('migration aceita reposição junto de prêmio pago', () => {
  const sql = fs.readFileSync('supabase/migrations/20261214213000_pendencia_reposicao_elegivel_envio.sql','utf8');
  assert.ok(sql.includes("l.source_kind not in('raffle','replacement')"));
  assert.ok(sql.includes("o.status is distinct from 'paid'"));
});
