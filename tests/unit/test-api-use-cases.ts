import assert from "node:assert/strict";
import { parseRegistrationInput } from "../../src/features/auth/server/register";
import { apiErrorResponse } from "../../src/lib/api-errors";
import { ServiceError } from "../../src/lib/service-error";
import { mock } from "node:test";
import { prisma } from "../../src/lib/db";
import { PermissionError } from "../../src/lib/permissions";
import { assignedSlot, getTournamentPicksForUser, parsePick } from "../../src/features/tournaments/server/picks";
import { addTemporaryPlayerHeroPowers, kickTournamentMember, leaveTournament, manageTournamentAdministrator } from "../../src/features/tournaments/server/management";
import { lockExpiredTournaments } from "../../src/features/tournaments/server/lockExpiredTournaments";
import { listPublicTournaments, listTournamentLobbyForUser } from "../../src/features/tournaments/server/list";
import { getJoinRoomPreview } from "../../src/features/tournaments/server/room-preview";
import { resourceScheduler } from "../../src/features/resource-scheduler/server/registry";
import type { Prisma } from "@prisma/client";
import { parsePreferences, parsePower } from "../../src/features/profile/server/preferences";
import { changeAccount, listUsers, listAdminTournaments, removeAccount } from "../../src/features/admin/server/directory";
import { publishedChangelog } from "../../src/features/announcements/server/service";
import { listHeroes } from "../../src/features/heroes/server/list";
import { updateAnnouncement } from "../../src/features/announcements/server/service";
import { booleanQuery, readJsonObject, singleQuery } from "../../src/lib/request-validation";
import { ROLES } from "../../src/core/game";
import { prepareAvatar } from "../../src/features/profile/server/account";
import { coalesceProbe } from "../../src/features/monitor/readiness";

const registration = parseRegistrationInput({
  username: "  测试用户  ",
  password: "correct-horse-battery",
  confirmPassword: "correct-horse-battery",
  securityQuestion: "__custom__",
  customQuestion: "我的恢复提示？",
  securityAnswer: "  答案  ",
});
assert.equal(registration.username, "测试用户");
assert.equal(registration.securityAnswer, "答案");
assert.throws(() => parseRegistrationInput([]), /注册数据格式错误/);
assert.throws(() => parseRegistrationInput({ ...registration, confirmPassword: "different" }), /两次密码不一致/);

async function verifyResourceBounds() {
  let calls = 0;
  const probe = coalesceProbe(async () => ++calls, 0);
  const burst = await Promise.all(Array.from({ length: 100 }, () => probe()));
  assert.equal(calls, 1);
  assert.ok(burst.every(value => value === 1));
  assert.equal(await probe(), 2);
  const failed = coalesceProbe(async () => { throw new Error("probe failed"); });
  assert.equal(failed(), failed());
  await assert.rejects(failed(), /probe failed/);

  const { default: sharp } = await import("sharp");
  const raw = await sharp({ create: { width: 960, height: 480, background: "#286750", channels: 3 } }).png().withMetadata().toBuffer();
  const form = new FormData();
  form.set("avatar", "oops");
  await assert.rejects(() => prepareAvatar(form), /一张/);
  form.set("avatar", new Blob([new Uint8Array(raw.subarray(0, 12))], { type: "image/png" }), "fake.png");
  await assert.rejects(() => prepareAvatar(form), /静态图片/);
  const blob = new Blob([new Uint8Array(raw)], { type: "image/png" });
  form.set("avatar", blob, "photo.png");
  const metadata = await sharp(await prepareAvatar(form)).metadata();
  assert.equal(metadata.width, 512);
  assert.equal(metadata.height, 256);
  assert.equal(metadata.format, "webp");
  assert.equal(metadata.exif, undefined);
  form.append("avatar", blob, "duplicate.png");
  await assert.rejects(() => prepareAvatar(form), /一张/);
}

