"use client";

import Image from "next/image";
import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { ChevronRight, Trophy, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { changeShowcase, listShowcases, type Showcase } from "@/app/actions/collector-showcase";
import { CollectorAvatar, cosmetics, useCollector } from "./collector-profile";

function alias(token: string) {
  return token ? "Colecionador #" + token.slice(0, 8).toUpperCase() : "Colecionador";
}

function Portrait({ data, size, photo="" }: { data: Showcase; size: number; photo?:string }) {
  return <CollectorAvatar name={alias(data.token)} size={size}
    look={{ nickname: "", photo, frame: data.frame, glow: data.glow, badge: data.badge, title: data.title }} />;
}

export function ShowcaseCard({ data,photo,nickname }: { data: Showcase;photo?:string;nickname?:string }) {
  const items = cosmetics.filter(item => data[item.slot] === item.id);
  return <div className="overflow-hidden rounded-xl border">
    <div className="flex flex-col items-center gap-2 bg-[#062016] bg-[url('/club/natal-campo.webp')] bg-cover bg-center px-2 py-6 text-white">
      <Portrait data={data} size={90} photo={photo}/>
      <strong>{nickname||alias(data.token)}</strong>
      <span className="text-xs font-semibold text-amber-200">Temporada 01 · Nível {data.level}{data.title && " · Colecionador lendário"}</span>
    </div>
    <div className="grid grid-cols-2 gap-3 bg-card p-4">
      {items.map(item => <div key={item.id} className="flex flex-col items-center gap-1 text-center text-xs font-medium">
        <Image src={"/club/" + item.id + ".webp"} alt="" width={64} height={64} className="size-16 object-contain"/>
        {item.label}
      </div>)}
      {!items.length && <p className="col-span-2 text-center text-xs text-muted-foreground">Nenhum item em destaque.</p>}
    </div>
  </div>;
}

export function ShowcaseSettings({ initial }: { initial: Showcase | null }) {
  const { appearance, journey, ready } = useCollector();
  const [published, setPublished] = useState(initial);
  const [pending, start] = useTransition();
  const data = {
    level: Math.floor(journey.xp / 100),
    frame: appearance.frame === "frame-premium" || appearance.frame === "frame-christmas" ? appearance.frame : "",
    glow: appearance.glow ? "christmas-glow" : "",
    title: appearance.title ? "legendary-title" : "",
    badge: appearance.badge ? "seal" : "",
  } as const;
  function change(visible: boolean) {
    start(async () => {
      try {
        const result = await changeShowcase(visible ? data : null);
        setPublished(result);
        toast.success(result ? "Vitrine atualizada." : "Vitrine ocultada.");
      } catch { toast.error("Não foi possível alterar a vitrine. Tente novamente."); }
    });
  }
  if (!ready) return null;
  return <section id="vitrine" className="grid scroll-mt-20 gap-3 border-t pt-5">
    <h2 className="flex items-center justify-between font-semibold">Vitrine de conquistas
      <span className="text-xs text-muted-foreground">{published ? "Visível no ranking" : "Privada"}</span>
    </h2>
    <p className="text-sm text-muted-foreground">Outros clientes conectados à prévia poderão ver seu nível e os itens equipados que você salvou. A vitrine usa um código aleatório e mantém sua foto e seu apelido em sigilo.</p>
    <ShowcaseCard data={{ ...data, token: published?.token ?? "" }}/>
    {published && <p className="text-xs text-muted-foreground">Para mostrar mudanças no perfil ou no nível, atualize a vitrine. Até lá, os visitantes veem a última versão publicada.</p>}
    <Button disabled={pending} onClick={() => change(true)}>{published ? "Atualizar vitrine" : "Mostrar vitrine no ranking"}</Button>
    {published && <Button variant="outline" disabled={pending} onClick={() => change(false)}>Ocultar vitrine</Button>}
  </section>;
}

export function ShowcaseGallery({ entries }: { entries: Showcase[] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, select] = useState<Showcase | null>(null);
  const [pending, start] = useTransition();
  function visit(token: string) {
    start(async () => {
      try {
        const current = (await listShowcases()).find(item => item.token === token);
        if (!current) {
          toast.info("Esta vitrine não está mais disponível.");
          return;
        }
        select(current);
        dialog.current?.showModal();
      } catch { toast.error("Não foi possível abrir a vitrine."); }
    });
  }
  return <section className="grid gap-3 rounded-xl border bg-card p-4">
    <h2 className="flex items-center gap-2 font-semibold"><Trophy size={18} className="text-ouro-ink"/>Vitrines de conquistas</h2>
    <p className="text-xs text-muted-foreground">Prévia da temporada · {entries.length ? "Toque para visitar um colecionador." : "Seja o primeiro a mostrar suas conquistas."}</p>
    {entries.map(row => <button key={row.token} disabled={pending} onClick={() => visit(row.token)} className="flex items-center gap-3 border-t pt-3 text-left">
      <Portrait data={row} size={44}/>
      <span className="flex-1 text-sm font-semibold">{alias(row.token)}<small className="block text-muted-foreground">Nível {row.level}</small></span>
      <ChevronRight size={16}/>
    </button>)}
    <Link href="/painel/perfil?aba=vitrine" className="text-sm font-semibold text-ouro-ink">Gerenciar minha vitrine →</Link>
    <dialog ref={dialog} aria-label="Vitrine de conquistas" className="fixed inset-0 m-auto w-[min(92vw,380px)] rounded-2xl bg-card p-3 text-foreground backdrop:bg-black/65">
      <button className="ml-auto block p-2" aria-label="Fechar vitrine" onClick={() => dialog.current?.close()}><X size={18}/></button>
      {selected && <ShowcaseCard data={selected}/>}
    </dialog>
  </section>;
}
