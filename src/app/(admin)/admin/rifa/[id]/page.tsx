import { AssistedReservation } from "@/components/raffles/assisted-reservation";
import { expressEnabled, whatsappEnabled } from "@/lib/raffle-express.mjs";
import { readRaffleNumberStates } from "@/lib/raffle-number-states-server";
import { expandRaffleNumberStates } from "@/lib/raffle-number-states";
import { RaffleBuyerBonusPanel, RaffleBuyerBonusSummary } from "@/components/raffles/raffle-buyer-bonus-server";
import { createAdminClient } from "@/lib/supabase/admin";
import { FinancialPrivacy } from "@/components/admin/financial-privacy";
import { raffleNetRevenue } from "@/lib/raffle-presentation";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { requireAdmin } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { RaffleAdminControls, RaffleLifecycleButtons } from "@/components/raffles/raffle-admin";
import { RaffleCampaignEditor } from "@/components/raffles/raffle-campaign-editor";
import { RaffleUnavailable } from "@/components/raffles/raffle-shared";
import { ArrowLeft, ArrowUpRight, Clock3, Coins, Ticket } from "lucide-react";
import { RaffleBadge, RaffleMetric } from "@/components/raffles/raffle-ui";
import { raffleMoney, type Raffle } from "@/lib/raffles";
export const metadata = { title: "Gerenciar rifa" };
export const instant = false;
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { profile } = await requireAdmin(); const { id } = await params; const query = await searchParams;
  if (!z.uuid().safeParse(id).success) notFound();
  const db = await createClient();
  const [campaign, prizes, stats, awards, winners] = await Promise.all([
    db.from("raffle_campaigns").select("*").eq("id", id).maybeSingle(),
    db.from("raffle_prizes").select("*").eq("campaign_id", id).order("kind").order("id"),
    db.rpc("get_raffle_admin_stats", { p_campaign: id }), db.rpc("get_raffle_admin_awarded", { p_campaign: id }),
    // Apenas após requireAdmin; nomes não entram na consulta pública da campanha.
    createAdminClient().from("raffle_awards").select("prize_id,customer:customers(name),order:raffle_orders(status),logistics:logistics_pending(cancelled_at)").eq("campaign_id",id),
  ]);
  if (campaign.error || prizes.error || stats.error || awards.error) return <FinancialPrivacy><main className="p-6"><RaffleUnavailable /></main></FinancialPrivacy>;
  if (!campaign.data) notFound();
  const c = campaign.data as Raffle; const s = stats.data;
  const winnerNames: Record<string,string> = {};
  if (!winners.error) for (const row of winners.data ?? []) {
    const customer = Array.isArray(row.customer) ? row.customer[0] : row.customer;
    const order = Array.isArray(row.order) ? row.order[0] : row.order;
    const logistics = Array.isArray(row.logistics) ? row.logistics[0] : row.logistics;
    if (customer?.name && order?.status === "paid" && logistics && !logistics.cancelled_at) winnerNames[row.prize_id] = customer.name;
  }
  const assisted=expressEnabled() && profile.role!=="viewer";
  const [snapshot,statsByOrigin]=assisted?await Promise.all([
    c.status==="open"?readRaffleNumberStates(c.id,c.total_numbers):null,
    createAdminClient().rpc("raffle_origin_stats",{p_campaign:c.id})
  ]):[null,null];
  const available=snapshot?expandRaffleNumberStates(snapshot,c.total_numbers).filter(n=>n.state==="available").map(n=>n.number):null;
  const revenue = raffleNetRevenue(Number(s?.received ?? 0));
  return <FinancialPrivacy><main className="grid min-w-0 gap-5 p-4 md:p-8"><Link className="flex w-fit items-center gap-2 text-xs text-muted-foreground hover:text-foreground" href="/admin/rifa"><ArrowLeft size={14} />Voltar às campanhas</Link><header className="rf-heading"><div className="flex min-w-0 items-start gap-4">{c.image_url && <picture><img className="h-20 w-16 shrink-0 rounded-xl border bg-muted object-contain" src={c.image_url} alt="" referrerPolicy="no-referrer" /></picture>}<div className="min-w-0"><div className="mb-2"><RaffleBadge status={c.status}>{c.archived_at ? "Arquivada" : c.status === "paused" && s?.paid >= c.total_numbers ? "Pronta para apuração" : undefined}</RaffleBadge></div><h1>{c.title}</h1><p>{s?.paid ?? 0} de {c.total_numbers} cotas pagas · De 000 até {String(c.total_numbers - 1).padStart(3, "0")}</p></div></div><div className="flex flex-wrap gap-2"><Link className="rf-button" href={c.status === "draft" ? `/painel/rifas/${c.id}` : `/rifas/${c.id}`} target="_blank" rel="noopener noreferrer">Ver página<ArrowUpRight size={15} /></Link>{profile.role !== "viewer" && <>{assisted && !c.archived_at && c.status==="open" && <AssistedReservation campaign={c} available={available} whatsapp={whatsappEnabled()}/>}<RaffleCampaignEditor key={JSON.stringify(c)} campaign={c} /><RaffleLifecycleButtons campaign={c} owner={profile.role === "owner"} /></>}</div></header>
  {assisted && <details className="rounded-xl border p-4 text-sm">
    <summary className="cursor-pointer font-semibold">Conversão por canal de venda</summary>
    {statsByOrigin?.error?<p>Não foi possível ler as origens.</p>:statsByOrigin?.data?.length?
      statsByOrigin.data.map((row:{channel:string;paid:number;reservations:number;revenue:number})=>
        <p className="mt-2" key={row.channel}><b>{row.channel}</b> · {row.paid} de {row.reservations} reservas pagas ({Math.round(100*row.paid/row.reservations)}%) · {raffleMoney(row.revenue)} bruto</p>
      ):<p>Nenhuma reserva.</p>}
  </details>}
  <div className="grid gap-3 sm:grid-cols-3"><RaffleMetric label="Líquido da campanha" value={raffleMoney(revenue.net)} hint={`Bruto: ${raffleMoney(revenue.gross)} · API 1%: ${raffleMoney(revenue.fee)}`} icon={Coins} /><RaffleMetric label="Cotas pagas" value={s?.paid ?? 0} hint={`${c.total_numbers} cotas no total`} icon={Ticket} /><RaffleMetric label="Cotas reservadas" value={s?.reserved ?? 0} hint="Aguardando pagamento ou conferência" icon={Clock3} /></div>{profile.role !== "viewer" ? <RaffleAdminControls key={c.id} campaign={c} prizes={prizes.data ?? []} awarded={awards.data ?? []} winnerNames={winnerNames} winnersUnavailable={Boolean(winners.error)} buyerPanel={<RaffleBuyerBonusPanel campaign={c.id} status={c.status} />} buyerSummary={<RaffleBuyerBonusSummary campaign={c.id} />} initialTab={String(query.tab ?? "summary")} paid={s?.paid ?? 0} reserved={s?.reserved ?? 0} /> : <><RaffleBuyerBonusPanel campaign={c.id} status={c.status} /><p className="rf-panel text-sm text-muted-foreground">Seu perfil permite apenas consultar esta campanha.</p></>}</main></FinancialPrivacy>;
}
