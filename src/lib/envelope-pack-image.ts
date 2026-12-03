// Resolve saved order snapshots as well as the current catalog.
export function envelopePackImage(source: string) {
  return source.replace(/^\/envelopes\/(envelope-(?:lendas|estrelas|desafiante)-named-v2)\.png$/, "/envelopes/$1.webp");
}
