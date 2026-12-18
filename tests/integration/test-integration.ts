import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { resolveCombatPostLink } from "@/features/combat-posts/server/service";
import { PermissionError } from "@/lib/permissions";
import { getRoom, updateRoom, extendRoom, deleteRoom } from "@/features/tournaments/server/rooms";
import { submitApplication, reviewApplication, addTemporaryPlayer } from "@/features/tournaments/server/membership";
import { saveTournamentPick } from "@/features/tournaments/server/picks";
import { addRegisteredTournamentPlayer } from "@/features/tournaments/server/capacity";
import { commitTournamentSplit, SplitConflictError } from "@/features/tournaments/server/split";
import { kickTournamentMember, leaveTournament } from "@/features/tournaments/server/management";
import { completeMatchRecognition, recoverInterruptedRecognitions } from "@/features/matches/server/recognition";
import { applyMatchCorrection } from "@/features/matches/server/records";
import { deleteUserAndOwnedTournaments } from "@/features/users/server/deleteUser";
import {
  attachMediaReservation, consumeMediaReservation, processExpiredMediaReservations,
  releaseMediaReservation, reserveMediaUpload,
} from "@/features/media/server/quota";
import { finishMediaCleanup, queueMediaCleanup } from "@/features/media/server/storage-cleanup";
import { ServiceError } from "@/lib/service-error";
import { addPower, removePower, savePreferences, getPreferences } from "@/features/profile/server/preferences";
import { publishedChangelog } from "@/features/announcements/server/service";
import { ROLES } from "@/core/game";
import { completePasswordReset } from "@/features/auth/server/reset-password";
import { updateCredentials } from "@/features/auth/server/credentials";
import { createPasswordResetToken } from "@/lib/auth-rate-limit";

