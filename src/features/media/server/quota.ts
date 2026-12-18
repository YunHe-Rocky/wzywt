import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { ServiceError } from "@/lib/service-error";
import { getMediaStorage, type MediaStorage } from "@/lib/storage";

const RESERVATION_TTL_MS = 15 * 60 * 1000;
const MAX_SAFE_QUOTA = Number.MAX_SAFE_INTEGER;

export type MediaUploadKind = "match-screenshot" | "combat-video";

function configuredBytes(name: string, fallback: number): number {
  const value = process.env[name]?.trim();
  if (!value || !/^\d+$/.test(value)) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= MAX_SAFE_QUOTA ? parsed : fallback;
}

function quotaLimits() {
  return {
    userStored: configuredBytes("MEDIA_USER_STORED_QUOTA_BYTES", 2 * 1024 ** 3),
    userDaily: configuredBytes("MEDIA_USER_DAILY_QUOTA_BYTES", 512 * 1024 ** 2),
    globalStored: configuredBytes("MEDIA_GLOBAL_STORED_QUOTA_BYTES", 50 * 1024 ** 3),
    minimumFree: configuredBytes("MEDIA_MIN_FREE_BYTES", 2 * 1024 ** 3),
  };
}

export function getMediaMinimumFreeBytes(): number {
  return quotaLimits().minimumFree;
}

function sumNumber(value: number | bigint | null | undefined): number {
  const number = typeof value === "bigint" ? Number(value) : value ?? 0;
  if (!Number.isSafeInteger(number) || number < 0) throw new ServiceError("SERVICE_UNAVAILABLE", "媒体容量统计超出安全范围");
  return number;
}

function startOfUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

async function checkFilesystemBudget(requestedBytes: number): Promise<void> {
  const storage = getMediaStorage();
  if (!storage.availableBytes) return;
  const available = await storage.availableBytes();
  const minimumFree = quotaLimits().minimumFree;
  if (!Number.isFinite(available) || available < requestedBytes + minimumFree) {
    throw new ServiceError("SERVICE_UNAVAILABLE", "媒体存储剩余空间不足，请联系管理员", {
      code: "MEDIA_LOW_SPACE",
      availableBytes: Number.isFinite(available) ? available : null,
      requiredBytes: requestedBytes + minimumFree,
    });
  }
}

export async function reserveMediaUpload(
  userId: number,
  kind: MediaUploadKind,
  requestedBytes: number,
  now = new Date(),
  ttlMs = RESERVATION_TTL_MS,
): Promise<{ id: string; bytes: number; expiresAt: Date }> {
  if (!Number.isSafeInteger(requestedBytes) || requestedBytes <= 0) {
    throw new ServiceError("VALIDATION_ERROR", "媒体预留大小无效");
  }
  if (!Number.isSafeInteger(ttlMs) || ttlMs < RESERVATION_TTL_MS || ttlMs > 65 * 60 * 1000) {
    throw new ServiceError("VALIDATION_ERROR", "媒体预留有效期无效");
  }
  await checkFilesystemBudget(requestedBytes);
  const limits = quotaLimits();
  const dayStart = startOfUtcDay(now);

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        const activeReservation = { state: "RESERVED", expiresAt: { gt: now } };
        const [
          userScreenshots,
          userVideos,
          allScreenshots,
          allVideos,
          dailyTraffic,
          userReserved,
          allReserved,
        ] = await Promise.all([
          tx.matchScreenshot.aggregate({ where: { uploadedById: userId }, _sum: { size: true } }),
          tx.combatPost.aggregate({ where: { authorId: userId, status: { not: "deleted" } }, _sum: { size: true } }),
          tx.matchScreenshot.aggregate({ _sum: { size: true } }),
          tx.combatPost.aggregate({ where: { status: { not: "deleted" } }, _sum: { size: true } }),
          tx.mediaUploadUsage.aggregate({ where: { userId, createdAt: { gte: dayStart } }, _sum: { bytes: true } }),
          tx.mediaUploadReservation.aggregate({ where: { userId, ...activeReservation }, _sum: { bytes: true } }),
          tx.mediaUploadReservation.aggregate({ where: activeReservation, _sum: { bytes: true } }),
        ]);
        const userStored = sumNumber(userScreenshots._sum.size) + sumNumber(userVideos._sum.size) + sumNumber(userReserved._sum.bytes);
        const globalStored = sumNumber(allScreenshots._sum.size) + sumNumber(allVideos._sum.size) + sumNumber(allReserved._sum.bytes);
        // Include ongoing uploads spanning midnight, then charge their final size at commit.
        const userDaily = sumNumber(dailyTraffic._sum.bytes) + sumNumber(userReserved._sum.bytes);
        const exceeded = [
          { scope: "USER_STORED", current: userStored, limit: limits.userStored },
          { scope: "USER_DAILY", current: userDaily, limit: limits.userDaily },
          { scope: "GLOBAL_STORED", current: globalStored, limit: limits.globalStored },
        ].find(({ current, limit }) => current + requestedBytes > limit);
        if (exceeded) {
          throw new ServiceError("PAYLOAD_TOO_LARGE", "媒体配额不足，无法接受本次上传", {
            code: "MEDIA_QUOTA_EXCEEDED",
            scope: exceeded.scope,
            currentBytes: exceeded.current,
            requestedBytes,
            limitBytes: exceeded.limit,
          });
        }
        const expiresAt = new Date(now.getTime() + ttlMs);
        const reservation = await tx.mediaUploadReservation.create({
          data: { id: randomUUID(), userId, kind, bytes: BigInt(requestedBytes), expiresAt },
          select: { id: true, bytes: true, expiresAt: true },
        });
        return { id: reservation.id, bytes: sumNumber(reservation.bytes), expiresAt: reservation.expiresAt };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      const retry = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034";
      if (!retry) throw error;
    }
  }
  throw new ServiceError("CONFLICT", "媒体配额预留发生并发冲突，请重试");
}