async function verifyWriteValidation() {
  const split = { teamRed: [{ userId: 4, assignedRole: "mid" }], teamBlue: [{ userId: 5, roleType: "adc" }] };
  assert.deepEqual(assignedSlot(split, 4), { team: "red", roleType: "mid" });
  assert.deepEqual(assignedSlot(split, 5), { team: "blue", roleType: "adc" });
  for (const invalid of [null, {}, { ...split, teamBlue: split.teamRed }]) {
    assert.throws(() => assignedSlot(invalid, 4), /唯一/);
  }
  for (const invalid of [{}, { heroId: 1.1 }, { heroId: 2147483648 }, { heroId: 1, targetUserId: "4" },
    { equipIds: [1,1] }, { equipIds: Array.from({ length: 25 }, (_,i) => i + 1) }, { equipIds: [0] }]) {
    assert.throws(() => parsePick(invalid), ServiceError);
  }
  assert.equal(parsePick({ equipIds: Array.from({ length: 24 }, (_,i) => i + 1) }).equipIds?.length, 24);
  const preferences = ROLES.map((role_type, index) => ({ role_type, preference_rank: index + 1 }));
  assert.equal(parsePreferences(preferences).length, 5);
  for (const first of [null, false, {}, preferences[1], { ...preferences[0], role_rank: 11 },
    { ...preferences[0], preference_rank: 2 }, { ...preferences[0], peak_score: -1 }, { ...preferences[0], userId: 1 }]) {
    assert.throws(() => parsePreferences([first, ...preferences.slice(1)]), ServiceError);
  }
  const power = { roleType: "top", heroName: "中路测试", heroId: 2, powerScore: 5 };
  assert.deepEqual(parsePower(power), power);
  for (const rejected of [{ roleType: "guest" }, { heroId: 2147483648 }, { heroName: " " }, { powerScore: true }, { powerScore: 1.2 }]) {
    assert.throws(() => parsePower({ ...power, ...rejected }), ServiceError);
  }
  const json = (data: unknown) => new Request("https://example.com", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  });
  await assert.rejects(readJsonObject(json({ banned: true, userId: 9 }), ["banned"]), ServiceError);
  assert.throws(() => singleQuery(new URLSearchParams("id=1&id=2"), "id"), ServiceError);
  for (const invalid of ["full=1", "full=yes", "full=", "full=true&full=false"]) {
    assert.throws(() => booleanQuery(new URLSearchParams(invalid), "full"), ServiceError);
  }
  assert.equal(booleanQuery(new URLSearchParams("full=true"), "full"), true);
  assert.equal(booleanQuery(new URLSearchParams("full=false"), "full"), false);
  assert.equal(booleanQuery(new URLSearchParams(), "full"), false);
  for (const slug of ["../draft", "", ".", "ab".repeat(33), 42]) {
    await assert.rejects(updateAnnouncement(1, { slug, title: "通知", version: "2", content: "变更" }), /公告标识无效/);
  }
  await assert.rejects(updateAnnouncement(1, { published: "false" }), /发布状态/);
  await assert.rejects(changeAccount(1, 1, { banned: true }), ServiceError);
  await assert.rejects(removeAccount(1, 1), ServiceError);
  for (const raw of ["0", "1.1", "01", "2abc", "0x10", "2147483647", "1&page=2"]) {
    const params = new URLSearchParams("page=" + raw);
    await assert.rejects(listUsers(params), ServiceError);
    await assert.rejects(listAdminTournaments(params), ServiceError);
  }
  await assert.rejects(listHeroes({ heroType: "4abc" }), ServiceError);
  await assert.rejects(listHeroes({ roleType: "invalid" }), ServiceError);
  for (const slug of ["", "not/a/slug", "not\\a\\slug", "a".repeat(65)]) await assert.rejects(publishedChangelog(slug), ServiceError);
}

async function verifyErrorContract(): Promise<void> {
  const response = apiErrorResponse(
    new ServiceError("TOO_MANY_REQUESTS", "请稍后重试", { retryAfterSeconds: 7 }),
    { request: new Request("http://localhost/test", { headers: { "x-request-id": "test-request-1234" } }), useCase: "contract.test", startedAt: Date.now() },
  );
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "7");
  assert.equal(response.headers.get("x-request-id"), "test-request-1234");
  assert.deepEqual(await response.json(), {
    error: "请稍后重试",
    code: "TOO_MANY_REQUESTS",
    requestId: "test-request-1234",
    details: { retryAfterSeconds: 7 },
  });
}

