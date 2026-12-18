import { withRequestCapacity } from "@/lib/request-capacity";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { getCombatPost, moderateCombatPost } from "@/features/combat-posts/server/service";
import { apiErrorResponse } from "@/lib/api-errors";
import { parseRouteId, readJsonObject, singleQuery } from "@/lib/request-validation";

type Context = { params: Promise<{ postId: string }> };

async function handleGET(request: NextRequest, context: Context) {
  try {
    const { postId } = await context.params;
    return NextResponse.json(await getCombatPost(parseRouteId(postId, "动态 ID"), singleQuery(request.nextUrl.searchParams, "commentCursor")));
  } catch (error) {
    return apiErrorResponse(error);
  }
}

async function handlePATCH(request: NextRequest, context: Context) {
  try {
    const { postId } = await context.params;
    const { action } = await readJsonObject(request, ["action"], 1024);
    return NextResponse.json(await moderateCombatPost(parseRouteId(postId, "动态 ID"), action));
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export const GET = withRequestCapacity(handleGET);
export const PATCH = withRequestCapacity(handlePATCH);
