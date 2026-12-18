import { prisma } from "@/lib/db";
import { pagination, singleQuery } from "@/lib/request-validation";
import { ServiceError } from "@/lib/service-error";
import { requireSuperAdmin } from "@/lib/permissions";

export async function listAdminCombatPosts(params: URLSearchParams) {
  await requireSuperAdmin();
  const query = singleQuery(params, "q")?.trim() || "";
  const status = singleQuery(params, "status");
  if (query.length > 128) throw new ServiceError("VALIDATION_ERROR", "搜索词不能超过 128 个字符");
  if (status && status !== "published" && status !== "hidden") throw new ServiceError("VALIDATION_ERROR", "动态状态无效");
  const { page: requested } = pagination(params, 12);
  const where = {
    status: status === "published" || status === "hidden" ? status : { in: ["published", "hidden"] },
    ...(query ? { OR: [{ title: { contains: query } }, { author: { username: { contains: query } } }] } : {}),
  };
  const total = await prisma.combatPost.count({ where });
  const totalPages = Math.max(1, Math.ceil(total / 12));
  const page = Math.min(totalPages, requested);
  const posts = await prisma.combatPost.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * 12, take: 12,
    select: { id: true, title: true, status: true, size: true, createdAt: true, author: { select: { username: true } }, _count: { select: { likes: true, comments: { where: { status: "active" } } } } },
  });
  return { posts, page, total, totalPages };
}
