import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import type { MediaStorage } from "@/lib/storage";
import { processExpiredMediaReservations } from "./quota";

const CLEANUP_PREFIX = "media_cleanup:";

export async function queueMediaCleanup(storageKey: string, reason: string, db: Pick<typeof prisma, "kvCache"> = prisma) {
  const key = CLEANUP_PREFIX + createHash("sha256").update(storageKey).digest("hex").slice(0, 48);
  const value = JSON.stringify({ storageKey, reason, queuedAt: new Date().toISOString() });
  await db.kvCache.upsert({ where: { key }, create: { key, value }, update: { value } });
  return { key, storageKey };
}

export async function finishMediaCleanup(storage: Pick<MediaStorage, "delete">, job: { key: string; storageKey: string }) {
  try {
    await storage.delete(job.storageKey);
    await prisma.kvCache.deleteMany({ where: { key: job.key } });
    return true;
  } catch {
    // The durable job remains available to Cron, including after a crash.
    return false;
  }
}

export async function deleteOrQueueMedia(
  storage: MediaStorage,
  storageKey: string,
  reason: string,
): Promise<void> {
  try {
    await storage.delete(storageKey);
  } catch {
    await queueMediaCleanup(storageKey, reason);
  }
}

export async function processPendingMediaCleanup(
  storage: MediaStorage,
  limit = 50,
): Promise<{ processed: number; failed: number; expiredReservations: number }> {
  const expired = await processExpiredMediaReservations(storage, new Date(), limit);
  const jobs = await prisma.kvCache.findMany({
    where: { key: { startsWith: CLEANUP_PREFIX } },
    orderBy: { key: "asc" },
    take: Math.max(1, Math.min(limit, 200)),
  });
  let processed = 0;
  let failed = 0;
  for (const job of jobs) {
    try {
      const parsed = JSON.parse(job.value) as { storageKey?: unknown };
      if (typeof parsed.storageKey !== "string") throw new Error("INVALID_CLEANUP_JOB");
      if (await finishMediaCleanup(storage, { key: job.key, storageKey: parsed.storageKey })) processed++;
      else failed++;
    } catch {
      failed += 1;
    }
  }
  return { processed, failed: failed + expired.failed, expiredReservations: expired.processed };
}
