import {
  getAppSettings,
  listPendingInvites,
  listTeam,
  requireAdmin,
} from "@/lib/dal";
import { ConfigView } from "@/components/admin/config/config-view";

export const metadata = { title: "Configuração" };

export default async function ConfiguracaoPage() {
  const { user, profile } = await requireAdmin();
  const canEdit = profile.role === "owner";

  // Convites pendentes trazem o token cru (vira link de acesso ao painel do
  // cliente): só o dono lista. Sem isso, staff/viewer pegariam acesso.
  const [{ settings, ready }, team, invites] = await Promise.all([
    getAppSettings(),
    canEdit ? listTeam().catch(() => null) : Promise.resolve(null),
    canEdit ? listPendingInvites().catch(() => []) : Promise.resolve([]),
  ]);

  return (
    <ConfigView
      selfId={user.id}
      canEdit={canEdit}
      ready={ready}
      settings={settings}
      team={team}
      invites={invites}
    />
  );
}
