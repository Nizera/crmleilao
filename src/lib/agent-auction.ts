import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { brazilianCustomerPhoneCandidates } from "./phone";

export function agentAuthorized(received: string | null, secret: string | undefined): boolean {
  if (!secret || secret.length < 32 || !received) return false;
  const hash = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(hash(received), hash(`Bearer ${secret}`));
}

const jid = z.string().regex(/^\d+(?::\d+)?@(s\.whatsapp\.net|lid)$/);
export const agentLotSchema = z.object({
  instance: z.string().min(1).max(80),
  groupJid: z.string().regex(/^\d+(?:-\d+)?@g\.us$/),
  id: z.string().regex(/^[\w-]{1,64}$/),
  title: z.string().min(1).max(160),
  description: z.string().max(4000).optional(),
  number: z.number().int().positive().optional(),
  status: z.enum(["scheduled", "opening", "open", "closing", "review", "closed", "interrupted", "cancelled"]),
  startsAt: z.iso.datetime({ offset: true }),
  openedAt: z.iso.datetime({ offset: true }).optional(),
  cutoff: z.iso.datetime({ offset: true }).optional(),
  startCents: z.number().int().positive().max(999999999),
  incrementCents: z.number().int().positive().max(999999999),
  programId:z.uuid().optional(), programLotId:z.uuid().optional(),
  buyNowCents:z.number().int().positive().nullable().optional(),
  closedAt:z.iso.datetime({offset:true}).optional(), closeReason:z.enum(["time","buy_now"]).optional(),
  imagePath:z.string().regex(/^(agent|programming)\/[\w-]+\/[\w.-]+$/).optional(),
  winner: z.object({
    cents: z.number().int().positive().max(999999999),
    participant: jid,
    participantAlt: jid.optional(),
    offeredCents:z.number().int().positive().max(999999999).optional(),
  }).strict().nullable(),
  imageBase64: z.string().max(4_000_000).optional(),
  pollIssues: z.number().int().nonnegative().max(1000).optional(),
  leaderLabel: z.string().max(40).nullable().optional(),
}).strict().superRefine((lot, context) => {
  if(Boolean(lot.programId)!==Boolean(lot.programLotId))context.addIssue({code:"custom",message:"Vínculo incompleto da programação."});
  if (lot.status === "closed" && !lot.openedAt) {
    context.addIssue({ code: "custom", message: "Closed lot needs opening time", path: ["openedAt"] });
  }
});

export function agentWinnerCandidates(winner: z.infer<typeof agentLotSchema>["winner"]): string[] {
  if (!winner) return [];
  const phones = [winner.participant, winner.participantAlt]
    .filter((value): value is string => Boolean(value?.endsWith("@s.whatsapp.net")))
    .map(value => brazilianCustomerPhoneCandidates("+" + value.replace(/:\d+@/, "@").split("@")[0]));
  if (phones.length === 2 && !phones[0].some(phone => phones[1].includes(phone))) return [];
  return phones[0] ?? [];
}

export const agentCustomerSchema = z.object({
  instance: z.string().min(1).max(80),
  participant: jid,
  participantAlt: jid.optional(),
  topic: z.enum(["lots", "payments", "prizes"]),
}).strict();
