import { SeparationReportView } from "@/components/admin/reports/separation-report-view";
import { requireAdmin } from "@/lib/dal";
import { todayISO } from "@/lib/lots";
import { isIsoDay } from "@/lib/dates";
import { getSeparationReport } from "@/lib/reports-server";
import { canUseReportFunctions } from "@/lib/report-access";

export const metadata = { title: "Relatórios" };

const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? (value[0] ?? "") : (value ?? "");

export default async function RelatoriosPage({
  searchParams,
}: PageProps<"/admin/relatorios">) {
  const { user } = await requireAdmin();

  // `?d=AAAA-MM-DD` permite linkar/direcionar um dia específico; sem isso,
  // abre no dia de hoje.
  const raw = first((await searchParams).d);
  const date = raw && (raw === "all" || isIsoDay(raw)) ? raw : todayISO();
  const report = await getSeparationReport(date);

  return (
    <SeparationReportView initialDate={date} initialReport={report} readOnly={!canUseReportFunctions(user.email)} />
  );
}
