import { z } from "zod";
export const SERVICE_OPERATORS = [...new Set((process.env.CRM_AGENT_OPERATOR_PHONES ?? "").split(",").map(phone => phone.trim()).filter(phone => /^55[1-9]\d{9,10}$/.test(phone)))];
export const serviceActions=["identity","lots","payments","shipments","prizes","access","pending","revenue","customers","customer_count","customer_status","lot_details","raffles","stock","prepare","confirm","cancel_operation","upload","handoff","delivery_ack"] as const;
export const serviceRequestSchema=z.object({
 instance:z.string().min(1).max(80),participant:z.string().regex(/^\d+(?::\d+)?@(s\.whatsapp\.net|lid)$/),participantAlt:z.string().regex(/^\d+(?::\d+)?@(s\.whatsapp\.net|lid)$/).optional(),
 messageId:z.string().regex(/^[\w-]{1,128}$/),action:z.enum(serviceActions),scope:z.enum(["self","admin"]).default("self"),
 from:z.iso.date().nullable().optional(),to:z.iso.date().nullable().optional(),page:z.number().int().min(1).max(1000).default(1),
 status:z.enum(["pending","overdue","paid","posted","delivered"]).nullable().optional(),query:z.string().trim().max(254).default(""),
 operationId:z.uuid().optional(),token:z.string().max(100).optional(),kind:z.enum(["create_lot","edit_lot","cancel_lot","edit_customer","create_raffle","publish_raffle"]).optional(),
 fields:z.record(z.string(),z.unknown()).optional(),mediaId:z.uuid().optional(),base64:z.string().max(4_000_000).optional(),
 deliveryId:z.uuid().optional(),deliveryStatus:z.enum(["sent","uncertain","failed"]).optional(),summary:z.string().trim().max(1000).optional(),
}).strict().refine(v=>!v.from||!v.to||v.from<=v.to,"O início do período deve vir antes do final.");
export type ServiceRequest=z.infer<typeof serviceRequestSchema>;
export type ServiceActor={phone:string|null;role:"admin"|"operator"|"customer"|"visitor";profile:{id:string;name:string|null;role:string}|null;customer:{id:string;name:string|null;phone_e164:string;auth_user_id:string|null}|null;conflict:boolean};
export const lotOperationFields=z.object({customerId:z.uuid().optional(),customerQuery:z.string().trim().max(80).optional(),customerPhone:z.string().max(30).optional(),customerEmail:z.email().max(254).optional(),customerName:z.string().trim().min(1).max(160).optional(),title:z.string().trim().min(1).max(160).optional(),description:z.string().max(1200).optional(),amountCents:z.number().int().min(1).max(999999999).optional(),auctionDate:z.iso.date().optional(),targetId:z.uuid().optional(),code:z.string().trim().max(80).optional(),name:z.string().trim().min(1).max(160).optional(),email:z.email().max(254).optional()}).strict();
export const raffleOperationFields=z.object({title:z.string().trim().max(160).optional(),description:z.string().trim().max(6000).optional(),totalNumbers:z.number().int().min(2).max(10000).optional(),unitCents:z.number().int().positive().max(1000000).optional(),drawRules:z.string().trim().max(2000).optional(),drawMethod:z.enum(["external","federal"]).optional(),selectionMode:z.enum(["both","manual","automatic"]).optional(),shippingDate:z.iso.date().nullable().optional(),prizeTitle:z.string().trim().max(160).optional(),targetId:z.uuid().optional(),query:z.string().max(80).optional()}).strict();
