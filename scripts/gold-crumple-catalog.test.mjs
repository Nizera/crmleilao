import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const transpile = (path) => ts.transpileModule(
  readFileSync(new URL(path, import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
// A lib Gold importa a base Prizm pelo alias @/; no teste, troca pelo data: URL.
const prizmUrl = `data:text/javascript,${encodeURIComponent(transpile("../src/lib/prizm-catalog.ts"))}`;
const goldJs = transpile("../src/lib/gold-crumple-catalog.ts").replaceAll("@/lib/prizm-catalog", prizmUrl);
const mod = await import(`data:text/javascript,${encodeURIComponent(goldJs)}`);
test("catalogo Gold Crumple 980 base sem duplicar, imagem no bucket gold-crumple", () => {
  assert.equal(mod.GOLD_CRUMPLE_CATALOG.length, 980);
  assert.ok(mod.GOLD_CRUMPLE_CATALOG.every(i => i.tipo === "base"));
  assert.equal(new Set(mod.GOLD_CRUMPLE_CATALOG.map(i => i.codigo)).size, 980);
  assert.ok(mod.GOLD_CRUMPLE_CATALOG.every(i =>
    i.imagem.endsWith(`/catalogo/gold-crumple/${i.codigo}.webp`)));
  assert.ok(!mod.GOLD_CRUMPLE_CATALOG.some(i => i.codigo.startsWith("EXTRA")));
});
test("busca por codigo/nome e paginacao", () => {
  assert.equal(mod.searchGoldCrumple("SCO10", 1).items[0].nome, "Grant Hanley");
  assert.ok(mod.searchGoldCrumple("messi", 1).items.some(i => i.codigo === "ARG17"));
  const p = mod.searchGoldCrumple("", 2);
  assert.equal(p.total, 980); assert.equal(p.items.length, 40); assert.equal(p.page, 2);
});
test("titulo GOLD CRUMPLE e ligacoes seletor/estoque/programacao", () => {
  const sco = mod.GOLD_CRUMPLE_CATALOG.find(i => i.codigo === "SCO10");
  assert.equal(mod.goldCrumpleTitle(sco), "GOLD CRUMPLE SCO10 GRANT HANLEY");
  const picker = readFileSync(new URL("../src/components/admin/lot-sticker-picker.tsx", import.meta.url), "utf8");
  assert.match(picker, /searchGoldCrumple/); assert.match(picker, />Gold Crumple</);
  // Extra: sem recorte agressivo, contain por carta e thumbnail contain na proporcao da carta.
  assert.match(picker, /s\.item\.tipo === "extra" \? img : trimmedCard\(img\)/);
  assert.match(picker, /Math\.min\(r\.w \/ cw, r\.h \/ ch\)/);
  assert.match(picker, /aspect-\[300\/419\] w-full rounded object-contain/);
  const stock = readFileSync(new URL("../src/components/admin/stock/stock-view.tsx", import.meta.url), "utf8");
  assert.match(stock, /Catálogo Gold Crumple/);
  assert.match(stock, /programacao\/novo\?catalogo=\$\{row\.codigo\}&formato=\$\{catalogFormato\}/);
  const dal = readFileSync(new URL("../src/lib/dal.ts", import.meta.url), "utf8");
  assert.match(dal, /opts\.formato === "gold_crumple"/);
  const novo = readFileSync(new URL("../src/app/(admin)/admin/programacao/novo/page.tsx", import.meta.url), "utf8");
  assert.match(novo, /GOLD_CRUMPLE_CATALOG/); assert.match(novo, /goldCrumpleTitle/);
  const migration = readFileSync(new URL("../supabase/migrations/20261217190000_catalogo_gold_crumple_estoque.sql", import.meta.url), "utf8");
  assert.equal((migration.match(/\('gold_crumple',/g) ?? []).length, 980);
});
