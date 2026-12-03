import { notFound } from "next/navigation";
import { getEnvelopeAccess } from "@/lib/envelope-access-server";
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
  const access = await getEnvelopeAccess(customer.id);
  if (!access.allowed) notFound();
  const mode = (await searchParams).modo;
  const demo = access.pilot_only
    ? mode !== "compra"
    : process.env.NODE_ENV !== "production" && mode === "teste";

  return <div className="client-envelope-page">
    <div className="client-envelope-page-heading">
      <Link href="/painel">Voltar ao painel</Link>
      <h1>Pacotinhos dos Caras</h1>
    </div>
    {access.pilot_only && <nav className="mb-4 flex justify-center gap-4 text-sm" aria-label="Modo dos pacotinhos">
      <Link prefetch={false} href="/painel/envelopes?modo=teste" aria-current={demo ? "page" : undefined} className={demo ? "font-bold underline" : "underline"}>Teste gratuito</Link>
      <Link prefetch={false} href="/painel/envelopes?modo=compra" aria-current={!demo ? "page" : undefined} className={!demo ? "font-bold underline" : "underline"}>Compras reais</Link>
    </nav>}
    {demo && <p role="status" className="mb-4 rounded-xl border border-ouro/30 bg-ouro/10 p-3 text-center text-sm">Teste gratuito com aberturas ilimitadas. As descobertas da simulação ficam salvas neste navegador.</p>}
    {demo
      ? <ClientEnvelopeCollection key={customer.id} customerId={customer.id} />
      : <EnvelopePanel initial={await loadEnvelopePanel(customer.id)} />}
  </div>;
}
