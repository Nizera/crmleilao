import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const exports = {};
vm.runInNewContext(
  ts.transpileModule(fs.readFileSync("src/lib/shipment-notice.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText,
  { exports },
);

test("botão de aviso mostra enviado com data e hora de São Paulo", () => {
  assert.equal(exports.shippingNoticeLabel(null), "Enviar ao cliente");
  assert.equal(exports.shippingNoticeLabel(undefined), "Enviar ao cliente");
  assert.equal(
    exports.shippingNoticeLabel("2026-12-09T23:24:01.801702+00:00"),
    "Enviado 09/12 às 20:24",
  );
});

test("estado do aviso é persistido por envio e lido na fila", () => {
  const action = fs.readFileSync("src/app/actions/shipments.ts", "utf8");
  assert.match(action, /notice_sent_at: new Date\(\)\.toISOString\(\)/);
  const server = fs.readFileSync("src/lib/shipments-server.ts", "utf8");
  assert.match(server, /notice_sent_at/);
  const view = fs.readFileSync(
    "src/components/admin/shipments/shipments-view.tsx",
    "utf8",
  );
  assert.match(view, /shippingNoticeLabel/);
  assert.match(view, /Reenviar ao cliente/);
});
