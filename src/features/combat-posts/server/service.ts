import { Prisma } from "@prisma/client";
import { isCombatModerationAction, parseByteRange } from "@/features/combat-posts/model";
import type { StreamedCombatVideo } from "@/features/combat-posts/server/upload";
import { consumeMediaReservation } from "@/features/media/server/quota";
import { finishMediaCleanup, queueMediaCleanup } from "@/features/media/server/storage-cleanup";
import { getMatchVisibility } from "@/features/matches/visibility";
import { pagination, parseRouteId } from "@/lib/request-validation";
import { requireAuth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { PermissionError } from "@/lib/permissions";
import { ServiceError } from "@/lib/service-error";
import { getMediaStorage } from "@/lib/storage";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseText(value: unknown, label: string, min: number, max: number): string {
  if (typeof value !== "string") throw new ServiceError("VALIDATION_ERROR", `${label}格式错误`);
  const text = value.trim();
  if (text.length < min || text.length > max) throw new ServiceError("VALIDATION_ERROR", `${label}长度应为 ${min}-${max} 字`);
  return text;
}

function parseOptionalId(value: unknown, label: string): number | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 2_147_483_647) return value;
  if (typeof value !== "string") throw new ServiceError("VALIDATION_ERROR", `${label}无效`);
  return parseRouteId(value, label);
}

export async function resolveCombatPostLink(
  tx: Pick<Prisma.TransactionClient, "tournament" | "internalMatch">,
  user: { userId: number; role: string },
  input: Record<string, unknown>,
) {
  const matchId = parseOptionalId(input.matchId, "比赛 ID");
  const tournamentId = parseOptionalId(input.tournamentId, "赛事 ID");
  if (matchId !== null) {
    const match = await tx.internalMatch.findUnique({
      where: { id: matchId },
      select: {
        tournamentId: true, status: true,
        players: { where: { memberId: user.userId }, select: { memberId: true, side: true } },
        tournament: { select: { admins: { where: { userId: user.userId }, select: { role: true } } } },
      },
    });
    if (!match || !getMatchVisibility(user, match).canViewArchive) {
      throw new ServiceError("NOT_FOUND", "关联比赛不存在或不可见");
    }
    if (match.status !== "SUBMITTED") throw new ServiceError("BUSINESS_VALIDATION_FAILED", "只能关联已正式提交的比赛");
    if (tournamentId !== null && tournamentId !== match.tournamentId) throw new ServiceError("VALIDATION_ERROR", "比赛与赛事不匹配");
    return { tournamentId: match.tournamentId, matchId };
  }
  if (tournamentId !== null) {
    const room = await tx.tournament.findFirst({
      where: {
        id: tournamentId,
        ...(user.role === "admin" ? {} : { OR: [
          { isPublic: true },
          { players: { some: { userId: user.userId } } },
          { admins: { some: { userId: user.userId, role: { in: ["owner", "co_owner"] } } } },
        ] }),
      },
      select: { id: true },
    });
    if (!room) throw new ServiceError("NOT_FOUND", "关联赛事不存在或不可见");
  }
  return { tournamentId, matchId };
}

