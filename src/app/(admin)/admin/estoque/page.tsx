import { listCatalogStock, listLotsInCustomerBoxes, listMovements, listStock, requireAdmin } from "@/lib/dal";
import { StockView } from "@/components/admin/stock/stock-view";

export const metadata = { title: "Estoque" };

const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? (value[0] ?? "") : (value ?? "");

export default async function EstoquePage({
  searchParams,
}: PageProps<"/admin/estoque">) {
  await requireAdmin();

  const params = await searchParams;
  const page = Math.max(1, Number(first(params.p)) || 1);
  const boxesPage = Math.max(1, Number(first(params.bp)) || 1);
  const tab = ["movimentos", "caixas", "catalogo"].includes(first(params.t)) ? first(params.t) : "saldo";
  const catalogQuery = first(params.q);
  const catalogTipo = first(params.tipo);

  const [stock, movements, movedLots, catalog] = await Promise.all([
    listStock(),
    listMovements({ page }),
    tab === "caixas"
      ? listLotsInCustomerBoxes(boxesPage)
      : Promise.resolve({ rows: [], total: 0, page: 1, pageSize: 25 }),
    tab === "catalogo"
      ? listCatalogStock({ query: catalogQuery, tipo: catalogTipo, page: Math.max(1, Number(first(params.cp)) || 1) })
      : Promise.resolve({ rows: [], total: 0, page: 1, pageSize: 60 }),
  ]);

  return <StockView stock={stock} movements={movements} movedLots={movedLots} catalog={catalog} catalogQuery={catalogQuery} catalogTipo={catalogTipo} tab={tab} />;
}
