"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";
import { CalendarModal } from "@/web/components/ui/CalendarModal";
import { useParams, usePathname, useRouter } from "next/navigation";
import { useToast } from "@/web/components/ui/Toast";
import { copyRoomInvite, copyText } from "@/web/components/ui/clipboard";
import { ROLE_LABELS } from "@/core/game";
import { getCurrentUser } from "@/features/auth/client/api";
import { protectedPageLoginRedirect } from "@/features/auth/redirect";
import { effectiveTournamentStatus, isTournamentRegistrationWindowOpen, TOURNAMENT_CAPACITY } from "@/features/tournaments/model";
import {
  extendTournament,
  getTournament,
  joinTournament,
  leaveTournament,
  splitTournament,
} from "@/features/tournaments/client/api";

import type { Tournament, SplitResult, TournamentViewer } from "./TournamentDetail.types";
import { TournamentAdminControls } from "./TournamentAdminControls";
import { TournamentAnnouncement } from "./TournamentAnnouncement";
import { TournamentMembers } from "./TournamentMembers";
import { TournamentResults } from "./TournamentResults";

// ============================================================================
// TournamentDetail — 赛事详情主页面
// ============================================================================
const WAITING_ROOM_REFRESH_MS = 15_000;

export function TournamentDetail() {
  const { id } = useParams<{ id: string }>();
  return <TournamentRoom key={id} id={id} />;
}

