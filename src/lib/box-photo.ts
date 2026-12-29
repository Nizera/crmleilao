/**
 * Foto da mercadoria da caixa — regras puras (servidor e cliente).
 *
 * A equipe fotografa o conteúdo na separação, por cliente e data de envio.
 * O cliente só vê a foto no painel quando as DUAS condições valem:
 *   1. o frete foi emitido (etiqueta liberada, postada ou entregue);
 *   2. o período da caixa encerrou (a data de envio chegou).
 * Antes disso a foto é só da equipe: item ainda pode entrar na caixa e
 * mostrar antes geraria cobrança do que ainda não fechou.
 *
 * Privacidade: a foto nunca sobe como saiu do celular. O cliente reencoda
 * (canvas -> WebP, o que descarta EXIF/GPS) e o servidor remove os
 * metadados de novo antes de gravar no bucket — defesa em profundidade
 * contra o GPS do celular da equipe vazar para o cliente.
 */

export const BOX_PHOTO_BUCKET = "shipment-box-photos";
/**
 * Teto real do upload: a Vercel corta o corpo da requisição em 4,5 MB na
 * infraestrutura, então um limite de 6 MB era inalcançável. 3,5 MB deixa
 * folga para o restante do FormData; na prática o cliente comprime para
 * ~500 KB, como nas fotos de lote.
 */
export const BOX_PHOTO_MAX_BYTES = 3_670_016; // 3,5 MiB
export const BOX_PHOTO_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
/** Dimensão máxima aceita (lado e total de pixels): foto de caixa não é pôster. */
export const BOX_PHOTO_MAX_EDGE = 8_000;
export const BOX_PHOTO_MAX_PIXELS = 40_000_000;

export type BoxPhoto = {
  id: string;
  url: string;
  createdAt: string;
  /** Só na visão da equipe: quem fotografou (auditoria sem abrir um por um). */
  createdByName?: string | null;
  /** Conteúdo da caixa mudou depois da foto (adiamento parcial): refazer. */
  needsRetake?: boolean;
  retakeReason?: string | null;
};

const ISSUED_STATUSES = new Set(["released", "posted", "delivered"]);

/** Cliente pode ver a foto desta caixa hoje? */
export function boxPhotoVisibleToCustomer(
  shipment: { status: string; batch_date: string },
  todayIso: string,
): boolean {
  return ISSUED_STATUSES.has(shipment.status) && shipment.batch_date <= todayIso;
}

/** Valida tipo/tamanho declarados antes do upload. Retorna o erro ou null. */
export function boxPhotoFileError(file: { type: string; size: number }): string | null {
  if (!(BOX_PHOTO_MIME_TYPES as readonly string[]).includes(file.type)) {
    return "Envie uma foto JPG, PNG ou WebP.";
  }
  if (file.size <= 0) return "A foto veio vazia. Tire outra foto da caixa.";
  if (file.size > BOX_PHOTO_MAX_BYTES) {
    return "A foto passou de 3,5 MB mesmo depois de otimizar. Tire outra foto da caixa.";
  }
  return null;
}

const EXTENSION: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/**
 * Safari (iPhone) NÃO encoda WebP no canvas: canvas.toBlob("image/webp")
 * devolve um PNG em silêncio, sem erro (fallback da especificação HTML).
 * Quem confia no tipo pedido e rotula o arquivo como .webp manda PNG
 * disfarçado e o servidor recusa — foi o caso do SAC em 29/12/2026.
 * Regra: conferir o tipo REAL do blob; se não veio WebP, reencodar em
 * JPEG (todo navegador encoda) em vez de subir o PNG gigante/mislabeled.
 * Retorna o tipo do fallback, ou null se o WebP veio de verdade.
 */
export function boxPhotoReencodeFallback(actualBlobType: string): string | null {
  return actualBlobType === "image/webp" ? null : "image/jpeg";
}

/** Nome do arquivo reencodado pelo tipo REAL do blob, nunca pelo pedido. */
export function boxPhotoReencodedFileName(mimeType: string): string {
  return `foto-caixa.${EXTENSION[mimeType] ?? "jpg"}`;
}

/**
 * Caminho no bucket privado: cliente/data/uuid.ext — sem nome, endereço ou
 * qualquer dado pessoal no caminho. O vínculo com a etiqueta é no banco.
 */
export function boxPhotoStoragePath(
  customerId: string,
  shippingDate: string,
  photoId: string,
  mimeType: string,
): string {
  return `${customerId}/${shippingDate}/${photoId}.${EXTENSION[mimeType] ?? "jpg"}`;
}

/**
 * Datas de caixa de um cliente no relatório, sem repetir e em ordem.
 * No filtro "Todas as datas" vai UM botão de foto por data — nunca um
 * botão só apontando para a menor data, que mandava a foto para a
 * caixa errada.
 */
export function boxPhotoDatesForCustomer(
  items: readonly (string | null | undefined)[],
): string[] {
  return [...new Set(items.filter((date): date is string => Boolean(date)))].sort();
}

/* ------------------------------------------------------------------ */
/* Conteúdo real do arquivo: magic bytes + dimensões (anti-spoofing)  */
/* ------------------------------------------------------------------ */

