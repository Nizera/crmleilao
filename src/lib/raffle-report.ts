export type RaffleLine = {
  id: string; customer: string; name: string; campaign: string; title: string;
  date: string; code: string; quotas: string[]; status: string; quantity: number;
  prize?: string; kind?: string; transferred?: boolean; cents?: number; coins?:number;
};
export type ReportFilters = {
  from: string; to: string; campaign: string; customer: string; status: string; kind: string; q: string;
};
export const stages: Record<string,string> = {
  unmoved: "Não movimentados", boxed: "Na caixa", shipping: "Em envio", delivered: "Entregues",
};
export const kinds: Record<string,string> = {main:"Sorteio principal",instant:"Cota premiada",buyer:"Maior comprador"};
export function stageOf(moved: string | null, shipment: string | null, status?: string) {
  if (shipment && status !== "cancelled") return status === "delivered" ? "delivered" : "shipping";
  return moved ? "boxed" : "unmoved";
}
const normalize = (s:string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim();
export function filterReport(rows:RaffleLine[], f:ReportFilters) {
  const term = normalize(f.q);
  return rows.filter(r =>
    (!f.from || r.date >= f.from) && (!f.to || (!!r.date && r.date <= f.to)) &&
    (!f.campaign || f.campaign === r.campaign) && (!f.customer || f.customer === r.customer) &&
    (!f.kind || f.kind === r.kind) &&
    (!f.status || (f.status === "moved" ? r.status !== "unmoved" : f.status === r.status)) &&
    (!term || normalize([r.name,r.title,r.prize,r.code].join(" ")).includes(term) ||
      r.quotas.some(q => q === term || (/^\d+$/.test(term) && Number(q) === Number(term))))
  );
}
export function groupReport(rows:RaffleLine[]) {
  const groups = new Map<string,{name:string;items:RaffleLine[];quantity:number;paid:number}>();
  let quantity=0, paid=0;
  for (const r of rows) {
    const g=groups.get(r.customer) ?? {name:r.name,items:[] as RaffleLine[],quantity:0,paid:0};
    g.items.push(r);
    g.quantity+=r.quantity;
    quantity+=r.quantity;
    if(r.status==="paid"){g.paid+=r.cents??0;paid+=r.cents??0;}
    groups.set(r.customer,g);
  }
  const sorted=Array.from(groups.values()).sort((a,b)=>a.name.localeCompare(b.name,"pt-BR"));
  for(const g of sorted)g.items.sort((a,b)=>a.date.localeCompare(b.date)||a.title.localeCompare(b.title,"pt-BR")||a.code.localeCompare(b.code));
  return {groups:sorted,quantity,paid};
}
