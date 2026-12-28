import {findShipmentItems} from "@/lib/shipment-item-search-server";
import {createAdminClient} from "@/lib/supabase/admin";
import {unifiedShipmentRows} from "@/lib/shipment-list";
import { ShipmentsView } from "@/components/admin/shipments/shipments-view";
import { listShipments, requireAdmin, type ShipmentPage } from "@/lib/dal";
import { attachLots } from "@/lib/shipments-server";
import { sfConfigured, sfSandbox } from "@/lib/superfrete";
import {
  getOrigin,
  getWebhookSecret,
  listShipmentQueue,
  nextShipmentDate,
  type ShipmentQueueRow,
} from "@/lib/shipments-server";

export const metadata = { title: "Envios" };

const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? (value[0] ?? "") : (value ?? "");

const VALID_STATUSES = [
  "all",
  "pending",
  "released",
  "posted",
  "delivered",
  "cancelled",
];

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export default async function EnviosPage({
  searchParams,
}: PageProps<"/admin/envios">) {
  await requireAdmin();

  const params = await searchParams;
  const q = first(params.q);
  const itemQuery = first(params.item).trim().slice(0,160);
  const priceChanges = ["changed", "increase", "decrease"].includes(first(params.cost)) ? first(params.cost) as "changed" | "increase" | "decrease" : "all";
  const rawStatus = first(params.status) || "all";
  const status = VALID_STATUSES.includes(rawStatus) ? rawStatus : "all";
  const page = Math.max(1, Number(first(params.p)) || 1);

  // Uma lista por data prevista: etiquetas e pacotes ainda sem emissão.
  const rawDate = first(params.d);
  const useQueue = true;
  const date = ISO.test(rawDate) ? rawDate : await nextShipmentDate();

  let queue: ShipmentQueueRow[] = [];
  let queueTruncated = false;
  let data: ShipmentPage = { rows: [], total: 0, page, pageSize: 10 };
  let migrationReady = true;
  let migrationFile = "0006_shipments.sql";
  // Origem/webhook são independentes da fila: buscam em paralelo em vez de
  // esperar a fila inteira carregar.
  const originWebhookPromise = Promise.all([
    getOrigin().then(value=>value!==null).catch(()=>false),
    getWebhookSecret().then(value=>value!==null).catch(()=>false),
  ]);
  try {
    const [queueResult,firstLabels]=await Promise.all([
      listShipmentQueue({periodFrom:date,periodTo:date,q}),
      listShipments({q,priceChanges:"all",status:"all",page:1,pageSize:200,batchDate:date,attach:false}),
    ]);
    queue=queueResult.rows;queueTruncated=queueResult.truncated;data=firstLabels;
    const labelRows = [...data.rows];
    // Paginas restantes das etiquetas em paralelo (lotes de 4), sem repetir
    // count exact nem anexar lotes por pagina: anexa uma vez no conjunto todo.
    const labelPages = Math.ceil(data.total / 200);
    for (let start = 2; start <= labelPages; start += 4) {
      const pages = await Promise.all(
        Array.from({length: Math.min(4, labelPages - start + 1)}, (_, i) => start + i)
          .map(labelPage => listShipments({q, status: "all", page: labelPage, pageSize: 200, batchDate: date, withCount:false, attach:false})),
      );
      for (const next of pages) labelRows.push(...next.rows);
    }
    queueTruncated ||= labelRows.length < data.total;
    data = {...data, rows: await attachLots(labelRows)};
  } catch (error) {
    if (error instanceof Error && /original_price|price_change_count|price_checked_at|price_difference|price_baseline_legacy/.test(error.message)) migrationFile = "0057_shipment_price_history.sql";
    if (
      error instanceof Error &&
      /does not exist|Could not find|shipments/i.test(error.message)
    ) {
      migrationReady = false;
    } else {
      throw error;
    }
  }

  const [originReady, webhookActive] = migrationReady
    ? await originWebhookPromise
    : [false, false];

  const itemMatches = migrationReady && itemQuery ? await findShipmentItems(unifiedShipmentRows(queue,data.rows),itemQuery,date) : null;
  const freightExceptions = migrationReady
    ? await createAdminClient().rpc('freight_exceptions',{p_day:date})
        .then(r=>r.error?[]:(r.data??[]) as {kind:string;detail:string}[],()=>[])
    : [];
  return (
    <>
    {freightExceptions.length>0 && (
      <div className="mx-auto w-full max-w-7xl px-4 pt-4">
        <div className="rounded-lg border border-amber-400/50 bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950/30 dark:text-amber-100">
          <p className="font-semibold">Exceções de frete para conferir nesta data ({freightExceptions.length})</p>
          <ul className="mt-1 list-disc pl-5">
            {freightExceptions.slice(0,10).map((item,index)=>(
              <li key={index}>{item.detail}</li>
            ))}
          </ul>
          {freightExceptions.length>10 && <p className="mt-1">E mais {freightExceptions.length-10} exceção(ões) nesta data.</p>}
        </div>
      </div>
    )}
    <ShipmentsView
      itemQuery={itemQuery}
      itemMatches={itemMatches}
      {...data}
      queue={queue}
      queueTruncated={useQueue && queueTruncated}
      date={date}
      historyDateFiltered={!useQueue && ISO.test(rawDate)}
      q={q}
      status={status}
      priceChanges={priceChanges}
      migrationReady={migrationReady}
      migrationFile={migrationFile}
      originReady={originReady}
      superfreteReady={sfConfigured()}
      sandbox={sfSandbox()}
      webhookActive={webhookActive}
    />
    </>
  );
}
