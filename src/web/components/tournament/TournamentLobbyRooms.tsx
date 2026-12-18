"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { listTournaments } from "@/features/tournaments/client/api";
import { protectedPageLoginRedirect } from "@/features/auth/redirect";
import { isTournamentRegistrationWindowOpen, TOURNAMENT_CAPACITY } from "@/features/tournaments/model";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";

type ListKind = "tournaments" | "publicTournaments";
interface LobbyRoom {
  id: number;
  name: string;
  code: string;
  deadline: string;
  status: string;
  _count: { players: number };
  admins?: { userId: number; role: string }[];
}

export interface LobbyData {
  tournaments: LobbyRoom[];
  publicTournaments: LobbyRoom[];
  nextCursors?: Record<ListKind, number | null>;
}

const stateLabels = { open: "报名中", full: "已满员", closed: "报名已截止", split: "已分队", finished: "已结束" };

function roomState(room: LobbyRoom, now: number): keyof typeof stateLabels {
  if (room.status === "completed") return "split";
  if (room.status === "finished") return "finished";
  if (room._count.players >= TOURNAMENT_CAPACITY) return "full";
  return isTournamentRegistrationWindowOpen(room.status, room.deadline, now) ? "open" : "closed";
}

const deadlineFormat = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const partySizes = [0, 1, 2, 3, 4, 5];
const partyStorageKey = "wzywt:lobby:party-size";

function RoomFilter({ title, kind, value, onChange }: {
  title: string;
  kind: ListKind;
  value: string;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = `lobby-search-${kind}`;

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  function close() {
    onChange("");
    setOpen(false);
    trigger.current?.focus();
  }

  return <>
    <button type="button" className="lobby-search-toggle" ref={trigger}
      aria-label={open ? `关闭${title}搜索` : `搜索${title}`} aria-expanded={open} aria-controls={id}
      onClick={() => open ? close() : setOpen(true)}>
      <ArenaIcon name={open ? "plus" : "search"} width="18" height="18" />
    </button>
    <div id={id} className="lobby-search-box" hidden={!open}>
      <input ref={input} type="search" value={value} aria-label={`在已载入的${title}中搜索`}
        placeholder="按房间名或房间号筛选" onChange={event => onChange(event.target.value)}
        onKeyDown={event => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            close();
          }
        }} />
    </div>
  </>;
}

