"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { usePageResources } from "@/features/resource-scheduler/client";
import { TOURNAMENT_CAPACITY } from "@/features/tournaments/model";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";
import { HomeBriefs, HomeTools, type HomeAnnouncement, type HomeNews } from "./HomeResources";
import { HomeRoomBoard, type PublicHomeRoom } from "./HomeRoomBoard";
import { roomState, useRoomAvailability } from "../tournament/RoomAvailability";
import { JoinBattle } from "./JoinBattle";
import styles from "./HomePage.module.css";

const emptyRooms: PublicHomeRoom[] = [];
const views = [
  { id: "rooms", label: "房间", icon: "users" },
  { id: "tools", label: "工具", icon: "book" },
  { id: "briefs", label: "消息", icon: "news" },
] as const;

export function HomePage() {
  const pathname = usePathname();
  const prefix = /^\/m(?:\/|$)/.test(pathname) ? "/m" : "";
  const { immediate, loading, error, leaseId, loadResource, retry } = usePageResources("home");
  const announcements = (immediate["home.announcements"]?.data as HomeAnnouncement[] | undefined) ?? [];
  const listings = (immediate["home.public-tournaments"]?.data as PublicHomeRoom[] | undefined) ?? emptyRooms;
  const { now, partySize, chooseParty } = useRoomAvailability(listings);
  const rooms = partySize ? listings.filter(room =>
    roomState(room, now) === "open" && TOURNAMENT_CAPACITY - room._count.players >= partySize) : listings;
  const [view, setView] = useState<(typeof views)[number]["id"]>("rooms");
  const [entryMode, setEntryMode] = useState<"code" | "browse">("code");
  const [joining, setJoining] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [featuredId, setFeaturedId] = useState<number | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const codePanel = useRef<HTMLDivElement>(null);
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const featuredIndex = Math.max(0, rooms.findIndex(room => room.id === featuredId));
  const featured = rooms[featuredIndex];
  const [news, setNews] = useState<HomeNews[]>([]);
  const [newsError, setNewsError] = useState<string | null>(null);
  const [newsLoaded, setNewsLoaded] = useState(false);
  const [newsAttempt, setNewsAttempt] = useState(0);
  const [newsVisible, setNewsVisible] = useState(false);
  const briefs = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!briefs.current || !("IntersectionObserver" in window)) {
      setNewsVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setNewsVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: "180px" });
    observer.observe(briefs.current);
    return () => observer.disconnect();
  }, []);

  function changeParty(size: number) {
    setExpandedId(null);
    setFeaturedId(null);
    chooseParty(size);
  }

  useEffect(() => {
    const revealInvite = () => {
      if (window.location.hash === "#join-room") setEntryMode("code");
    };
    window.addEventListener("hashchange", revealInvite);
    return () => window.removeEventListener("hashchange", revealInvite);
  }, []);

  async function refreshRooms() {
    setRefreshing(true);
    try {
      await loadResource<PublicHomeRoom[]>("home.public-tournaments", true);
      setRefreshFailed(false);
    } catch {
      setRefreshFailed(true);
    } finally {
      setRefreshing(false);
    }
  }

  function inspectFeatured() {
    if (!featured) return;
    setView("rooms");
    setExpandedId(featured.id);
    requestAnimationFrame(() => {
      const trigger = document.getElementById(`seat-trigger-${featured.id}`);
      trigger?.focus({ preventScroll: true });
      trigger?.closest("article")?.scrollIntoView({ block: "nearest" });
    });
  }

  function stepRoom(direction: number) {
    if (rooms.length < 2) return;
    setFeaturedId(rooms[(featuredIndex + direction + rooms.length) % rooms.length].id);
  }

  useEffect(() => {
    if (!leaseId || !newsVisible) return;
    const controller = new AbortController();
    setNewsError(null);
    setNewsLoaded(false);
    void loadResource<HomeNews[]>("home.official-news", newsAttempt > 0, controller.signal)
      .then(items => { if (!controller.signal.aborted) setNews(items); })
      .catch(cause => { if (!controller.signal.aborted) setNewsError(cause instanceof Error ? cause.message : "官方资讯暂时无法加载"); })
      .finally(() => { if (!controller.signal.aborted) setNewsLoaded(true); });
    return () => controller.abort();
  }, [leaseId, loadResource, newsAttempt, newsVisible]);

  return (
    <div className={`page-shell page-shell--wide arena-home ${styles.home}`}>
      <div className={styles.stage}>
        <header className={styles.cover}>
          <div className={styles.art} aria-hidden="true">
            <Image src="/art/jade-valley.webp" alt="" fill priority unoptimized />
          </div>
          <p className={styles.format}>王者荣耀<span aria-hidden="true" />5v5 好友赛</p>
          <h1 id="arena-title">内战组局<span aria-hidden="true">演武</span></h1>
          <div className={styles.actions}>
            <Link prefetch={false} href={prefix + "/tournaments#create-room"} className={styles.create}>
              <ArenaIcon name="plus" />创建房间
            </Link>
            <Link prefetch={false} href={prefix + "/tournaments#lobby-tournaments"} className={styles.mine}>
              <ArenaIcon name="users" />我的房间
            </Link>
          </div>
        </header>
        <section className={styles.invite} aria-label="房间入口">
          <div className={styles.entryModes} role="group" aria-label="进房方式">
            <button type="button" aria-pressed={entryMode === "code"} aria-controls="home-code-panel"
              onClick={() => { setEntryMode("code"); requestAnimationFrame(() => codePanel.current?.querySelector("input")?.focus()); }}>
              <ArenaIcon name="ticket" />凭号进房
            </button>
            <button type="button" aria-pressed={entryMode === "browse"} aria-controls="home-browse-panel" disabled={joining}
              onClick={() => setEntryMode("browse")}><ArenaIcon name="search" />找公开局</button>
          </div>
          <div id="home-code-panel" className={styles.codePanel} ref={codePanel} hidden={entryMode !== "code"}>
            <JoinBattle onBusyChange={setJoining} />
          </div>
          <div id="home-browse-panel" className={styles.browsePanel} hidden={entryMode !== "browse"}>
            {error ? <div className={styles.browseMessage}>房间读取失败<button type="button" onClick={retry}>重新加载</button></div>
              : loading ? <p className={styles.browseMessage} role="status">正在加载房间…</p>
              : featured ? <>
                <div className={styles.spotlight} aria-live="polite" aria-atomic="true"
                  onTouchStart={event => {
                    const point = event.touches[0];
                    swipeStart.current = event.touches.length === 1 ? { x: point.clientX, y: point.clientY } : null;
                  }}
                  onTouchCancel={() => { swipeStart.current = null; }}
                  onTouchEnd={event => {
                    const start = swipeStart.current;
                    swipeStart.current = null;
                    if (!start || event.touches.length) return;
                    const point = event.changedTouches[0];
                    const dx = point.clientX - start.x;
                    if (Math.abs(dx) >= 42 && Math.abs(dx) > 1.6 * Math.abs(point.clientY - start.y)) stepRoom(dx < 0 ? 1 : -1);
                  }}>
                  <div className={styles.featuredRoom} key={featured.id}>
                    <strong>{featured.name}</strong><span>{featured._count.players} / {TOURNAMENT_CAPACITY} 席</span>
                  </div>
                  {rooms.length > 1 && <small className={styles.swipeHint}>左右滑动换房</small>}
                </div>
                <div className={styles.browseActions}>
                  <button type="button" onClick={inspectFeatured}>看席位<ArenaIcon name="arrow" width="15" height="15" /></button>
                  {rooms.length > 1 && <button type="button" onClick={() => stepRoom(1)}>
                    换一间 <span>{featuredIndex + 1}/{rooms.length}</span>
                  </button>}
                </div>
              </> : <div className={styles.browseMessage}>{partySize ? "没有符合人数的房间" : "暂无公开房间"}<Link prefetch={false} href={prefix + "/tournaments"}>前往赛事大厅</Link></div>}
          </div>
        </section>
      </div>

      <div className={styles.switcher} role="group" aria-label="首页内容">
        {views.map(({ id, label, icon }) => (
          <button type="button" key={id} aria-pressed={view === id} aria-controls={`home-${id}`}
            onClick={() => setView(id)}>
            <ArenaIcon name={icon} />{label}
          </button>
        ))}
      </div>
      <div className={styles.floor} data-view={view}>
        <div className={styles.rooms} id="home-rooms">
          <HomeRoomBoard rooms={rooms} now={now} partySize={partySize} onParty={changeParty}
            loading={loading} error={Boolean(error)} onRetry={retry} prefix={prefix}
            refreshing={refreshing} refreshFailed={refreshFailed} onRefresh={refreshRooms}
            expandedId={expandedId} onExpand={setExpandedId} />
        </div>
        <div id="home-tools" className={styles.tools}><HomeTools prefix={prefix} /></div>
        <div id="home-briefs" ref={briefs} className={styles.briefs}>
          <HomeBriefs prefix={prefix} announcements={announcements} loading={loading} error={Boolean(error)}
            onRetry={retry} news={news} newsLoaded={newsLoaded} newsError={newsError}
            onRetryNews={() => setNewsAttempt(v => v + 1)} />
        </div>
      </div>
    </div>
  );
}