export type BoxPhotoImageInfo = {
  mimeType: (typeof BOX_PHOTO_MIME_TYPES)[number];
  width: number;
  height: number;
};

const u16be = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const u16le = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32be = (b: Uint8Array, o: number) =>
  b[o] * 0x1000000 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
const u32le = (b: Uint8Array, o: number) =>
  (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const ascii = (b: Uint8Array, o: number, n: number) =>
  String.fromCharCode(...b.subarray(o, o + n));

function sniffJpeg(b: Uint8Array): BoxPhotoImageInfo | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= b.length) {
    if (b[offset] !== 0xff) return null;
    const marker = b[offset + 1];
    if (marker === 0xd9) break;
    if (marker >= 0xd0 && marker <= 0xd8) {
      offset += 2;
      continue;
    }
    const length = u16be(b, offset + 2);
    if (length < 2 || offset + 2 + length > b.length) return null;
    if (
      marker >= 0xc0 && marker <= 0xcf &&
      marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    ) {
      if (length < 7) return null;
      return {
        mimeType: "image/jpeg",
        height: u16be(b, offset + 5),
        width: u16be(b, offset + 7),
      };
    }
    if (marker === 0xda) break;
    offset += 2 + length;
  }
  return null;
}

function sniffPng(b: Uint8Array): BoxPhotoImageInfo | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length < 33 || signature.some((byte, i) => b[i] !== byte)) return null;
  if (ascii(b, 12, 4) !== "IHDR" || u32be(b, 8) !== 13) return null;
  return { mimeType: "image/png", width: u32be(b, 16), height: u32be(b, 20) };
}

function sniffWebp(b: Uint8Array): BoxPhotoImageInfo | null {
  if (b.length < 21 || ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 4) !== "WEBP") return null;
  let offset = 12;
  while (offset + 8 <= b.length) {
    const chunk = ascii(b, offset, 4);
    const size = u32le(b, offset + 4);
    const data = offset + 8;
    if (data + size > b.length) return null;
    if (chunk === "VP8X" && size >= 10) {
      const width = 1 + (b[data + 4] | (b[data + 5] << 8) | (b[data + 6] << 16));
      const height = 1 + (b[data + 7] | (b[data + 8] << 8) | (b[data + 9] << 16));
      return { mimeType: "image/webp", width, height };
    }
    if (chunk === "VP8 " && size >= 10) {
      if (b[data + 3] !== 0x9d || b[data + 4] !== 0x01 || b[data + 5] !== 0x2a) return null;
      return {
        mimeType: "image/webp",
        width: u16le(b, data + 6) & 0x3fff,
        height: u16le(b, data + 8) & 0x3fff,
      };
    }
    if (chunk === "VP8L" && size >= 5) {
      if (b[data] !== 0x2f) return null;
      const bits = u32le(b, data + 1);
      return {
        mimeType: "image/webp",
        width: 1 + (bits & 0x3fff),
        height: 1 + ((bits >> 14) & 0x3fff),
      };
    }
    offset = data + size + (size % 2);
  }
  return null;
}

/** Lê o conteúdo real: tipo pelos magic bytes e dimensões do cabeçalho. */
export function sniffBoxPhotoImage(bytes: Uint8Array): BoxPhotoImageInfo | null {
  return sniffJpeg(bytes) ?? sniffPng(bytes) ?? sniffWebp(bytes);
}

/**
 * Confere o conteúdo real: PDF/SVG/HTML disfarçado, arquivo corrompido
 * e dimensão absurda (100000×100000) são recusados. O conteúdo manda,
 * não o tipo declarado: o Safari devolve PNG quando o canvas pede WebP
 * e clientes antigos rotulavam esse PNG como image/webp — recusar pela
 * divergência travava foto legítima do iPhone (SAC, 29/12/2026). O
 * tipo farejado (sempre JPG/PNG/WebP) é o que segue para strip de
 * metadados, caminho e content-type no bucket, então aceitar a
 * divergência não afrouxa o anti-spoofing: quem não é foto de verdade
 * continua sem passar no sniff.
 */
export function boxPhotoContentError(
  bytes: Uint8Array,
  // Mantido na assinatura para o chamador não mudar; quem decide é o sniff.
  _declaredType: string,
): { error: string; info: null } | { error: null; info: BoxPhotoImageInfo } {
  const info = sniffBoxPhotoImage(bytes);
  if (!info) {
    return { error: "O arquivo não é uma foto JPG, PNG ou WebP válida. Tire outra foto da caixa.", info: null };
  }
  if (
    info.width <= 0 || info.height <= 0 ||
    info.width > BOX_PHOTO_MAX_EDGE || info.height > BOX_PHOTO_MAX_EDGE ||
    info.width * info.height > BOX_PHOTO_MAX_PIXELS
  ) {
    return { error: "As dimensões da foto são inválidas. Tire outra foto da caixa.", info: null };
  }
  return { error: null, info };
}

