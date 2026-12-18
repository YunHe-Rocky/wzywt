import { performance } from "node:perf_hooks";
import { CRON_HEARTBEAT_KEY, CRON_HEARTBEAT_MAX_AGE_MS, parseCronHeartbeat } from "@/features/cron/heartbeat";
import { getMediaMinimumFreeBytes } from "@/features/media/server/quota";
import { checkAvatarStorageHealth } from "@/features/profile/server/avatar-storage";
import { prisma } from "@/lib/db";
import { redis } from "@/lib/redis";
import { getMediaStorage } from "@/lib/storage";
import { resourceGovernor } from "@/lib/resource-governor";

type State = "ok" | "degraded" | "failed" | "skipped";

// Keep at most one underlying operation per dependency, including after a
// response timed out. A retry storm must not fill the database pool.
export function coalesceProbe<T>(read: () => Promise<T>, maxAgeMs = 750) {
  let pending: Promise<T> | undefined;
  let expiresAt = 0;
  return () => {
    if (!pending || performance.now() >= expiresAt) {
      expiresAt = Infinity;
      pending = Promise.resolve().then(read).finally(() => { expiresAt = performance.now() + maxAgeMs; });
    }
    return pending;
  };
}

async function probe<T>(read: () => Promise<T>, failure: State = "failed"): Promise<{ state: State; value?: T }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const value = await Promise.race([
      read(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("HEALTH_CHECK_TIMEOUT")), 1_800); }),
    ]);
    return { state: "ok", value };
  } catch {
    return { state: failure };
  } finally {
    clearTimeout(timer);
  }
}

const database = coalesceProbe(async () => { await prisma.$queryRaw`SELECT 1`; });
const redisPing = coalesceProbe(async () => {
  if (!redis) throw new Error("REDIS_CLIENT_UNAVAILABLE");
  await redis.ping();
});
const avatars = coalesceProbe(checkAvatarStorageHealth);
const media = coalesceProbe(async () => {
  const storage = getMediaStorage();
  if (!storage.healthCheck) throw new Error("MEDIA_STORAGE_HEALTH_UNSUPPORTED");
  await storage.healthCheck();
  return storage.availableBytes ? storage.availableBytes() : null;
});
const heartbeat = coalesceProbe(async () => {
  const row = await prisma.kvCache.findUnique({ where: { key: CRON_HEARTBEAT_KEY } });
  return row ? parseCronHeartbeat(row.value) : null;
});
const counters = coalesceProbe(async () => Promise.all([
  prisma.mediaUploadReservation.count({ where: { state: "RESERVED", expiresAt: { gt: new Date() } } }),
  prisma.matchRecognition.count({ where: { status: { in: ["QUEUED", "RUNNING"] } } }),
]));

export async function readiness(releaseId: string, detailed: boolean) {
  const needsMedia = process.env.NODE_ENV === "production" || Boolean(process.env.MEDIA_STORAGE_DIR?.trim());
  const needsRedis = process.env.REDIS_REQUIRED === "1";
  const minimum = getMediaMinimumFreeBytes();
  const [db, mediaProbe, avatar, cronProbe, cache, counts] = await Promise.all([
    probe(database),
    needsMedia ? probe(media) : null,
    needsMedia ? probe(avatars) : null,
    process.env.APP_RELEASE_ID?.trim() ? probe(heartbeat) : null,
    process.env.REDIS_URL?.trim() ? probe(redisPing, needsRedis ? "failed" : "degraded") : null,
    detailed ? probe(counters) : null,
  ]);
  const space = mediaProbe?.value ?? null;
  const beat = cronProbe?.value;
  const fresh = beat && beat.releaseId === releaseId && Date.now() - beat.timestamp <= CRON_HEARTBEAT_MAX_AGE_MS;
  const checks = {
    database: db.state,
    mediaStorage: space !== null && space < minimum ? "failed" : mediaProbe?.state ?? "skipped",
    avatarStorage: avatar?.state ?? "skipped",
    cron: !cronProbe ? "skipped" : fresh ? "ok" : "failed",
    redis: cache?.state ?? (needsRedis ? "failed" : "skipped"),
    // Never cache the drain flag, even when reusing successful dependency probes.
    runtime: resourceGovernor.isDraining() ? "failed" : "ok",
  };
  const ok = Object.values(checks).every(state => state !== "failed");
  return {
    ok, releaseId, mode: "readiness", checks,
    ...(detailed ? { metrics: {
      runtime: resourceGovernor.snapshot(), mediaAvailableBytes: space, mediaMinimumFreeBytes: minimum,
      activeMediaReservations: counts?.value?.[0] ?? null,
      activeRecognitions: counts?.value?.[1] ?? null,
    } } : {}),
  };
}
