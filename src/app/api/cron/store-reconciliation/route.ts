import { createHash, timingSafeEqual } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { createAdminClient } from '@/lib/supabase/admin';
import { reconcileEnvelopePayments } from '@/lib/envelopes-server';
import { reconcileStoreOrders } from '@/lib/store-server';
import { reconcileRafflePayments } from '@/lib/raffles-server';
import { reconcileShipmentCosts } from '@/lib/shipments-server';

export const maxDuration = 60;
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  const expected = secret ? `Bearer ${secret}` : '';
  const received = request.headers.get('authorization') ?? '';
  if (!expected || !timingSafeEqual(createHash('sha256').update(expected).digest(), createHash('sha256').update(received).digest())) {
    return Response.json({error:'unauthorized'}, {status:401});
  }
  try {
    const started = Date.now();
    const expiration = await createAdminClient().rpc('expire_due_caracoins',{p_limit:200});
    if(expiration.error) throw new Error('Caracoins expiration unavailable');
    const result = await reconcileStoreOrders();
    // Reaproveita a chamada diária; o webhook continua sendo a confirmação imediata.
    const envelopeBudget = Math.min(8000, 53000 - (Date.now() - started));
    const envelopes = envelopeBudget > 1500 ? await reconcileEnvelopePayments(envelopeBudget).catch(() => ({checked:0,failed:1})) : {checked:0,failed:0};
    const remaining = 53000 - (Date.now() - started);
    const raffles = remaining > 1500 ? await reconcileRafflePayments(Math.min(18000, remaining)) : { checked: 0, failed: 0 };
    // Frete: destrava reservada vencida/sem fonte, cancela devido orfao
    // e aplica credito duplicado; excecoes ficam visiveis na tela/cron.
    const freightSweep = await createAdminClient().rpc('freight_reserved_sweep')
      .then(r=>r.error?{fixed:0,failed:1}:{fixed:Number(r.data??0),failed:0},()=>({fixed:0,failed:1}));
    const freightExceptions = await createAdminClient().rpc('freight_exceptions',{p_day:null})
      .then(r=>r.error?-1:(r.data?.length??0),()=>-1);
    if (freightExceptions > 0) console.warn(`[frete] ${freightExceptions} excecao(oes) aguardando conferencia em /admin/envios`);
    const freightBudget = Math.min(12000, 53000 - (Date.now() - started));
    const shipments = freightBudget > 1500 ? await reconcileShipmentCosts(freightBudget).catch(() => ({ checked: 0, failed: 1 })) : { checked: 0, failed: 0 };
    revalidatePath('/painel', 'layout');
    revalidatePath('/admin/fidelidade', 'layout');
    revalidatePath('/painel/rifas', 'layout');
    revalidatePath('/admin/rifa', 'layout');
    revalidatePath('/admin/envios');
    revalidatePath('/admin/pacotinhos');
    revalidatePath('/painel/envelopes');
    return Response.json({ ...result, raffles, shipments, envelopes, freightSweep, freightExceptions });
  } catch {
    return Response.json({error:'reconciliation_unavailable'}, {status:503});
  }
}
