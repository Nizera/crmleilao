import { requireAdmin } from "@/lib/dal";
import { createAdminClient } from "@/lib/supabase/admin";
import { spDayOf } from "@/lib/dates";
import { quotaLabel, raffleStatus } from "@/lib/raffles";
import { stageOf, stages, type RaffleLine } from "@/lib/raffle-report";
import { RaffleReport } from "@/components/raffles/raffle-report";
import { RaffleUnavailable } from "@/components/raffles/raffle-shared";

export const metadata = { title: "Relatórios de rifas" };
export const instant = false;
type Campaign = { title:string; total_numbers:number };
type Award = {
  id:string;number:number;customer_id:string;campaign_id:string;campaign:Campaign;prize:{title:string;kind:string};
  item:{code:string;title:string;customer_id:string;quantity:number;shipping_date:string;recipient:{name:string};
    moved_at:string|null;shipment_id:string|null;shipment:{status:string}|null};
};
type Order = {
  id:string;customer_id:string;campaign_id:string;campaign:Campaign;customer:{name:string};
  code:string;amount:number;coin_amount:number;numbers:number[];status:string;created_at:string;
};
function awardLine(a:Award):RaffleLine {
  const l=a.item;
  return {id:a.id,customer:l.customer_id,name:l.recipient.name,campaign:a.campaign_id,title:a.campaign.title,
    date:l.shipping_date??"",code:l.code,quantity:l.quantity,prize:l.title||a.prize.title,kind:a.prize.kind,
    transferred:l.customer_id!==a.customer_id, status:stageOf(l.moved_at,l.shipment_id,l.shipment?.status),
    quotas:a.prize.kind==="buyer"||a.number==null?[]:[quotaLabel(a.number,a.campaign.total_numbers)]};
}
function orderLine(o:Order):RaffleLine {
  const quotas=(o.numbers??[]).map(n=>quotaLabel(n,o.campaign.total_numbers));
  return {id:o.id,customer:o.customer_id,name:o.customer.name,campaign:o.campaign_id,title:o.campaign.title,
    date:spDayOf(o.created_at),code:o.code,quantity:quotas.length,quotas,status:o.status,coins:Number(o.coin_amount),cents:Math.round(Number(o.amount)*100)};
}
async function load(orders:boolean) {
  const db=createAdminClient();
  const pageSize=500;
  async function page(offset:number) {
    const count=offset===0?"exact" as const:undefined;
    const query=orders
      ? db.from("raffle_orders").select("id,customer_id,campaign_id,code,amount,coin_amount,numbers,status,created_at,customer:customers!inner(name),campaign:raffle_campaigns!inner(title,total_numbers)",{count})
      : db.from("raffle_awards").select("id,number,customer_id,campaign_id,campaign:raffle_campaigns!inner(title,total_numbers),prize:raffle_prizes!inner(kind,title),payment:raffle_orders!inner(status),item:logistics_pending!inner(code,title,customer_id,quantity,shipping_date,moved_at,shipment_id,cancelled_at,recipient:customers!inner(name),shipment:shipments(status))",{count})
        .eq("payment.status","paid").is("item.cancelled_at",null);
    const result=await query.order("id").range(offset,offset+pageSize-1);
    if(result.error)throw result.error;
    return {count:result.count, rows:orders?(result.data as unknown as Order[]).map(orderLine):(result.data as unknown as Award[]).map(awardLine)};
  }
  const first=await page(0);
  const total=first.count;
  if(total===null)throw Error("Contagem indisponível");
  const rows=first.rows;
  for(let offset=pageSize;offset<total;offset+=pageSize*3){
    const pages=await Promise.all([offset,offset+pageSize,offset+2*pageSize].filter(n=>n<total).map(page));
    for(const batch of pages)rows.push(...batch.rows);
  }
  if(rows.length!==total || new Set(rows.map(r=>r.id)).size!==total)throw Error("Lista alterada durante a leitura");
  return rows;
}

export default async function Page({searchParams}:{searchParams:Promise<Record<string,string|undefined>>}){
  await requireAdmin();
  const params=await searchParams;
  const orders=params.tipo==="reservas";
  const status=orders?params.status:params.stage;
  const rows=await load(orders).catch(()=>null);
  if(!rows)return <div className="p-6"><RaffleUnavailable /></div>;
  return <RaffleReport key={JSON.stringify(params)} rows={rows} orders={orders}
    initial={{q:String(params.q??""),campaign:String(params.campaign??""),
      status:status==="all"?"":status&&Object.hasOwn(orders?raffleStatus:stages,status)?status:orders?"paid":"unmoved"}} />;
}
