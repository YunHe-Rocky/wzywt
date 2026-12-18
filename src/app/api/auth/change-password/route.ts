import { withRequestCapacity } from "@/lib/request-capacity";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { authenticate, hashPassword, verifyPassword } from "@/lib/auth";
import { getSession } from "@/lib/session";
import { normalizeSecurityAnswer, passwordValidationError } from "@/features/auth/model";
import { tryReadJsonRequest } from "@/lib/request-validation";

async function handlePOST(req: NextRequest) {
  const auth = await authenticate();
  if (!auth.ok) return NextResponse.json({ error: auth.code === "BANNED" ? "账户已被封禁" : "请先登录" }, { status: auth.code === "BANNED" ? 403 : 401 });
  const { userId } = auth.user;

  const body = await tryReadJsonRequest<Record<string, unknown>>(req, 4096);
  if (!body.ok) return body.response;
  const answer = normalizeSecurityAnswer(body.value.answer);
  const newPassword = typeof body.value.newPassword === "string" ? body.value.newPassword : "";
  const confirmPassword = typeof body.value.confirmPassword === "string" ? body.value.confirmPassword : "";
  const verifyOnly = body.value.verifyOnly === true;

  if (!answer) {
    return NextResponse.json({ error: "安全答案不能为空且不能超过 72 字节" }, { status: 400 });
  }

  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return NextResponse.json({ error: "用户不存在" }, { status: 404 });

  if (!user.securityAnswerHash) {
    return NextResponse.json({ error: "请先设置安全问题" }, { status: 400 });
  }

  const valid = await verifyPassword(answer.trim(), user.securityAnswerHash);
  if (!valid) {
    return NextResponse.json({ error: "安全答案错误" }, { status: 403 });
  }

  // verifyOnly: only check answer, don't change password (for two-step modal)
  if (verifyOnly) {
    return NextResponse.json({ ok: true, verified: true });
  }

  if (!newPassword || !confirmPassword) {
    return NextResponse.json({ error: "请填写所有字段" }, { status: 400 });
  }

  const passwordError = passwordValidationError(newPassword);
  if (passwordError) {
    return NextResponse.json({ error: passwordError }, { status: 400 });
  }

  if (newPassword !== confirmPassword) {
    return NextResponse.json({ error: "两次密码不一致" }, { status: 400 });
  }

  const passwordHash = await hashPassword(newPassword);
  const updated = await prisma.user.update({
    where: { id: userId },
    data: { passwordHash, sessionVersion: { increment: 1 } },
    select: { sessionVersion: true },
  });

  // 当前设备继续登录，其他设备的旧 Session 立即失效。
  const session = await getSession();
  session.sessionVersion = updated.sessionVersion;
  await session.save();

  return NextResponse.json({ ok: true });
}

export const POST = withRequestCapacity(handlePOST);
