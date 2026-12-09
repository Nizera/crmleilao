/** Rótulo do botão de aviso ao cliente na tela de Envios. */
export function shippingNoticeLabel(noticeSentAt: string | null | undefined): string {
  if (!noticeSentAt) return "Enviar ao cliente";
  const when = new Date(noticeSentAt);
  if (Number.isNaN(when.getTime())) return "Enviado";
  const stamp = new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Sao_Paulo",
  }).format(when);
  return `Enviado ${stamp.replace(", ", " às ")}`;
}
