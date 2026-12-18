"use client";

import Link from "next/link";
import { PartyFilter, roomState } from "../tournament/RoomAvailability";
import { TOURNAMENT_CAPACITY } from "@/features/tournaments/model";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";
import { copyRoomInvite, copyText } from "@/web/components/ui/clipboard";
import { useToast } from "@/web/components/ui/Toast";
import styles from "./HomeRoomBoard.module.css";

export interface PublicHomeRoom {
  id: number;
  name: string;
  code: string;
  announcement: string | null;
  _count: { players: number };
  deadline: string;
  status: string;
}

interface HomeRoomBoardProps {
  rooms: PublicHomeRoom[];
  now: number;
  partySize: number;
  onParty: (size: number) => void;
  prefix: string;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  refreshing: boolean;
  refreshFailed: boolean;
  onRefresh: () => void;
  expandedId: number | null;
  onExpand: (id: number | null) => void;
}

const deadlineFormat = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
});
const seats = Array.from({ length: TOURNAMENT_CAPACITY }, (_, index) => index);

function availability(room: PublicHomeRoom, open: boolean) {
  if (room.status === "completed") return "已分队";
  if (room.status === "finished") return "已结束";
  if (room._count.players >= TOURNAMENT_CAPACITY) return "已满员";
  return open ? `缺 ${TOURNAMENT_CAPACITY - room._count.players} 人` : "报名截止";
}

export function HomeRoomBoard({
  rooms, now, partySize, onParty, prefix, loading, error, onRetry, refreshing, refreshFailed, onRefresh, expandedId, onExpand,
}: HomeRoomBoardProps) {
  const { success, error: toastError } = useToast();
  const available = rooms.filter(room => roomState(room, now) === "open");
  const freeSeats = available.reduce((total, room) => total + TOURNAMENT_CAPACITY - room._count.players, 0);

  async function copyRoomCode(code: string) {
    try {
      await copyText(code);
      success(`房间号已复制：${code}`);
    } catch {
      toastError(`复制失败，请手动复制房间号：${code}`);
    }
  }

  async function copyInvite(room: PublicHomeRoom) {
    try {
      await copyRoomInvite(room);
      success("组队邀请已复制，可以发给队友了");
    } catch {
      toastError(`复制失败，可分享房间号 #${room.code}`);
    }
  }

  return <section className={styles.board} aria-labelledby="rooms-title">
    <header className={styles.header}>
      <h2 id="rooms-title"><ArenaIcon name="swords" />公开房间</h2>
      {!loading && !error && <button className={styles.refresh} type="button" onClick={onRefresh}
        disabled={refreshing} aria-label="刷新公开房间" title="刷新公开房间">
        <ArenaIcon name="refresh" width="17" height="17" />
      </button>}
      <Link prefetch={false} href={`${prefix}/tournaments`} className={styles.all}>全部房间<ArenaIcon name="chevron" width="15" height="15" /></Link>
    </header>
    {!loading && !error && (rooms.length > 0 || partySize > 0) && <div className={styles.filters}>
      <PartyFilter partySize={partySize} onChange={onParty} />
      <span className={styles.summary} role="status">
        {partySize ? <><b>{rooms.length}</b> 间符合</> : <><b>{available.length}</b> 间可报 · <b>{freeSeats}</b> 个空位</>}
      </span>
    </div>}
    {!loading && !error && <div className={styles.update} role="status">
      {refreshing ? "正在刷新房间…" : refreshFailed ? "刷新失败，仍显示上次的房间列表" : ""}
    </div>}
    {error ? <div className={styles.message} role="alert">
      <p>暂时无法读取公开房间</p><button type="button" onClick={onRetry}>重新加载</button>
    </div> : loading ? <div className={styles.message} role="status">正在加载房间…</div> :
      rooms.length === 0 && partySize ? <div className={styles.message}>
        <p>这里暂时没有能容纳 {partySize} 人的房间</p>
        <button type="button" onClick={() => onParty(0)}>清除人数筛选</button>
        <Link prefetch={false} href={prefix + "/tournaments"}>去大厅找更多</Link>
      </div> : rooms.length === 0 ? <div className={styles.empty}>
        <span className={styles.emptyIcon}><ArenaIcon name="users" width="23" height="23" /></span>
        <div><h3>暂无公开房间</h3><p>可以自己开一局，或粘贴好友发来的组队邀请。</p></div>
        <Link prefetch={false} href={prefix + "/tournaments#create-room"}><ArenaIcon name="plus" width="16" height="16" />开一局</Link>
      </div> : <div className={styles.list}>
        {rooms.slice(0, 6).map(room => {
          const count = room._count.players;
          const open = roomState(room, now) === "open";
          const href = `${prefix}/tournaments/${room.id}`;
          const expanded = expandedId === room.id;
          return <article className={`arena-room ${styles.room}`} key={room.id} data-open={open} data-expanded={expanded}>
            <span className={styles.badge} data-tint={room.id % 4} aria-hidden="true">
              <span>{Array.from(room.name.trim())[0]}</span>
            </span>
            <div className={styles.identity}>
              <div className={styles.roomTitle}>
                <h3><Link prefetch={false} href={href}>{room.name}</Link></h3>
                <span className={styles.status}>{partySize && open && TOURNAMENT_CAPACITY - count === partySize ? "正好坐满" : availability(room, open)}</span>
              </div>
              {room.announcement && <p>{room.announcement}</p>}
            </div>
            <button type="button" id={`seat-trigger-${room.id}`} className={styles.occupancy} aria-expanded={expanded}
              aria-controls={`seat-detail-${room.id}`} aria-label={`查看${room.name}的席位，已报名 ${count} 人，共 ${TOURNAMENT_CAPACITY} 席`}
              onClick={() => onExpand(expanded ? null : room.id)}>
              <span className={styles.numbers} aria-hidden="true"><b>{count}</b><span> / {TOURNAMENT_CAPACITY}</span><ArenaIcon name="chevron" width="12" height="12" /></span>
              <span className={styles.meter} aria-hidden="true">
                {seats.map(seat => <i key={seat} data-filled={seat < count} />)}
              </span>
            </button>
            <div className={styles.meta}>
              <button type="button" className={styles.code} aria-label={`复制房间号 ${room.code}`} onClick={() => void copyRoomCode(room.code)}>
                <span>#{room.code}</span><ArenaIcon name="copy" width="12" height="12" />
              </button>
              <time className={styles.deadline} dateTime={room.deadline}><ArenaIcon name="clock" width="12" height="12" />{deadlineFormat.format(new Date(room.deadline))} 截止</time>
            </div>
            <Link prefetch={false} href={href} className={styles.enter} aria-label={`进入房间：${room.name}`}>
              {open ? "进房" : "查看"}<ArenaIcon name="arrow" width="15" height="15" />
            </Link>
            <div id={`seat-detail-${room.id}`} hidden={!expanded} className={styles.detail}>
              {expanded && <>
                <div>
                  <h4>参战席位 <span>{count} 人已报名</span></h4>
                  <div className={styles.seats} aria-hidden="true">
                    {seats.map(seat => <span key={seat} data-taken={seat < count}>
                      <ArenaIcon name={seat < count ? "user" : "plus"} width="15" height="15" />
                    </span>)}
                  </div>
                </div>
                <div className={styles.inviteDetail}>
                  <p>{room.announcement || "房主暂未发布公告"}</p>
                  <button type="button" onClick={() => void copyInvite(room)}><ArenaIcon name="copy" width="15" height="15" />复制组队邀请</button>
                </div>
              </>}
            </div>
          </article>;
        })}
      </div>}
  </section>;
}