export async function createCombatPost(
  input: unknown,
  media: StreamedCombatVideo,
  user: { userId: number },
) {
  try {
    if (!isRecord(input)) throw new ServiceError("VALIDATION_ERROR", "动态数据格式错误");
    const title = parseText(input.title, "标题", 2, 128);
    const content = parseText(input.content, "正文", 2, 10_000);
    return await prisma.$transaction(async (tx) => {
      // The account or its permissions may have changed during a long upload.
      const actor = await requireAuth(tx);
      if (actor.userId !== user.userId) throw new PermissionError();
      const { tournamentId, matchId } = await resolveCombatPostLink(tx, actor, input);
      const post = await tx.combatPost.create({
        data: {
          tournamentId,
          matchId,
          authorId: user.userId,
          title,
          content,
          videoStorageKey: media.key,
          originalFilename: media.originalFilename,
          mimeType: media.mimeType,
          size: media.size,
          sha256: media.sha256,
        },
        select: { id: true, title: true, status: true, createdAt: true },
      });
      await consumeMediaReservation(tx, media.reservationId, user.userId, media.key, media.size);
      return post;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    // The caller releases any unconsumed reservation, which owns the staged file.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      throw new ServiceError("CONFLICT", "关联记录正在更新，请稍后重试");
    }
    throw error;
  }
}

export async function listCombatPosts(params: URLSearchParams) {
  const user = await requireAuth();
  const pageSize = 12;
  const { page, skip } = pagination(params, pageSize);
  const where = user.role === "admin" ? { status: { in: ["published", "hidden"] } } : { status: "published" };
  const [posts, total] = await Promise.all([
    prisma.combatPost.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip,
      take: pageSize,
      select: {
        id: true,
        title: true,
        content: true,
        status: true,
        matchId: true,
        tournamentId: true,
        mimeType: true,
        createdAt: true,
        author: { select: { id: true, username: true, avatar: true } },
        likes: { where: { userId: user.userId }, select: { id: true } },
        _count: { select: { likes: true, comments: { where: { status: "active" } } } },
      },
    }),
    prisma.combatPost.count({ where }),
  ]);
  return {
    posts: posts.map(({ likes, ...post }) => ({ ...post, likedByMe: likes.length > 0, videoUrl: `/api/combat-posts/${post.id}/video` })),
    page,
    pageSize,
    total,
    totalPages: Math.ceil(total / pageSize),
  };
}

export async function getCombatPost(postId: number, cursorValue?: unknown) {
  const user = await requireAuth();
  const post = await prisma.combatPost.findUnique({
    where: { id: postId },
    select: {
      id: true,
      title: true,
      content: true,
      status: true,
      matchId: true,
      tournamentId: true,
      mimeType: true,
      createdAt: true,
      updatedAt: true,
      authorId: true,
      author: { select: { id: true, username: true, avatar: true } },
      likes: { where: { userId: user.userId }, select: { id: true } },

      _count: { select: { likes: true, comments: { where: { status: "active" } } } },
    },
  });
  if (!post || post.status === "deleted" || post.status === "deleting") throw new ServiceError("NOT_FOUND", "动态不存在");
  if (post.status !== "published" && user.role !== "admin" && post.authorId !== user.userId) throw new ServiceError("NOT_FOUND", "动态不存在");
  const cursor = parseOptionalId(cursorValue, "评论游标");
  const rows = await prisma.combatPostComment.findMany({
    where: { postId, status: "active" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    take: 21,
    select: { id: true, content: true, createdAt: true, updatedAt: true, authorId: true, author: { select: { id: true, username: true, avatar: true } } },
  });
  const hasMore = rows.length > 20;
  const comments = rows.slice(0, 20);
  const { likes, ...rest } = post;
  return {
    post: { ...rest, comments, likedByMe: likes.length > 0, videoUrl: `/api/combat-posts/${post.id}/video` },
    commentPage: { hasMore, nextCursor: hasMore ? comments.at(-1)?.id ?? null : null },
    access: { canModerate: user.role === "admin", canEditOwnComments: true },
  };
}

async function requirePublishedPost(postId: number) {
  const post = await prisma.combatPost.findUnique({ where: { id: postId }, select: { id: true, status: true } });
  if (!post) throw new ServiceError("NOT_FOUND", "动态不存在");
  if (post.status !== "published") throw new ServiceError("CONFLICT", "动态当前不可互动");
  return post;
}

export async function likeCombatPost(postId: number) {
  const user = await requireAuth();
  await requirePublishedPost(postId);
  try {
    await prisma.combatPostLike.create({ data: { postId, userId: user.userId } });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
  }
  return { liked: true, count: await prisma.combatPostLike.count({ where: { postId } }) };
}

export async function unlikeCombatPost(postId: number) {
  const user = await requireAuth();
  await prisma.combatPostLike.deleteMany({ where: { postId, userId: user.userId } });
  return { liked: false, count: await prisma.combatPostLike.count({ where: { postId } }) };
}

export async function createCombatPostComment(postId: number, input: unknown) {
  const user = await requireAuth();
  await requirePublishedPost(postId);
  if (!isRecord(input)) throw new ServiceError("VALIDATION_ERROR", "评论数据格式错误");
  const content = parseText(input.content, "评论", 1, 1000);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        const post = await tx.combatPost.findUnique({ where: { id: postId }, select: { status: true } });
        if (!post) throw new ServiceError("NOT_FOUND", "动态不存在");
        if (post.status !== "published") throw new ServiceError("CONFLICT", "动态当前不可互动");
        const recent = await tx.combatPostComment.count({
          where: { authorId: user.userId, createdAt: { gte: new Date(Date.now() - 60 * 60 * 1000) } },
        });
        if (recent >= 20) throw new ServiceError("TOO_MANY_REQUESTS", "评论过于频繁，请稍后再试");
        return tx.combatPostComment.create({
          data: { postId, authorId: user.userId, content },
          select: { id: true, content: true, createdAt: true, authorId: true, author: { select: { id: true, username: true, avatar: true } } },
        });
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      const retry = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034";
      if (!retry || attempt === 2) throw error;
    }
  }
  throw new ServiceError("CONFLICT", "评论提交发生并发冲突，请重试");
}

