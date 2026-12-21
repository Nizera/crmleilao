import "server-only";
import type { AuctionPeriod } from "@/lib/auction-period";
import { createAdminClient } from "@/lib/supabase/admin";
import type { FreightReceipt } from "@/lib/period-receipts";

/**
 * Todos os fretes recebidos no período, de todas as modalidades, pela data
 * do pagamento:
 * - leilão/rifa/externo: `charges.freight_amount` das cobranças aprovadas
 *   (o frete da rifa é pago por Pix de frete, ou seja, já está aqui —
 *   somar a obrigação da rifa de novo duplicaria);
 * - loja: `store_orders.freight_amount` dos pedidos pagos;
 * - pacotinhos: `envelope_orders.freight_cents` dos pedidos pagos
 *   (embutido no pack ou pedido só de frete).
 * Só o frete entra; valor de produto de loja/rifa/pacotinhos fica fora.
 */
export async function loadFreightReceipts(db:ReturnType<typeof createAdminClient>,period:AuctionPeriod){
  const read=async(table:string,statusColumn:string,status:string,freightColumn:string)=>{
    const rows:FreightReceipt[]=[];
    for(let offset=0;;offset+=1000){
      const {data,error}=await db.from(table).select(`id,customer_id,paid_at,${freightColumn}`).eq(statusColumn,status).gt(freightColumn,0).gte("paid_at",period.startUtc).lt("paid_at",period.endUtc).order("paid_at").order("id").range(offset,offset+999);
      if(error)throw new Error("Não foi possível conferir os fretes recebidos no período.");
      const page=(data??[]) as unknown as Record<string,unknown>[];
      rows.push(...page.map(r=>({
        id:String(r.id),customer_id:String(r.customer_id),status,
        paid_at:(r.paid_at as string|null)??null,
        freight_amount:freightColumn==="freight_cents"?Number(r.freight_cents)/100:Number(r.freight_amount),
      })));
      if(page.length<1000)return rows;
    }
  };
  const [charges,store,envelope]=await Promise.all([
    read("charges","status","approved","freight_amount"),
    read("store_orders","payment_status","paid","freight_amount"),
    read("envelope_orders","status","paid","freight_cents"),
  ]);
  return {charges,store,envelope};
}
