import { withRequestCapacity } from "@/lib/request-capacity";
import { NextRequest, NextResponse } from "next/server";
import { resourceScheduler } from "@/features/resource-scheduler/server/registry";
import { booleanQuery, singleQuery } from "@/lib/request-validation";
import { authenticate } from "@/lib/auth";
import { resourceSchedulerErrorResponse } from "@/features/resource-scheduler/server/http";

export const dynamic = "force-dynamic";

async function handleGET(request: NextRequest) {
  try {
    const leaseId = singleQuery(request.nextUrl.searchParams, "leaseId");
    const resource = singleQuery(request.nextUrl.searchParams, "resource");
    if (!leaseId || !resource) return NextResponse.json({ error: "缺少租约或资源参数" }, { status: 400 });
    const refresh = booleanQuery(request.nextUrl.searchParams, "refresh");
    const auth = await authenticate();
    if (!auth.ok && auth.code === "BANNED") return NextResponse.json({ error: "账户已被封禁" }, { status: 403 });
    const actor = auth.ok ? { userId: auth.user.userId } : null;
    return NextResponse.json(await resourceScheduler.getResource(leaseId, resource, actor, refresh));
  } catch (error) {
    return resourceSchedulerErrorResponse(error);
  }
}

export const GET = withRequestCapacity(handleGET);
