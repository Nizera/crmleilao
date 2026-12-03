import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

export type EnvelopeAccess = { allowed: boolean; sales_enabled: boolean; pilot_only: boolean };

export async function getEnvelopeAccess(customerId: string): Promise<EnvelopeAccess> {
  const { data, error } = await createAdminClient().rpc("envelope_customer_access", { p_customer: customerId });
  if (error || !data) throw new Error("Não foi possível conferir o acesso aos pacotinhos.");
  return data as EnvelopeAccess;
}

export async function requireEnvelopeAccess(customerId: string): Promise<EnvelopeAccess> {
  const access = await getEnvelopeAccess(customerId);
  if (!access.allowed) throw new Error("Os pacotinhos ainda não estão disponíveis para sua conta.");
  return access;
}
