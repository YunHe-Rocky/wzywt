import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { requireAuth } from "@/lib/auth";
import { parseRouteId, readJsonObject } from "@/lib/request-validation";
import { deleteRoom, getRoom, updateRoom } from "@/features/tournaments/server/rooms";

export const dynamic = "force-dynamic";

export const GET = withRequestCapacity(function handleGET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respondJson(request, "tournaments.detail", async () => {
    const { userId } = await requireAuth();
    const id = parseRouteId((await params).id, "赛事 ID");
    return getRoom(id, userId);
  });
});

export const PUT = withRequestCapacity(function handlePUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respondJson(request, "tournaments.update", async () => {
    const { userId } = await requireAuth();
    const id = parseRouteId((await params).id, "赛事 ID");
    return updateRoom(id, userId, await readJsonObject(request, ["name", "deadline", "isPublic", "announcement"], 16_384));
  });
});

export const DELETE = withRequestCapacity(function handleDELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respondJson(request, "tournaments.remove", async () => {
    const actor = await requireAuth();
    return deleteRoom(parseRouteId((await params).id, "赛事 ID"), actor);
  });
});
