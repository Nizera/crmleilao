const standardPacks = {
  lendas: { image: "/envelopes/envelope-lendas-named-v2.png", name: "Lendas", price: "59,90", players: ["Cristiano Ronaldo", "Lionel Messi", "Lamine Yamal", "Kylian Mbappé", "Erling Haaland", "Jude Bellingham", "Vinícius Júnior"], chances: [45, 35, 14, 6] },
  estrelas: { image: "/envelopes/envelope-estrelas-named-v2.png", name: "Estrelas", price: "44,90", players: ["Mohamed Salah", "Florian Wirtz", "Federico Valverde", "Achraf Hakimi", "Luis Díaz", "Luka Modrić", "Alphonso Davies"], chances: [50, 33, 12, 5] },
  desafiante: { image: "/envelopes/envelope-desafiante-named-v2.png", name: "Desafiante", price: "34,90", players: ["Heung-min Son", "Christian Pulisic", "Cody Gakpo", "Jérémy Doku", "Moisés Caicedo", "Raúl Jiménez"], chances: [60, 30, 8, 2] },
} as const;
export const packs = {
  ...standardPacks,
  "ano-novo": { image:"/envelopes/envelope-ano-novo-2027.png", name:"Ano Novo das Legends", price:"35,00", players:[], chances:[] },
  natal: { image: "/envelopes/envelope-natal-named-v2.webp", name: "Natal das Legends", price: "25,00", players: ["Cristiano Ronaldo","Lionel Messi","Lamine Yamal","Kylian Mbappé","Erling Haaland","Jude Bellingham","Vinícius Júnior","Mohamed Salah","Florian Wirtz","Federico Valverde","Achraf Hakimi","Luis Díaz","Luka Modric","Alphonso Davies","Heung-min Son","Christian Pulisic","Cody Gakpo","Jérémy Doku","Moisés Caicedo","Raúl Jiménez"], chances: [45,35,15,5] },
} as const;
export type Pack = keyof typeof packs;

export function drawEnvelopeReward(pack: Pack, random: () => number = Math.random) {
  if(pack==="ano-novo") throw new Error("Reserva de teste ausente.");
  const selected = packs[pack];
  const draw = random() * 100;
  let cumulative = 0;
  const index = selected.chances.findIndex(chance => {
    cumulative += chance;
    return draw < cumulative;
  });
  return {
    player: selected.players[Math.floor(random() * selected.players.length)],
    rarity: ["Lilás", "Bronze", "Prata", "Dourada"][index],
  };
}
