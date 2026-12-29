import { listCatalogAlerts, listCatalogMovements, listCatalogStock, listLotsInCustomerBoxes, listMovements, listStock, requireAdmin } from "@/lib/dal";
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
  const catalogFormato = first(params.formato) === "gold_crumple" || first(params.t) === "catalogo-gold"
    ? "gold_crumple" : first(params.formato) === "legends" || first(params.t) === "variedades" ? "legends" : "prizm";
  const rawTab = ["movimentos", "caixas", "catalogo", "catalogo-gold", "variedades"].includes(first(params.t)) ? first(params.t) : "saldo";
  const tab = rawTab === "catalogo" && catalogFormato === "gold_crumple" ? "catalogo-gold" : rawTab;
  const catalogQuery = first(params.q);
  const catalogTipo = first(params.tipo);

  const isCatalogTab = tab === "catalogo" || tab === "catalogo-gold" || tab === "variedades";
  const [stock, movements, movedLots, catalog, catalogAlerts, catalogMovements] = await Promise.all([
    listStock(),
    listMovements({ page }),
    tab === "caixas"
      ? listLotsInCustomerBoxes(boxesPage)
      : Promise.resolve({ rows: [], total: 0, page: 1, pageSize: 25 }),
    isCatalogTab
      ? listCatalogStock({ query: catalogQuery, tipo: catalogTipo, formato: catalogFormato, page: Math.max(1, Number(first(params.cp)) || 1) })
      : Promise.resolve({ rows: [], total: 0, page: 1, pageSize: 60 }),
    isCatalogTab ? listCatalogAlerts() : Promise.resolve([]),
    isCatalogTab ? listCatalogMovements() : Promise.resolve([]),
  ]);

  return <StockView stock={stock} movements={movements} movedLots={movedLots} catalog={catalog} catalogQuery={catalogQuery} catalogTipo={catalogTipo} catalogFormato={catalogFormato} tab={tab} catalogAlerts={catalogAlerts} catalogMovements={catalogMovements} />;
}
