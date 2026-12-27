"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BookOpen, Gavel, Store, Ticket } from "lucide-react";

export function ClientModuleNav({ showAlbum = false }: { showAlbum?: boolean }) {
  const path = usePathname();
  const section = path.startsWith("/painel/envelopes/album") ? "album"
    : path.startsWith("/painel/loja") ? "loja" : path.startsWith("/painel/rifas") ? "rifas" : "leilao";
  const tabs = [
    { id: "leilao", label: "Leilão", href: "/painel", icon: Gavel },
    { id: "loja", label: "Loja", href: "/painel/loja", icon: Store },
    { id: "rifas", label: "Rifas", href: "/painel/rifas", icon: Ticket },
    ...(showAlbum ? [{ id: "album", label: "Álbum", href: "/painel/envelopes/album", icon: BookOpen }] : []),
  ];
  return <nav aria-label="Áreas do aplicativo" className={`mb-5 grid rounded-xl border bg-card p-1 ${showAlbum ? "grid-cols-4 gap-1 sm:gap-2" : "grid-cols-3 gap-2"}`}>
    {tabs.map(t => <Link key={t.id} href={t.href} aria-current={section === t.id ? "page" : undefined}
      className={`flex items-center justify-center rounded-lg font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ouro ${showAlbum ? "min-h-12 flex-col gap-1 text-xs sm:min-h-10 sm:flex-row sm:gap-2 sm:text-sm" : "min-h-10 gap-2 text-sm"} ${section === t.id ? "bg-amarelo text-black" : "text-muted-foreground hover:bg-muted"}`}>
      <t.icon aria-hidden className="size-4" />{t.label}
    </Link>)}
  </nav>;
}