async function verifyPrivateTournamentPicks(): Promise<void> {
  let room: { players: { id: number }[]; admins: { id: number }[] } | null = null;
  const roomQuery = mock.fn(async (_query: unknown) => room);
  const picksQuery = mock.fn(async () => [
    { id: 1, tournamentId: 9, userId: 7, heroId: 101, team: "red", roleType: "top", equipJson: [] },
  ]);
  const originals = [prisma.tournament.findUnique, prisma.tournamentPick.findMany, prisma.hero.findMany];
  // Prisma's delegates are Proxy methods without property descriptors; assign the
  // test doubles through the Proxy and restore them without touching a database.
  Reflect.set(prisma.tournament, "findUnique", roomQuery);
  Reflect.set(prisma.tournamentPick, "findMany", picksQuery);
  Reflect.set(prisma.hero, "findMany", async () => [{ heroId: 101, name: "测试英雄" }]);
  try {
    await assert.rejects(() => getTournamentPicksForUser(9, 7), (error: unknown) => error instanceof ServiceError && error.status === 404);
    room = { players: [], admins: [] };
    await assert.rejects(() => getTournamentPicksForUser(9, 7), PermissionError);
    assert.equal(picksQuery.mock.callCount(), 0, "outsiders and missing rooms must not query private lineups");
    for (const membership of [{ players: [{ id: 1 }], admins: [] }, { players: [], admins: [{ id: 2 }] }]) {
      room = membership;
      const result = await getTournamentPicksForUser(9, 7);
      assert.equal(result[0].heroName, "测试英雄");
      const args = roomQuery.mock.calls.at(-1)?.arguments[0];
      assert.deepEqual(args, {
        where: { id: 9 },
        select: { players: { where: { userId: 7 }, select: { id: true } }, admins: { where: { userId: 7 }, select: { id: true } } },
      }, "membership lookup must be scoped to both the requested room and authenticated user");
    }
  } finally {
    Reflect.set(prisma.tournament, "findUnique", originals[0]);
    Reflect.set(prisma.tournamentPick, "findMany", originals[1]);
    Reflect.set(prisma.hero, "findMany", originals[2]);
  }
}

async function verifyTournamentManagementBoundaries(): Promise<void> {
  let actorRole: string | null = "owner";
  let targetRole: string | null = null;
  type Member = { isTemporary: boolean; isSpectator: boolean; user: { isTemporary: boolean; banned: boolean; deletedAt: Date | null } };
  let member: Member | null = { isTemporary: false, isSpectator: false, user: { isTemporary: false, banned: false, deletedAt: null } };
  const splitRoom = { status: "completed", splitResult: { version: 2 }, deadline: new Date() };
  let existing: { roleType: string; heroId: number }[] = [];
  const tx = {
    tournament: { findUnique: mock.fn(async () => splitRoom) },
    tournamentAdmin: {
      findUnique: mock.fn(async (query: { where: { tournamentId_userId: { tournamentId: number; userId: number } } }) => {
        assert.equal(query.where.tournamentId_userId.tournamentId, 9);
        const role = query.where.tournamentId_userId.userId === 7 ? actorRole : targetRole;
        return role ? { role } : null;
      }),
      upsert: mock.fn(async (_query: unknown) => ({})),
      deleteMany: mock.fn(async (_query: unknown) => ({ count: 1 })),
    },
    tournamentPlayer: { findUnique: mock.fn(async (query: unknown) => {
      assert.deepEqual((query as { where: unknown }).where, { tournamentId_userId: { tournamentId: 9, userId: 8 } });
      return member && { ...member, tournament: splitRoom };
    }) },
    hero: { findMany: mock.fn(async () => [{ heroId: 101, name: "测试英雄" }]) },
    heroPower: {
      findMany: mock.fn(async (_query: unknown) => existing),
      createMany: mock.fn(async (_query: unknown) => ({ count: 1 })),
    },
  };
  const original = prisma.$transaction;
  Reflect.set(prisma, "$transaction", async (operation: (client: Prisma.TransactionClient) => Promise<void>, options: unknown) => {
    assert.deepEqual(options, { isolationLevel: "Serializable" }, "authorization checks and writes must share a transaction");
    return operation(tx as unknown as Prisma.TransactionClient);
  });
  const power = { roleType: "top", heroId: 101, heroName: " 测试英雄 ", powerScore: 5000 };
  const editPowers = (heroPowers: unknown = [power]) => addTemporaryPlayerHeroPowers(9, 7, { targetUserId: 8, heroPowers });
  const promote = () => manageTournamentAdministrator(9, 7, { targetUserId: 8, action: "promote" });
  const validationError = (error: unknown) => error instanceof ServiceError && error.status === 400;
  try {
    for (const action of ["promote", "demote"]) {
      await assert.rejects(() => manageTournamentAdministrator(9, 7, { targetUserId: 7, action }), validationError);
    }
    assert.equal(tx.tournamentAdmin.upsert.mock.callCount(), 0, "owner may never overwrite their own role");
    assert.equal(tx.tournamentAdmin.deleteMany.mock.callCount(), 0);
    actorRole = "co_owner";
    await assert.rejects(promote, PermissionError);
    actorRole = null;
    await assert.rejects(editPowers, PermissionError);
    actorRole = "owner";
    const regularMember = member!;
    for (const invalidMember of [null, { ...regularMember, isTemporary: true }, { ...regularMember, isSpectator: true }, { ...regularMember, user: { ...regularMember.user, banned: true } }]) {
      member = invalidMember;
      await assert.rejects(promote, validationError);
    }
    member = regularMember;
    await promote();
    assert.equal(tx.tournamentAdmin.upsert.mock.callCount(), 1);
    targetRole = "co_owner";
    await assert.rejects(() => kickTournamentMember(9, 7, 8), (error: unknown) => error instanceof ServiceError && error.status === 409);
    await assert.rejects(() => leaveTournament(9, 8), /赛事已截止/);
    await manageTournamentAdministrator(9, 7, { targetUserId: 8, action: "demote" });
    assert.deepEqual(tx.tournamentAdmin.deleteMany.mock.calls[0].arguments[0], { where: { tournamentId: 9, userId: 8, role: "co_owner" } });

    for (const invalidMember of [null, regularMember, { ...regularMember, isTemporary: true }]) {
      member = invalidMember;
      await assert.rejects(editPowers, PermissionError);
    }
    assert.equal(tx.heroPower.createMany.mock.callCount(), 0, "a room admin cannot write another room or registered user's powers");
    member = { ...regularMember, isTemporary: true, user: { ...regularMember.user, isTemporary: true } };
    for (const invalid of [undefined, null, {}, [null], [power, power], [{ ...power, powerScore: true }], [{ ...power, powerScore: 1_000_000 }], [{ ...power, roleType: "invalid" }], [{ ...power, heroId: 2_147_483_648 }], [{ ...power, heroName: "a".repeat(65) }]]) {
      await assert.rejects(() => addTemporaryPlayerHeroPowers(9, 7, { targetUserId: 8, heroPowers: invalid }), validationError);
    }
    existing = [{ roleType: "top", heroId: 102 }, { roleType: "top", heroId: 103 }, { roleType: "top", heroId: 104 }];
    await assert.rejects(editPowers, validationError);
    existing = [{ roleType: "top", heroId: 101 }];
    await assert.rejects(editPowers, (error: unknown) => error instanceof ServiceError && error.status === 409);
    assert.equal(tx.heroPower.createMany.mock.callCount(), 0, "invalid batches must perform no partial writes");
    existing = [];
    await editPowers();
    assert.deepEqual(tx.heroPower.createMany.mock.calls[0].arguments[0], { data: [{ userId: 8, ...power, heroName: "测试英雄" }] });
  } finally {
    Reflect.set(prisma, "$transaction", original);
  }
}

