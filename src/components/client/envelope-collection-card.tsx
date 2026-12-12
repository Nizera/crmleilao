"use client";

import Image from "next/image";
import { useState } from "react";
import { RotateCcw } from "lucide-react";
import { EnvelopeRewardPhoto } from "./envelope-reward-photo";
import { envelopeCardBack } from "@/lib/envelope-collections";

export function EnvelopeCollectionCard({ player, rarity, catalogId, snapshot }: {
  player: string; rarity: string; catalogId?: string | null; snapshot?: { card_back_image?: string } | null;
}) {
  const [back, setBack] = useState(false);
  const label = `Ver ${back ? "frente" : "verso"} de ${player}`;
  const backImage = envelopeCardBack(catalogId, snapshot);
  return <div className="envelope-collection-inspector">
    <button type="button" className="client-envelope-foundPhoto envelope-collection-flip"
      aria-label={label} aria-pressed={back} onClick={() => setBack(value => !value)}>
      <span className="envelope-collection-face" key={back ? "back" : "front"}>
        {back ? <><Image unoptimized src={backImage} alt={`Verso ${catalogId === "natal" ? "natalino " : ""}da carta de ${player}`} width={580} height={824} />
          {backImage === "/envelopes/card-back-v1.webp" && <span className="envelope-collection-back-brand"><Image unoptimized src="/brand/crest-v2.webp" alt="Os Caras das Legends" width={92} height={106} /><span>Os Caras das Legends</span></span>}</>
          : <EnvelopeRewardPhoto player={player} rarity={rarity} thumbnail width={580} height={768} />}
      </span>
    </button>
    <button type="button" className="envelope-collection-turn" aria-label={label} aria-pressed={back}
      onClick={() => setBack(value => !value)}><RotateCcw size={15} aria-hidden="true" />Ver {back ? "frente" : "verso"}</button>
  </div>;
}
