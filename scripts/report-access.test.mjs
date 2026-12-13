import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import vm from "node:vm";

const access = {};
vm.runInNewContext(
  ts.transpileModule(
    await readFile(new URL("../src/lib/report-access.ts", import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS } },
  ).outputText,
  { exports: access },
);

test("funções do relatório: só Hellen e Daniel", () => {
  assert.equal(access.canUseReportFunctions("admin@legends.com"), true);
  assert.equal(access.canUseReportFunctions("daniel.admin@oscarasdaslegends.com.br"), true);
  assert.equal(access.canUseReportFunctions("hellen.admin@oscarasdaslegends.com.br"), true);
  assert.equal(access.canUseReportFunctions(" ADMIN@LEGENDS.COM "), true);
  assert.equal(access.canUseReportFunctions("josafa.admin@oscarasdaslegends.com.br"), false);
  assert.equal(access.canUseReportFunctions("luis.admin@oscarasdaslegends.com.br"), false);
  assert.equal(access.canUseReportFunctions("telma.admin@oscarasdaslegends.com.br"), false);
  assert.equal(access.canUseReportFunctions(null), false);
  assert.equal(access.canUseReportFunctions(undefined), false);
});

test("ações de escrita do relatório exigem a trava; leitura segue livre", async () => {
  const reports = await readFile(new URL("../src/app/actions/reports.ts", import.meta.url), "utf8");
  assert.equal((reports.match(/canUseReportFunctions\(user\.email\)/g) ?? []).length, 4);
  const page = await readFile(new URL("../src/app/(admin)/admin/relatorios/page.tsx", import.meta.url), "utf8");
  assert.match(page, /readOnly=\{!canUseReportFunctions\(user\.email\)\}/);
});

test("estornar movimentação aparece no item logístico movimentado, não só no lote", async () => {
  const view = await readFile(new URL("../src/components/admin/reports/separation-report-view.tsx", import.meta.url), "utf8");
  assert.match(view, /issue\.moved_at && !issue\.dispatched && <Button[^>]*onClick=\{\(\) => unmoveItems\(\[`issue:\$\{issue\.id\}`\]\)\}>Estornar movimentação<\/Button>/);
  assert.match(view, /lot\.movedAt && !lot\.dispatched/);
  assert.match(view, /selectedUnmoveIds/);
});