async function verifyLegacySplitRoomPreview(): Promise<void> {
  const room = {
    id: 4, code: "103214", name: "好友房间", deadline: new Date(Date.now() + 60_000),
    status: "recruiting", splitResult: { teamRed: [{ userId: 7 }] }, _count: { players: 6 },
  };
  const originalList = prisma.tournament.findMany;
  const originalPreview = prisma.tournament.findUnique;
  let isMember = false;
  Reflect.set(prisma.tournament, "findMany", async (query: Prisma.TournamentFindManyArgs) => {
    assert.equal(query.select?.splitResult, true);
    return [{ ...room, admins: [] }];
  });
  Reflect.set(prisma.tournament, "findUnique", async (query: Prisma.TournamentFindUniqueArgs) => {
    assert.deepEqual(query.where, { code: room.code });
    assert.equal(query.select?.splitResult, true);
    assert.deepEqual(query.select?._count, { select: { players: { where: { isSpectator: false } } } });
    assert.deepEqual(query.select?.players, { where: { userId: 12 }, select: { id: true }, take: 1 });
    return { ...room, players: isMember ? [{ id: 1 }] : [] };
  });
  try {
    const home = await listPublicTournaments();
    const lobby = await listTournamentLobbyForUser(12);
    for (const rooms of [home, lobby.tournaments, lobby.publicTournaments]) {
      assert.equal(rooms.length, 1, "the room remains visible in its original listing");
      assert.equal(rooms[0].status, "completed");
      assert.ok(!("splitResult" in rooms[0]), "listings never publish private team assignments");
    }
    const guest = await getJoinRoomPreview(12, room.code);
    assert.equal(guest?.canJoin, false, "a stored split closes a stale recruiting room");
    assert.equal(guest?.room.status, "completed");
    assert.equal(guest?.room.playerCount, 6);
    assert.ok(guest?.unavailableReason);
    assert.ok(!("splitResult" in guest.room));
    assert.ok(!("players" in guest.room));
    isMember = true;
    const member = await getJoinRoomPreview(12, room.code);
    assert.equal(member?.existing, true, "existing participants can still enter their split room");
    assert.equal(member?.unavailableReason, null);
  } finally {
    Reflect.set(prisma.tournament, "findMany", originalList);
    Reflect.set(prisma.tournament, "findUnique", originalPreview);
  }
}