/* ------------------------------------------------------------------ */
/* Remoção de metadados (EXIF/GPS/XMP/texto) sem reencodar           */
/* ------------------------------------------------------------------ */

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function stripJpegMetadata(b: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  let offset = 2;
  while (offset + 4 <= b.length) {
    if (b[offset] !== 0xff) break;
    const marker = b[offset + 1];
    if (marker === 0xda) {
      parts.push(b.subarray(offset));
      return concatBytes(parts);
    }
    if (marker >= 0xd0 && marker <= 0xd9) {
      parts.push(b.subarray(offset, offset + 2));
      offset += 2;
      continue;
    }
    const length = u16be(b, offset + 2);
    if (length < 2 || offset + 2 + length > b.length) break;
    // APP0 (JFIF) fica; APP1..APP15 (EXIF, XMP, GPS...) e COM saem.
    const isAppSegment = marker >= 0xe1 && marker <= 0xef;
    if (!isAppSegment && marker !== 0xfe) {
      parts.push(b.subarray(offset, offset + 2 + length));
    }
    offset += 2 + length;
  }
  parts.push(b.subarray(offset));
  return concatBytes(parts);
}

const PNG_DROP_CHUNKS = new Set(["eXIf", "tEXt", "iTXt", "zTXt", "tIME"]);

function stripPngMetadata(b: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  let offset = 8;
  while (offset + 12 <= b.length) {
    const length = u32be(b, offset);
    const type = ascii(b, offset + 4, 4);
    const end = offset + 12 + length;
    if (end > b.length) break;
    if (!PNG_DROP_CHUNKS.has(type)) parts.push(b.subarray(offset, end));
    offset = end;
    if (type === "IEND") break;
  }
  return concatBytes(parts);
}

function stripWebpMetadata(b: Uint8Array): Uint8Array {
  const chunks: Uint8Array[] = [];
  let offset = 12;
  while (offset + 8 <= b.length) {
    const type = ascii(b, offset, 4);
    const size = u32le(b, offset + 4);
    const end = offset + 8 + size + (size % 2);
    if (end > b.length) break;
    if (type !== "EXIF" && type !== "XMP ") {
      const chunk = new Uint8Array(b.subarray(offset, end));
      if (type === "VP8X" && chunk.length >= 9) {
        chunk[8] &= ~(0x08 | 0x04);
      }
      chunks.push(chunk);
    }
    offset = end;
  }
  const body = concatBytes(chunks);
  const out = new Uint8Array(12 + body.length);
  out.set(b.subarray(0, 12));
  out.set(body, 12);
  const riffSize = out.length - 8;
  out[4] = riffSize & 0xff;
  out[5] = (riffSize >> 8) & 0xff;
  out[6] = (riffSize >> 16) & 0xff;
  out[7] = (riffSize >> 24) & 0xff;
  return out;
}

/**
 * Remove EXIF/GPS/XMP/texto do arquivo, mantendo os pixels intactos.
 * O servidor aplica isto em todo upload, mesmo que o cliente já tenha
 * reencodado: arquivo cru de celular nunca chega ao bucket.
 */
export function stripBoxPhotoMetadata(bytes: Uint8Array, mimeType: string): Uint8Array {
  if (mimeType === "image/jpeg") return stripJpegMetadata(bytes);
  if (mimeType === "image/png") return stripPngMetadata(bytes);
  if (mimeType === "image/webp") return stripWebpMetadata(bytes);
  return bytes;
}

/* ------------------------------------------------------------------ */
/* Duas etiquetas na mesma data: uma foto, um dono, sem duplicar      */
/* ------------------------------------------------------------------ */

/**
 * Regra única de vínculo foto ↔ etiqueta: a foto pertence à PRIMEIRA
 * etiqueta emitida da caixa (menor created_at, desempate pelo id) —
 * a mesma regra do trigger no banco e do upload tardio. Foto sem
 * vínculo aparece só nesse primeiro envio visível da data, nunca
 * duplicada nos cards; foto vinculada a etiqueta não visível não
 * vaza para outra etiqueta.
 */
export function assignBoxPhotosToShipments<
  S extends { id: string; batch_date: string; created_at: string },
  P extends { id: string; shipment_id: string | null; shipping_date: string },
>(visibleShipments: readonly S[], photos: readonly P[]): Map<string, P[]> {
  const byDate = new Map<string, S[]>();
  for (const shipment of visibleShipments) {
    byDate.set(shipment.batch_date, [...(byDate.get(shipment.batch_date) ?? []), shipment]);
  }
  const firstByDate = new Map<string, S>();
  for (const [date, shipments] of byDate) {
    const [first] = [...shipments].sort(
      (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
    );
    if (first) firstByDate.set(date, first);
  }
  const visibleIds = new Set(visibleShipments.map((shipment) => shipment.id));
  const assigned = new Map<string, P[]>();
  for (const photo of photos) {
    const ownerId =
      photo.shipment_id && visibleIds.has(photo.shipment_id)
        ? photo.shipment_id
        : photo.shipment_id
          ? null
          : (firstByDate.get(photo.shipping_date)?.id ?? null);
    if (!ownerId) continue;
    assigned.set(ownerId, [...(assigned.get(ownerId) ?? []), photo]);
  }
  return assigned;
}
