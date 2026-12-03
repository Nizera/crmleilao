import { envelopeImage } from "./envelope-images";

export function envelopeRewardImage(player: string, rarity: string, width: 256 | 640 = 640) {
  const image = envelopeImage(player, rarity);
  return image ? `/_next/image?url=${encodeURIComponent(image)}&w=${width}&q=75` : "/envelopes/card-back-v1.webp";
}
