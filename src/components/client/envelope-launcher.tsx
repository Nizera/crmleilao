"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Zap, Sparkle } from "lucide-react";
import "./envelope-client.css";

export function EnvelopeLauncher() {
  const pathname = usePathname();
  if (pathname.startsWith("/painel/envelopes") || pathname==="/painel/perfil") return null;
  return <Link prefetch={false} href="/painel/envelopes" className="client-envelope-launcher client-envelope-energy" aria-label="Pacotinhos: abrir catálogo" title="Pacotinhos dos Caras"><span className="client-envelope-aura" aria-hidden="true" /><Zap className="client-envelope-bolt client-envelope-bolt-one" size={19} aria-hidden="true" /><Zap className="client-envelope-bolt client-envelope-bolt-two" size={15} aria-hidden="true" /><Sparkle className="client-envelope-spark client-envelope-spark-one" size={13} aria-hidden="true" /><Sparkle className="client-envelope-spark client-envelope-spark-two" size={9} aria-hidden="true" /><span className="client-envelope-orbit"><Image unoptimized src="/envelopes/envelope-master-v1.webp" width={48} height={72} alt="" /><Image unoptimized className="client-envelope-logo" src="/brand/crest-v2.webp" width={24} height={28} alt="" /></span></Link>;
}
