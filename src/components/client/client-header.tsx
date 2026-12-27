"use client";

import Link from "next/link";
import { CollectorAvatar, useCollector } from "./collector-profile";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { useState } from "react";
import { toast } from "sonner";
import {
  Bell,
  Coins,
  History,
  LogOut,
  Monitor,
  Moon,
  Palette,
  Sun,
  UserRound,
} from "lucide-react";

import { customerSignOut } from "@/app/actions/auth";
import {
  markAllNotificationsReadAction,
  markNotificationReadAction,
} from "@/app/actions/notifications";
import { Logo } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { CustomerNotification } from "@/lib/notifications";
import { coinNumber } from "@/lib/store";
import { cn } from "@/lib/utils";

type Props = {
  name: string | null;
  phone: string;
  notifications: CustomerNotification[];
  unreadCount: number;
  caracoins: number | null;
};

function initialsOf(name: string | null) {
  if (!name) return "?";
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");
}

/** "14:32" para hoje; "18/10" para dias anteriores. */
function formatShortTime(iso: string) {
  const date = new Date(iso);
  const sameDay = date.toDateString() === new Date().toDateString();
  if (sameDay) {
    return date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  }
  return date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

/**
 * Top bar do painel: Caracoins disponíveis, notificações e avatar.
 */
export function ClientHeader({
  name,
  phone,
  notifications,
  unreadCount,
  caracoins,
}: Props) {
  const router = useRouter();
  const { appearance, enabled } = useCollector();
  const isStore = usePathname() === "/painel/loja";
  const { setTheme } = useTheme();
  const [markingAll, setMarkingAll] = useState(false);

  const socialCount=notifications.filter(n=>!n.read_at&&n.kind==="social").length;
  const openNotification = async (notification: CustomerNotification) => {
    if (!notification.read_at) {
      const result = await markNotificationReadAction(notification.id);
      if (!result.ok) toast.error(result.error);
    }
    if (notification.href) router.push(notification.href);
    else router.refresh();
  };

  const markAllRead = async () => {
    setMarkingAll(true);
    const result = await markAllNotificationsReadAction();
    setMarkingAll(false);
    if (!result.ok) toast.error(result.error);
    else router.refresh();
  };

  return (
    <header className="sticky top-0 z-40 bg-background/85 pt-[env(safe-area-inset-top,0px)] backdrop-blur-xl after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-linear-to-r after:from-transparent after:via-ouro after:to-transparent after:content-['']">
      <div className={cn("mx-auto flex h-16 w-full items-center gap-2 px-3 sm:gap-3 sm:px-4", isStore ? "max-w-7xl" : "max-w-2xl")}>
        <Link href="/painel" aria-label="Os Caras das Legends — Painel do cliente" className="flex min-w-0 items-center gap-2">
          <Logo className="w-28 sm:w-44" />
        </Link>

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <Link href="/painel/loja" title="Seu saldo disponível de Caracoins" aria-label={caracoins === null ? "Consultar Caracoins na loja" : `${coinNumber(caracoins)} Caracoins disponíveis. Abrir loja.`} className="flex items-center gap-1 rounded-full bg-amarelo/15 px-2 py-1.5 text-ouro-ink sm:px-3">
            <Coins className="size-4 shrink-0" />
            <span className="max-w-12 truncate text-sm sm:max-w-20 font-bold tabular-nums">{caracoins === null ? "—" : coinNumber(caracoins)}</span>
            <span className="hidden text-[10px] font-semibold sm:inline">Caracoins</span>
          </Link>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={
                  unreadCount > 0
                    ? `Notificações (${unreadCount} não lidas)`
                    : "Notificações"
                }
                className="relative text-muted-foreground hover:text-foreground"
              >
                <Bell className="size-5" />
                {unreadCount > 0 && (
                  <span className="absolute top-1 right-1 flex min-w-4 items-center justify-center rounded-full bg-amarelo px-1 text-[9px] font-bold text-[#0a0a0a]">
                    {unreadCount > 9 ? "9+" : unreadCount}
                  </span>
                )}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-80">
              <DropdownMenuLabel>Notificações</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {notifications.length === 0 ? (
                <p className="px-3 py-4 text-center text-xs text-muted-foreground">
                  Nenhuma notificação ainda.
                </p>
              ) : (
                <div className="max-h-80 overflow-y-auto">
                  {notifications.map((notification) => (
                    <DropdownMenuItem
                      key={notification.id}
                      className="flex flex-col items-start gap-0.5"
                      onSelect={() => void openNotification(notification)}
                    >
                      <span
                        className={cn(
                          "flex w-full items-center gap-2",
                          !notification.read_at && "font-semibold",
                        )}
                      >
                        {!notification.read_at && (
                          <span className="size-1.5 shrink-0 rounded-full bg-amarelo" />
                        )}
                        <span className="truncate text-sm">{notification.title}</span>
                        <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">
                          {formatShortTime(notification.created_at)}
                        </span>
                      </span>
                      {notification.body && (
                        <span className="line-clamp-2 w-full text-xs text-muted-foreground">
                          {notification.body}
                        </span>
                      )}
                    </DropdownMenuItem>
                  ))}
                </div>
              )}
              {unreadCount > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    disabled={markingAll}
                    className="justify-center text-xs"
                    onSelect={() => void markAllRead()}
                  >
                    Marcar todas como lidas
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Menu da conta"
                className="rounded-full"
              >
                {enabled ? <CollectorAvatar look={appearance} name={name || "Cliente"} size={36} /> : <span className="flex size-8 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">
                  {initialsOf(name)}
                </span>}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel>
                <div className="truncate">{appearance.nickname || name || "Cliente"}</div>
                <div className="truncate text-xs font-normal text-muted-foreground">
                  {phone}
                </div>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              {enabled && <DropdownMenuItem asChild>
                <Link href="/painel/perfil"><UserRound />Meu perfil {socialCount>0&&<span className="rounded-full bg-amber-300 px-2 text-black">{socialCount}</span>}</Link>
              </DropdownMenuItem>}
              <DropdownMenuItem asChild>
                <Link href="/painel/cadastro">
                  <UserRound />
                  Meus dados
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link href="/painel/historico">
                  <History />
                  Histórico
                </Link>
              </DropdownMenuItem>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <Palette />
                  Tema
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuItem onClick={() => setTheme("light")}>
                    <Sun />
                    Claro
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setTheme("dark")}>
                    <Moon />
                    Escuro
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setTheme("system")}>
                    <Monitor />
                    Sistema
                  </DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => void customerSignOut()}>
                <LogOut />
                Sair
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </header>
  );
}
