import { ServiceError } from "@/lib/service-error";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  AnnouncementValidationError,
  createAnnouncementBrief,
  createAnnouncementSlug,
  normalizeAnnouncementDraft,
} from "@/features/announcements/model";

async function getUniqueSlug(base: string, excludeId?: number): Promise<string> {
  for (let suffix = 1; suffix <= 100; suffix++) {
    const ending = suffix === 1 ? "" : `-${suffix}`;
    const candidate = base.slice(0, 64 - ending.length) + ending;
    const existing = await prisma.announcement.findUnique({
      where: { slug: candidate },
      select: { id: true },
    });
    if (!existing || existing.id === excludeId) return candidate;
  }
  return `${base.slice(0, 48)}-${Date.now().toString(36)}`;
}

function validSlug(slug: string) {
  return slug.length > 0 && slug.length <= 64 && !/[\\/\p{Cc}]/u.test(slug) && slug !== "." && slug !== "..";
}

// List and detail use the same publication authority. A withdrawn announcement
// cannot reappear through an older Markdown file with a matching name.
export async function publishedChangelog(slug: string | null) {
  if (slug !== null) {
    if (!validSlug(slug)) throw new ServiceError("VALIDATION_ERROR", "更新日志标识无效");
    const entry = await prisma.announcement.findUnique({
      where: { slug, published: true },
      select: { title: true, content: true, brief: true, createdAt: true },
    });
    if (!entry) throw new ServiceError("NOT_FOUND", "更新日志不存在");
    const date = entry.createdAt.toISOString().split("T")[0];
    return { content: [`# ${entry.title}`, "", `**日期**：${date}`, `**概述**：${entry.brief}`, "", entry.content || ""].join("\n") };
  }
  const entries = await prisma.announcement.findMany({
    where: { published: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { title: true, version: true, brief: true, slug: true, createdAt: true },
  });
  return { entries: entries.map(({ createdAt, brief, ...entry }) => ({
    ...entry, date: createdAt.toISOString().split("T")[0], desc: brief,
  })) };
}

export async function listAdminAnnouncements() {
  return prisma.announcement.findMany({
    orderBy: { createdAt: "desc" },
  });
}

export async function listPublishedAnnouncements(full = false) {
  const announcements = await prisma.announcement.findMany({
    where: { published: true },
    orderBy: [{ version: "desc" }, { createdAt: "desc" }],
    select: full
      ? { title: true, version: true, brief: true, content: true, slug: true, createdAt: true }
      : { title: true, version: true, brief: true, slug: true, createdAt: true },
  });
  return announcements.map((announcement) => ({
    ...announcement,
    date: announcement.createdAt.toISOString().split("T")[0],
  }));
}

export async function createAnnouncement(input: unknown) {
  const draft = normalizeAnnouncementDraft(input);
  const baseSlug = createAnnouncementSlug(draft.version, draft.title);
  for (let attempt = 1; attempt <= 3; attempt++) {
    const slug = await getUniqueSlug(baseSlug);
    try {
      return await prisma.announcement.create({
        data: {
          ...draft,
          brief: createAnnouncementBrief(draft.content, draft.title),
          slug,
          published: true,
        },
      });
    } catch (error) {
      const slugConflict = error instanceof Prisma.PrismaClientKnownRequestError
        && error.code === "P2002";
      if (!slugConflict || attempt === 3) throw error;
    }
  }
  throw new Error("unreachable");
}

export async function updateAnnouncement(id: number, input: unknown) {
  if (!Number.isInteger(id) || id <= 0) {
    throw new AnnouncementValidationError("公告 ID 无效");
  }
  if (!input || typeof input !== "object") {
    throw new AnnouncementValidationError("公告数据格式错误");
  }

  const patch = input as Record<string, unknown>;
  if ("published" in patch && typeof patch.published !== "boolean") {
    throw new AnnouncementValidationError("发布状态必须是布尔值");
  }
  if ("slug" in patch && (typeof patch.slug !== "string" || !validSlug(patch.slug.trim()))) {
    throw new AnnouncementValidationError("公告标识无效");
  }
  if (Object.keys(patch).length === 1 && typeof patch.published === "boolean") {
    return prisma.announcement.update({
      where: { id },
      data: { published: patch.published },
    });
  }

  const draft = normalizeAnnouncementDraft(patch);
  const current = await prisma.announcement.findUnique({
    where: { id },
    select: { slug: true },
  });
  if (!current) throw new AnnouncementValidationError("公告不存在");

  const requestedSlug = typeof patch.slug === "string" ? patch.slug.trim() : current.slug;
  if (!validSlug(requestedSlug)) throw new AnnouncementValidationError("公告标识无效");
  const slug = await getUniqueSlug(requestedSlug, id);

  return prisma.announcement.update({
    where: { id },
    data: {
      ...draft,
      brief: createAnnouncementBrief(draft.content, draft.title),
      slug,
      ...(typeof patch.published === "boolean"
        ? { published: patch.published }
        : {}),
    },
  });
}

export async function deleteAnnouncement(id: number): Promise<void> {
  if (!Number.isInteger(id) || id <= 0) {
    throw new AnnouncementValidationError("公告 ID 无效");
  }
  await prisma.announcement.delete({ where: { id } });
}

export function isAnnouncementNotFound(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError
    && error.code === "P2025";
}
