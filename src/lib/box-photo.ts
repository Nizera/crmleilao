/**
 * Foto da mercadoria da caixa — regras puras (servidor e cliente).
 *
 * A equipe fotografa o conteúdo na separação, por cliente e data de envio.
 * O cliente só vê a foto no painel quando as DUAS condições valem:
 *   1. o frete foi emitido (etiqueta liberada, postada ou entregue);
 *   2. o período da caixa encerrou (a data de envio chegou).
 * Antes disso a foto é só da equipe: item ainda pode entrar na caixa e
 * mostrar antes geraria cobrança do que ainda não fechou.
 */

export const BOX_PHOTO_BUCKET = "shipment-box-photos";
export const BOX_PHOTO_MAX_BYTES = 6 * 1024 * 1024;
export const BOX_PHOTO_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

export type BoxPhoto = {
  id: string;
  url: string;
  createdAt: string;
};

const ISSUED_STATUSES = new Set(["released", "posted", "delivered"]);

/** Cliente pode ver a foto desta caixa hoje? */
export function boxPhotoVisibleToCustomer(
  shipment: { status: string; batch_date: string },
  todayIso: string,
): boolean {
  return ISSUED_STATUSES.has(shipment.status) && shipment.batch_date <= todayIso;
}

/** Valida o arquivo antes do upload. Retorna a mensagem de erro ou null. */
export function boxPhotoFileError(file: { type: string; size: number }): string | null {
  if (!(BOX_PHOTO_MIME_TYPES as readonly string[]).includes(file.type)) {
    return "Envie uma foto JPG, PNG ou WebP.";
  }
  if (file.size <= 0) return "A foto veio vazia. Tire outra foto da caixa.";
  if (file.size > BOX_PHOTO_MAX_BYTES) {
    return "A foto passou de 6 MB. Tire outra foto ou reduza a qualidade da câmera.";
  }
  return null;
}

const EXTENSION: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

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
