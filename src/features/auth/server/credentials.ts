import { normalizeAuthUsername, normalizeSecurityAnswer, passwordValidationError, resolveAuthState, type SessionIdentitySnapshot } from "@/features/auth/model";
import { AuthError, hashPassword, verifyPassword } from "@/lib/auth";
import {
  clearAccountProofLimit, clearLoginLimits, consumeAccountProofLimit, consumeLoginLimits, RateLimitError,
} from "@/lib/auth-rate-limit";
import { prisma } from "@/lib/db";
import { ServiceError } from "@/lib/service-error";

export const DUMMY_PASSWORD_HASH = "$2b$10$MsNZPVWmxNhbIejCi//SReezMPP/CYSvAc2j3z4.K4NFKS3Lf2Ri6";
const INVALID_LOGIN = "用户名或密码错误";

export async function checkAttempt(attempt: Promise<void>) {
  try {
    await attempt;
  } catch (error) {
    if (!(error instanceof RateLimitError)) throw error;
    throw new ServiceError("TOO_MANY_REQUESTS", "尝试次数过多，请稍后再试", { retryAfterSeconds: error.retryAfterSeconds });
  }
}

export async function verifyLogin(body: Record<string, unknown>, ip: string) {
  const username = normalizeAuthUsername(body.username);
  const password = typeof body.password === "string" ? body.password : "";
  if (!username || !password) throw new ServiceError("VALIDATION_ERROR", "请输入有效的用户名和密码");
  if (passwordValidationError(password, 1)) throw new ServiceError("INVALID_CREDENTIALS", INVALID_LOGIN);
  await checkAttempt(consumeLoginLimits(username, ip));
  const user = await prisma.user.findUnique({
    where: { username },
    select: { id: true, username: true, passwordHash: true, role: true, banned: true, isTemporary: true, sessionVersion: true, deletedAt: true },
  });
  const validPassword = await verifyPassword(password, user?.passwordHash ?? DUMMY_PASSWORD_HASH);
  if (!user || !validPassword || user.banned || user.isTemporary || user.deletedAt) {
    throw new ServiceError("INVALID_CREDENTIALS", INVALID_LOGIN);
  }
  await clearLoginLimits(username, ip);
  return { id: user.id, username: user.username, role: user.role, sessionVersion: user.sessionVersion };
}

const identity = {
  id: true, username: true, role: true, banned: true, isTemporary: true, sessionVersion: true, deletedAt: true,
} as const;

export async function currentIdentity(session: SessionIdentitySnapshot) {
  if (!session.userId) return { user: null };
  const user = await prisma.user.findUnique({
    where: { id: session.userId },
    select: { ...identity, securityQuestion: true, avatar: true, gameNickname: true, gameId: true },
  });
  const state = resolveAuthState(session, user);
  if (!state.ok) return state.code === "BANNED" ? { user: null, banned: true } : { user: null };
  if (!user) return { user: null };
  return { user: {
    ...state.user, securityQuestion: user.securityQuestion || null, hasSecurityQuestion: !!user.securityQuestion,
    avatar: user.avatar, gameNickname: user.gameNickname, gameId: user.gameId,
  } };
}

// Load the credential and the session generation together. A proof must only
// authorize a mutation against the generation it was read from.
export async function verifyAccountProof(session: SessionIdentitySnapshot, kind: "password" | "answer", input: unknown) {
  if (!session.userId) throw new AuthError("UNAUTHORIZED");
  const user = await prisma.user.findUnique({
    where: { id: session.userId }, select: { ...identity, passwordHash: true, securityAnswerHash: true },
  });
  const state = resolveAuthState(session, user);
  if (!state.ok) throw new AuthError(state.code);
  if (!user) throw new AuthError("UNAUTHORIZED");
  const answer = kind === "answer";
  const value = answer ? normalizeSecurityAnswer(input) : typeof input === "string" && !passwordValidationError(input, 1) ? input : null;
  if (!value) throw new ServiceError("VALIDATION_ERROR", answer ? "安全答案不能为空且不能超过 72 字节" : "请输入有效的当前密码");
  const expected = answer ? user.securityAnswerHash : user.passwordHash;
  if (!expected) throw new ServiceError("VALIDATION_ERROR", "请先设置安全问题");
  await checkAttempt(consumeAccountProofLimit(user.id));
  if (!await verifyPassword(value, expected)) {
    throw new ServiceError("ACCOUNT_PROOF_DENIED", answer ? "安全答案错误" : "当前密码错误");
  }
  await clearAccountProofLimit(user.id);
  return { id: user.id, sessionVersion: user.sessionVersion };
}

export async function updateCredentials(
  owner: { id: number; sessionVersion: number },
  change: { passwordHash: string } | { securityQuestion: string; securityAnswerHash: string },
) {
  return prisma.$transaction(async tx => {
    const updated = await tx.user.updateMany({
      where: { ...owner, deletedAt: null, banned: false, isTemporary: false },
      data: { ...change, sessionVersion: { increment: 1 } },
    });
    if (updated.count !== 1) throw new AuthError("UNAUTHORIZED");
    await tx.passwordResetToken.deleteMany({ where: { userId: owner.id } });
    return owner.sessionVersion + 1;
  });
}

export function validatedPassword(body: Record<string, unknown>) {
  const password = typeof body.newPassword === "string" ? body.newPassword : "";
  const error = passwordValidationError(password);
  if (error) throw new ServiceError("VALIDATION_ERROR", error);
  if (password !== body.confirmPassword) throw new ServiceError("VALIDATION_ERROR", "两次密码不一致");
  return password;
}

export async function changePassword(session: SessionIdentitySnapshot, body: Record<string, unknown>) {
  if (body.verifyOnly !== undefined && typeof body.verifyOnly !== "boolean") {
    throw new ServiceError("VALIDATION_ERROR", "验证标志无效");
  }
  if (body.verifyOnly && (body.newPassword !== undefined || body.confirmPassword !== undefined)) {
    throw new ServiceError("VALIDATION_ERROR", "验证答案时不能同时提交新密码");
  }
  const owner = await verifyAccountProof(session, "answer", body.answer);
  if (body.verifyOnly) return null;
  return updateCredentials(owner, { passwordHash: await hashPassword(validatedPassword(body)) });
}
