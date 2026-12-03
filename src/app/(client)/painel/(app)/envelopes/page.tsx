import { notFound } from "next/navigation";
import { getEnvelopeAccess } from "@/lib/envelope-access-server";
import Link from "next/link";
import { ClientEnvelopeCollection } from "@/components/client/envelope-collection";
import { EnvelopePanel } from "@/components/client/envelope-panel";
import { requireCustomer } from "@/lib/dal";
import { loadEnvelopePanel } from "@/lib/envelopes-server";
export const metadata = { title: "Pacotinhos", robots: { index: false, follow: false } };
export const instant = false;
export default async function ClientEnvelopesPage({searchParams}: {searchParams: Promise<{modo?:string}>}) {
  const { customer } = await requireCustomer();
  if (!(await getEnvelopeAccess(customer.id)).allowed) notFound();
  const demo = process.env.NODE_ENV !== "production" && (await searchParams).modo === "teste";
  return <div className="client-envelope-page"><div className="client-envelope-page-heading"><Link href="/painel">← Voltar ao painel</Link><h1>Pacotinhos dos Caras</h1></div>{demo ? <ClientEnvelopeCollection key={customer.id} customerId={customer.id} /> : <EnvelopePanel initial={await loadEnvelopePanel(customer.id)} />}</div>;
}
