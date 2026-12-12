import { NextRequest, NextResponse } from "next/server";
import { agentAuthorized, agentCustomerSchema, agentWinnerCandidates } from "@/lib/agent-auction";
import { createAdminClient } from "@/lib/supabase/admin";
import { siteUrl } from "@/lib/lots";

const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

export async function POST(request: NextRequest) {
  if (!agentAuthorized(request.headers.get("authorization"), process.env.CRM_AGENT_SECRET)) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }
  const text = await request.text();
  if (text.length > 2000) return NextResponse.json({ error: "Pedido inválido." }, { status: 413 });
  let input: unknown;
  try { input = JSON.parse(text); }
  catch { return NextResponse.json({ error: "Pedido inválido." }, { status: 400 }); }
  const parsed = agentCustomerSchema.safeParse(input);
  if (!parsed.success) return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });
  const query = parsed.data;
  if (!process.env.CRM_AGENT_INSTANCE || query.instance !== process.env.CRM_AGENT_INSTANCE) {
    return NextResponse.json({ error: "Instância sem autorização." }, { status: 403 });
  }
  const candidates = agentWinnerCandidates({ ...query, cents: 1 });
  const db = createAdminClient();
  const noIdentity = () => NextResponse.json({
    text: "Preciso confirmar seu cadastro com a equipe antes de consultar seus dados. Você também pode acessar seu painel.",
  }, { headers: { "Cache-Control": "no-store" } });
  if (!candidates.length) return noIdentity();
  const customers = await db.from("customers").select("id").in("phone_e164", candidates);
  if (customers.error) return NextResponse.json({ error: "Consulta indisponível." }, { status: 503 });
  if (customers.data.length !== 1) return noIdentity();
  const customer = customers.data[0].id;
  const link = `${(process.env.CRM_AGENT_SITE_URL ?? siteUrl()).replace(/\/+$/, "")}/painel`;
  let reply: string;
  if (query.topic === "lots") {
    const result = await db.from("lots").select("code,title,arremate_value,status")
      .eq("customer_id", customer).order("created_at", { ascending: false }).limit(10);
    if (result.error) return NextResponse.json({ error: "Consulta indisponível." }, { status: 503 });
    reply = result.data.length
      ? "Seus últimos arremates:\n" + result.data.map(lot => `${lot.code} · ${lot.title} · ${money.format(Number(lot.arremate_value))}`).join("\n")
      : "Seu cadastro ainda não tem arremates.";
  } else if (query.topic === "payments") {
    const result = await db.from("charges").select("code,amount,status")
      .eq("customer_id", customer).order("created_at", { ascending: false }).limit(10);
    if (result.error) return NextResponse.json({ error: "Consulta indisponível." }, { status: 503 });
    const labels: Record<string,string> = { approved: "confirmado", pending: "aguardando pagamento",
      in_process: "em processamento", cancelled: "cancelado", rejected: "recusado", refunded: "devolvido" };
    reply = result.data.length ? "Suas últimas cobranças:\n" + result.data.map(charge =>
      `${charge.code} · ${money.format(Number(charge.amount))} · ${labels[charge.status] ?? "confira o status no painel"}`).join("\n")
      : "Seu cadastro ainda não tem cobranças registradas. Confira os lotes e valores no painel.";
  } else {
    const result = await db.from("raffle_awards").select("number,raffle_prizes(title)")
      .eq("customer_id", customer).order("created_at", { ascending: false }).limit(10);
    if (result.error) return NextResponse.json({ error: "Consulta indisponível." }, { status: 503 });
    reply = result.data.length ? "Seus últimos prêmios:\n" + result.data.map(award => {
      const prizes = Array.isArray(award.raffle_prizes) ? award.raffle_prizes : [award.raffle_prizes];
      return `Cota ${award.number} · ${prizes[0]?.title ?? "Prêmio registrado"}`;
    }).join("\n") : "Seu cadastro ainda não tem prêmios registrados.";
  }
  return NextResponse.json({ text: reply + `\n\nVeja os detalhes em ${link}` }, { headers: { "Cache-Control": "no-store" } });
}
