import { withRequestCapacity } from "@/lib/request-capacity";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { authorizeSuperAdmin } from "@/lib/permissions";
import { queueHeroSync } from "@/features/heroes/server/sync-jobs";
import { singleQuery } from "@/lib/request-validation";
import { apiErrorResponse, respondJson } from "@/lib/api-errors";
import { listHeroes } from "@/features/heroes/server/list";

async function handleGET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  return respondJson(req, "heroes.list", async () => listHeroes({
    roleType: singleQuery(searchParams, "role_type"),
    heroType: singleQuery(searchParams, "hero_type"),
  }));
}

async function handlePOST(req: NextRequest) {
  try {
    const authorization = await authorizeSuperAdmin();
    const userId = authorization.ok ? authorization.user.userId : 0;
    if (!userId) return NextResponse.json({ error: "无权限" }, { status: 403 });
    const progress = await queueHeroSync(userId);
    return NextResponse.json({ ok: true, jobId: progress.jobId, message: progress.message }, { status: 202 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export const GET = withRequestCapacity(handleGET);
export const POST = withRequestCapacity(handlePOST);
