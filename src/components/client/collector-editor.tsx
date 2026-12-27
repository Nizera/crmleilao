"use client";

import {saveCollector} from "@/app/actions/club";
import Image from "next/image";

import { useState, type ChangeEvent } from "react";
import { Camera, Check, LockKeyhole } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ChristmasSparkles, CollectorAvatar, cosmetics, useCollector, type Appearance } from "./collector-profile";

async function squarePhoto(file: File) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 8 * 1024 * 1024)
    throw new Error("Escolha uma foto JPG, PNG ou WebP de até 8 MB.");
  const photo = await createImageBitmap(file);
  try {
    const side = Math.min(photo.width, photo.height);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 320;
    const context = canvas.getContext("2d");
    if (!context) throw new Error();
    context.drawImage(photo, (photo.width-side)/2, (photo.height-side)/2, side, side, 0, 0, 320, 320);
    const url = canvas.toDataURL("image/webp", .88);
    if (!url.startsWith("data:image/webp;")) throw new Error();
    return url;
  } finally { photo.close(); }
}

import {AlbumMedal} from "./album-medal";
export function CollectorEditor({medal}:{medal?:string}={}) {
  const { appearance, name, owned: claimed, save, ready, live } = useCollector();
  const [draft, setDraft] = useState<Appearance | null>(null);
  const [busy, setBusy] = useState(false);
  const look = draft ?? appearance;
  const locked = cosmetics.filter(item => look[item.slot] === item.id && !claimed.includes(item.reward));
  function update(patch: Partial<Appearance>) {
    setDraft(current => ({ ...(current ?? appearance), ...patch }));
  }
  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBusy(true);
    try { update({ photo: await squarePhoto(file) }); }
    catch (error) { toast.error(error instanceof Error && error.message.startsWith("Escolha") ? error.message : "Não foi possível abrir a foto. Tente outra imagem."); }
    finally { setBusy(false); }
  }
  if (!ready) return <p role="status">Carregando perfil…</p>;
  return <div className="grid gap-5">
    <section aria-label="Prévia do perfil" className="flex items-center gap-4 rounded-2xl border border-ouro/40 bg-[#062016] bg-[url('/club/natal-campo.webp')] bg-cover bg-right p-5 text-white">
      <CollectorAvatar look={look} name={name} size={100}/>
      <div className="min-w-0">
        <strong className="block break-words text-lg">{look.nickname.trim() || name}</strong>
        <p className="text-sm text-amber-200">{look.title ? "Colecionador lendário" : "Colecionador"}</p>
        {look.badge && <Image className="mt-1" src="/club/seal.webp" width={46} height={46} alt="Eu faço parte, 4 meses" />}
      </div>
      {medal&&<span className="ml-auto" role="img" aria-label={"Mestre de "+medal}><AlbumMedal name={medal} className="size-14 sm:size-20"/></span>}
    </section>
    <div className="mt-5 grid gap-4">
      {live&&<label className="flex gap-3 text-sm"><input type="checkbox" checked={!!look.shareIdentity} onChange={e=>update({shareIdentity:e.target.checked})}/>Exibir minha foto e meu apelido para outros colecionadores quando a vitrine estiver pública</label>}
    <div className="flex flex-wrap items-center gap-4">
      <label className="flex cursor-pointer items-center gap-2 rounded-lg border px-4 py-2 text-sm font-medium focus-within:ring-2">
        <Camera size={16}/>{busy ? "Preparando…" : look.photo ? "Trocar foto" : "Adicionar foto"}
        <input className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={upload}/>
      </label>
      {look.photo && <button disabled={busy} className="text-sm text-muted-foreground underline" onClick={() => update({ photo: "" })}>Remover foto</button>}
    </div>
    <label className="grid gap-2 text-sm font-medium">Apelido
      <input className="rounded-lg border bg-card px-3 py-2.5" placeholder={name} maxLength={24} value={look.nickname} onChange={e => update({ nickname: e.target.value })}/>
      <span className="text-xs font-normal text-muted-foreground">O nome para envio continua em Meus dados.</span>
    </label>
    <section>
      <div className="flex items-center justify-between"><h2 className="font-semibold">Minha coleção</h2></div>
      <p className="mt-1 text-xs text-muted-foreground">Toque para experimentar. Toque novamente para tirar.</p>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {cosmetics.map(item => {
          const active = look[item.slot] === item.id;
          const owned = claimed.includes(item.reward);
          const [tier, level] = item.reward.split("-");
          return <button key={item.id} aria-pressed={active} onClick={() => update({ [item.slot]: active ? "" : item.id })}
            className="flex flex-col items-center gap-1 rounded-xl border bg-card p-3 text-center aria-pressed:border-ouro aria-pressed:bg-amarelo/10">
            {item.slot === "glow" && active ? <CollectorAvatar look={look} name={name} size={64}/> :
              <span className={item.slot === "glow" ? "collector-glow-sample" : ""}>
                <Image src={"/club/" + item.id + ".webp"} alt="" width={64} height={64} className="size-16 object-contain"/>
                {item.slot === "glow" && <ChristmasSparkles />}
              </span>}
            <strong className="text-xs">{item.label}</strong>
            <span className="mt-auto flex items-center gap-1 text-xs text-muted-foreground">
              {owned ? <Check size={12}/> : <LockKeyhole size={12}/>}
              {owned ? active ? "Selecionado" : "Resgatado" : (tier === "free" ? "Free" : "Premium") + " · Nível " + level}
            </span>
          </button>;
        })}
      </div>
    </section>
    {locked.length > 0 && <div role="status" className="rounded-lg bg-amarelo/10 p-3 text-sm">
      Só para experimentar até o resgate no passe — {locked.map(item => item.label).join(", ")}.
      <button className="mt-2 block font-semibold underline" onClick={() => update(Object.fromEntries(locked.map(item => [item.slot, appearance[item.slot]])))}>Tirar itens bloqueados</button>
    </div>}
    <p className="text-xs text-muted-foreground">{live ? "O nome do cadastro nunca aparece na vitrine." : "Prévia privada. A foto e as escolhas ficam salvas só neste navegador, nesta conta."}</p>
    <div className="flex gap-3">
      <Button className="flex-1" disabled={busy || !draft || !!locked.length} onClick={async () => {
        if(live){
          setBusy(true);
          try{
            if(!await saveCollector({...look,nickname:look.nickname.trim()}))throw new Error();
            setDraft(null);toast.success("Perfil salvo.");
          }catch{toast.error("Não foi possível salvar seu perfil.");}finally{setBusy(false);}
          return;
        }
        if (!save({ ...look, nickname: look.nickname.trim() })) return toast.error("Não foi possível salvar neste navegador.");
        setDraft(null);
        toast.success("Perfil salvo neste navegador.");
      }}>Salvar perfil</Button>
      <Button variant="outline" disabled={busy || !draft} onClick={() => setDraft(null)}>Desfazer</Button>
    </div>
    </div>
  </div>;
}
