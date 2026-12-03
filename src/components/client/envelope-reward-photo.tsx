"use client";
import Image from "next/image";
import { useState } from "react";
import { envelopeRewardImage } from "@/lib/envelope-reward-image";

export function EnvelopeRewardPhoto({ player, rarity, thumbnail = false, width, height }: {
  player: string; rarity: string; thumbnail?: boolean; width: number; height: number;
}) {
  const source = envelopeRewardImage(player,rarity,thumbnail ? 256 : 640);
  const [loaded,setLoaded] = useState("");
  const [failed,setFailed] = useState("");
  return <>
    <Image unoptimized src={source} width={width} height={height} alt={`${player} · ${rarity}`}
      onLoad={() => {setLoaded(source);setFailed("");}} onError={() => setFailed(source)}
      style={{opacity:loaded === source || failed === source ? 1 : 0}} />
    {loaded !== source && <span className="envelope-photo-status" role="status">
      {failed === source ? "Imagem indisponível" : "Carregando figurinha…"}</span>}
  </>;
}
