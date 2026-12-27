// Node only. Shared between Next server actions and the trusted WhatsApp worker.
import { createHmac, timingSafeEqual } from "node:crypto";

export function expressEnabled() {
  return process.env.RAFFLE_EXPRESS_ENABLED === "true" &&
    (process.env.RAFFLE_EXPRESS_SECRET?.trim().length ?? 0) >= 32;
}
export function whatsappEnabled() {
  return expressEnabled() && process.env.RAFFLE_WHATSAPP_ENABLED === "true";
}
function digest(scope, value) {
  if (!expressEnabled()) throw Error("Express disabled");
  return createHmac("sha256", process.env.RAFFLE_EXPRESS_SECRET.trim())
    .update(JSON.stringify([scope, value])).digest();
}
export function matches(a, b) {
  return typeof a === "string" && typeof b === "string" &&
    Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
export function challengeCode(id, phone) {
  return String(digest("otp", [id, phone]).readUInt32BE() % 1000000).padStart(6,"0");
}
export function subjectKey(phone) {
  return digest("subject",phone).toString("hex");
}
export function ticket(scope, id, expires) {
  const payload = id+"."+expires;
  return payload+"."+digest(scope,payload).toString("base64url");
}
export function readTicket(scope, value, now = Date.now()) {
  if (!expressEnabled() || typeof value !== "string" || value.length > 120) return null;
  const [id,exp] = value.split(".");
  if (!/^[a-f0-9-]{36}$/.test(id) || !/^\d{13}$/.test(exp) || Number(exp)<=now) return null;
  return matches(value,ticket(scope,id,Number(exp))) ? id : null;
}
export function paymentPath(order) {
  const expires = Date.parse(order.reservation_expires_at) + 30*60000;
  return "/rifas/pagar#"+ticket("order",order.id,expires);
}
export function siteUrl(path) {
  const base = new URL(process.env.NEXT_PUBLIC_SITE_URL);
  if (base.protocol!=="https:" && !["localhost","127.0.0.1"].includes(base.hostname)) throw Error("Invalid site URL");
  return base.origin+path;
}
export function reservationText(title,order) {
  const amount = Number(order.amount).toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
  const deadline = new Date(order.reservation_expires_at).toLocaleTimeString("pt-BR",{timeZone:"America/Sao_Paulo"});
  return ["Os Caras das Legends • "+title,order.code+" • "+order.numbers.length+(order.numbers.length===1?" cota • ":" cotas • ")+amount,
    order.numbers.length<=40 ? "Números: "+order.numbers.join(", ") : "Veja a lista completa no link.",
    "Pix até "+deadline+" (Brasília). Link pessoal, não encaminhe.",siteUrl(paymentPath(order))].join("\n");
}
