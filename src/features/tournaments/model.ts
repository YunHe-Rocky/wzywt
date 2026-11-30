export const TOURNAMENT_CAPACITY = 10;
export const TOURNAMENT_NAME_MAX_LENGTH = 64;
export const TOURNAMENT_ANNOUNCEMENT_MAX_LENGTH = 2_000;
export const TOURNAMENT_STATUSES = ["recruiting", "locked", "completed", "finished"] as const;
export const TOURNAMENT_ADMIN_ROLES = ["owner", "co_owner"] as const;
export const ROOM_CODE_PATTERN = /^[a-z0-9]{6}$/i;
const codeInTitle = /(?:房间号[ \t]*[:：]|[#＃])[ \t]*[a-z0-9]{6}/i;

export function formatRoomInvite(name: string, code: string, link?: string): string {
  const title = name.trim().replace(/[\r\n]+/g, " ");
  // Mark code-like titles explicitly so recipients can distinguish the name from the join code.
  const labelName = ROOM_CODE_PATTERN.test(title) || codeInTitle.test(title) || title.startsWith("房名：");
  const lines = [labelName ? "房名：" + title : title, "房间号：#" + code];
  if (link) lines.push(link);
  return lines.join("\n");
}

/** Accept a code on its own, or the complete invitation sent from a room card. */
export function parsePastedRoomCode(text: string): string | null {
  const lines = text.trim().split(/\r\n|[\r\n]/);
  if (lines.length === 1) {
    return /^(?:房间号[ \t]*[:：][ \t]*)?[#＃]?[ \t]*([a-z0-9]{6})$/i.exec(lines[0])?.[1] ?? null;
  }
  if (lines.length < 2 || lines.length > 3) return null;
  const [name, codeLine, roomLink] = lines;
  const explicitName = name.startsWith("房名：");
  const title = (explicitName ? name.slice(3) : name).trim();
  if (!title || title.length > TOURNAMENT_NAME_MAX_LENGTH) return null;
  if (!explicitName && (codeInTitle.test(title) || ROOM_CODE_PATTERN.test(title))) return null;
  const code = /^房间号[ \t]*[:：][ \t]*[#＃][ \t]*([a-z0-9]{6})$/i.exec(codeLine.trim())?.[1];
  if (!code) return null;
  if (roomLink !== undefined) {
    try {
      const url = new URL(roomLink);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash
        || !/^\/tournaments\/[1-9]\d*$/.test(url.pathname)) return null;
    } catch {
      return null;
    }
  }
  return code;
}

export function effectiveTournamentStatus(status: string, hasSplitResult: boolean): string {
  return hasSplitResult && (status === "recruiting" || status === "locked") ? "completed" : status;
}

export function isTournamentRegistrationWindowOpen(status: string, deadline: Date | string, now = Date.now()): boolean {
  const endsAt = typeof deadline === "string" ? Date.parse(deadline) : deadline.getTime();
  return status === "recruiting" && endsAt > now;
}

export class TournamentValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TournamentValidationError";
  }
}

export function parsePositiveInteger(value: unknown, label = "ID"): number {
  if (typeof value !== "number" && (typeof value !== "string" || !/^[1-9]\d*$/.test(value))) {
    throw new TournamentValidationError(`无效的${label}`);
  }
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > 2_147_483_647) {
    throw new TournamentValidationError(`无效的${label}`);
  }
  return parsed;
}

export interface TournamentDraft {
  name?: string;
  deadline?: Date;
  isPublic?: boolean;
  announcement?: string | null;
}

export function normalizeTournamentDraft(
  input: Record<string, unknown>,
  options: { partial?: boolean; now?: Date } = {},
): TournamentDraft {
  const { partial = false, now = new Date() } = options;
  const draft: TournamentDraft = {};

  if (!partial || input.name !== undefined) {
    if (typeof input.name !== "string") throw new TournamentValidationError("赛事名称必填");
    const name = input.name.trim();
    if (!name) throw new TournamentValidationError("赛事名称必填");
    if (name.length > TOURNAMENT_NAME_MAX_LENGTH) {
      throw new TournamentValidationError(`赛事名称不能超过${TOURNAMENT_NAME_MAX_LENGTH}个字符`);
    }
    draft.name = name;
  }

  if (!partial || input.deadline !== undefined) {
    if (typeof input.deadline !== "string" && !(input.deadline instanceof Date)) {
      throw new TournamentValidationError("截止时间必填");
    }
    const deadline = input.deadline instanceof Date ? new Date(input.deadline) : new Date(input.deadline);
    if (Number.isNaN(deadline.getTime())) throw new TournamentValidationError("截止时间格式无效");
    if (deadline.getTime() <= now.getTime()) throw new TournamentValidationError("截止时间必须晚于当前时间");
    draft.deadline = deadline;
  }

  if (!partial || input.isPublic !== undefined) {
    if (typeof input.isPublic !== "boolean") throw new TournamentValidationError("isPublic 必须为 boolean");
    draft.isPublic = input.isPublic;
  }

  if (input.announcement !== undefined) {
    if (input.announcement !== null && typeof input.announcement !== "string") {
      throw new TournamentValidationError("赛事公告格式无效");
    }
    const announcement = typeof input.announcement === "string" ? input.announcement.trim() : null;
    if (announcement && announcement.length > TOURNAMENT_ANNOUNCEMENT_MAX_LENGTH) {
      throw new TournamentValidationError(`赛事公告不能超过${TOURNAMENT_ANNOUNCEMENT_MAX_LENGTH}个字符`);
    }
    draft.announcement = announcement || null;
  }

  if (partial && Object.keys(draft).length === 0) {
    throw new TournamentValidationError("没有可更新字段");
  }
  return draft;
}

export function canViewTournamentMemberIdentity(role: string | null | undefined): boolean {
  return role === "owner" || role === "co_owner";
}

export const TEMPORARY_CLEANUP_STATUSES = ["recruiting", "locked"] as const;

interface ResolveRecruitmentStatusInput {
  currentStatus: string;
  playerCount: number;
  deadline: Date;
  hasSplitResult: boolean;
  now?: Date;
}

export function resolveRecruitmentStatus({
  currentStatus,
  playerCount,
  deadline,
  hasSplitResult,
  now = new Date(),
}: ResolveRecruitmentStatusInput): string {
  if (
    hasSplitResult
    || !["recruiting", "locked"].includes(currentStatus)
  ) {
    return currentStatus;
  }
  if (playerCount >= TOURNAMENT_CAPACITY) return "locked";
  return deadline.getTime() > now.getTime() ? "recruiting" : "locked";
}
