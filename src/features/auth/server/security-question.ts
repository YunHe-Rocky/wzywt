import { verifyAccountProof, updateCredentials } from "@/features/auth/server/credentials";
import { prisma } from "@/lib/db";
import { hashPassword } from "@/lib/auth";
import { consumeQuestionLimit, RateLimitError } from "@/lib/auth-rate-limit";
import { type SessionIdentitySnapshot, PRESET_QUESTIONS, normalizeAuthUsername, normalizeSecurityAnswer } from "@/features/auth/model";
import { ServiceError } from "@/lib/service-error";

export async function lookupQuestion(username: unknown, ip: string) {
  const normalized = normalizeAuthUsername(username);
  if (!normalized) throw new ServiceError("VALIDATION_ERROR", "请输入有效的用户名");
  try {
    await consumeQuestionLimit(ip);
  } catch (error) {
    if (!(error instanceof RateLimitError)) throw error;
    throw new ServiceError("TOO_MANY_REQUESTS", "查询次数过多，请稍后再试", { retryAfterSeconds: error.retryAfterSeconds });
  }
  const user = await prisma.user.findUnique({
    where: { username: normalized },
    select: { securityQuestion: true, banned: true, deletedAt: true, isTemporary: true },
  });
  if (!user?.securityQuestion || user.deletedAt || user.banned || user.isTemporary) {
    throw new ServiceError("NOT_FOUND", "该账号无法通过安全问题找回，请联系管理员");
  }
  return { question: user.securityQuestion };
}

export async function setSecurityQuestion(session: SessionIdentitySnapshot, body: Record<string, unknown>) {
  const securityQuestion = typeof body.securityQuestion === "string" ? body.securityQuestion : "";
  const customQuestion = typeof body.customQuestion === "string" ? body.customQuestion : "";
  const securityAnswer = normalizeSecurityAnswer(body.securityAnswer);

  if (!securityQuestion) throw new ServiceError("VALIDATION_ERROR", "请选择安全问题");
  if (!securityAnswer) throw new ServiceError("VALIDATION_ERROR", "安全答案不能为空且不能超过 72 字节");

  let finalQuestion: string;
  if (securityQuestion === "__custom__") {
    if (!customQuestion || customQuestion.trim().length < 2 || customQuestion.trim().length > 255) {
      throw new ServiceError("VALIDATION_ERROR", "自定义安全问题长度应为 2-255 个字符");
    }
    finalQuestion = customQuestion.trim();
  } else if (!PRESET_QUESTIONS.includes(securityQuestion)) {
    throw new ServiceError("VALIDATION_ERROR", "无效的安全问题");
  } else {
    finalQuestion = securityQuestion;
  }

  const owner = await verifyAccountProof(session, "password", body.currentPassword);
  const sessionVersion = await updateCredentials(owner, {
    securityQuestion: finalQuestion,
    securityAnswerHash: await hashPassword(securityAnswer),
  });
  return { question: finalQuestion, sessionVersion };
}
