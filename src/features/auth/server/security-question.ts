import { prisma } from "@/lib/db";
import { hashPassword } from "@/lib/auth";
import { consumeQuestionLimit, RateLimitError } from "@/lib/auth-rate-limit";
import { normalizeAuthUsername, normalizeSecurityAnswer } from "@/features/auth/model";
import { ServiceError } from "@/lib/service-error";

const PRESET_QUESTIONS = [
  "你的出生城市是？",
  "你母亲的名字是？",
  "你父亲的名字是？",
  "你第一只宠物的名字是？",
  "你最喜欢的电影角色是？",
  "你的小学名称是？",
  "你最好的朋友的名字是？",
  "你的座右铭是？",
];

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

export async function setSecurityQuestion(userId: number, body: Record<string, unknown>) {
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

  const securityAnswerHash = await hashPassword(securityAnswer.trim());

  const updated = await prisma.user.update({
    where: { id: userId },
    data: {
      securityQuestion: finalQuestion,
      securityAnswerHash,
      sessionVersion: { increment: 1 },
    },
    select: { sessionVersion: true },
  });

  return { question: finalQuestion, sessionVersion: updated.sessionVersion };
}