function assertSafeIntegrationDatabase(): void {
  if (process.env.ALLOW_INTEGRATION_TEST_DATABASE !== "1") {
    throw new Error("拒绝运行集成测试：必须显式设置 ALLOW_INTEGRATION_TEST_DATABASE=1");
  }
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error("拒绝运行集成测试：DATABASE_URL 未配置");
  const url = new URL(raw);
  const database = url.pathname.replace(/^\//, "").split("?")[0].toLowerCase();
  const localHost = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "::1";
  if (!localHost || (!database.endsWith("_ci") && !database.endsWith("_test"))) {
    throw new Error(`拒绝运行集成测试：仅允许本机 *_ci 或 *_test 数据库（当前 ${url.hostname}/${database || "<empty>"}）`);
  }
}

const prefix = `ci_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const tournamentIds: number[] = [];
const userIds: number[] = [];
const heroIds: number[] = [];
let noticeId: number | undefined;

async function main(): Promise<void> {
assertSafeIntegrationDatabase();
try {
  for (let index = 0; index < 11; index++) {
    const user = await prisma.user.create({
      data: { username: `${prefix}_${index}`, passwordHash: "integration-test" },
    });
    userIds.push(user.id);
  }

  const quotaEnvironment = {
    userStored: process.env.MEDIA_USER_STORED_QUOTA_BYTES,
    userDaily: process.env.MEDIA_USER_DAILY_QUOTA_BYTES,
    globalStored: process.env.MEDIA_GLOBAL_STORED_QUOTA_BYTES,
    minimumFree: process.env.MEDIA_MIN_FREE_BYTES,
  };
  Reflect.set(process.env, "MEDIA_USER_STORED_QUOTA_BYTES", "100");
  Reflect.set(process.env, "MEDIA_USER_DAILY_QUOTA_BYTES", "100");
  Reflect.set(process.env, "MEDIA_GLOBAL_STORED_QUOTA_BYTES", "1000000");
  Reflect.set(process.env, "MEDIA_MIN_FREE_BYTES", "0");
  try {
    const reservations = await Promise.allSettled([
      reserveMediaUpload(userIds[0], "match-screenshot", 80),
      reserveMediaUpload(userIds[0], "match-screenshot", 80),
    ]);
    assert.equal(reservations.filter(({ status }) => status === "fulfilled").length, 1, "concurrent quota reservations must not oversell");
    const quotaFailure = reservations.find(({ status }) => status === "rejected");
    assert.ok(quotaFailure && quotaFailure.status === "rejected" && quotaFailure.reason instanceof ServiceError && quotaFailure.reason.code === "PAYLOAD_TOO_LARGE");
    const accepted = reservations.find((result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof reserveMediaUpload>>> => result.status === "fulfilled");
    if (accepted) await releaseMediaReservation(accepted.value.id, userIds[0]);
    const videoStartedAt = new Date();
    const videoReservation = await reserveMediaUpload(userIds[0], "combat-video", 80, videoStartedAt, 61 * 60_000);
    assert.equal(videoReservation.expiresAt.getTime() - videoStartedAt.getTime(), 61 * 60_000, "long video uploads must retain their quota reservation through the upload deadline");
    const key = `post-videos/${prefix}.mp4`;
    const userId = userIds[0];
    await assert.rejects(attachMediaReservation(videoReservation.id, userId, key, 81), { code: "CONFLICT" });
    await attachMediaReservation(videoReservation.id, userId, key, 75);
    const commitUsage = () => prisma.$transaction(tx => consumeMediaReservation(tx, videoReservation.id, userId, key, 75));
    await commitUsage();
    await assert.rejects(commitUsage(), { code: "CONFLICT" });
    await releaseMediaReservation(videoReservation.id, userId);
    const usage = await prisma.mediaUploadUsage.findUniqueOrThrow({ where: { id: videoReservation.id } });
    assert.equal(usage.bytes, BigInt(75), "charge only the final payload, exactly once");
    await assert.rejects(reserveMediaUpload(userId, "match-screenshot", 26, usage.createdAt), error =>
      error instanceof ServiceError && error.code === "PAYLOAD_TOO_LARGE"
      && (error.details as { scope?: string })?.scope === "USER_DAILY", "no storage reference is needed for daily accounting");
    const remaining = await reserveMediaUpload(userId, "match-screenshot", 25, usage.createdAt);
    await releaseMediaReservation(remaining.id, userId);

    const old = new Date("2001-01-02T00:00:00Z");
    const expired = await prisma.mediaUploadReservation.create({ data: {
      id: randomUUID(), userId, kind: "combat-video", storageKey: key + ".expired", bytes: BigInt(12), expiresAt: old,
    } });
    await assert.rejects(prisma.$transaction(tx =>
      consumeMediaReservation(tx, expired.id, userId, expired.storageKey!, 12)), { code: "CONFLICT" });
    const fail = { delete: async () => { throw new Error("temporary storage outage"); } };
    assert.deepEqual(await processExpiredMediaReservations(fail, old), { processed: 0, failed: 1 });
    const retry = await prisma.mediaUploadReservation.findUniqueOrThrow({ where: { id: expired.id } });
    assert.equal(retry.state, "CLEANUP");
    assert.ok(retry.expiresAt > old);
    const deletes: string[] = [];
    const storage = { delete: async (storageKey: string) => { deletes.push(storageKey); } };
    await Promise.all([processExpiredMediaReservations(storage, retry.expiresAt), processExpiredMediaReservations(storage, retry.expiresAt)]);
    assert.deepEqual(deletes, [expired.storageKey], "only the cleanup claimant unlinks the expired file");
    assert.equal(await prisma.mediaUploadReservation.count({ where: { id: expired.id } }), 0);

    const job = await prisma.$transaction(tx => queueMediaCleanup(key + ".previous", "screenshot-replaced", tx));
    try {
      assert.equal(await finishMediaCleanup(fail, job), false);
      assert.ok(await prisma.kvCache.findUnique({ where: { key: job.key } }));
      assert.equal(await finishMediaCleanup(storage, job), true);
      assert.equal(await prisma.kvCache.findUnique({ where: { key: job.key } }), null);
      assert.deepEqual(deletes, [expired.storageKey, job.storageKey]);
    } finally {
      await prisma.kvCache.deleteMany({ where: { key: job.key } });
    }
  } finally {
    for (const [key, value] of Object.entries({
      MEDIA_USER_STORED_QUOTA_BYTES: quotaEnvironment.userStored,
      MEDIA_USER_DAILY_QUOTA_BYTES: quotaEnvironment.userDaily,
      MEDIA_GLOBAL_STORED_QUOTA_BYTES: quotaEnvironment.globalStored,
      MEDIA_MIN_FREE_BYTES: quotaEnvironment.minimumFree,
    })) {
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else Reflect.set(process.env, key, value);
    }
  }

  const capacityTournament = await prisma.tournament.create({
    data: {
      name: `${prefix}_capacity`,
      code: randomUUID().replaceAll("-", "").slice(0, 8),
      deadline: new Date(Date.now() + 60 * 60 * 1000),
      players: { create: userIds.slice(0, 9).map((userId) => ({ userId })) },
      admins: { create: { userId: userIds[0], role: "owner" } },
    },
  });
  tournamentIds.push(capacityTournament.id);

  const roomId = capacityTournament.id;
  await assert.rejects(() => addRegisteredTournamentPlayer(roomId, userIds[9]), PermissionError);
  await assert.rejects(() => addRegisteredTournamentPlayer(roomId, userIds[9], "wrong!"), PermissionError);
  await assert.rejects(() => getRoom(roomId, userIds[9]), PermissionError);
  await assert.rejects(() => updateRoom(roomId, userIds[4], { isPublic: true }), PermissionError);
  await assert.rejects(() => submitApplication(roomId, userIds[10], "补位"), PermissionError);
  await assert.rejects(() => addTemporaryPlayer(roomId, userIds[3], "补位"), PermissionError);
  const { application } = await submitApplication(roomId, userIds[1], "补位");
  const ownerView = await getRoom(roomId, userIds[0]);
  assert.equal(ownerView.tournament.applications.length, 1);
  assert.equal((await getRoom(roomId, userIds[4])).tournament.applications.length, 0);
  await assert.rejects(() => reviewApplication(roomId, userIds[4], application.id, "approved"), PermissionError);
  await reviewApplication(roomId, userIds[0], application.id, "rejected");
  await assert.rejects(() => reviewApplication(roomId, userIds[0], application.id, "approved"), /已处理/);
  await updateRoom(roomId, userIds[0], { isPublic: true });
  const visitor = await getRoom(roomId, userIds[10]);
  assert.equal(visitor.isVisitor, true);
  assert.equal(visitor.tournament.players.length, 0);
  assert.equal(visitor.tournament.applications.length, 0);
  await updateRoom(roomId, userIds[0], { isPublic: false });
  await extendRoom(roomId, userIds[0], new Date(capacityTournament.deadline.getTime() + 60_000).toISOString());

  const capacityResults = await Promise.allSettled([
    addRegisteredTournamentPlayer(capacityTournament.id, userIds[9], capacityTournament.code),
    addRegisteredTournamentPlayer(capacityTournament.id, userIds[10], capacityTournament.code),
  ]);
  assert.equal(capacityResults.filter(({ status }) => status === "fulfilled").length, 1);
  assert.equal(await prisma.tournamentPlayer.count({
    where: { tournamentId: capacityTournament.id, isSpectator: false },
  }), 10);

  const beforeRace = await prisma.tournamentPlayer.findMany({
    where: { tournamentId: capacityTournament.id, isSpectator: false }, select: { userId: true }, orderBy: { userId: "asc" },
  });
  const race = await Promise.allSettled([
    commitTournamentSplit({ tournamentId: capacityTournament.id, adminId: userIds[0], expectedPlayerIds: beforeRace.map(({ userId }) => userId), splitData: { version: 2 } }),
    kickTournamentMember(capacityTournament.id, userIds[0], userIds[1]),
  ]);
  assert.equal(race.filter(({ status }) => status === "fulfilled").length, 1, "a kick racing the split may never commit with it");
  const raceRoom = await prisma.tournament.findUniqueOrThrow({ where: { id: capacityTournament.id }, include: { players: true } });
  assert.equal(raceRoom.players.length, race[0].status === "fulfilled" ? 10 : 9);
  assert.equal(raceRoom.splitResult !== null, race[0].status === "fulfilled");
  await prisma.tournament.delete({ where: { id: capacityTournament.id } });

  const splitTournament = await prisma.tournament.create({
    data: {
      name: `${prefix}_split`,
      code: randomUUID().replaceAll("-", "").slice(0, 8),
      deadline: new Date(Date.now() + 60 * 60 * 1000),
      status: "locked",
      players: { create: userIds.slice(0, 10).map((userId) => ({ userId })) },
      admins: {
        create: [
          { userId: userIds[0], role: "owner" },
          { userId: userIds[1], role: "co_owner" },
        ],
      },
    },
  });
  tournamentIds.push(splitTournament.id);
  const expectedPlayerIds = [...userIds.slice(0, 10)].sort((a, b) => a - b);
  const team = (ids: number[]) => ids.map((userId, index) => ({ userId, assignedRole: ROLES[index] }));
  const splitData = { version: 2, teamRed: team(userIds.slice(0, 5)), teamBlue: team(userIds.slice(5, 10)) };
  await assert.rejects(() => commitTournamentSplit({ tournamentId: splitTournament.id, adminId: userIds[4], expectedPlayerIds, splitData }), SplitConflictError);
  const splitResults = await Promise.allSettled([
    commitTournamentSplit({
      tournamentId: splitTournament.id,
      adminId: userIds[0],
      expectedPlayerIds,
      splitData,
    }),
    commitTournamentSplit({
      tournamentId: splitTournament.id,
      adminId: userIds[1],
      expectedPlayerIds,
      splitData,
    }),
  ]);
  assert.equal(splitResults.filter(({ status }) => status === "fulfilled").length, 1);
  const rejection = splitResults.find(({ status }) => status === "rejected");
  assert.ok(rejection && rejection.status === "rejected" && rejection.reason instanceof SplitConflictError);

  const persisted = await prisma.tournament.findUniqueOrThrow({
    where: { id: splitTournament.id },
    select: { splitResult: true, status: true },
  });
  assert.equal(persisted.status, "completed");
  assert.notEqual(persisted.splitResult, null);
  assert.equal(await prisma.adminOperation.count({
    where: { tournamentId: splitTournament.id, action: "split" },
  }), 1);

  await assert.rejects(() => kickTournamentMember(splitTournament.id, userIds[0], userIds[1]), /已分队/);
  await assert.rejects(() => leaveTournament(splitTournament.id, userIds[2]), /已截止/);
  await assert.rejects(() => deleteUserAndOwnedTournaments(userIds[2]), /先联系房主.*创建比赛档案/);
  assert.equal(await prisma.tournamentAdmin.count({ where: { tournamentId: splitTournament.id, userId: userIds[1], role: "co_owner" } }), 1);
  assert.equal(await prisma.tournamentPlayer.count({ where: { tournamentId: splitTournament.id, isSpectator: false } }), 10);
  await prisma.tournamentPlayer.create({ data: { tournamentId: splitTournament.id, userId: userIds[10], isSpectator: true } });
  await kickTournamentMember(splitTournament.id, userIds[0], userIds[10]);
  assert.equal(await prisma.tournamentPlayer.count({ where: { tournamentId: splitTournament.id, userId: userIds[10] } }), 0);

  const match = await prisma.internalMatch.create({
    data: {
      tournamentId: splitTournament.id,
      createdById: userIds[0],
      players: {
        create: userIds.slice(0, 10).map((memberId, index) => ({
          memberId,
          side: index < 5 ? "red" : "blue",
          slot: (index % 5) + 1,
          gameNickname: `${prefix}_p${index}`,
          roleType: ["top", "jungle", "mid", "adc", "support"][index % 5],
        })),
      },
      tacticRooms: { create: [{ side: "red" }, { side: "blue" }] },
    },
    include: { players: true, tacticRooms: true },
  });
  assert.equal(match.players.length, 10);
  assert.equal(match.tacticRooms.length, 2);

  const author = { userId: userIds[2], role: "member" };
  const outsider = { userId: userIds[10], role: "member" };
  const link = { tournamentId: splitTournament.id, matchId: match.id };
  await assert.rejects(resolveCombatPostLink(prisma, author, link), { code: "NOT_FOUND" });
  await assert.rejects(resolveCombatPostLink(prisma, { ...author, role: "admin" }, link), { code: "BUSINESS_VALIDATION_FAILED" });
  await assert.rejects(resolveCombatPostLink(prisma, outsider, { tournamentId: link.tournamentId }), { code: "NOT_FOUND" });
  assert.deepEqual(await resolveCombatPostLink(prisma, author, { tournamentId: String(link.tournamentId) }), { ...link, matchId: null });

  const recognition = await prisma.matchRecognition.create({
    data: {
      matchId: match.id,
      status: "RUNNING",
      engine: "integration",
      evidenceRevision: match.evidenceRevision,
      inputSnapshot: [],
      startedById: userIds[0],
      startedAt: new Date(),
    },
  });
  await prisma.internalMatch.update({
    where: { id: match.id },
    data: { status: "SUBMITTED", activeRecognitionId: recognition.id, redTotalKills: 5, blueTotalKills: 5 },
  });
  assert.deepEqual(await resolveCombatPostLink(prisma, author, { matchId: String(match.id) }), link);
  await assert.rejects(resolveCombatPostLink(prisma, outsider, link), { code: "NOT_FOUND" });
  assert.deepEqual(await resolveCombatPostLink(prisma, { ...outsider, role: "admin" }, link), link);
  await assert.rejects(resolveCombatPostLink(prisma, author, { ...link, tournamentId: link.tournamentId + 1 }), { code: "VALIDATION_ERROR" });
  const lateRecognition = await completeMatchRecognition({
    recognitionId: recognition.id,
    matchId: match.id,
    raw: { pages: [] },
    normalized: { version: 2, consistencyStatus: "PASS", players: [], warnings: [], conflicts: [] },
  });
  assert.equal(lateRecognition.status, "SUPERSEDED");
  const preservedSubmitted = await prisma.internalMatch.findUniqueOrThrow({ where: { id: match.id } });
  assert.equal(preservedSubmitted.status, "SUBMITTED", "late OCR must not rewind a submitted match");
  assert.equal(preservedSubmitted.activeRecognitionId, recognition.id, "stale completion must not mutate the newer match state");

  const interruptedRecognition = await prisma.matchRecognition.create({
    data: {
      matchId: match.id,
      status: "RUNNING",
      engine: "integration-recovery",
      evidenceRevision: match.evidenceRevision,
      inputSnapshot: [],
      startedById: userIds[0],
      attemptCount: 1,
      startedAt: new Date(Date.now() - 10 * 60 * 1000),
      heartbeatAt: new Date(Date.now() - 10 * 60 * 1000),
    },
  });
  await prisma.internalMatch.update({ where: { id: match.id }, data: { activeRecognitionId: interruptedRecognition.id } });
  assert.equal(await recoverInterruptedRecognitions(new Date()), 1);
  const recoveredRecognition = await prisma.matchRecognition.findUniqueOrThrow({ where: { id: interruptedRecognition.id } });
  assert.equal(recoveredRecognition.status, "QUEUED");
  assert.equal(recoveredRecognition.errorCode, "WORKER_INTERRUPTED");
  assert.equal(recoveredRecognition.startedAt, null);
  await prisma.$transaction([
    prisma.matchRecognition.update({ where: { id: interruptedRecognition.id }, data: { status: "SUPERSEDED", finishedAt: new Date() } }),
    prisma.internalMatch.update({ where: { id: match.id }, data: { activeRecognitionId: null } }),
  ]);

  await prisma.matchPlayerStat.createMany({
    data: match.players.map((player) => ({ matchPlayerId: player.id, kills: 1, confirmedAt: new Date(), confirmedById: userIds[0] })),
  });
  const redPlayer = await prisma.matchPlayer.findFirstOrThrow({
    where: { matchId: match.id, side: "red" },
    include: { stats: true },
  });
  assert.ok(redPlayer.stats);
  const correction = await applyMatchCorrection({ userId: userIds[0], role: "admin" }, match.id, {
    matchPlayerId: redPlayer.id,
    field: "kills",
    value: 3,
    reason: "集成测试纠正击杀",
    expectedUpdatedAt: redPlayer.stats.updatedAt.toISOString(),
    expectedMatchRevision: 1,
  });
  assert.equal(correction.matchRevision, 2);
  assert.equal(correction.teamTotalKills, 7);
  const totalsAfterCorrection = await prisma.internalMatch.findUniqueOrThrow({ where: { id: match.id } });
  assert.equal(totalsAfterCorrection.redTotalKills, 7);
  assert.equal(totalsAfterCorrection.recordRevision, 2);

  const bluePlayer = await prisma.matchPlayer.findFirstOrThrow({
    where: { matchId: match.id, side: "blue" },
    include: { stats: true },
  });
  const blueStatsUpdatedAt = bluePlayer.stats?.updatedAt;
  assert.ok(blueStatsUpdatedAt);
  await assert.rejects(() => applyMatchCorrection({ userId: userIds[0], role: "admin" }, match.id, {
    matchPlayerId: bluePlayer.id,
    field: "kills",
    value: 2,
    reason: "过期整场修订号",
    expectedUpdatedAt: blueStatsUpdatedAt.toISOString(),
    expectedMatchRevision: 1,
  }), (error: unknown) => error instanceof ServiceError && error.code === "CONFLICT");

  const hero = await prisma.hero.create({
    data: {
      heroId: Number(`9${Date.now().toString().slice(-7)}`),
      name: `${prefix}_hero`,
      title: "integration",
      roleType: "mid",
      imageUrl: "integration.png",
      skillsJson: "[]",
    },
  });
  heroIds.push(hero.heroId);
  const pick = { heroId: hero.heroId, roleType: "mid", team: "red", equipIds: [] };
  await assert.rejects(() => saveTournamentPick(splitTournament.id, userIds[0], { ...pick, targetUserId: userIds[2] }), PermissionError);
  await assert.rejects(() => saveTournamentPick(splitTournament.id, userIds[2], { ...pick, targetUserId: userIds[10] }), PermissionError);
  await assert.rejects(() => saveTournamentPick(splitTournament.id, userIds[2], { ...pick, team: "blue" }), /不一致/);
  await assert.rejects(() => saveTournamentPick(splitTournament.id, userIds[2], { ...pick, equipIds: [2147483647] }), /装备不存在/);
  await saveTournamentPick(splitTournament.id, userIds[2], pick);
  assert.equal((await prisma.tournamentPick.findUniqueOrThrow({
    where: { tournamentId_userId: { tournamentId: splitTournament.id, userId: userIds[2] } },
  })).team, "red");
  await assert.rejects(() => deleteRoom(splitTournament.id, { userId: userIds[0], role: "user" }), /归档/);
  await assert.rejects(() => updateRoom(splitTournament.id, userIds[0], {
    deadline: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
  }), /分队/);
  // Race for the last free slot using only records created by this test.
  const powerUser = userIds[3];
  const preferences = ROLES.map((role, index) => ({ role_type: role, preference_rank: index + 1, role_rank: 6 }));
  await savePreferences(powerUser, preferences);
  await assert.rejects(savePreferences(powerUser, preferences.map(row => ({ ...row, preference_rank: 1 }))), ServiceError);
  assert.deepEqual((await getPreferences(powerUser)).preferences.map(row => row.roleType), ROLES);
  const testHeroes = [hero];
  for (let n = 1; n < 4; n++) {
    const created = await prisma.hero.create({ data: {
      heroId: hero.heroId + n, name: prefix + "_hero" + n, title: "integration", roleType: "mid",
      imageUrl: "integration.png", skillsJson: "[]",
    } });
    testHeroes.push(created);
    heroIds.push(created.heroId);
  }
  const add = (index: number) => addPower(powerUser, {
    roleType: "mid", heroId: testHeroes[index].heroId, heroName: "ignored", powerScore: 5000,
  });
  const savedPower = await add(0);
  assert.equal(savedPower.heroName, hero.name);
  await assert.rejects(add(0), (error: unknown) => error instanceof ServiceError && error.status === 409);
  await assert.rejects(removePower(userIds[4], savedPower.id), (error: unknown) => error instanceof ServiceError && error.status === 404);
  await add(1);
  const attempts = await Promise.allSettled([add(2), add(3)]);
  assert.equal(attempts.filter(result => result.status === "fulfilled").length, 1, "only one request may take slot three");
  for (const result of attempts) if (result.status === "rejected") {
    assert.ok(result.reason instanceof ServiceError && [400, 409].includes(result.reason.status));
  }
  assert.equal(await prisma.heroPower.count({ where: { userId: powerUser, roleType: "mid" } }), 3);
  await removePower(powerUser, savedPower.id);
  assert.equal(await prisma.heroPower.count({ where: { userId: powerUser, roleType: "mid" } }), 2);

  const notice = await prisma.announcement.create({ data: {
    title: prefix, version: "v1", brief: "test", content: prefix, slug: prefix, published: false,
  } });
  noticeId = notice.id;
  await assert.rejects(publishedChangelog(prefix), (error: unknown) => error instanceof ServiceError && error.status === 404);
  await prisma.announcement.update({ where: { id: notice.id }, data: { published: true } });
  const published = await publishedChangelog(prefix);
  assert.ok(published.content?.includes(prefix));
  console.log("Role ordering, cross-account denial, concurrent hero limits and publication visibility passed.");

  const heroPlayer = await prisma.matchPlayer.update({
    where: { id: bluePlayer.id },
    data: { heroId: hero.heroId, heroName: hero.name },
  });
  await applyMatchCorrection({ userId: userIds[0], role: "admin" }, match.id, {
    matchPlayerId: heroPlayer.id,
    field: "heroName",
    value: "人工纠正英雄",
    reason: "集成测试英雄纠错",
    expectedUpdatedAt: heroPlayer.updatedAt.toISOString(),
    expectedMatchRevision: 2,
  });
  const correctedHero = await prisma.matchPlayer.findUniqueOrThrow({ where: { id: heroPlayer.id } });
  assert.equal(correctedHero.heroId, null, "manual hero-name correction must detach the stale Hero relation");
  assert.equal(correctedHero.heroName, "人工纠正英雄");

  await prisma.matchScreenshot.create({
    data: {
      matchId: match.id,
      type: "DATA",
      storageKey: `match-screenshots/2026/08/${prefix}-data.png`,
      originalFilename: "data.png",
      mimeType: "image/png",
      size: 8,
      sha256: "a".repeat(64),
      uploadedById: userIds[0],
    },
  });
  await assert.rejects(() => prisma.matchScreenshot.create({
    data: {
      matchId: match.id,
      type: "DATA",
      storageKey: `match-screenshots/2026/08/${prefix}-duplicate.png`,
      originalFilename: "duplicate.png",
      mimeType: "image/png",
      size: 8,
      sha256: "b".repeat(64),
      uploadedById: userIds[0],
    },
  }), (error: unknown) => typeof error === "object" && error !== null && "code" in error && error.code === "P2002");

  const post = await prisma.combatPost.create({
    data: {
      authorId: userIds[0],
      matchId: match.id,
      tournamentId: splitTournament.id,
      title: `${prefix}_post`,
      content: "integration content",
      videoStorageKey: `post-videos/2026/08/${prefix}.mp4`,
      originalFilename: "clip.mp4",
      mimeType: "video/mp4",
      size: 12,
      sha256: "c".repeat(64),
    },
  });
  await prisma.combatPostLike.create({ data: { postId: post.id, userId: userIds[1] } });
  await assert.rejects(
    () => prisma.combatPostLike.create({ data: { postId: post.id, userId: userIds[1] } }),
    (error: unknown) => typeof error === "object" && error !== null && "code" in error && error.code === "P2002",
  );

  const redRoom = match.tacticRooms.find(({ side }) => side === "red");
  assert.ok(redRoom);
  const layer = await prisma.tacticLayer.create({
    data: { roomId: redRoom.id, name: "开局", sortOrder: 0, createdById: userIds[0] },
  });
  await prisma.tacticRoute.create({
    data: { layerId: layer.id, ownerMemberId: userIds[0], colorKey: "crimson", geometry: { version: 1, arrow: true, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] } },
  });
  await assert.rejects(() => prisma.tacticRoute.create({
    data: { layerId: layer.id, ownerMemberId: userIds[0], colorKey: "crimson", geometry: { version: 1, arrow: true, points: [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.9 }] } },
  }), (error: unknown) => typeof error === "object" && error !== null && "code" in error && error.code === "P2002");

  await assert.rejects(
    () => deleteUserAndOwnedTournaments(userIds[0]),
    (error: unknown) => error instanceof ServiceError && error.code === "BUSINESS_VALIDATION_FAILED",
    "room owners must transfer or delete their room before account deletion",
  );
  const anonymized = await deleteUserAndOwnedTournaments(userIds[9]);
  assert.equal(anonymized.mode, "anonymized");
  const historicalUser = await prisma.user.findUniqueOrThrow({ where: { id: userIds[9] } });
  assert.ok(historicalUser.deletedAt);
  assert.equal(historicalUser.isTemporary, true);
  assert.equal(await prisma.matchPlayer.count({ where: { matchId: match.id, memberId: userIds[9] } }), 1, "historical match membership must remain intact");

  const disposable = await prisma.user.create({ data: { username: `${prefix}_disposable`, passwordHash: "integration-test" } });
  userIds.push(disposable.id);
  const pending = await createPasswordResetToken(disposable.id, disposable.sessionVersion);
  const nextVersion = await updateCredentials({ id: disposable.id, sessionVersion: disposable.sessionVersion }, {
    securityQuestion: "CI", securityAnswerHash: "integration-fixture",
  });
  const replacement = { newPassword: "fixture-new-password", confirmPassword: "fixture-new-password" };
  const ip = prefix + "_fixture";
  await assert.rejects(() => completePasswordReset({ ...replacement, resetToken: pending }, ip),
    (error: unknown) => error instanceof ServiceError && error.code === "VALIDATION_ERROR");
  await assert.rejects(() => createPasswordResetToken(disposable.id, disposable.sessionVersion),
    (error: unknown) => error instanceof ServiceError && error.code === "INVALID_CREDENTIALS");
  const resetToken = await createPasswordResetToken(disposable.id, nextVersion);
  const results = await Promise.allSettled([1, 2].map(() => completePasswordReset({ ...replacement, resetToken }, ip)));
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1, "a reset token must work exactly once");
  assert.ok(results.some(result => result.status === "rejected" && result.reason instanceof ServiceError && result.reason.code === "VALIDATION_ERROR"));
  const changed = await prisma.user.findUniqueOrThrow({ where: { id: disposable.id } });
  assert.equal(changed.sessionVersion, nextVersion + 1);
  await assert.rejects(() => deleteUserAndOwnedTournaments(disposable.id, nextVersion));
  assert.equal((await deleteUserAndOwnedTournaments(disposable.id, changed.sessionVersion)).mode, "deleted");
  assert.equal(await prisma.user.findUnique({ where: { id: disposable.id } }), null);

  console.log("Capacity, split, match state/correction/account lifecycle, combat post, and tactic integration tests passed.");
} finally {
  if (noticeId !== undefined) await prisma.announcement.deleteMany({ where: { id: noticeId, slug: prefix } });
  await prisma.heroPower.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.rolePreference.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.combatPost.deleteMany({ where: { title: { startsWith: prefix } } });
  await prisma.adminOperation.deleteMany({ where: { tournamentId: { in: tournamentIds } } });
  await prisma.internalMatch.deleteMany({ where: { tournamentId: { in: tournamentIds } } });
  await prisma.tournament.deleteMany({ where: { id: { in: tournamentIds } } });
  await prisma.passwordResetToken.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.mediaUploadUsage.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.hero.deleteMany({ where: { heroId: { in: heroIds } } });
  await prisma.$disconnect();
}
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
