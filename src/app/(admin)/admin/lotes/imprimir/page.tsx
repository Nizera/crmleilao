import Link from "next/link";

import { AutoPrint } from "@/components/admin/lots/auto-print";
import { Button } from "@/components/ui/button";
import { listLotItemQty, listLotsByIds, listLotsPage, requireAdmin } from "@/lib/dal";
import { isIsoDay, spDayOf, spTimeOf } from "@/lib/dates";
import { parseLotRange } from "@/lib/lot-filters";
import { groupLotsForPrint } from "@/lib/lots-print";
import {
  formatBRL,
  formatDateBR,
  LOT_STATUSES,
  LOT_STATUS_LABELS,
  type Lot,
  type LotStatus,
} from "@/lib/lots";

export const metadata = { title: "Lotes · Imprimir tudo" };

const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? (value[0] ?? "") : (value ?? "");

const VALID_STATUS: string[] = ["all", ...LOT_STATUSES];

/** "15/12/2026 00:00" a partir do datetime-local do filtro. */
const rangeLabel = (value: string) =>
  value ? `${formatDateBR(value.slice(0, 10))} ${value.slice(11, 16)}` : "";

/**
 * Impressão de TODOS os lotes do filtro aplicado na tela de Lotes — não só
 * a página visível. Agrupado por cliente (ordem alfabética), tudo de cada
 * cliente junto, com subtotal por cliente e total geral.
 */
