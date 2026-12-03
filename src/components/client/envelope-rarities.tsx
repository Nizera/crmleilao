import Image from "next/image";

const rarities = [
  { name: "Lilás", image: "lilas" },
  { name: "Bronze", image: "bronze" },
  { name: "Prata", image: "prata" },
  { name: "Dourado", image: "dourado" },
];

export function EnvelopeRarities() {
  return <section className="client-checkout-chances">
    <h3>O que pode vir</h3>
    <ul>{rarities.map(({ name, image }) =>
      <li key={name} data-rarity={name}>
        <Image className="envelope-rarity-icon" src={`/envelopes/rarities/${image}.webp`} width={28} height={28} alt="" unoptimized />
        <span>{name}</span>
      </li>
    )}</ul>
  </section>;
}
