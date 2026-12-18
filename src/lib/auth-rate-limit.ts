import { createHash, randomBytes } from "crypto";
import { verifiedRequestIp } from "./request-ip";
import { ServiceError } from "./service-error";
export { normalizeRequestIp } from "./request-ip";
import { Prisma } from "@prisma/client";
import { prisma } from "./db";

const WINDOW_MS = 15 * 60 * 1000;
const BLOCK_MS = 15 * 60 * 1000;
const TOKEN_TTL_MS = 10 * 60 * 1000;

export class RateLimitError extends Error {
  constructor(public readonly retryAfterSeconds: number) {
    super("RATE_LIMITED");
    this.name = "RateLimitError";
  }
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function getRequestIp(headers: Headers): string {
  const ip = verifiedRequestIp(headers);
  if (!ip) throw new ServiceError("SERVICE_UNAVAILABLE", "请求入口配置暂不可用，请联系管理员");
  return ip;
}

async function consumeLimit(scope: string, key: string, maxAttempts: number): Promise<void> {
  const keyHash = hash(`${scope}:${key}`);
  let retryAfterSeconds = 0;
  for (let transactionAttempt = 0; transactionAttempt < 3; transactionAttempt++) {
    const now = new Date();
    try {
      retryAfterSeconds = await prisma.$transaction(async (tx) => {
        const record = await tx.authRateLimit.findUnique({
          where: { scope_keyHash: { scope, keyHash } },
        });

        if (record?.blockedUntil && record.blockedUntil > now) {
          return Math.ceil((record.blockedUntil.getTime() - now.getTime()) / 1000);
        }

        const windowExpired = !record || now.getTime() - record.windowStart.getTime() >= WINDOW_MS;
        const attempts = windowExpired ? 1 : record.attempts + 1;
        const blockedUntil = attempts > maxAttempts ? new Date(now.getTime() + BLOCK_MS) : null;

        await tx.authRateLimit.upsert({
          where: { scope_keyHash: { scope, keyHash } },
          create: { scope, keyHash, attempts, windowStart: now, blockedUntil },
          update: {
            attempts,
            windowStart: windowExpired ? now : record.windowStart,
            blockedUntil,
          },
        });

        return blockedUntil ? Math.ceil(BLOCK_MS / 1000) : 0;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      break;
    } catch (error) {
      const retryable = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034";
      if (!retryable || transactionAttempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10 * (transactionAttempt + 1)));
    }
  }

  if (retryAfterSeconds > 0) throw new RateLimitError(retryAfterSeconds);
}

async function recordSuccess(scope: string, key: string, ipScope: string, ip: string) {
  // A successful login must not erase attempts against other users on a shared IP.
  await prisma.$transaction([
    prisma.authRateLimit.deleteMany({ where: { scope, keyHash: hash(scope + ":" + key) } }),
    prisma.authRateLimit.updateMany({
      where: { scope: ipScope, keyHash: hash(ipScope + ":" + ip), attempts: { gt: 0 }, blockedUntil: null },
      data: { attempts: { decrement: 1 } },
    }),
  ]);
}

export async function pruneExpiredAuthRecords(now = new Date()) {
  // Recheck expiry on delete so a newly opened window is never removed.
  const expired = {
    windowStart: { lt: new Date(now.getTime() - WINDOW_MS) },
    OR: [{ blockedUntil: null }, { blockedUntil: { lte: now } }],
  };
  const limits = await prisma.authRateLimit.findMany({ where: expired, select: { id: true }, take: 500 });
  if (limits.length) await prisma.authRateLimit.deleteMany({
    where: { ...expired, id: { in: limits.map(row => row.id) } },
  });
  const tokens = await prisma.passwordResetToken.findMany({
    where: { expiresAt: { lte: now } }, select: { id: true }, take: 500,
  });
  if (tokens.length) await prisma.passwordResetToken.deleteMany({
    where: { expiresAt: { lte: now }, id: { in: tokens.map(row => row.id) } },
  });
}

export async function consumeAccountProofLimit(userId: number): Promise<void> {
  await consumeLimit("account_proof", String(userId), 5);
}

export async function clearAccountProofLimit(userId: number): Promise<void> {
  await prisma.authRateLimit.deleteMany({ where: { scope: "account_proof", keyHash: hash("account_proof:" + userId) } });
}

export async function consumeRoomCodeAttempt(userId: number): Promise<void> {
  try {
    await consumeLimit("room_code", String(userId), 40);
  } catch (error) {
    if (!(error instanceof RateLimitError)) throw error;
    throw new ServiceError("TOO_MANY_REQUESTS", "房间号查询次数过多，请稍后再试", { retryAfterSeconds: error.retryAfterSeconds });
  }
}

export async function consumeQuestionLimit(ip: string): Promise<void> {
  await consumeLimit("question_ip", ip, 20);
}

export async function consumeLoginLimits(username: string, ip: string): Promise<void> {
  await consumeLimit("login_ip", ip, 30);
  await consumeLimit("login_account", username.trim().toLowerCase(), 8);
}

export async function clearLoginLimits(username: string, ip: string): Promise<void> {
  await recordSuccess("login_account", username.trim().toLowerCase(), "login_ip", ip);
}

export async function consumeRegistrationLimits(ip: string): Promise<void> {
  await consumeLimit("registration_ip", ip, 5);
  await consumeLimit("registration_global", "global", 100);
}

export async function consumePasswordResetCompletionLimits(tokenHash: string, ip: string): Promise<void> {
  await consumeLimit("reset_complete_ip", ip, 20);
  await consumeLimit("reset_complete_token", tokenHash, 5);
}

export async function clearPasswordResetCompletionLimits(tokenHash: string, ip: string): Promise<void> {
  await recordSuccess("reset_complete_token", tokenHash, "reset_complete_ip", ip);
}

export async function consumePasswordResetLimits(username: string, ip: string): Promise<void> {
  await consumeLimit("password_reset_ip", ip, 10);
  await consumeLimit("password_reset_account", username.trim().toLowerCase(), 5);
}

export async function clearPasswordResetLimits(username: string, ip: string): Promise<void> {
  await recordSuccess("password_reset_account", username.trim().toLowerCase(), "password_reset_ip", ip);
}

export async function createPasswordResetToken(userId: number, sessionVersion: number): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  await prisma.$transaction(async tx => {
    const owner = await tx.user.findUnique({
      where: { id: userId, sessionVersion, banned: false, isTemporary: false, deletedAt: null }, select: { id: true },
    });
    if (!owner) throw new ServiceError("INVALID_CREDENTIALS", "账号或安全答案错误");
    await tx.passwordResetToken.deleteMany({ where: { userId } });
    await tx.passwordResetToken.create({
      data: { userId, tokenHash: hash(token), expiresAt: new Date(now.getTime() + TOKEN_TTL_MS) },
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  return token;
}

export function hashPasswordResetToken(token: string): string {
  return hash(token);
}