async function verifyLobbyAfterCreateAndJoin(): Promise<void> {
  const originalList = prisma.tournament.findMany;
  const members = new Set<number>();
  const owner = 21;
  const guest = 22;
  let queries = 0;
  type MemberFilter = { players: { some: { userId: number } } };
  Reflect.set(prisma.tournament, "findMany", async ({ where }: { where: { OR?: MemberFilter[]; NOT?: MemberFilter[] } }) => {
    queries++;
    const own = where.OR?.[0].players.some.userId;
    const viewer = own ?? where.NOT?.[0].players.some.userId;
    if (!viewer || !members.size || members.has(viewer) !== (own !== undefined)) return [];
    return [{ id: 91, status: "recruiting", splitResult: null, _count: { players: members.size } }];
  });
  async function visitLobby(userId: number) {
    const { lease, immediate } = await resourceScheduler.acquirePage("tournaments", userId);
    resourceScheduler.releaseLease(lease.id, { userId });
    return immediate["tournaments.lobby"].data as Awaited<ReturnType<typeof listTournamentLobbyForUser>>;
  }
  try {
    assert.equal((await visitLobby(owner)).tournaments.length, 0);
    members.add(owner);
    assert.equal((await visitLobby(owner)).tournaments[0]._count.players, 1, "creation is visible on immediate return");
    assert.equal((await visitLobby(guest)).publicTournaments[0].id, 91);
    members.add(guest);
    const beforeReturn = queries;
    const [desktop, mobile, secondTab] = await Promise.all([visitLobby(owner), visitLobby(guest), visitLobby(guest)]);
    for (const lobby of [desktop, mobile, secondTab]) {
      assert.deepEqual(lobby.tournaments.map(room => [room.id, room._count.players]), [[91, 2]]);
      assert.equal(lobby.publicTournaments.length, 0);
    }
    assert.equal(queries - beforeReturn, 4, "concurrent fresh reads share one pair of queries per user");
  } finally {
    Reflect.set(prisma.tournament, "findMany", originalList);
  }
}

async function verifyExpiryRacingSplit(): Promise<void> {
  const now = new Date("2026-01-01");
  const original = { scan: prisma.tournament.findMany, reconcile: prisma.tournament.deleteMany, transaction: prisma.$transaction };
  // The scan saw an expired room with a filler. The split committed before the
  // cleanup transaction, so its conditional read must now find no eligible room.
  Reflect.set(prisma.tournament, "deleteMany", async () => ({ count: 0 }));
  Reflect.set(prisma.tournament, "findMany", async () => [{ id: 7 }]);
  const recheck = mock.fn(async ({ where }: Prisma.TournamentFindFirstArgs) => {
    assert.equal(where?.id, 7);
    assert.deepEqual(where?.deadline, { lte: now });
    assert.ok(where?.splitResult);
    assert.deepEqual(where?.OR?.map((clause) => clause.status), ["recruiting", "locked"]);
    return null;
  });
  Reflect.set(prisma, "$transaction", async (operation: (tx: unknown) => Promise<unknown>, options: unknown) => {
    assert.deepEqual(options, { isolationLevel: "Serializable" });
    return operation({ tournament: { findFirst: recheck } });
  });
  try {
    assert.deepEqual(await lockExpiredTournaments(now), []);
    assert.equal(recheck.mock.callCount(), 1);
  } finally {
    Reflect.set(prisma.tournament, "deleteMany", original.reconcile);
    Reflect.set(prisma.tournament, "findMany", original.scan);
    Reflect.set(prisma, "$transaction", original.transaction);
  }
}

Promise.resolve().then(verifyResourceBounds).then(verifyWriteValidation).then(verifyErrorContract).then(verifyPrivateTournamentPicks).then(verifyTournamentManagementBoundaries).then(verifyLegacySplitRoomPreview).then(verifyLobbyAfterCreateAndJoin).then(verifyExpiryRacingSplit).then(() => console.log("API and use-case contract tests passed.")).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
