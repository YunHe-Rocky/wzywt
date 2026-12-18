import { withRequestCapacity } from "@/lib/request-capacity";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { isMatchSide } from "@/features/matches/model";
import { createTacticLayer, getTacticRoom, initializeOwnTacticLayer } from "@/features/tactics/server/service";
import { apiErrorResponse } from "@/lib/api-errors";
import { parseRouteId, readJsonObject } from "@/lib/request-validation";
import { ServiceError } from "@/lib/service-error";

type Context = { params: Promise<{ id: string; matchId: string; side: string }> };

async function parseContext(context: Context) {
  const params = await context.params;
  if (!isMatchSide(params.side)) throw new ServiceError("VALIDATION_ERROR", "战术阵营无效");
  return { tournamentId: parseRouteId(params.id, "赛事 ID"), matchId: parseRouteId(params.matchId, "比赛 ID"), side: params.side };
}

async function handleGET(_request: NextRequest, context: Context) {
  try {
    const ids = await parseContext(context);
    return NextResponse.json(await getTacticRoom(ids.tournamentId, ids.matchId, ids.side));
  } catch (error) {
    return apiErrorResponse(error);
  }
}

async function handlePOST(request: NextRequest, context: Context) {
  try {
    const ids = await parseContext(context);
    const input = await readJsonObject(request, ["action", "name", "description", "startTime", "endTime"], 8192);
    if ("action" in input && (input.action !== "initialize" || Object.keys(input).length !== 1)) {
      throw new ServiceError("VALIDATION_ERROR", "初始化图层只能单独提交 initialize 操作");
    }
    const layer = input.action === "initialize"
      ? await initializeOwnTacticLayer(ids.tournamentId, ids.matchId, ids.side)
      : await createTacticLayer(ids.tournamentId, ids.matchId, ids.side, input);
    return NextResponse.json({ layer }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export const GET = withRequestCapacity(handleGET);
export const POST = withRequestCapacity(handlePOST);