export async function attachMediaReservation(
  reservationId: string,
  userId: number,
  storageKey: string,
  actualBytes: number,
): Promise<void> {
  if (!Number.isSafeInteger(actualBytes) || actualBytes <= 0) throw new ServiceError("VALIDATION_ERROR", "媒体文件大小无效");
  const updated = await prisma.mediaUploadReservation.updateMany({
    where: {
      id: reservationId, userId, state: "RESERVED", storageKey: null,
      bytes: { gte: BigInt(actualBytes) }, expiresAt: { gt: new Date() },
    },
    data: { storageKey, bytes: BigInt(actualBytes) },
  });
  if (updated.count !== 1) throw new ServiceError("CONFLICT", "媒体上传预留已失效或实际大小超出预留");
}

export async function consumeMediaReservation(
  tx: Prisma.TransactionClient,
  reservationId: string,
  userId: number,
  storageKey: string,
  actualBytes: number,
): Promise<void> {
  const now = new Date();
  const removed = await tx.mediaUploadReservation.deleteMany({
    where: { id: reservationId, userId, state: "RESERVED", storageKey, bytes: BigInt(actualBytes), expiresAt: { gt: now } },
  });
  if (removed.count !== 1) throw new ServiceError("CONFLICT", "媒体上传预留已失效，请重新上传");
  await tx.mediaUploadUsage.create({ data: { id: reservationId, userId, bytes: BigInt(actualBytes), createdAt: now } });
}

// Never unlink a file based on a stale read. A publish that already consumed
// the reservation wins. A failed unlink is retried by Cron after the lease.
async function discardReservation(
  reservation: { id: string; storageKey: string | null },
  guard: Prisma.MediaUploadReservationWhereInput,
  now: Date,
  storage?: Pick<MediaStorage, "delete">,
) {
  const where = { ...guard, id: reservation.id, storageKey: reservation.storageKey };
  if (!reservation.storageKey) return (await prisma.mediaUploadReservation.deleteMany({ where })).count === 1;
  const expiresAt = new Date(now.getTime() + 180_000);
  const claimed = await prisma.mediaUploadReservation.updateMany({ where, data: { state: "CLEANUP", expiresAt } });
  if (!claimed.count) return false;
  await (storage ?? getMediaStorage()).delete(reservation.storageKey);
  await prisma.mediaUploadReservation.deleteMany({ where: { id: reservation.id, state: "CLEANUP", expiresAt } });
  return true;
}

export async function releaseMediaReservation(reservationId: string, userId: number): Promise<void> {
  const guard = { id: reservationId, userId, state: "RESERVED" };
  const reservation = await prisma.mediaUploadReservation.findFirst({ where: guard, select: { id: true, storageKey: true } });
  if (reservation) await discardReservation(reservation, guard, new Date());
}

export async function processExpiredMediaReservations(
  storage: Pick<MediaStorage, "delete">,
  now = new Date(),
  limit = 50,
): Promise<{ processed: number; failed: number }> {
  const guard = { state: { in: ["RESERVED", "CLEANUP"] }, expiresAt: { lte: now } };
  const reservations = await prisma.mediaUploadReservation.findMany({
    where: guard,
    orderBy: { expiresAt: "asc" },
    take: Math.max(1, Math.min(200, limit)),
    select: { id: true, storageKey: true },
  });
  let processed = 0;
  let failed = 0;
  for (const reservation of reservations) {
    try {
      if (await discardReservation(reservation, guard, now, storage)) processed++;
    } catch {
      failed++;
    }
  }
  return { processed, failed };
}

