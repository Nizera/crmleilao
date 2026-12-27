"use client";

import Image from "next/image";
import Link from "next/link";
import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import "./collector-profile.css";

export const cosmetics = [
  { slot: "frame", id: "frame-premium", label: "Moldura de membro", reward: "premium-1" },
  { slot: "frame", id: "frame-christmas", label: "Moldura natalina", reward: "free-5" },
  { slot: "glow", id: "christmas-glow", label: "Brilho de Natal", reward: "premium-7" },
  { slot: "badge", id: "seal", label: "Eu faço parte", reward: "free-1" },
  { slot: "title", id: "legendary-title", label: "Colecionador lendário", reward: "premium-9" },
] as const;

export type Appearance = { shareIdentity?:boolean; nickname: string; photo: string; frame: string; badge: string; title: string; glow: string };
const empty: Appearance = { nickname: "", photo: "", frame: "", badge: "", title: "", glow: "" };
type Journey = { plan: "free" | "premium"; xp: number; day: number; completed: string[] };
const start: Journey = { plan: "free", xp: 340, day: 1, completed: ["profile"] };
const initial = { appearance: empty, claimed: ["free-1"], journey: start };
type Synced = {member:boolean; appearance: Partial<Appearance>; owned: string[]; claimed:string[]; journey:Journey};
const Account = createContext<{key:string;name:string;synced?:Synced}>({ key: "", name: "" });
const event = "ocdl-profile-change";

function subscribe(refresh: () => void) {
  window.addEventListener(event, refresh);
  window.addEventListener("storage", refresh);
  return () => {
    window.removeEventListener(event, refresh);
    window.removeEventListener("storage", refresh);
  };
}

function read(raw: string | null) {
  if (!raw) return initial;
  try {
    const { appearance, claimed, journey } = JSON.parse(raw);
    if (!Array.isArray(claimed) || !claimed.every(id => typeof id === "string")) return initial;
    const safe = { ...empty };
    safe.nickname = typeof appearance.nickname === "string" ? appearance.nickname.slice(0, 24) : "";
    safe.photo = /^data:image\/webp;base64,[A-Za-z0-9+/=]+$/.test(appearance.photo) ? appearance.photo : "";
    for (const item of cosmetics) {
      if (claimed.includes(item.reward) && appearance[item.slot] === item.id) safe[item.slot] = item.id;
    }
    const valid = journey && ["free", "premium"].includes(journey.plan) &&
      Number.isInteger(journey.xp) && journey.xp >= 340 && journey.xp <= 1000 &&
      Number.isSafeInteger(journey.day) && journey.day > 0 &&
      Array.isArray(journey.completed) && journey.completed.every((id: unknown) => typeof id === "string");
    return { appearance: safe, claimed, journey: valid ? journey as Journey : start };
  } catch { return initial; }
}

export function CollectorProvider({ id, name, children, synced }: { synced?:Synced; id: string; name: string | null; children: ReactNode }) {
  return <Account.Provider value={{ synced, key: synced ? "" : "ocdl:club-preview:1:" + id, name: name || "Colecionador" }}>{children}</Account.Provider>;
}

export function useCollector() {
  const { key, name, synced } = useContext(Account);
  const raw = useSyncExternalStore(subscribe, () => {
    try { return key ? localStorage.getItem(key) : null; } catch { return null; }
  }, () => null);
  function save(change: Appearance | string | ((current: Journey) => Journey)) {
    try {
      if (!key) return false;
      const current = { ...read(localStorage.getItem(key)) };
      if (typeof change === "function") {
        current.journey = change(current.journey);
      } else if (typeof change === "string") {
        if (!current.claimed.includes(change)) current.claimed = [...current.claimed, change];
      } else {
        current.appearance = change;
      }
      localStorage.setItem(key, JSON.stringify(current));
      window.dispatchEvent(new Event(event));
      return true;
    } catch { return false; }
  }
  const ready = useSyncExternalStore(subscribe, () => true, () => false);
  const state = synced ? { ...synced,appearance:{...empty,...synced.appearance} } : read(raw);
  return { ...state, member:synced?.member??false, live:Boolean(synced), owned:synced?.owned??state.claimed, name, save, enabled: Boolean(key||synced), ready };
}

export function ChristmasSparkles() {
  return <span className="collector-sparkles" aria-hidden="true"><i/><i/><i/><i/></span>;
}

export function CollectorAvatar({ look, name, size }: { look: Appearance; name: string; size: number }) {
  const initials = (look.nickname || name).trim().split(/\s+/).slice(0, 2).map(word => word[0]).join("").toUpperCase();
  return <span aria-hidden="true" className="collector-avatar" data-frame={look.frame} data-glow={!!look.glow}
    style={{ width: size, height: size, fontSize: size * .3 }}>
    <span className="collector-face">{look.photo ? <Image unoptimized src={look.photo} alt="" width={size} height={size} /> : initials}</span>
    {look.frame && <Image className="collector-ring" src={"/club/" + look.frame + ".webp"} width={size} height={size} alt="" />}
    {look.glow && <ChristmasSparkles />}
  </span>;
}

export function CollectorIdentity({ edit = false }: { edit?: boolean }) {
  const { appearance, name, enabled, member } = useCollector();
  if (!enabled) return null;
  return <Link href="/painel/perfil" className="flex items-center gap-3 rounded-xl border bg-card px-4 py-3">
    <span className={member?"rounded-full ring-2 ring-amber-400 ring-offset-2":""}><CollectorAvatar look={appearance} name={name} size={52} /></span>
    <span className="min-w-0 flex-1"><strong className="block truncate text-sm">{appearance.nickname || name}</strong>
      <span className="text-xs text-muted-foreground">{appearance.title ? "Colecionador lendário" : "Colecionador"}</span>{member&&<span className="ml-2 inline-block rounded-full bg-amber-100 px-2 text-xs font-semibold text-amber-950">★ Membro</span>}
    </span>
    {appearance.badge && <Image src="/club/seal.webp" width={38} height={38} alt="Eu faço parte" />}
    <span className="text-xs font-semibold text-ouro-ink">{edit ? "Editar perfil" : "Meu perfil"}</span>
  </Link>;
}
