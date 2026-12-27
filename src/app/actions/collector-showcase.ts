"use server";

import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { requireCustomer } from "@/lib/dal";

// Only the local pass simulator can publish these demonstration rewards.
const directory = join(process.cwd(), "tmp", "club-showcases-s1");
const snapshot = z.object({
  level: z.number().int().min(0).max(10),
  frame: z.enum(["", "frame-premium", "frame-christmas"]),
  glow: z.enum(["", "christmas-glow"]),
  badge: z.enum(["", "seal"]),
  title: z.enum(["", "legendary-title"]),
}).strict();
const entry = snapshot.extend({ token: z.uuid() }).strict();
export type Showcase = z.infer<typeof entry>;

async function ownerFile() {
  if (process.env.NODE_ENV !== "development") throw new Error("Prévia indisponível");
  const { customer } = await requireCustomer();
  return z.uuid().parse(customer.id) + ".json";
}

async function readEntry(file: string) {
  try {
    return entry.parse(JSON.parse(await readFile(join(directory, file), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function myShowcase() {
  return readEntry(await ownerFile());
}

export async function changeShowcase(input: z.infer<typeof snapshot> | null) {
  const file = await ownerFile();
  const path = join(directory, file);
  if (input === null) {
    await rm(path, { force: true });
    return null;
  }
  const data = snapshot.parse(input);
  const record = { ...data, token: (await readEntry(file))?.token ?? randomUUID() };
  await mkdir(directory, { recursive: true });
  const temp = path + "." + randomUUID() + ".tmp";
  await writeFile(temp, JSON.stringify(record), { mode: 0o600 });
  await rename(temp, path);
  return record;
}

export async function listShowcases() {
  await ownerFile();
  const files = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const rows = await Promise.all(files.filter(f => f.endsWith(".json")).map(readEntry));
  return rows.flatMap(row => row ? [row] : []).sort((a,b) => a.token.localeCompare(b.token));
}
