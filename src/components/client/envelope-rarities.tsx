import { Crown, Gem, Medal, Star } from "lucide-react";

const rarities = [
  { name: "Lilás", icon: Gem },
  { name: "Bronze", icon: Medal },
  { name: "Prata", icon: Star },
  { name: "Dourado", icon: Crown },
];

export function EnvelopeRarities() {
  return <section className="client-checkout-chances">
    <h3>O que pode vir</h3>
    <ul>{rarities.map(({ name, icon: Icon }) =>
      <li key={name} data-rarity={name}><Icon size={19} aria-hidden="true" /><span>{name}</span></li>
    )}</ul>
  </section>;
}
