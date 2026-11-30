import { withRequestCapacity } from "@/lib/request-capacity";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { authenticate, hashPassword } from "@/lib/auth";
import { getSession } from "@/lib/session";
import { normalizeSecurityAnswer } from "@/features/auth/model";
import { tryReadJsonRequest } from "@/lib/request-validation";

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

async function handleGET(req: NextRequest) {
  const username = req.nextUrl.searchParams.get("username");
  if (!username) {
    return NextResponse.json({ error: "请输入用户名" }, { status: 400 });
  }

  const user = await prisma.user.findUnique({
    where: { username },
    select: { securityQuestion: true },
  });

  if (!user) {
    return NextResponse.json({ error: "用户不存在" }, { status: 404 });
  }

  if (!user.securityQuestion) {
    return NextResponse.json({ error: "该账号未设置安全问题，请联系管理员" }, { status: 400 });
  }

  return NextResponse.json({ question: user.securityQuestion });
}

async function handlePOST(req: NextRequest) {
  const auth = await authenticate();
  if (!auth.ok) return NextResponse.json({ error: auth.code === "BANNED" ? "账户已被封禁" : "请先登录" }, { status: auth.code === "BANNED" ? 403 : 401 });
  const { userId } = auth.user;

  const body = await tryReadJsonRequest<Record<string, unknown>>(req);
  if (!body.ok) return body.response;
  const securityQuestion = typeof body.value.securityQuestion === "string" ? body.value.securityQuestion : "";
  const customQuestion = typeof body.value.customQuestion === "string" ? body.value.customQuestion : "";
  const securityAnswer = normalizeSecurityAnswer(body.value.securityAnswer);

  if (!securityQuestion) return NextResponse.json({ error: "请选择安全问题" }, { status: 400 });
  if (!securityAnswer) return NextResponse.json({ error: "安全答案不能为空且不能超过 72 字节" }, { status: 400 });

  let finalQuestion: string;
  if (securityQuestion === "__custom__") {
    if (!customQuestion || customQuestion.trim().length < 2 || customQuestion.trim().length > 255) {
      return NextResponse.json({ error: "自定义安全问题长度应为 2-255 个字符" }, { status: 400 });
    }
    finalQuestion = customQuestion.trim();
  } else if (!PRESET_QUESTIONS.includes(securityQuestion)) {
    return NextResponse.json({ error: "无效的安全问题" }, { status: 400 });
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

  const session = await getSession();
  session.sessionVersion = updated.sessionVersion;
  await session.save();

  return NextResponse.json({ ok: true, question: finalQuestion });
}

export const GET = withRequestCapacity(handleGET);
export const POST = withRequestCapacity(handlePOST);
