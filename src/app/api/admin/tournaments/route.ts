import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { requireSuperAdmin } from "@/lib/permissions";
import { listAdminTournaments } from "@/features/admin/server/directory";

export const dynamic = "force-dynamic";

export const GET = withRequestCapacity(function handleGET(request: Request) {
  return respondJson(request, "admin.tournaments.list", async () => {
    await requireSuperAdmin();
    return listAdminTournaments(new URL(request.url).searchParams);
  });
});
