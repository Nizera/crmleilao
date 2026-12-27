import {clubEnabled,clubState} from "@/lib/club-server";
import { CollectorProvider } from "@/components/client/collector-profile";
import { getEnvelopeAccess } from "@/lib/envelope-access-server";
import { EnvelopeLauncher } from "@/components/client/envelope-launcher";
import { Suspense } from "react";
import {MarketingPreferencesLink} from "@/components/client/marketing-preferences-link";
import { connection } from "next/server";
import {
  countCustomerUnreadNotifications,
  listCustomerNotifications,
  requireCustomer,
} from "@/lib/dal";
import { ClientHeader } from "@/components/client/client-header";
import { ClientBottomNav } from "@/components/client/client-bottom-nav";
import { getCustomerCaracoinsBalance } from "@/lib/loyalty";
import { ClientModuleNav } from "@/components/client/client-module-nav";

// Rotas autenticadas leem cookies() na request e não entram no shell estático.
export const instant = false;

export default async function ClientLayout({
  children,
}: LayoutProps<"/painel">) {
  await connection();
  const { customer } = await requireCustomer();


  const panel = (
    <div className="flex min-h-svh flex-col">
      <Suspense fallback={<div role="status" aria-label="Carregando cabeçalho" className="sticky top-0 z-40 h-[calc(4rem+env(safe-area-inset-top,0px))] shrink-0 animate-pulse border-b bg-background" />}>
        <CustomerPanelHeader customer={customer} />
      </Suspense>
      <main className="mx-auto w-full max-w-2xl has-[.store-page]:max-w-7xl flex-1 px-4 pb-24 pt-6">
        <Suspense fallback={<ClientModuleNav />}>
          <CustomerModules customerId={customer.id} />
        </Suspense>
        {(customer.warning_count??0)>0&&<aside role="status" className="mb-4 rounded-xl border border-amber-400/50 bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950/30 dark:text-amber-100"><strong>Você tem {customer.warning_count} de 3 advertências.</strong><p>Lotes cancelados por falta de pagamento após o prazo de pagamento geram uma advertência por dia de leilão, independentemente da quantidade de lotes. Na terceira, seu acesso será bloqueado até a equipe liberar.</p></aside>}
        {children}
        <footer className="mt-10 border-t border-ouro/20 pt-4 text-center text-xs text-muted-foreground">
          Os Caras das Legends · Leilão diário de colecionáveis
        <div className="mt-3"><MarketingPreferencesLink/></div></footer>
      </main>
      <ClientBottomNav />
      <Suspense fallback={null}><EnvelopeEntry customerId={customer.id} /></Suspense>
    </div>
  );
  if(clubEnabled){
    const state=await clubState().catch(()=>null);
    if(!state)return panel;
    return <CollectorProvider key={customer.id} id={customer.id} name={customer.name} synced={{
      member:state.member, appearance:state.profile?.appearance??{}, owned:state.owned, claimed:state.claims.map(c=>String(c.reward)),
      journey:{plan:state.premium?"premium":"free",xp:state.xp,completed:state.completed,day:1}
    }}>{panel}</CollectorProvider>;
  }
  return process.env.NODE_ENV === "production" ? panel : (
    <CollectorProvider key={customer.id} id={customer.id} name={customer.name}>{panel}</CollectorProvider>
  );
}

async function CustomerPanelHeader({ customer }: { customer: { id: string; name: string | null; phone_e164: string } }) {
  const [notifications, unreadCount, caracoins] = await Promise.all([
    listCustomerNotifications(customer.id),
    countCustomerUnreadNotifications(customer.id),
    getCustomerCaracoinsBalance(customer.id),
  ]);

  return <ClientHeader name={customer.name} phone={customer.phone_e164} notifications={notifications} unreadCount={unreadCount} caracoins={caracoins} />;
}

async function canViewEnvelopes(customerId: string) {
  try { return (await getEnvelopeAccess(customerId)).allowed; }
  catch { return false; }
}

async function CustomerModules({ customerId }: { customerId: string }) {
  return <ClientModuleNav showAlbum={await canViewEnvelopes(customerId)} />;
}

async function EnvelopeEntry({ customerId }: { customerId: string }) {
  return await canViewEnvelopes(customerId) ? <EnvelopeLauncher /> : null;
}
