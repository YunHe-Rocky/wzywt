import { NextRequest, NextResponse } from "next/server";
import { getJoinRoomPreview } from "@/features/tournaments/server/room-preview";
import { authenticate } from "@/lib/auth";
import { withRequestCapacity } from "@/lib/request-capacity";
import { tryReadJsonRequest } from "@/lib/request-validation";

export const dynamic = "force-dynamic";

async function handlePOST(req: NextRequest) {
  const auth = await authenticate();
  if (!auth.ok) return NextResponse.json({ error: auth.code === "BANNED" ? "账号已被封禁" : "请先登录" }, { status: auth.code === "BANNED" ? 403 : 401 });
  if (!auth.user.userId) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  const body = await tryReadJsonRequest<{ code?: unknown }>(req);
  if (!body.ok) return body.response;
  const code = typeof body.value.code === "string" ? body.value.code.trim() : "";
  if (!code) return NextResponse.json({ error: "请输入赛事号" }, { status: 400 });

  const preview = await getJoinRoomPreview(auth.user.userId, code);
  if (!preview) return NextResponse.json({ error: "赛事不存在" }, { status: 404 });
  return NextResponse.json(preview);
}

export const POST = withRequestCapacity(handlePOST);
