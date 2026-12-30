// Resolve saved order snapshots as well as the current catalog.
export function envelopePackImage(source: string) {
  return source.replace(/^\/envelopes\/(envelope-(?:lendas|estrelas|desafiante)-named-v2)\.png$/, "/envelopes/$1.webp");
}

// Arts that already carry the pack name printed on them must not receive
// the studio's drawn title/crest overlay on top of the artwork.
export function envelopePackArtworkHasPrintedName(source: string) {
  return source.includes("-named-v2.") || source.includes("/envelopes/envelope-ano-novo-");
}
