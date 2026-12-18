import { normalizeAuthUsername, normalizeSecurityAnswer } from "@/features/auth/model";
import { checkAttempt, DUMMY_PASSWORD_HASH, validatedPassword } from "@/features/auth/server/credentials";
import { hashPassword, verifyPassword } from "@/lib/auth";
import {
  clearPasswordResetCompletionLimits, clearPasswordResetLimits, consumePasswordResetCompletionLimits,
  consumePasswordResetLimits, createPasswordResetToken, hashPasswordResetToken,
} from "@/lib/auth-rate-limit";
import { prisma } from "@/lib/db";
import { ServiceError } from "@/lib/service-error";

const INVALID_ANSWER = "账号或安全答案错误";
const invalidToken = () => new ServiceError("VALIDATION_ERROR", "重置凭证无效或已过期");

export async function startPasswordReset(body: Record<string, unknown>, ip: string) {
  const username = normalizeAuthUsername(body.username);
  const answer = normalizeSecurityAnswer(body.answer);
  if (!username || !answer) throw new ServiceError("VALIDATION_ERROR", INVALID_ANSWER);
  await checkAttempt(consumePasswordResetLimits(username, ip));
  const user = await prisma.user.findUnique({
    where: { username },
    select: { id: true, securityAnswerHash: true, banned: true, isTemporary: true, deletedAt: true, sessionVersion: true },
  });
  const valid = await verifyPassword(answer, user?.securityAnswerHash ?? DUMMY_PASSWORD_HASH);
  if (!user?.securityAnswerHash || !valid || user.banned || user.isTemporary || user.deletedAt) {
    throw new ServiceError("INVALID_CREDENTIALS", INVALID_ANSWER);
  }
  const token = await createPasswordResetToken(user.id, user.sessionVersion);
  await clearPasswordResetLimits(username, ip);
  return { ok: true, resetToken: token, expiresIn: 600 };
}

export async function completePasswordReset(body: Record<string, unknown>, ip: string) {
  if (typeof body.resetToken !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(body.resetToken)) throw invalidToken();
  const newPassword = validatedPassword(body);
  const tokenHash = hashPasswordResetToken(body.resetToken);
  await checkAttempt(consumePasswordResetCompletionLimits(tokenHash, ip));
  const token = await prisma.passwordResetToken.findUnique({
    where: { tokenHash }, select: { userId: true, expiresAt: true },
  });
  if (!token || token.expiresAt <= new Date()) throw invalidToken();
  const passwordHash = await hashPassword(newPassword);
  await prisma.$transaction(async tx => {
    // All credential writes lock the user first. A concurrent invalidation
    // makes the conditional delete fail and rolls the entire update back.
    const updated = await tx.user.updateMany({
      where: { id: token.userId, deletedAt: null, banned: false, isTemporary: false },
      data: { passwordHash, sessionVersion: { increment: 1 } },
    });
    if (updated.count !== 1) throw invalidToken();
    const consumed = await tx.passwordResetToken.deleteMany({
      where: { tokenHash, userId: token.userId, expiresAt: { gt: new Date() } },
    });
    if (consumed.count !== 1) throw invalidToken();
    await tx.passwordResetToken.deleteMany({ where: { userId: token.userId } });
  });
  await clearPasswordResetCompletionLimits(tokenHash, ip);
  return { ok: true };
}
