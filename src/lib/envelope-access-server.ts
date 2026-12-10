import "server-only";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";

export type EnvelopeAccess = { allowed: boolean; sales_enabled: boolean; pilot_only: boolean };

// cache(): layout (launcher) e página de envelopes pedem o mesmo acesso na
// mesma requisição; sem isso são 2 RPCs idênticas por navegação.
export const getEnvelopeAccess = cache(async (customerId: string): Promise<EnvelopeAccess> => {
  const { data, error } = await createAdminClient().rpc("envelope_customer_access", { p_customer: customerId });
  if (error || !data) throw new Error("Não foi possível conferir o acesso aos pacotinhos.");
  return data as EnvelopeAccess;
});

export async function requireEnvelopeAccess(customerId: string): Promise<EnvelopeAccess> {
  const access = await getEnvelopeAccess(customerId);
  if (!access.allowed) throw new Error("Os pacotinhos ainda não estão disponíveis para sua conta.");
  return access;
}

// Only the explicitly authorized test accounts can reach browser-only simulation.
export const canUseEnvelopeSimulation = cache(async (customerId: string): Promise<boolean> => {
  const {data,error} = await createAdminClient().from("envelope_pilot_customers")
    .select("customer_id").eq("customer_id",customerId).maybeSingle();
  if (error) throw new Error("Não foi possível conferir a autorização de teste.");
  return !!data;
});
