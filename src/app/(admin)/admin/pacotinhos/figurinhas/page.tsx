import EnvelopeAdminPage from "@/components/admin/envelope-admin-page";

export const metadata = { title: "Figurinhas distribuídas · Pacotinhos" };
export const instant = false;

export default function Page({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <EnvelopeAdminPage view="figurinhas" searchParams={searchParams} />;
}
