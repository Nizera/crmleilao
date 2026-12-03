import { redirect } from "next/navigation";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const tab = typeof params.tab === "string" ? params.tab : "";
  const view = ["compras", "figurinhas", "configuracao"].includes(tab) ? tab : "visao-geral";
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (key === "tab" || value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) query.append(key, item);
  }
  redirect(`/admin/pacotinhos/${view}${query.size ? "?" + query : ""}`);
}
