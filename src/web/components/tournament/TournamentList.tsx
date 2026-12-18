"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useAuth } from "@/features/auth/client";
import { protectedPageLoginRedirect } from "@/features/auth/redirect";
import { usePageResources } from "@/features/resource-scheduler/client";
import { createTournament, joinTournament, joinTournamentByCode, listPublicRooms, type JoinRoomPreview } from "@/features/tournaments/client/api";
import { normalizeTournamentDraft, ROOM_CODE_PATTERN, TOURNAMENT_ANNOUNCEMENT_MAX_LENGTH, TOURNAMENT_CAPACITY, TOURNAMENT_NAME_MAX_LENGTH } from "@/features/tournaments/model";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";
import { CalendarModal } from "@/web/components/ui/CalendarModal";
import { JoinRoomPreviewModal } from "./JoinRoomPreviewModal";
import { RoomCodeInput } from "./RoomCodeInput";
import { TournamentLobbyRooms, type LobbyData } from "./TournamentLobbyRooms";

const shell = "tournament-lobby page-shell page-shell--wide";

function LobbyBanner() {
  return <header className="lobby-banner">
    <div className="lobby-banner-copy">
      <p className="lobby-format"><ArenaIcon name="swords" width="17" height="17" />5v5 好友赛</p>
      <h1>赛事大厅</h1>
      <p className="lobby-banner-caption">每房 {TOURNAMENT_CAPACITY} 人 · 五路分队</p>
    </div>
  </header>;
}

function GuestLobby({ prefix, pathname }: { prefix: string; pathname: string }) {
  const [target, setTarget] = useState(pathname);
  const [rooms, setRooms] = useState<LobbyData | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void listPublicRooms(controller.signal).then(({ ok, data }) => {
      if (!ok || !Array.isArray(data.tournaments)) throw new Error(data.error || "公开房间暂时无法读取");
      if (!controller.signal.aborted) setRooms({ tournaments: [], publicTournaments: data.tournaments });
    }).catch((cause) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "公开房间暂时无法读取");
    });
    return () => controller.abort();
  }, [attempt]);
  useEffect(() => {
    const update = () => setTarget(pathname + window.location.search + window.location.hash);
    update();
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, [pathname]);
  return <div className={shell}>
    <div className="lobby-front"><LobbyBanner />
    <section className="lobby-access">
      <div><h2>登录后加入房间</h2><p>用好友发来的房间号参赛，也可以自己开一局。</p></div>
      <Link className="btn-primary" href={protectedPageLoginRedirect(target)}>登录并进入</Link>
    </section></div>
    {rooms ? <TournamentLobbyRooms initial={rooms} prefix={prefix} /> : error
      ? <p className="lobby-error" role="alert">{error} <button className="btn-subtle" onClick={() => setAttempt(attempt + 1)}>重试</button></p>
      : <p className="lobby-loading" role="status">正在读取公开房间…</p>}
  </div>;
}

export function TournamentList() {
  const { user, loaded } = useAuth();
  const pathname = usePathname();
  const prefix = /^\/m(?:\/|$)/.test(pathname) ? "/m" : "";
  if (!loaded) return <div className={shell}><div className="lobby-loading skeleton" role="status" aria-label="正在加载赛事大厅" /></div>;
  if (!user) return <GuestLobby pathname={pathname} prefix={prefix} />;
  return <AuthenticatedTournamentList key={user.userId} userId={user.userId} prefix={prefix} />;
}

type Operation = "create" | "preview" | "join";

