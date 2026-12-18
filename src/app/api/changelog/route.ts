import { withRequestCapacity } from "@/lib/request-capacity";
import { respondJson } from "@/lib/api-errors";
import { publishedChangelog } from "@/features/announcements/server/service";
import { singleQuery } from "@/lib/request-validation";

export const dynamic = "force-dynamic";

export const GET = withRequestCapacity(function handleGET(request: Request) {
  return respondJson(request, "changelog.read", async () => {
    return publishedChangelog(singleQuery(new URL(request.url).searchParams, "slug"));
  });
});
