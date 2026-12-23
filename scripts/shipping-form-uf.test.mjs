import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("UF do cliente usa seletor nativo mobile com estados nomeados", async () => {
  const form = await read("../src/components/client/shipping-form.tsx");
  const customers = await read("../src/lib/customers.ts");

  assert.match(form, /<select[\s\S]*id="address_state"/);
  assert.match(form, /autoComplete="address-level1"/);
  assert.match(form, /className="h-11[^"]*text-base/);
  assert.match(form, /\{state\} — \{name\}/);
  assert.doesNotMatch(form, /SelectTrigger|SelectContent|SelectItem/);
  assert.match(customers, /\["SP", "São Paulo"\]/);
  assert.match(customers, /normalizeBrazilUf/);
  assert.match(customers, /Selecione uma UF válida/);
});

test("CEP completo consulta sem esperar blur e nova consulta corrige UF automática", async () => {
  const form = await read("../src/components/client/shipping-form.tsx");

  assert.match(form, /length === 8[\s\S]*void lookupCep\(formatted\)/);
  assert.match(form, /await lookupCep\(form\.getValues\("address_cep"\)\)/);
  assert.match(form, /manualAddressFields\.has\(name\)/);
  assert.doesNotMatch(form, /dirtyFields\[name\]/);
});
