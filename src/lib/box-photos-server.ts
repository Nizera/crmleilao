import "server-only";

import { BOX_PHOTO_BUCKET, boxPhotoVisibleToCustomer, type BoxPhoto } from "@/lib/box-photo";
import { spToday } from "@/lib/dates";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Shipment } from "@/lib/shipments";

/** URL assinada curta: foto da caixa nunca é pública. */
const SIGNED_URL_SECONDS = 60 * 60;

type PhotoRow = { id: string; storage_path: string; created_at: string };

async function signedPhotos(rows: PhotoRow[]): Promise<BoxPhoto[]> {
  if (!rows.length) return [];
  const admin = createAdminClient();
  const { data, error } = await admin.storage
    .from(BOX_PHOTO_BUCKET)
    .createSignedUrls(rows.map((row) => row.storage_path), SIGNED_URL_SECONDS);
  if (error) throw new Error("Não foi possível carregar a foto da caixa.");
  const urlByPath = new Map((data ?? []).map((item) => [item.path, item.signedUrl]));
  return rows.flatMap((row) => {
    const url = urlByPath.get(row.storage_path);
    return url ? [{ id: row.id, url, createdAt: row.created_at }] : [];
  });
}

/** Fotos da caixa de um cliente numa data — visão da equipe (separação). */
export async function listBoxPhotosForAdmin(
  customerId: string,
  shippingDate: string,
): Promise<BoxPhoto[]> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("shipment_box_photos")
    .select("id, storage_path, created_at")
    .eq("customer_id", customerId)
    .eq("shipping_date", shippingDate)
    .order("created_at");
  if (error) {
    // Migration ainda não aplicada: separação segue sem foto, sem quebrar.
    if (error.code === "42P01" || /shipment_box_photos/i.test(error.message)) return [];
    throw new Error("Não foi possível carregar as fotos da caixa.");
  }
  return signedPhotos((data ?? []) as PhotoRow[]);
}

/**
 * Anexa a foto da caixa aos envios do cliente — só onde o frete já foi
 * emitido e o período da caixa encerrou. Histórico fica por envio.
 */
export async function attachCustomerBoxPhotos(
  shipments: Shipment[],
  customerId: string,
): Promise<Shipment[]> {
  const today = spToday();
  const visible = shipments.filter((shipment) => boxPhotoVisibleToCustomer(shipment, today));
  if (!visible.length) return shipments;
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("shipment_box_photos")
    .select("id, storage_path, created_at, shipment_id, shipping_date")
    .eq("customer_id", customerId)
    .in("shipping_date", [...new Set(visible.map((shipment) => shipment.batch_date))])
    .order("created_at");
  if (error) {
    if (error.code === "42P01" || /shipment_box_photos/i.test(error.message)) return shipments;
    throw new Error("Não foi possível carregar a foto da sua caixa.");
  }
  const rows = (data ?? []) as (PhotoRow & { shipment_id: string | null; shipping_date: string })[];
  const signed = await signedPhotos(rows);
  const signedById = new Map(signed.map((photo) => [photo.id, photo]));
  const byShipment = new Map<string, BoxPhoto[]>();
  for (const row of rows) {
    const photo = signedById.get(row.id);
    if (!photo) continue;
    // Foto vinculada à etiqueta manda; sem vínculo, vale a data da caixa.
    const key = row.shipment_id ?? `date:${row.shipping_date}`;
    byShipment.set(key, [...(byShipment.get(key) ?? []), photo]);
  }
  return shipments.map((shipment) => {
    if (!boxPhotoVisibleToCustomer(shipment, today)) return shipment;
    const photos = byShipment.get(shipment.id) ?? byShipment.get(`date:${shipment.batch_date}`) ?? [];
    return photos.length ? { ...shipment, boxPhotos: photos } : shipment;
  });
}
