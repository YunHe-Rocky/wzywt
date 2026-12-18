import { NextResponse } from "next/server";
import { currentIdentity, verifyAccountProof } from "@/features/auth/server/credentials";
import { resourceScheduler } from "@/features/resource-scheduler/server/registry";
import { deleteUserAndOwnedTournaments } from "@/features/users/server/deleteUser";
import { apiErrorResponse, respondJson } from "@/lib/api-errors";
import { withRequestCapacity } from "@/lib/request-capacity";
import { readJsonObject } from "@/lib/request-validation";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

async function handleGET(request: Request) {
  try {
    // 旧标签的延迟响应不能清除其他标签刚写入的登录 Cookie。
    return NextResponse.json(await currentIdentity(await getSession()), {
      headers: { "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate", "Pragma": "no-cache", "Expires": "0" },
    });
  } catch (error) {
    return apiErrorResponse(error, { request, useCase: "auth.me" });
  }
}

function handleDELETE(request: Request) {
  return respondJson(request, "auth.delete", async () => {
    const session = await getSession();
    const { answer } = await readJsonObject(request, ["answer"]);
    const owner = await verifyAccountProof(session, "answer", answer);
    const deletion = await deleteUserAndOwnedTournaments(owner.id, owner.sessionVersion);
    resourceScheduler.releaseUserLeases(owner.id);
    session.destroy();
    return { ok: true, accountState: deletion.mode };
  });
}

export const GET = withRequestCapacity(handleGET);
export const DELETE = withRequestCapacity(handleDELETE);
