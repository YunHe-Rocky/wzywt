"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { formatRoomInvite, isTournamentRegistrationWindowOpen, TOURNAMENT_CAPACITY } from "@/features/tournaments/model";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";
import { copyText } from "@/web/components/ui/clipboard";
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
  prefix: string;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  expandedId: number | null;
  onExpand: (id: number | null) => void;
}

const deadlineFormat = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
});
const seats = Array.from({ length: TOURNAMENT_CAPACITY }, (_, index) => index);
const localHostnames = new Set(["localhost", "0.0.0.0", "[::1]", "[::]"]);

function availability(room: PublicHomeRoom, open: boolean) {
  if (room.status === "completed") return "已分队";
  if (room.status === "finished") return "已结束";
  if (room._count.players >= TOURNAMENT_CAPACITY) return "已满员";
  return open ? `缺 ${TOURNAMENT_CAPACITY - room._count.players} 人` : "报名截止";
}

export function HomeRoomBoard({ rooms, prefix, loading, error, onRetry, expandedId, onExpand }: HomeRoomBoardProps) {
  const { success, error: toastError } = useToast();
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function syncDeadline() {
      clearTimeout(timer);
      const time = Date.now();
      setNow(time);
      let next = Infinity;
      for (const room of rooms) {
        if (isTournamentRegistrationWindowOpen(room.status, room.deadline, time)) {
          next = Math.min(next, Date.parse(room.deadline));
        }
      }
      if (Number.isFinite(next)) timer = setTimeout(syncDeadline, Math.min(next - time + 1, 2_147_483_647));
    }
    syncDeadline();
    document.addEventListener("visibilitychange", syncDeadline);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", syncDeadline);
    };
  }, [rooms]);

  async function copyRoomCode(code: string) {
    try {
      await copyText(code);
      success(`房间号已复制：${code}`);
    } catch {
      toastError(`复制失败，请手动复制房间号：${code}`);
    }
  }

  async function copyInvite(room: PublicHomeRoom) {
    const url = new URL(`/tournaments/${room.id}`, window.location.origin);
    // A teammate opening a loopback URL would reach their own device.
    const host = url.hostname.replace(/\.$/, "");
    const localOnly = localHostnames.has(host) || host.endsWith(".localhost") || /^127\.\d+\.\d+\.\d+$/.test(host);
    try {
      await copyText(formatRoomInvite(room.name, room.code, localOnly ? undefined : url.href));
      success("组队邀请已复制，可以发给队友了");
    } catch {
      toastError(`复制失败，可分享房间号 #${room.code}`);
    }
  }

  return <section className={styles.board} aria-labelledby="rooms-title">
    <header className={styles.header}>
      <h2 id="rooms-title">公开房间</h2>
      <Link href={`${prefix}/tournaments`} className={styles.all}>全部房间<ArenaIcon name="chevron" width="15" height="15" /></Link>
    </header>
    {error ? <div className={styles.message} role="alert">
      <p>暂时无法读取公开房间</p><button type="button" onClick={onRetry}>重新加载</button>
    </div> : loading ? <div className={styles.message} role="status">正在加载房间…</div> :
      rooms.length === 0 ? <div className={styles.empty}>
        <span className={styles.emptyIcon}><ArenaIcon name="users" width="23" height="23" /></span>
        <div><h3>暂无公开房间</h3><p>收到邀请后，也可以凭房间号进房。</p></div>
      </div> : <div className={styles.list}>
        {rooms.slice(0, 6).map(room => {
          const count = room._count.players;
          const open = count < TOURNAMENT_CAPACITY && isTournamentRegistrationWindowOpen(room.status, room.deadline, now);
          const href = `${prefix}/tournaments/${room.id}`;
          const expanded = expandedId === room.id;
          return <article className={`arena-room ${styles.room}`} key={room.id} data-open={open} data-expanded={expanded}>
            <span className={styles.badge} data-tint={room.id % 4} aria-hidden="true">
              <span>{Array.from(room.name.trim())[0]}</span>
            </span>
            <div className={styles.identity}>
              <div className={styles.roomTitle}>
                <h3><Link href={href}>{room.name}</Link></h3>
                <span className={styles.status}>{availability(room, open)}</span>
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
            <Link href={href} className={styles.enter} aria-label={`进入房间：${room.name}`}>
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
