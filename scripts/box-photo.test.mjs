import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import {
  boxPhotoFileError,
  boxPhotoStoragePath,
  boxPhotoVisibleToCustomer,
} from "../src/lib/box-photo.ts";

const read = (file) => readFile(new URL(file, import.meta.url), "utf8");

// Foto da caixa (SAC, 28/12/2026): equipe fotografa na separação, foto
// acompanha a etiqueta, cliente só vê após frete emitido e período da
// caixa encerrado. Bucket privado, sem dado pessoal no caminho.
test("Foto da caixa: visibilidade, arquivo e caminho sem dado pessoal", () => {
  const today = "2026-12-29";
  assert.equal(boxPhotoVisibleToCustomer({ status: "released", batch_date: "2026-12-29" }, today), true);
  assert.equal(boxPhotoVisibleToCustomer({ status: "posted", batch_date: "2026-12-22" }, today), true);
  assert.equal(boxPhotoVisibleToCustomer({ status: "delivered", batch_date: "2026-12-22" }, today), true);
  // Etiqueta emitida antes, período da caixa ainda aberto: não mostra.
  assert.equal(boxPhotoVisibleToCustomer({ status: "released", batch_date: "2027-01-05" }, today), false);
  // Sem frete emitido ou cancelado: não mostra.
  assert.equal(boxPhotoVisibleToCustomer({ status: "pending", batch_date: "2026-12-29" }, today), false);
  assert.equal(boxPhotoVisibleToCustomer({ status: "cancelled", batch_date: "2026-12-29" }, today), false);

  assert.equal(boxPhotoFileError({ type: "image/jpeg", size: 1024 }), null);
  assert.match(boxPhotoFileError({ type: "application/pdf", size: 1024 }), /JPG/);
  assert.match(boxPhotoFileError({ type: "image/jpeg", size: 0 }), /vazia/);
  assert.match(boxPhotoFileError({ type: "image/jpeg", size: 7 * 1024 * 1024 }), /6 MB/);

  const path = boxPhotoStoragePath("cliente-uuid", "2026-12-29", "foto-uuid", "image/png");
  assert.equal(path, "cliente-uuid/2026-12-29/foto-uuid.png");
});

test("Foto da caixa: migration vincula, desvincula no cancelamento e revincula", async () => {
  const db = new PGlite();
  const scalar = async (sql, args = []) =>
    Object.values((await db.query(sql, args)).rows[0])[0];
  const customer = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema if not exists storage;
      create table storage.buckets (
        id text primary key, name text, public boolean,
        file_size_limit bigint, allowed_mime_types text[]);
      create table public.customers (id uuid primary key);
      create table public.admin_profiles (id uuid primary key);
      create table public.shipments (
        id uuid primary key default gen_random_uuid(),
        customer_id uuid, batch_date date, status text);
      insert into public.customers values ('${customer}');
    `);
    await db.exec(await read("../supabase/migrations/20261228210000_foto_caixa_envio.sql"));

    // Bucket privado com limite e tipos de imagem.
    assert.equal(await scalar("select public from storage.buckets where id='shipment-box-photos'"), false);

    await db.query(
      `insert into public.shipment_box_photos
         (customer_id, shipping_date, storage_path, content_type, size_bytes)
       values ($1, '2026-12-29', 'c/2026-12-29/f.jpg', 'image/jpeg', 1024)`,
      [customer],
    );

    // Etiqueta emitida da mesma caixa vincula a foto sozinha.
    const first = await scalar(
      `insert into public.shipments (customer_id, batch_date, status)
       values ($1, '2026-12-29', 'released') returning id`,
      [customer],
    );
    assert.equal(await scalar("select shipment_id from public.shipment_box_photos"), first);

    // Cancelou: foto volta para a caixa, pronta para reemissão.
    await db.query("update public.shipments set status='cancelled' where id=$1", [first]);
    assert.equal(await scalar("select shipment_id from public.shipment_box_photos"), null);

    // Reemitiu: revincula na etiqueta nova, histórico preservado.
    const second = await scalar(
      `insert into public.shipments (customer_id, batch_date, status)
       values ($1, '2026-12-29', 'released') returning id`,
      [customer],
    );
    assert.equal(await scalar("select shipment_id from public.shipment_box_photos"), second);

    // Uma foto geral por caixa: segunda foto da mesma data é recusada
    // no banco; substituir é upsert na mesma linha (ação do servidor).
    await assert.rejects(db.query(
      `insert into public.shipment_box_photos
         (customer_id, shipping_date, storage_path, content_type, size_bytes)
       values ($1, '2026-12-29', 'c/2026-12-29/outra.jpg', 'image/jpeg', 1024)`,
      [customer],
    ));
    await db.query(
      `insert into public.shipment_box_photos
         (customer_id, shipping_date, storage_path, content_type, size_bytes)
       values ($1, '2026-12-29', 'c/2026-12-29/refeita.jpg', 'image/jpeg', 2048)
       on conflict (customer_id, shipping_date)
       do update set storage_path = excluded.storage_path`,
      [customer],
    );
    assert.equal(
      await scalar("select count(*)::int from public.shipment_box_photos where shipping_date='2026-12-29'"),
      1,
    );
    assert.equal(
      await scalar("select storage_path from public.shipment_box_photos where shipping_date='2026-12-29'"),
      "c/2026-12-29/refeita.jpg",
    );

    // Etiqueta de outra data não rouba a foto.
    await db.query(
      `insert into public.shipment_box_photos
         (customer_id, shipping_date, storage_path, content_type, size_bytes)
       values ($1, '2027-01-05', 'c/2027-01-05/f.jpg', 'image/jpeg', 1024)`,
      [customer],
    );
    await db.query(
      `insert into public.shipments (customer_id, batch_date, status)
       values ($1, '2026-12-29', 'posted')`,
      [customer],
    );
    assert.equal(
      await scalar("select shipment_id from public.shipment_box_photos where shipping_date='2027-01-05'"),
      null,
    );
  } finally {
    await db.close();
  }
});
