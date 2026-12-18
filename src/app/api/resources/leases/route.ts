import { withRequestCapacity } from "@/lib/request-capacity";
import { NextRequest, NextResponse } from "next/server";
import { authenticate } from "@/lib/auth";
import { tryReadJsonRequest } from "@/lib/request-validation";
import { resourceScheduler } from "@/features/resource-scheduler/server/registry";
import { resourceSchedulerErrorResponse } from "@/features/resource-scheduler/server/http";

export const dynamic = "force-dynamic";

async function handlePOST(request: NextRequest) {
  try {
    const body = await tryReadJsonRequest<{ page?: unknown }>(request, 1024);
    if (!body.ok) return body.response;
    if (typeof body.value.page !== "string") return NextResponse.json({ error: "页面名称无效" }, { status: 400 });
    const auth = await authenticate();
    if (!auth.ok && auth.code === "BANNED") return NextResponse.json({ error: "账户已被封禁" }, { status: 403 });
    return NextResponse.json(await resourceScheduler.acquirePage(body.value.page, auth.ok ? auth.user.userId : null));
  } catch (error) {
    return resourceSchedulerErrorResponse(error);
  }
}

async function handlePATCH(request: NextRequest) {
  try {
    const body = await tryReadJsonRequest<{ leaseId?: unknown }>(request, 1024);
    if (!body.ok) return body.response;
    if (typeof body.value.leaseId !== "string") return NextResponse.json({ error: "租约 ID 无效" }, { status: 400 });
    const auth = await authenticate();
    if (!auth.ok && auth.code === "BANNED") return NextResponse.json({ error: "账户已被封禁" }, { status: 403 });
    const actor = auth.ok ? { userId: auth.user.userId } : null;
    return NextResponse.json({ lease: resourceScheduler.renewLease(body.value.leaseId, actor) });
  } catch (error) {
    return resourceSchedulerErrorResponse(error);
  }
}

async function handleDELETE(request: NextRequest) {
  try {
    const body = await tryReadJsonRequest<{ leaseId?: unknown }>(request, 1024);
    if (!body.ok) return body.response;
    if (typeof body.value.leaseId !== "string") return NextResponse.json({ error: "租约 ID 无效" }, { status: 400 });
    const auth = await authenticate();
    if (!auth.ok && auth.code === "BANNED") return NextResponse.json({ error: "账户已被封禁" }, { status: 403 });
    const actor = auth.ok ? { userId: auth.user.userId } : null;
    resourceScheduler.releaseLease(body.value.leaseId, actor);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return resourceSchedulerErrorResponse(error);
  }
}

export const POST = withRequestCapacity(handlePOST);
export const PATCH = withRequestCapacity(handlePATCH);
export const DELETE = withRequestCapacity(handleDELETE);