export async function deleteCombatPostComment(postId: number, commentId: number) {
  const user = await requireAuth();
  const comment = await prisma.combatPostComment.findFirst({ where: { id: commentId, postId }, select: { authorId: true } });
  if (!comment) throw new ServiceError("NOT_FOUND", "评论不存在");
  if (comment.authorId !== user.userId && user.role !== "admin") throw new PermissionError();
  await prisma.combatPostComment.update({
    where: { id: commentId },
    data: { status: user.role === "admin" ? "moderated" : "deleted", moderatedById: user.role === "admin" ? user.userId : null, moderatedAt: new Date() },
  });
  return { ok: true };
}

export async function moderateCombatPost(postId: number, action: unknown) {
  const user = await requireAuth();
  if (user.role !== "admin") throw new PermissionError();
  if (!isCombatModerationAction(action)) throw new ServiceError("VALIDATION_ERROR", "管理操作无效");
  const post = await prisma.combatPost.findUnique({ where: { id: postId }, select: { status: true, videoStorageKey: true } });
  if (!post) throw new ServiceError("NOT_FOUND", "动态不存在");
  if (action === "HIDE" || action === "RESTORE") {
    const result = await prisma.combatPost.updateMany({
      where: { id: postId, status: { in: ["published", "hidden"] } },
      data: { status: action === "HIDE" ? "hidden" : "published", moderatedById: user.userId, moderatedAt: new Date() },
    });
    if (result.count === 0) throw new ServiceError("CONFLICT", "已删除或正在删除的动态不能隐藏或恢复");
  } else {
    const cleanup = await prisma.$transaction(async tx => {
      const changed = await tx.combatPost.updateMany({
        where: { id: postId, status: { in: ["published", "hidden", "deleting"] }, videoStorageKey: post.videoStorageKey },
        data: { status: "deleted", moderatedById: user.userId, moderatedAt: new Date() },
      });
      return changed.count ? queueMediaCleanup(post.videoStorageKey, "combat-post-deleted", tx) : null;
    });
    if (cleanup) await finishMediaCleanup(getMediaStorage(), cleanup);
  }
  return { ok: true };
}

export async function openCombatPostVideo(postId: number, rangeHeader: string | null) {
  const user = await requireAuth();
  const post = await prisma.combatPost.findUnique({
    where: { id: postId },
    select: { authorId: true, status: true, mimeType: true, size: true, videoStorageKey: true },
  });
  if (!post || post.status === "deleted" || post.status === "deleting") throw new ServiceError("NOT_FOUND", "视频不存在");
  if (post.status !== "published" && user.role !== "admin" && post.authorId !== user.userId) throw new ServiceError("NOT_FOUND", "视频不存在");
  const storage = getMediaStorage();
  const info = await storage.stat(post.videoStorageKey);
  if (!info || info.size !== post.size) throw new ServiceError("NOT_FOUND", "视频文件不存在");
  const range = parseByteRange(rangeHeader, post.size);
  if (range.kind === "invalid") return { kind: "invalid" as const, size: post.size };
  if (range.kind === "full") {
    return { kind: "full" as const, size: post.size, mimeType: post.mimeType, stream: await storage.open(post.videoStorageKey) };
  }
  return {
    kind: "partial" as const,
    size: post.size,
    mimeType: post.mimeType,
    range: range.range,
    stream: await storage.open(post.videoStorageKey, range.range),
  };
}
