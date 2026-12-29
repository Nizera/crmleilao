import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import {
  assignBoxPhotosToShipments,
  BOX_PHOTO_MAX_BYTES,
  boxPhotoContentError,
  boxPhotoDatesForCustomer,
  boxPhotoFileError,
  boxPhotoReencodeFallback,
  boxPhotoReencodedFileName,
  boxPhotoStoragePath,
  boxPhotoVisibleToCustomer,
  sniffBoxPhotoImage,
  stripBoxPhotoMetadata,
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
  assert.match(boxPhotoFileError({ type: "image/jpeg", size: 4 * 1024 * 1024 }), /3,5 MB/);
  // Teto alcancavel: abaixo do corte de 4,5 MB da Vercel.
  assert.ok(BOX_PHOTO_MAX_BYTES < 4.5 * 1024 * 1024);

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

// ---------------------------------------------------------------------
// Estresse 28/12/2026: EXIF/GPS, spoofing, dimensoes, vinculo unico,
// um botao por data.
// ---------------------------------------------------------------------

const bytes = (...parts) =>
  Uint8Array.from(parts.flatMap((part) =>
    typeof part === "string" ? [...part].map((c) => c.charCodeAt(0)) : part));
const u16beBytes = (n) => [n >> 8, n & 0xff];
const u32beBytes = (n) => [(n >> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
const u32leBytes = (n) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >> 24) & 0xff];
const contains = (haystack, needle) =>
  Buffer.from(haystack).includes(Buffer.from(needle));

function jpegWithExif(width = 800, height = 600) {
  const app0 = [0xff, 0xe0, ...u16beBytes(16), ...bytes("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const exifPayload = bytes("Exif\0\0GPSLatitude-23.5505 GPSLongitude-46.6333");
  const app1 = [0xff, 0xe1, ...u16beBytes(exifPayload.length + 2), ...exifPayload];
  const sof = [0xff, 0xc0, ...u16beBytes(17), 8, ...u16beBytes(height), ...u16beBytes(width),
    3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  const sos = [0xff, 0xda, ...u16beBytes(12), 3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0,
    0x11, 0x22, 0x33, 0xff, 0xd9];
  return bytes([0xff, 0xd8], app0, app1, sof, sos);
}

function pngChunk(type, data) {
  return [...u32beBytes(data.length), ...bytes(type), ...data, 0, 0, 0, 0];
}
function pngWithText(width = 10, height = 10) {
  return bytes(
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    pngChunk("IHDR", [...u32beBytes(width), ...u32beBytes(height), 8, 2, 0, 0, 0]),
    pngChunk("tEXt", bytes("Comment\0GPS -23.5505,-46.6333")),
    pngChunk("eXIf", bytes("ExifGPS")),
    pngChunk("IDAT", [0x78, 0x9c, 1, 2, 3]),
    pngChunk("IEND", []),
  );
}

function webpWithExif() {
  const vp8xData = [0x0c, 0, 0, 0, 99, 0, 0, 49, 0, 0]; // flags EXIF+XMP, 100x50
  const exifData = bytes("GPS-23.5505");
  const chunk = (type, data) => [
    ...bytes(type), ...u32leBytes(data.length), ...data,
    ...(data.length % 2 ? [0] : []),
  ];
  const body = [...chunk("VP8X", vp8xData), ...chunk("EXIF", exifData)];
  return bytes("RIFF", u32leBytes(body.length + 4), "WEBP", body);
}

test("Foto da caixa: EXIF/GPS removido no servidor (JPEG, PNG, WebP)", () => {
  const jpeg = jpegWithExif();
  assert.deepEqual(sniffBoxPhotoImage(jpeg),
    { mimeType: "image/jpeg", width: 800, height: 600 });
  const cleanJpeg = stripBoxPhotoMetadata(jpeg, "image/jpeg");
  assert.equal(contains(cleanJpeg, "Exif"), false);
  assert.equal(contains(cleanJpeg, "GPS"), false);
  assert.equal(contains(cleanJpeg, "JFIF"), true);
  assert.deepEqual(sniffBoxPhotoImage(cleanJpeg),
    { mimeType: "image/jpeg", width: 800, height: 600 });

  const png = pngWithText();
  const cleanPng = stripBoxPhotoMetadata(png, "image/png");
  assert.equal(contains(cleanPng, "GPS"), false);
  assert.equal(contains(cleanPng, "Exif"), false);
  assert.deepEqual(sniffBoxPhotoImage(cleanPng),
    { mimeType: "image/png", width: 10, height: 10 });

  const webp = webpWithExif();
  assert.deepEqual(sniffBoxPhotoImage(webp),
    { mimeType: "image/webp", width: 100, height: 50 });
  const cleanWebp = stripBoxPhotoMetadata(webp, "image/webp");
  assert.equal(contains(cleanWebp, "GPS"), false);
  assert.equal(cleanWebp[20] & 0x0c, 0); // flags EXIF/XMP limpas no VP8X
  assert.equal(
    cleanWebp[4] | (cleanWebp[5] << 8) | (cleanWebp[6] << 16) | (cleanWebp[7] << 24),
    cleanWebp.length - 8,
  );
  assert.deepEqual(sniffBoxPhotoImage(cleanWebp),
    { mimeType: "image/webp", width: 100, height: 50 });
});

test("Foto da caixa: spoofing, corrompido e dimensao absurda recusados", () => {
  const pdf = bytes("%PDF-1.7 conteudo");
  assert.match(boxPhotoContentError(pdf, "image/jpeg").error, /não é uma foto/);
  const svg = bytes('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  assert.match(boxPhotoContentError(svg, "image/png").error, /não é uma foto/);
  const html = bytes("<html><script>alert(1)</script></html>");
  assert.match(boxPhotoContentError(html, "image/webp").error, /não é uma foto/);
  // Tipo declarado divergente nao recusa: o conteudo farejado manda
  // (caso Safari abaixo). Quem nao e foto continua recusado acima.
  // Corrompido/truncado.
  assert.match(boxPhotoContentError(bytes([0xff, 0xd8, 0xff]), "image/jpeg").error,
    /não é uma foto/);
  assert.match(boxPhotoContentError(new Uint8Array(0), "image/jpeg").error, /não é uma foto/);
  // 100000x100000 nao passa.
  assert.match(boxPhotoContentError(pngWithText(100000, 100000), "image/png").error,
    /dimensões/);
  assert.match(boxPhotoContentError(jpegWithExif(9000, 100), "image/jpeg").error,
    /dimensões/);
  // Valido passa com info.
  const ok = boxPhotoContentError(jpegWithExif(), "image/jpeg");
  assert.equal(ok.error, null);
  assert.equal(ok.info.width, 800);
});

// SAC no iPhone, 29/12/2026: foto HEIC decodificou, mas o Safari nao
// encoda WebP no canvas — toBlob("image/webp") devolve PNG em silencio
// e o cliente rotulava o PNG como image/webp. O servidor farejava PNG,
// via divergencia do declarado e recusava foto legitima. O estresse
// anterior nao pegou porque testava bytes sinteticos no Node, sem
// canvas de navegador (e WebKit de Linux encoda WebP, Safari nao).
test("Foto da caixa: Safari devolve PNG no lugar de WebP (HEIC do iPhone)", () => {
  // Cliente: blob que nao veio WebP cai para JPEG; WebP de verdade fica.
  assert.equal(boxPhotoReencodeFallback("image/png"), "image/jpeg");
  assert.equal(boxPhotoReencodeFallback("image/webp"), null);
  assert.equal(boxPhotoReencodedFileName("image/jpeg"), "foto-caixa.jpg");
  assert.equal(boxPhotoReencodedFileName("image/webp"), "foto-caixa.webp");
  assert.equal(boxPhotoReencodedFileName("image/png"), "foto-caixa.png");

  // Servidor: PNG rotulado webp (cliente antigo em cache) entra pelo
  // conteudo real, com info PNG para strip/caminho/content-type.
  const pngAsWebp = boxPhotoContentError(pngWithText(), "image/webp");
  assert.equal(pngAsWebp.error, null);
  assert.deepEqual(pngAsWebp.info, { mimeType: "image/png", width: 10, height: 10 });
  const clean = stripBoxPhotoMetadata(pngWithText(), pngAsWebp.info.mimeType);
  assert.equal(contains(clean, "GPS"), false);

  // JPEG rotulado webp idem; disfarcado de verdade continua fora.
  const jpegAsWebp = boxPhotoContentError(jpegWithExif(), "image/webp");
  assert.equal(jpegAsWebp.error, null);
  assert.equal(jpegAsWebp.info.mimeType, "image/jpeg");
  assert.match(
    boxPhotoContentError(bytes("%PDF-1.7 conteudo"), "image/webp").error,
    /não é uma foto/,
  );
});

test("Foto da caixa: duas etiquetas mesma data, foto em um card so", () => {
  const first = { id: "s1", batch_date: "2026-12-29", created_at: "2026-12-29T10:00:00Z" };
  const second = { id: "s2", batch_date: "2026-12-29", created_at: "2026-12-29T11:00:00Z" };
  const unlinked = { id: "p1", shipment_id: null, shipping_date: "2026-12-29" };
  // Sem vinculo: so a primeira etiqueta, nunca duplicada.
  let assigned = assignBoxPhotosToShipments([second, first], [unlinked]);
  assert.deepEqual([...assigned.keys()], ["s1"]);
  // Vinculada a segunda: so nela.
  assigned = assignBoxPhotosToShipments([first, second],
    [{ ...unlinked, shipment_id: "s2" }]);
  assert.deepEqual([...assigned.keys()], ["s2"]);
  // Vinculada a etiqueta nao visivel/cancelada: nao vaza para a outra.
  assigned = assignBoxPhotosToShipments([first, second],
    [{ ...unlinked, shipment_id: "cancelada" }]);
  assert.equal(assigned.size, 0);
});

test("Foto da caixa: um botao por data no filtro Todas as datas", () => {
  assert.deepEqual(
    boxPhotoDatesForCustomer(["2027-01-05", "2026-12-29", "2027-01-05", null, undefined]),
    ["2026-12-29", "2027-01-05"],
  );
  assert.deepEqual(boxPhotoDatesForCustomer([]), []);
});

test("Foto da caixa: estresse no banco (vinculo, adiamento, entregue, auditoria)", async () => {
  const db = new PGlite();
  const scalar = async (sql, args = []) =>
    Object.values((await db.query(sql, args)).rows[0])[0];
  const customer = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const actor = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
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
        customer_id uuid, batch_date date, status text,
        created_at timestamptz not null default now());
      create table public.lots (
        id uuid primary key default gen_random_uuid(),
        customer_id uuid, shipping_date date, status text, shipped_at timestamptz);
      create table public.logistics_pending (
        id uuid primary key default gen_random_uuid(),
        customer_id uuid, shipping_date date, cancelled_at timestamptz);
      create table public.store_orders (
        id uuid primary key default gen_random_uuid(),
        customer_id uuid, shipping_date date,
        payment_status text, fulfillment_status text);
      insert into public.customers values ('${customer}');
      insert into public.admin_profiles values ('${actor}');
    `);
    await db.exec(await read("../supabase/migrations/20261228210000_foto_caixa_envio.sql"));
    await db.exec(await read("../supabase/migrations/20261228220000_foto_caixa_estresse.sql"));

    // Bucket com teto alcancavel.
    assert.equal(
      await scalar("select file_size_limit::int from storage.buckets where id='shipment-box-photos'"),
      3670016,
    );

    const photoId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    await db.query(
      `select public.upsert_shipment_box_photo($1,$2,'2026-12-29',null,
         'c/2026-12-29/f1.webp','image/webp',1000,$3)`,
      [photoId, customer, actor],
    );
    // Substituir devolve o caminho anterior e audita.
    const previous = await scalar(
      `select public.upsert_shipment_box_photo($1,$2,'2026-12-29',null,
         'c/2026-12-29/f2.webp','image/webp',900,$3)`,
      ["dddddddd-dddd-4ddd-8ddd-dddddddddddd", customer, actor],
    );
    assert.equal(previous, "c/2026-12-29/f1.webp");
    assert.equal(await scalar("select count(*)::int from public.shipment_box_photo_audit"), 2);

    // Duas etiquetas mesma data: foto fica na PRIMEIRA; segunda nao rouba.
    const first = await scalar(
      `insert into public.shipments (customer_id, batch_date, status, created_at)
       values ($1,'2026-12-29','released','2026-12-29T10:00:00Z') returning id`, [customer]);
    const second = await scalar(
      `insert into public.shipments (customer_id, batch_date, status, created_at)
       values ($1,'2026-12-29','released','2026-12-29T11:00:00Z') returning id`, [customer]);
    assert.equal(await scalar("select shipment_id from public.shipment_box_photos"), first);
    // Cancelar a vinculada revincula na restante.
    await db.query("update public.shipments set status='cancelled' where id=$1", [first]);
    assert.equal(await scalar("select shipment_id from public.shipment_box_photos"), second);
    // Corrigir a data da etiqueta desvincula; voltar revincula.
    await db.query("update public.shipments set batch_date='2027-01-05' where id=$1", [second]);
    assert.equal(await scalar("select shipment_id from public.shipment_box_photos"), null);
    await db.query("update public.shipments set batch_date='2026-12-29' where id=$1", [second]);
    assert.equal(await scalar("select shipment_id from public.shipment_box_photos"), second);

    // Entregue: substituir/remover proibidos (RPC e direto), evidencia fica.
    await db.query("update public.shipments set status='delivered' where id=$1", [second]);
    await assert.rejects(db.query(
      `select public.upsert_shipment_box_photo($1,$2,'2026-12-29',null,
         'c/2026-12-29/f3.webp','image/webp',800,$3)`,
      ["eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", customer, actor]));
    const currentPhoto = await scalar("select id from public.shipment_box_photos");
    await assert.rejects(db.query(
      "select public.delete_shipment_box_photo($1,$2,'2026-12-29',$3)",
      [currentPhoto, customer, actor]));
    await assert.rejects(db.query("delete from public.shipment_box_photos"));
    assert.equal(
      await scalar("select storage_path from public.shipment_box_photos"),
      "c/2026-12-29/f2.webp",
    );

    // Adiamento TOTAL: foto acompanha a caixa para a nova data.
    await db.exec(`
      insert into public.lots (customer_id, shipping_date, status)
      values ('${customer}','2027-01-05','paid'), ('${customer}','2027-01-05','paid');
      insert into public.shipment_box_photos
        (customer_id, shipping_date, storage_path, content_type, size_bytes)
      values ('${customer}','2027-01-05','c/2027-01-05/f.webp','image/webp',1000);
      update public.lots set shipping_date='2027-01-12'
       where customer_id='${customer}' and shipping_date='2027-01-05';
    `);
    assert.equal(
      await scalar("select count(*)::int from public.shipment_box_photos where shipping_date='2027-01-12'"),
      1,
    );
    assert.equal(
      await scalar("select needs_retake from public.shipment_box_photos where shipping_date='2027-01-12'"),
      false,
    );

    // Adiamento PARCIAL: foto fica marcada para refazer na data original.
    await db.exec(`
      insert into public.lots (customer_id, shipping_date, status)
      values ('${customer}','2027-01-19','paid'), ('${customer}','2027-01-19','paid');
      insert into public.shipment_box_photos
        (customer_id, shipping_date, storage_path, content_type, size_bytes)
      values ('${customer}','2027-01-19','c/2027-01-19/f.webp','image/webp',1000);
    `);
    const oneLot = await scalar(
      "select id from public.lots where shipping_date='2027-01-19' limit 1");
    await db.query("update public.lots set shipping_date='2027-01-26' where id=$1", [oneLot]);
    assert.equal(
      await scalar("select needs_retake from public.shipment_box_photos where shipping_date='2027-01-19'"),
      true,
    );
    assert.equal(
      await scalar("select count(*)::int from public.shipment_box_photos where shipping_date='2027-01-26'"),
      0,
    );

    // Orfao registrado para reconciliacao.
    await db.query(
      `insert into public.shipment_box_photo_orphans (storage_path, reason)
       values ('c/orfao.webp','teste')`);
    assert.equal(
      await scalar("select count(*)::int from public.shipment_box_photo_orphans where resolved_at is null"),
      1,
    );
  } finally {
    await db.close();
  }
});