function AuthenticatedTournamentList({ prefix, userId }: { prefix: string; userId: number }) {
  const router = useRouter();
  const { immediate, leaseId, loading, error: resourceError, loadResource, retry } = usePageResources("tournaments");
  const resource = immediate["tournaments.lobby"];
  const rooms = resource?.data as LobbyData | undefined;
  const listsReady = Boolean(rooms);
  const [name, setName] = useState("");
  const [deadline, setDeadline] = useState("");
  const [isPublic, setIsPublic] = useState(true);
  const [announcement, setAnnouncement] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [showCalendar, setShowCalendar] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [joinPreview, setJoinPreview] = useState<JoinRoomPreview | null>(null);
  const [pendingCode, setPendingCode] = useState<string | null>(null);
  const [operation, setOperation] = useState<Operation | null>(null);
  const [navigating, startTransition] = useTransition();
  const [failure, setFailure] = useState<{ operation: Operation; message: string } | null>(null);
  const [refreshError, setRefreshError] = useState("");
  const requestLock = useRef(false);
  const roomCodeInput = useRef<HTMLInputElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const busy = operation !== null || navigating;

  useEffect(() => {
    const followAnchor = () => {
      const hash = window.location.hash;
      if (hash === "#create-room") {
        setShowCreate(true);
        nameInput.current?.focus();
      } else if (hash === "#join-room") {
        roomCodeInput.current?.focus();
      }
    };
    followAnchor();
    window.addEventListener("hashchange", followAnchor);
    return () => window.removeEventListener("hashchange", followAnchor);
  }, []);

  useEffect(() => {
    if (showCreate) nameInput.current?.focus();
  }, [showCreate]);

  useEffect(() => {
    if (!listsReady || window.location.hash !== "#lobby-tournaments") return;
    const heading = document.getElementById("lobby-tournaments");
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "start" });
  }, [listsReady]);

  useEffect(() => {
    setRefreshError("");
    if (!leaseId) return;
    const controller = new AbortController();
    let refreshing = false;
    const refresh = async () => {
      if (document.visibilityState !== "visible" || refreshing) return;
      refreshing = true;
      try {
        await loadResource("tournaments.lobby", true, controller.signal);
        if (!controller.signal.aborted) setRefreshError("");
      } catch (cause) {
        if (!controller.signal.aborted) setRefreshError(cause instanceof Error ? cause.message : "房间列表刷新失败");
      } finally {
        refreshing = false;
      }
    };
    const restorePage = (event: PageTransitionEvent) => { if (event.persisted) void refresh(); };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("pageshow", restorePage);
    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("pageshow", restorePage);
    };
  }, [leaseId, loadResource]);

  async function perform(kind: Operation, work: () => Promise<void>) {
    if (requestLock.current || navigating) return;
    requestLock.current = true;
    setOperation(kind);
    setFailure(null);
    try {
      await work();
    } catch (cause) {
      setFailure({ operation: kind, message: cause instanceof Error ? cause.message : "请求失败，请重试" });
      if (kind === "join") setJoinPreview(null);
    } finally {
      requestLock.current = false;
      setOperation(null);
      setPendingCode(null);
    }
  }

  function enterRoom(id: number) {
    startTransition(() => router.push(prefix + "/tournaments/" + id));
  }

  function createRoom() {
    void perform("create", async () => {
      const draft = normalizeTournamentDraft({ name, deadline: deadline || undefined, isPublic, announcement });
      if (!draft.name || !draft.deadline) throw new Error("请填写赛事名称和截止时间");
      const { ok, data } = await createTournament({
        name: draft.name, deadline: draft.deadline.toISOString(), isPublic, announcement: draft.announcement ?? undefined,
      });
      if (!ok) throw new Error(data.error || "创建失败，请重试");
      enterRoom(data.tournament.id);
    });
  }

  function previewRoom(code: string) {
    void perform("preview", async () => {
      const trimmed = code.trim();
      if (!ROOM_CODE_PATTERN.test(trimmed)) throw new Error("请输入 6 位房间号");
      setPendingCode(trimmed);
      const { ok, data } = await joinTournamentByCode(trimmed);
      if (!ok) throw new Error(data.error || "查询房间失败，请重试");
      setJoinPreview(data);
    });
  }

  function confirmJoin() {
    if (!joinPreview || (!joinPreview.existing && !joinPreview.canJoin)) return;
    void perform("join", async () => {
      const { room, existing } = joinPreview;
      if (!existing) {
        const { ok, data } = await joinTournament(room.id, room.code);
        if (!ok) throw new Error(data.error || "加入失败，请重试");
      }
      enterRoom(room.id);
    });
  }

  const closePreview = useCallback(() => setJoinPreview(null), []);
  const closeCalendar = useCallback(() => setShowCalendar(false), []);

  return <div className={shell}>
    <div className="lobby-front"><LobbyBanner />
    <form id="join-room" className="lobby-join" aria-label="按房间号加入" onSubmit={event => { event.preventDefault(); previewRoom(joinCode); }}>
      <label htmlFor="lobby-code"><ArenaIcon name="ticket" />凭号进房</label>
      <div className="lobby-join-controls">
        <RoomCodeInput ref={roomCodeInput} id="lobby-code" value={joinCode} aria-label="6 位房间号" placeholder="6 位房间号"
          aria-invalid={failure?.operation === "preview"} aria-describedby={failure?.operation === "preview" ? "lobby-join-error" : undefined}
          onValueChange={value => { setJoinCode(value); setFailure(current => current?.operation === "preview" ? null : current); }}
          onPasteError={() => setFailure({ operation: "preview", message: "请粘贴一个完整的 6 位房间号或组队邀请" })} />
        <button type="submit" className="btn-primary" disabled={busy}>加入<ArenaIcon name="arrow" width="16" height="16" /></button>
      </div>
      <button type="button" className="btn-ghost lobby-create-toggle" disabled={busy}
        aria-expanded={showCreate} aria-controls="create-room" onClick={() => setShowCreate(!showCreate)}>
        <ArenaIcon name="plus" />{showCreate ? "收起创建" : "创建房间"}
      </button>
    </form></div>
    {failure && failure.operation !== "create" && <p id="lobby-join-error" role="alert" className="lobby-error">{failure.message}</p>}

    {showCreate && <form id="create-room" className="lobby-create" aria-labelledby="lobby-create-title" onSubmit={event => { event.preventDefault(); createRoom(); }}>
      <div className="lobby-create-heading">
        <h2 id="lobby-create-title">创建房间</h2>
        <label className="lobby-visibility"><input type="checkbox" checked={isPublic} onChange={event => setIsPublic(event.target.checked)} />公开赛事</label>
      </div>
      <div className="lobby-create-fields">
        <div className="lobby-field">
          <label htmlFor="lobby-name">赛事名称</label>
          <input id="lobby-name" ref={nameInput} type="text" placeholder="输入赛事名称" value={name}
            maxLength={TOURNAMENT_NAME_MAX_LENGTH} onChange={event => setName(event.target.value)} />
        </div>
        <div className="lobby-field">
          <span>报名截止</span>
          <button id="lobby-deadline" type="button" className="btn-ghost lobby-deadline" aria-haspopup="dialog" onClick={() => setShowCalendar(true)}>
            <ArenaIcon name="clock" />{deadline ? new Date(deadline).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "截止时间"}
          </button>
        </div>
      </div>
      {showMore && <div id="lobby-create-options" className="lobby-create-options">
        <div className="lobby-field">
          <label htmlFor="lobby-announcement">房间公告</label>
          <textarea id="lobby-announcement" rows={3} maxLength={TOURNAMENT_ANNOUNCEMENT_MAX_LENGTH} placeholder="给队友留句话（可选）"
            value={announcement} onChange={event => setAnnouncement(event.target.value)} />
        </div>
      </div>}
      {failure?.operation === "create" && <p role="alert" className="lobby-error">{failure.message}</p>}
      <div className="lobby-create-actions">
        <button type="button" className="btn-subtle" aria-expanded={showMore} aria-controls="lobby-create-options" onClick={() => setShowMore(!showMore)}>
          {showMore ? "收起" : "更多"}<ArenaIcon name="chevron" width="14" height="14" />
        </button>
        <p>{isPublic ? "其他玩家可在大厅找到此房间" : "仅通过房间号邀请好友"}</p>
        <button type="submit" className="btn-primary" disabled={busy}>{operation === "create" ? "创建中…" : "创建"}</button>
      </div>
    </form>}

    {showCalendar && <CalendarModal open={showCalendar} onClose={closeCalendar} onSelect={setDeadline} initialValue={deadline}
      title="设置报名截止时间" confirmLabel="使用此时间" />}
    {joinPreview && <JoinRoomPreviewModal preview={joinPreview} joining={operation === "join" || navigating} onClose={closePreview} onConfirm={confirmJoin} />}

    {(resourceError || refreshError) && <div className="lobby-error" role="alert">{resourceError || refreshError} <button type="button" className="btn-subtle" disabled={loading} onClick={retry}>重试</button></div>}
    {loading && !rooms && <p className="lobby-loading" role="status">正在加载房间…</p>}
    {rooms && <TournamentLobbyRooms key={leaseId + ":" + resource.version} initial={rooms} prefix={prefix} userId={userId}
      previewCode={previewRoom} pendingCode={pendingCode} busy={busy} />}
  </div>;
}
