
import { notFound } from "next/navigation";
import { getEnvelopeAccess, canUseEnvelopeSimulation } from "@/lib/envelope-access-server";
import Link from "next/link";
import { BookOpen, ChevronRight, Medal } from "lucide-react";
import { ClientEnvelopeCollection } from "@/components/client/envelope-collection";
import { EnvelopePanel } from "@/components/client/envelope-panel";
import { requireCustomer } from "@/lib/dal";
import { loadActiveEnvelopeCatalogIds, loadEnvelopePanel } from "@/lib/envelopes-server";

export const metadata = { title: "Pacotinhos", robots: { index: false, follow: false } };
export const instant = false;

export default async function ClientEnvelopesPage({ searchParams }: {
  searchParams: Promise<{ modo?: string; edicao?:string }>;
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
  const {modo:mode,edicao}=await searchParams;
  const adminSimulation = simulationResult.value;
  const demo = (adminSimulation && !["real","compra"].includes(mode ?? "")) ||
    (process.env.NODE_ENV !== "production" && mode === "teste");

  return <div className="client-envelope-page">
    <div className="client-envelope-page-heading">
      <Link href="/painel">Voltar ao painel</Link>
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <h1>Pacotinhos dos Caras</h1>
        {!demo && <Link href="/painel/envelopes/album"
          className="group flex min-h-16 items-center gap-3 rounded-xl bg-[#092e25] p-3 text-white transition-colors hover:bg-[#124638] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#b48617] md:min-w-80">
          <span className="relative grid size-10 shrink-0 place-items-center rounded-lg bg-[#f5ce63] text-[#092e25]">
            <BookOpen aria-hidden size={23}/>
            <Medal aria-hidden className="absolute -right-1 -bottom-1 size-5 rounded-full bg-[#092e25] p-0.5 text-[#f5ce63]"/>
          </span>
          <span className="flex-1">
            <strong className="block text-base leading-tight">Meus álbuns e medalhas</strong>
            <span className="mt-1 block text-xs text-emerald-50">Veja quais figurinhas faltam em cada edição</span>
          </span>
          <ChevronRight aria-hidden className="size-5 shrink-0 text-[#f5ce63] motion-safe:transition-transform group-hover:translate-x-0.5"/>
        </Link>}
      </div>
    </div>
    {adminSimulation && <nav aria-label="Ambiente dos pacotinhos" className="mb-4 flex gap-4 text-sm"><Link href="/painel/envelopes?modo=teste">Simulação dos ADMs</Link><Link href="/painel/envelopes?modo=real">Compras reais</Link></nav>}
    {demo && <p role="status" className="mb-4 rounded-xl border border-ouro/30 bg-ouro/10 p-3 text-center text-sm">Simulação administrativa. Não gera cobranças, figurinhas físicas, envios, relatórios ou alterações no dashboard. Os resultados ficam apenas neste navegador.</p>}
    {demo
      ? <ClientEnvelopeCollection key={customer.id} customerId={customer.id} administrativeSimulation={adminSimulation} availablePacks={await loadActiveEnvelopeCatalogIds()} />
      : <EnvelopePanel edition={edicao} key={customer.id} customerId={customer.id} initial={await loadEnvelopePanel(customer.id)} />}
  </div>;
}