export default async function LotesImprimirPage({
  searchParams,
}: PageProps<"/admin/lotes/imprimir">) {
  await requireAdmin();

  const params = await searchParams;
  const q = first(params.q);
  const rawStatus = first(params.status) || "all";
  const status = VALID_STATUS.includes(rawStatus) ? rawStatus : "all";
  const range = parseLotRange(first(params.from), first(params.to));
  const rawShipping = first(params.shipping);
  const shippingDate = isIsoDay(rawShipping) ? rawShipping : "";
  const withVoucher = first(params.voucher) === "1";
  // Modo selecionados: ids marcados nos checkboxes da tela de Lotes.
  const selectedIds = first(params.ids)
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean)
    .slice(0, 1000);

  // Mesma consulta da listagem, paginando até esgotar o filtro.
  const lots: Lot[] = [];
  let total = 0;
  if (selectedIds.length > 0) {
    lots.push(...(await listLotsByIds(selectedIds)));
    total = lots.length;
  } else if (!range.error) {
    for (let page = 1; page <= 500; page += 1) {
      const result = await listLotsPage({
        q,
        status: status as LotStatus | "all",
        page,
        pageSize: 100,
        startUtc: range.startUtc,
        endUtc: range.endUtc,
        shippingDate,
        withVoucher,
      });
      total = result.total;
      lots.push(...result.rows);
      if (result.rows.length < 100 || lots.length >= total) break;
    }
  }
  const qtyByLot = await listLotItemQty(lots.map((lot) => lot.id));
  const { groups, grossCents, discountCents, netCents } =
    groupLotsForPrint(lots);

  const filters: string[] = [];
  if (selectedIds.length > 0)
    filters.push(`${lots.length} lote(s) selecionado(s) na tela de Lotes`);
  if (range.from && range.to)
    filters.push(
      `Cadastro de ${rangeLabel(range.from)} até ${rangeLabel(range.to)} (horário de São Paulo)`,
    );
  if (status !== "all")
    filters.push(`Status: ${LOT_STATUS_LABELS[status as LotStatus]}`);
  if (q.trim()) filters.push(`Busca: “${q.trim()}”`);
  if (withVoucher) filters.push("Somente com voucher");
  if (shippingDate)
    filters.push(`Envio previsto: ${formatDateBR(shippingDate)}`);
  const filterLabel = filters.length ? filters.join(" · ") : "Sem filtro";

  const now = new Date();
  const printedAt = `${formatDateBR(spDayOf(now))} às ${spTimeOf(now)}`;

  const backParams = new URLSearchParams();
  if (q.trim()) backParams.set("q", q.trim());
  if (status !== "all") backParams.set("status", status);
  if (range.from) backParams.set("from", range.from);
  if (range.to) backParams.set("to", range.to);
  if (shippingDate) backParams.set("shipping", shippingDate);
  if (withVoucher) backParams.set("voucher", "1");
  const backHref = `/admin/lotes${backParams.size ? `?${backParams}` : ""}`;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-4 p-4 md:p-6 print:max-w-none print:gap-2 print:p-0">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Button asChild variant="outline">
          <Link href={backHref}>← Voltar aos lotes</Link>
        </Button>
        <AutoPrint />
      </div>

      <header className="border-b pb-3 print:pb-2">
        <h1 className="text-xl font-semibold tracking-tight print:text-lg">
          Lotes — Os Caras das Legends
        </h1>
        <p className="mt-1 text-sm print:text-xs">
          {selectedIds.length > 0 ? filterLabel : `Filtro aplicado: ${filterLabel}`}
        </p>
        <p className="text-sm text-muted-foreground print:text-xs print:text-black">
          {lots.length} {lots.length === 1 ? "lote" : "lotes"} ·{" "}
          {groups.length} {groups.length === 1 ? "cliente" : "clientes"} ·
          impresso em {printedAt}
        </p>
      </header>

      {range.error ? (
        <p role="alert" className="text-sm text-destructive">
          {range.error} Volte e ajuste o período antes de imprimir.
        </p>
      ) : lots.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nenhum lote corresponde ao filtro aplicado.
        </p>
      ) : (
        <>
          {groups.map((group) => (
            <section key={group.customerId} className="break-inside-avoid-page">
              <h2 className="mt-4 flex flex-wrap items-baseline justify-between gap-2 bg-muted/50 px-2 py-1.5 text-sm font-semibold print:mt-3 print:bg-transparent print:px-0 print:py-1">
                <span>
                  {group.name}
                  {group.phone && (
                    <span className="ml-2 font-normal text-muted-foreground print:text-black">
                      {group.phone}
                    </span>
                  )}
                </span>
                <span className="font-normal">
                  {group.lots.length}{" "}
                  {group.lots.length === 1 ? "lote" : "lotes"}
                </span>
              </h2>
              <table className="w-full border-collapse text-sm print:text-xs">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground print:text-black">
                    <th className="py-1 pr-2 font-medium">Código</th>
                    <th className="py-1 pr-2 font-medium">Cadastro</th>
                    <th className="py-1 pr-2 font-medium">Lote</th>
                    <th className="py-1 pr-2 text-right font-medium">
                      Figurinhas
                    </th>
                    <th className="py-1 pr-2 text-right font-medium">
                      Arrematado
                    </th>
                    <th className="py-1 pr-2 text-right font-medium">
                      Desconto
                    </th>
                    <th className="py-1 pr-2 text-right font-medium">Líquido</th>
                    <th className="py-1 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {group.lots.map((lot) => {
                    const net = Number(lot.arremate_value ?? 0);
                    const discount = Number(lot.discount_amount ?? 0);
                    const qty = qtyByLot.get(lot.id);
                    return (
                      <tr key={lot.id} className="border-b border-border/60 align-top">
                        <td className="py-1 pr-2 font-mono text-xs">{lot.code}</td>
                        <td className="whitespace-nowrap py-1 pr-2 tabular-nums">
                          {formatDateBR(spDayOf(lot.created_at))}{" "}
                          {spTimeOf(lot.created_at)}
                        </td>
                        <td className="py-1 pr-2">{lot.title}</td>
                        <td className="whitespace-nowrap py-1 pr-2 text-right tabular-nums">
                          {qty ? `${qty} un.` : "—"}
                        </td>
                        <td className="whitespace-nowrap py-1 pr-2 text-right tabular-nums">
                          {formatBRL(net + discount)}
                        </td>
                        <td className="whitespace-nowrap py-1 pr-2 text-right tabular-nums">
                          {discount > 0 ? `−${formatBRL(discount)}` : "—"}
                        </td>
                        <td className="whitespace-nowrap py-1 pr-2 text-right font-medium tabular-nums">
                          {formatBRL(net)}
                        </td>
                        <td className="whitespace-nowrap py-1">
                          {LOT_STATUS_LABELS[lot.status]}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 font-semibold">
                    <td colSpan={4} className="py-1.5 pr-2 text-right">
                      Subtotal — {group.name}
                    </td>
                    <td className="whitespace-nowrap py-1.5 pr-2 text-right tabular-nums">
                      {formatBRL(group.grossCents / 100)}
                    </td>
                    <td className="whitespace-nowrap py-1.5 pr-2 text-right tabular-nums">
                      {group.discountCents > 0
                        ? `−${formatBRL(group.discountCents / 100)}`
                        : "—"}
                    </td>
                    <td className="whitespace-nowrap py-1.5 pr-2 text-right tabular-nums">
                      {formatBRL(group.netCents / 100)}
                    </td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </section>
          ))}

          <footer className="mt-6 border-t-2 pt-3 print:mt-4">
            <p className="flex flex-wrap items-baseline justify-between gap-2 text-base font-semibold print:text-sm">
              <span>
                Total geral · {lots.length}{" "}
                {lots.length === 1 ? "lote" : "lotes"} · {groups.length}{" "}
                {groups.length === 1 ? "cliente" : "clientes"}
              </span>
              <span className="tabular-nums">
                {discountCents > 0 && (
                  <span className="mr-3 text-sm font-normal">
                    Arrematado {formatBRL(grossCents / 100)} · Desconto −
                    {formatBRL(discountCents / 100)} ·{" "}
                  </span>
                )}
                Líquido {formatBRL(netCents / 100)}
              </span>
            </p>
          </footer>
        </>
      )}
    </div>
  );
}
