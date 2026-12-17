import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const src = readFileSync(new URL("../src/lib/prizm-catalog.ts", import.meta.url), "utf8");
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const mod = await import(`data:text/javascript,${encodeURIComponent(js)}`);
test("catalogo Prizm 980 base + 20 extra sem duplicar", () => {
  assert.equal(mod.PRIZM_CATALOG.length, 1000);
  assert.equal(mod.PRIZM_CATALOG.filter(i => i.tipo === "base").length, 980);
  assert.equal(mod.PRIZM_CATALOG.filter(i => i.tipo === "extra").length, 20);
  assert.equal(new Set(mod.PRIZM_CATALOG.map(i => i.codigo)).size, 1000);
});
test("busca por codigo/nome e paginacao", () => {
  assert.equal(mod.searchPrizm("SCO10", "todas", 1).items[0].nome, "Grant Hanley");
  assert.ok(mod.searchPrizm("messi", "extra", 1).items.some(i => i.codigo === "EXTRA1"));
  const p = mod.searchPrizm("", "base", 2);
  assert.equal(p.total, 980); assert.equal(p.items.length, 40); assert.equal(p.page, 2);
});
test("titulo com nome e ligacao estoque-programacao no codigo", () => {
  const sco = mod.PRIZM_CATALOG.find(i => i.codigo === "SCO10");
  assert.equal(mod.prizmTitle(sco), "PRIZM SCO10 GRANT HANLEY");
  const picker = readFileSync(new URL("../src/components/admin/lot-sticker-picker.tsx", import.meta.url), "utf8");
  assert.match(picker, /searchPrizm/); assert.match(picker, />Prizm</);
  const stock = readFileSync(new URL("../src/components/admin/stock/stock-view.tsx", import.meta.url), "utf8");
  assert.match(stock, /Catálogo Prizm/); assert.match(stock, /programacao\/novo\?catalogo=/);
  const migration = readFileSync(new URL("../supabase/migrations/20261217160000_catalogo_prizm_estoque.sql", import.meta.url), "utf8");
  assert.match(migration, /catalogo_figurinhas/); assert.match(migration, /catalogo_ids/);
});