export function TournamentLobbyRooms({ initial, prefix, userId, previewCode, pendingCode, busy }: {
  initial: LobbyData;
  prefix: string;
  userId?: number;
  previewCode?: (code: string) => void;
  pendingCode?: string | null;
  busy?: boolean;
}) {
  const [data, setData] = useState(initial);
  const [partySize, setPartySize] = useState(0);
  const [queries, setQueries] = useState({ publicTournaments: "", tournaments: "" });
  const [now, setNow] = useState(Date.now);
  const [loadingMore, setLoadingMore] = useState<ListKind | null>(null);
  const [failure, setFailure] = useState<{ kind: ListKind; message: string } | null>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    try {
      const saved = Number(sessionStorage.getItem(partyStorageKey));
      if (partySizes.includes(saved)) setPartySize(saved);
    } catch { /* The filter also works when browser storage is disabled. */ }
  }, []);

  function chooseParty(size: number) {
    setPartySize(size);
    try { sessionStorage.setItem(partyStorageKey, String(size)); } catch { /* Keep the in-memory selection. */ }
  }

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      clearTimeout(timer);
      const time = Date.now();
      setNow(time);
      let nextDeadline = Infinity;
      for (const room of [...data.publicTournaments, ...data.tournaments]) {
        if (roomState(room, time) === "open") nextDeadline = Math.min(nextDeadline, Date.parse(room.deadline));
      }
      if (Number.isFinite(nextDeadline)) timer = setTimeout(update, Math.min(nextDeadline - time + 1, 2_147_483_647));
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", update); };
  }, [data]);

  async function loadMore(kind: ListKind) {
    const cursor = data.nextCursors?.[kind];
    if (!cursor || inFlight.current) return;
    inFlight.current = true;
    setLoadingMore(kind);
    setFailure(null);
    try {
      const result = await listTournaments({ [kind]: cursor });
      if (!result.ok) throw new Error(result.data.error || "房间列表加载失败，请重试");
      const page = result.data as Partial<LobbyData>;
      const items = page[kind];
      if (!Array.isArray(items)) throw new Error("房间列表加载失败，请重试");
      setData(current => {
        const known = new Set(current[kind].map(room => room.id));
        return {
          ...current,
          [kind]: [...current[kind], ...items.filter(room => !known.has(room.id))],
          nextCursors: {
            tournaments: current.nextCursors?.tournaments ?? null,
            publicTournaments: current.nextCursors?.publicTournaments ?? null,
            [kind]: page.nextCursors?.[kind] ?? null,
          },
        };
      });
    } catch (cause) {
      setFailure({ kind, message: cause instanceof Error ? cause.message : "加载失败，请重试" });
    } finally {
      inFlight.current = false;
      setLoadingMore(null);
    }
  }

  return <div className="lobby-register">
    {(["publicTournaments", "tournaments"] as const).map(kind => {
      const isPublic = kind === "publicTournaments";
      if (!isPublic && !userId) return null;
      const title = isPublic ? "公开房间" : "我的房间";
      const filterSize = isPublic ? partySize : 0;
      const query = queries[kind].trim().toLowerCase();
      const rows = data[kind]
        .filter(room => !query || room.name.toLowerCase().includes(query) || ("#" + room.code).toLowerCase().includes(query))
        .map(room => ({ room, state: roomState(room, now), free: TOURNAMENT_CAPACITY - room._count.players }))
        .filter(({ state, free }) => !filterSize || (state === "open" && free >= filterSize));
      if (isPublic) rows.sort((a, b) => Number(b.state === "open") - Number(a.state === "open"));
      return <section className="lobby-section" data-list={kind} aria-labelledby={`lobby-${kind}`} key={kind}>
        <div className="lobby-section-heading">
          <h2 id={`lobby-${kind}`} tabIndex={-1}><ArenaIcon name={isPublic ? "users" : "ticket"} />{title}</h2>
          <span role="status" data-filtered={Boolean(filterSize || query)}>{filterSize || query
            ? `已载入 ${data[kind].length} 间 · ${rows.length} 间符合`
            : `${rows.length}${data.nextCursors?.[kind] ? "+" : ""} 间`}</span>
          {userId && <a className="lobby-list-shortcut" href={isPublic ? "#lobby-tournaments" : "#lobby-publicTournaments"}>
            {isPublic ? "我的房间" : "公开房间"}<ArenaIcon name="chevron" width="14" height="14" />
          </a>}
          {data[kind].length > 0 && <RoomFilter kind={kind} title={title} value={queries[kind]}
            onChange={value => setQueries(prev => ({ ...prev, [kind]: value }))} />}
        </div>
        {isPublic && <div className="lobby-party-filter">
          <p id="lobby-party-label">同行人数 <small>含自己</small></p>
          <div role="radiogroup" aria-labelledby="lobby-party-label" className="lobby-party-options">
            {partySizes.map(size => <label key={size}>
              <input type="radio" name="lobby-party" checked={partySize === size} onChange={() => chooseParty(size)} />
              <span>{size ? `${size} 人` : "不限"}</span>
            </label>)}
          </div>
        </div>}
        {rows.length ? <ul className="lobby-room-list">
          {rows.map(({ room, state, free }) => {
            const canJoin = isPublic && state === "open";
            const admin = room.admins?.find(entry => entry.userId === userId);
            return <li key={room.id} className="lobby-room-row" data-state={state}>
              <div className="lobby-room-info">
                <h3 className="lobby-room-title">{room.name}</h3>
                <div className="lobby-room-meta">
                  <span className="lobby-room-code" aria-label={`房间号 ${room.code}`}>#{room.code}</span>
                  {admin && <span>{admin.role === "owner" ? "房主" : "管理员"}</span>}
                </div>
              </div>
              <div className="lobby-room-capacity">
                <span className="lobby-occupancy" aria-label={`已报名 ${room._count.players} 人，限 ${TOURNAMENT_CAPACITY} 人`}><strong>{room._count.players}</strong><small>/{TOURNAMENT_CAPACITY} 人</small></span>
                <span className="lobby-remaining">{state !== "open" ? stateLabels[state]
                  : !filterSize ? `还差 ${free} 人`
                  : free === filterSize ? "正好坐满" : `同行入座后余 ${free - filterSize} 席`}</span>
              </div>
              <meter className="lobby-seat-meter" aria-label="参战席位" min={0} max={TOURNAMENT_CAPACITY} value={room._count.players}
                style={{ maskSize: `${100 / TOURNAMENT_CAPACITY}% 100%` }} />
              <div className="lobby-room-footer">
                <span className="lobby-room-date"><ArenaIcon name="clock" width="14" height="14" /><time dateTime={room.deadline}>{deadlineFormat.format(new Date(room.deadline))}</time> 截止</span>
              {canJoin && previewCode
                ? <button type="button" className="btn-primary lobby-room-action" disabled={busy} onClick={() => previewCode(room.code)}>{pendingCode === room.code ? "正在查询…" : "加入房间"}</button>
                : <Link prefetch={false} className="btn-ghost lobby-room-action" href={userId ? `${prefix}/tournaments/${room.id}` : protectedPageLoginRedirect(`${prefix}/tournaments/${room.id}`)}>{!userId && canJoin ? "登录报名" : isPublic ? "查看房间" : "进入房间"}</Link>}
              </div>
            </li>;
          })}
        </ul> : query ? <div className="lobby-empty">
          <ArenaIcon name="search" />
          <p>未找到匹配的房间</p>
          <small>{data.nextCursors?.[kind] ? "在已载入的房间中查找，可加载更多再试。" : "请检查房间名、房间号或筛选条件。"}</small>
        </div> : filterSize && data[kind].length > 0 ? <div className="lobby-empty">
          <ArenaIcon name="search" />
          <p>暂未找到可容纳 {filterSize} 人的房间</p>
          <small>{data.nextCursors?.[kind] ? "可以加载更多公开房间，或切回「不限」。" : "切回「不限」可以查看其他公开房间。"}</small>
        </div> : <div className="lobby-empty">
          <ArenaIcon name={isPublic ? "swords" : "users"} />
          <p>{isPublic ? "暂无公开房间" : "你还没有加入房间"}</p>
          <small>{isPublic ? "好友的非公开房间可以通过房间号加入。" : "你创建或参加的赛事会列在这里。"}</small>
        </div>}
        {failure?.kind === kind && <p className="lobby-error" role="alert">{failure.message}</p>}
        {data.nextCursors?.[kind] && <button type="button" className="btn-subtle lobby-load-more" disabled={loadingMore !== null} onClick={() => void loadMore(kind)}>{loadingMore === kind ? "加载中…" : `加载更多${title}`}</button>}
      </section>;
    })}
  </div>;
}
