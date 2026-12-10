import { notFound } from "next/navigation";
import { getEnvelopeAccess, canUseEnvelopeSimulation } from "@/lib/envelope-access-server";
import Link from "next/link";
import { ClientEnvelopeCollection } from "@/components/client/envelope-collection";
import { EnvelopePanel } from "@/components/client/envelope-panel";
import { requireCustomer } from "@/lib/dal";
import { loadEnvelopePanel } from "@/lib/envelopes-server";

export const metadata = { title: "Pacotinhos", robots: { index: false, follow: false } };
export const instant = false;

export default async function ClientEnvelopesPage({ searchParams }: {
  searchParams: Promise<{ modo?: string }>;
}) {
  const { customer } = await requireCustomer();
  // Acesso e simulação são independentes: em paralelo. allSettled preserva a
  // precedência anterior (sem acesso = notFound, mesmo se a simulação falhar).
  const [accessResult, simulationResult] = await Promise.allSettled([
    getEnvelopeAccess(customer.id),
    canUseEnvelopeSimulation(customer.id),
  ]);
  if (accessResult.status === "rejected") throw accessResult.reason;
  const access = accessResult.value;
  if (!access.allowed) notFound();
  if (simulationResult.status === "rejected") throw simulationResult.reason;
  const mode = (await searchParams).modo;
  const adminSimulation = simulationResult.value;
  const demo = (adminSimulation && !["real","compra"].includes(mode ?? "")) ||
    (process.env.NODE_ENV !== "production" && mode === "teste");

  return <div className="client-envelope-page">
    <div className="client-envelope-page-heading">
      <Link href="/painel">Voltar ao painel</Link>
      <h1>Pacotinhos dos Caras</h1>
    </div>
    {adminSimulation && <nav aria-label="Ambiente dos pacotinhos" className="mb-4 flex gap-4 text-sm"><Link href="/painel/envelopes?modo=teste">Simulação dos ADMs</Link><Link href="/painel/envelopes?modo=real">Compras reais</Link></nav>}
    {demo && <p role="status" className="mb-4 rounded-xl border border-ouro/30 bg-ouro/10 p-3 text-center text-sm">Simulação administrativa. Não gera cobranças, figurinhas físicas, envios, relatórios ou alterações no dashboard. Os resultados ficam apenas neste navegador.</p>}
    {demo
      ? <ClientEnvelopeCollection key={customer.id} customerId={customer.id} administrativeSimulation={adminSimulation} />
      : <EnvelopePanel key={customer.id} customerId={customer.id} initial={await loadEnvelopePanel(customer.id)} />}
  </div>;
}
