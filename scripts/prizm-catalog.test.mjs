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
test("Extra: titulo Prizm so nos confirmados e cache-bust so no Extra", () => {
  const confirmados = ["EXTRA1","EXTRA2","EXTRA3","EXTRA4","EXTRA6","EXTRA8","EXTRA9","EXTRA11","EXTRA12","EXTRA13","EXTRA16","EXTRA17","EXTRA18","EXTRA19","EXTRA20"];
  const semPrizm = ["EXTRA5","EXTRA7","EXTRA10","EXTRA14","EXTRA15"];
  for (const codigo of confirmados) {
    const item = mod.PRIZM_CATALOG.find(i => i.codigo === codigo);
    assert.equal(mod.prizmTitle(item), `PRIZM EXTRA ${item.nome.toUpperCase()}`);
  }
  for (const codigo of semPrizm) {
    const item = mod.PRIZM_CATALOG.find(i => i.codigo === codigo);
    assert.equal(mod.prizmTitle(item), `EXTRA STICKER ${item.nome.toUpperCase()}`);
    assert.doesNotMatch(mod.prizmTitle(item), /PRIZM/);
  }
  for (const item of mod.PRIZM_CATALOG.filter(i => i.tipo === "extra"))
    assert.ok(item.imagem.endsWith(`/${item.codigo}.webp?v=extra20261217c`), item.imagem);
  for (const item of mod.PRIZM_CATALOG.filter(i => i.tipo === "base"))
    assert.ok(item.imagem.endsWith(`/${item.codigo}.webp`), item.imagem);
});
test("picker: thumbnail contain sem fundo branco e canvas sem fill branco", () => {
  const picker = readFileSync(new URL("../src/components/admin/lot-sticker-picker.tsx", import.meta.url), "utf8");
  assert.match(picker, /aspect-\[300\/419\] w-full rounded object-contain/);
  assert.match(picker, /grid-cols-3[^"]*sm:grid-cols-5/);
  assert.match(picker, /imageSmoothingQuality = "high"/);
  assert.doesNotMatch(picker, /bg-white|fillStyle = "#fff"|object-cover/);
});