function TournamentRoom({ id }: { id: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const prefix = /^\/m(?:\/|$)/.test(pathname) ? "/m" : "";
  const [tournament, setTournament] = useState<Tournament | null>(null);
  const [splitResult, setSplitResult] = useState<SplitResult | null>(null);
  const [adminMsg, setAdminMsg] = useState("");
  const [pending, setPending] = useState<"join" | "leave" | "split" | "extend" | null>(null);
  const [me, setMe] = useState<TournamentViewer | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [extendFrom, setExtendFrom] = useState<string | null>(null);
  const roomSession = useRef<AbortController | null>(null);
  const pendingRead = useRef<AbortController | null>(null);
  const { success, error: showError } = useToast();

  const redirectToLogin = useCallback(() => {
    router.replace(protectedPageLoginRedirect(pathname + window.location.search));
  }, [pathname, router]);

  const refreshTournament = useCallback(async (background = false) => {
    if (!roomSession.current || roomSession.current.signal.aborted || (background && pendingRead.current)) return;
    pendingRead.current?.abort();
    const request = new AbortController();
    pendingRead.current = request;
    try {
      const { ok, status, data } = await getTournament(id, request.signal);
      if (request.signal.aborted) return;
      if (ok && data.tournament) {
        setLoadError(null);
        setTournament(data.tournament);
        setSplitResult(data.splitResult || null);
      } else if (status === 401) {
        redirectToLogin();
      } else if (!background || status === 403 || status === 404) {
        setLoadError(data.error || "战场加载失败，请稍后重试");
      }
    } catch (error) {
      if (!background && !request.signal.aborted) setLoadError(error instanceof Error ? error.message : "战场加载失败，请稍后重试");
    } finally {
      if (pendingRead.current === request) pendingRead.current = null;
    }
  }, [id, redirectToLogin]);

  useEffect(() => {
    const controller = new AbortController();
    roomSession.current = controller;
    setTournament(null);
    setSplitResult(null);
    setLoadError(null);
    getCurrentUser(controller.signal)
      .then(async ({ ok, status, data }) => {
        if (controller.signal.aborted) return;
        if (status === 401 || (ok && !data.user)) {
          redirectToLogin();
          return;
        }
        if (!ok) throw new Error(status === 403 ? "当前账号无法访问战场" : "登录状态检查失败，请稍后重试");
        setMe(data.user);
        await refreshTournament();
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : "战场加载失败，请稍后重试");
      });
    return () => {
      controller.abort();
      pendingRead.current?.abort();
    };
  }, [loadAttempt, refreshTournament, redirectToLogin]);

  const membership = tournament?.players.find(player => player.userId === me?.userId);
  const waitingForSplit = !loadError && !!membership && !splitResult
    && (tournament?.status === "recruiting" || tournament?.status === "locked");

  useEffect(() => {
    if (!waitingForSplit) return;
    const refreshVisibleRoom = () => {
      if (document.visibilityState === "visible") void refreshTournament(true);
    };
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) refreshVisibleRoom(); };
    const timer = window.setInterval(refreshVisibleRoom, WAITING_ROOM_REFRESH_MS);
    document.addEventListener("visibilitychange", refreshVisibleRoom);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisibleRoom);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [refreshTournament, waitingForSplit]);

  async function perform(action: NonNullable<typeof pending>, work: () => Promise<void>) {
    if (pending) return;
    setPending(action);
    try {
      await work();
    } catch (error) {
      showError(error instanceof Error ? error.message : "操作失败，请稍后重试");
    } finally {
      setPending(null);
    }
  }

  async function join() {
    const { ok, data } = await joinTournament(id);
    if (ok) { success("已加入房间"); await refreshTournament(); }
    else showError(data.error || "加入失败");
  }

  async function leave() {
    const { ok, data } = await leaveTournament(id);
    if (ok) { success("已退出房间"); await refreshTournament(); }
    else showError(data.error || "退出失败");
  }

  async function doSplit() {
    setAdminMsg("");
    if (playerCount !== TOURNAMENT_CAPACITY) {
      setAdminMsg(`分队需要正好${TOURNAMENT_CAPACITY}人，当前${playerCount}人`);
      return;
    }
    const { ok, data } = await splitTournament<SplitResult & { error?: string; isBeforeDeadline?: boolean }>(id);
    if (ok) {
      pendingRead.current?.abort();
      setSplitResult(data);
      setTournament((prev) => prev ? { ...prev, status: "completed", splitResult: data } : null);
      if (data.isBeforeDeadline) {
        success("分队完成！（截止时间未到，提前锁定）");
      } else {
        success("分队完成！");
      }
    } else {
      setAdminMsg(data.error || "分队失败");
    }
  }

  async function doExtend(datetime: string) {
    setExtendFrom(null);
    setAdminMsg("");
    const { ok, data } = await extendTournament(id, new Date(datetime).toISOString());
    if (ok) { success("截止时间已延长"); await refreshTournament(); }
    else showError(data.error || "延长失败");
  }

  if (loadError) return (
    <div className="tournament-detail page-shell page-shell--medium">
      <div className="card" role="alert">
        <h1 className="text-xl font-bold text-text">暂时无法进入战场</h1>
        <p className="mt-3 text-text-muted break-words">{loadError}</p>
        <div className="mt-5 flex flex-wrap gap-3">
          <button type="button" className="btn-primary" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>重试</button>
          <Link className="btn-secondary" href={`${prefix}/tournaments`}>返回战场列表</Link>
        </div>
      </div>
    </div>
  );

  // ── SKELETON LOADING ──
  if (!tournament) return (
    <div className="tournament-detail page-shell page-shell--medium">
      {/* Title skeleton */}
      <div className="skeleton" style={{ height: 40, width: 240, marginBottom: 12, borderRadius: "var(--radius-sm)" }} />
      <div className="skeleton" style={{ height: 16, width: 320, maxWidth: "100%", marginBottom: 36, borderRadius: "var(--radius-sm)" }} />

      {/* Card skeleton */}
      <div className="card" style={{ padding: "24px", marginBottom: 20 }}>
        <div className="skeleton" style={{ height: 14, width: 80, marginBottom: 16, borderRadius: 4 }} />
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="skeleton" style={{ height: 34, width: 110, borderRadius: "var(--radius-sm)" }} />
          ))}
        </div>
      </div>

      {/* Action skeleton */}
      <div style={{ display: "flex", gap: 12 }}>
        <div className="skeleton" style={{ height: 44, width: 140, borderRadius: "var(--radius-sm)" }} />
        <div className="skeleton" style={{ height: 44, width: 120, borderRadius: "var(--radius-sm)" }} />
      </div>
    </div>
  );

  // ── PERMISSION CHECKS ──
  const isAdmin = tournament.admins.some((a) => a.userId === me?.userId);
  const isOwner = tournament.admins.some((a) => a.userId === me?.userId && a.role === "owner");
  const isPlayer = !!membership;
  const playerCount = tournament.playerCount
    ?? tournament.players.filter((p) => !p.isSpectator).length;
  const tempCount = tournament.players.filter((p) => p.isTemporary && !p.isSpectator).length;
  const isOverdue = tournament.deadline ? new Date(tournament.deadline) < new Date() : false;

  const isFull = playerCount >= TOURNAMENT_CAPACITY;
  const effectiveStatus = effectiveTournamentStatus(tournament.status, splitResult !== null);
  const canJoin = !isFull && isTournamentRegistrationWindowOpen(effectiveStatus, tournament.deadline);
  const ownTeam = splitResult?.teamRed.some(p => p.userId === me?.userId) ? "red"
    : splitResult?.teamBlue.some(p => p.userId === me?.userId) ? "blue" : null;
  const ownSlot = ownTeam && splitResult
    ? (ownTeam === "red" ? splitResult.teamRed : splitResult.teamBlue).find(p => p.userId === me?.userId)
    : undefined;
  const isSplit = effectiveStatus === "completed";
  const isCapacityLocked = isFull && !isSplit;
  const statusLabel =
    effectiveStatus === "finished" ? "已结束"
    : isSplit ? "已分队"
    : isCapacityLocked ? "满员已截止"
    : canJoin ? "报名中"
    : "报名已截止";

  const statusTone = canJoin ? "open" : isSplit ? "split" : "closed";
  const showWaiting = waitingForSplit && !membership?.isSpectator;
  const splitAction = isAdmin && !splitResult && ["recruiting", "locked"].includes(tournament.status) && (
    <button type="button" className="btn-primary room-split-action" disabled={playerCount !== TOURNAMENT_CAPACITY || !!pending}
      onClick={() => void perform("split", doSplit)}>
      <ArenaIcon name="swords" width="18" height="18" />
      {pending === "split" ? "正在分队…" : `分队 (${playerCount}/${TOURNAMENT_CAPACITY})`}
    </button>
  );

  return (
    <div
      className="tournament-detail page-shell page-shell--wide animate-fade-in"
    >

      <nav className="room-breadcrumb" aria-label="面包屑">
        <Link href={`${prefix}/tournaments`}>赛事大厅</Link><ArenaIcon name="chevron" width="14" height="14" /><span>赛事房间</span>
        {isAdmin && <a className="room-admin-shortcut" href="#room-management">房间管理<ArenaIcon name="chevron" width="15" height="15" /></a>}
      </nav>
      <div className="room-stage">
      <header className="room-masthead">
        <div className="room-masthead-title">
          <span className="room-status" data-tone={statusTone}>{statusLabel}</span>
          <h1>{tournament.name}</h1>
        </div>
        <div className="room-capacity">
          <span>参战席位</span>
          <strong>{playerCount}<small> / {TOURNAMENT_CAPACITY}</small></strong>
          <div className="room-capacity-track" aria-hidden="true">
            {Array.from({ length: TOURNAMENT_CAPACITY }, (_, index) => <i key={index} data-filled={index < playerCount} />)}
          </div>
        </div>
        <div className="room-masthead-meta">
          <button
            type="button"
            className="room-code"
            aria-label={`复制房间号 ${tournament.code}`}
            title="点击复制房间号"
            onClick={async () => {
              try { await copyText(tournament.code); success("房间号已复制: " + tournament.code); }
              catch { showError("复制失败，请手动复制房间号：" + tournament.code); }
            }}
          >
            <span>房间号</span>
            <strong>#{tournament.code}</strong>
            <ArenaIcon name="copy" width="14" height="14" />
          </button>
          <div className="room-deadline">
          <span><ArenaIcon name="clock" width="15" height="15" />截止时间 <time dateTime={tournament.deadline}>{new Date(tournament.deadline).toLocaleString("zh-CN", { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</time>{isOverdue && "（已过期）"}</span>
          {isAdmin && !splitResult && playerCount < TOURNAMENT_CAPACITY && (
            <button type="button" className="btn-subtle" disabled={!!pending} onClick={() => setExtendFrom(tournament.deadline)}>延长截止</button>
          )}
          </div>
        </div>
      </header>

      <div className="room-outcome" aria-live="polite" aria-atomic="true">
      {showWaiting && (
        <section className="room-waiting" aria-labelledby="room-wait-title">
          <div>
            <span className="room-wait-registration"><ArenaIcon name="shield" width="16" height="16" />已报名</span>
            <h2 id="room-wait-title">{isFull
              ? (isAdmin ? "人已到齐，可以分队" : "人已到齐，等待分队")
              : `还差 ${TOURNAMENT_CAPACITY - playerCount} 人到齐`}</h2>
            {!canJoin && !(isAdmin && isFull) && <p>{isFull ? "分队后会在这里显示你的队伍和分路。"
              : isAdmin ? "报名已截止，可延长截止时间。" : "报名已截止，等待房间管理调整。"}</p>}
          </div>
          {isFull && splitAction}
          {canJoin && <button type="button" className="btn-primary room-invite" onClick={async () => {
            try { await copyRoomInvite(tournament); success("组队邀请已复制，可以发给队友了"); }
            catch { showError("复制失败，可分享房间号 #" + tournament.code); }
          }}>
            <ArenaIcon name="copy" width="16" height="16" />复制组队邀请
          </button>}
        </section>
      )}
      {ownTeam && (
        <section aria-labelledby="my-split-title" className={`room-own-result room-own-result--${ownTeam}`}>
          <span className="room-team-emblem"><ArenaIcon name="crest" width="24" height="24" /></span>
          <div><h2 id="my-split-title">我的分队结果</h2>
          <strong>{ownTeam === "red" ? "红队" : "蓝队"}</strong></div>
          <p>我的分路：{ROLE_LABELS[ownSlot?.assignedRole ?? ownSlot?.roleType ?? ""] || "待确认"}</p>
        </section>
      )}
      </div>
      </div>

      <CalendarModal
        open={extendFrom !== null && isAdmin && !splitResult}
        onClose={() => setExtendFrom(null)}
        onSelect={datetime => perform("extend", () => doExtend(datetime))}
        initialValue={extendFrom ?? tournament.deadline}
        minValue={extendFrom ?? tournament.deadline}
        title="延长报名截止时间"
        confirmLabel="确认延长"
      />

      <TournamentResults
        tournament={tournament} splitResult={splitResult} me={me}
        ownTeam={ownTeam} isAdmin={isAdmin} isOwner={isOwner}
      />

      {/* Visitor preview — information first, member identities stay private */}
      {!isPlayer && !isAdmin && tournament.isPublic && (
        <section className="room-visitor">
          <div><h2>{canJoin ? "加入前请确认房间信息" : "房间信息"}</h2>
            <h3>房间公告</h3><p>{tournament.announcement || "房主暂未发布公告"}</p>
          </div>
          <button type="button" onClick={() => void perform("join", join)} disabled={!canJoin || !!pending} className="btn-primary">
            {pending === "join" ? "加入中…" : canJoin ? "确认加入" : isFull ? "房间已满员" : "报名已截止"}
          </button>
        </section>
      )}

      {adminMsg && <p className="room-message" role="status">{adminMsg}</p>}

      {(isPlayer || isAdmin) && <div className="room-directory">
        <TournamentMembers
          id={id} tournament={tournament} splitResult={splitResult} me={me}
          isAdmin={isAdmin} isOwner={isOwner}
          playerCount={playerCount} tempCount={tempCount}
          refreshTournament={refreshTournament}
        />
        {(isAdmin || tournament.announcement) && <aside className="room-desk">
          {isAdmin && <TournamentAdminControls id={id} tournament={tournament} splitResult={splitResult} isOwner={isOwner}
            playerCount={playerCount} tempCount={tempCount} splitAction={showWaiting && isFull ? null : splitAction} refreshTournament={refreshTournament} />}
          <TournamentAnnouncement id={id} tournament={tournament} isPlayer={isPlayer} isAdmin={isAdmin} refreshTournament={refreshTournament} />
        </aside>}
      </div>}
      {/*  LEAVE (non-admin players)                                            */}
      {/* ================================================================== */}
      {!isAdmin && isPlayer && tournament.status === "recruiting" && (
        <div className="room-leave">
          <button type="button" onClick={() => void perform("leave", leave)} disabled={!!pending} className="btn-danger">
            {pending === "leave" ? "退出中…" : "退出赛事"}
          </button>
        </div>
      )}

    </div>
  );
}
