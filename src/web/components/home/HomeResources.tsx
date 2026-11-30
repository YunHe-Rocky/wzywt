"use client";

import { useState } from "react";
import Link from "next/link";
import { ROLES, ROLE_LABELS } from "@/core/game";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";
import { MarkdownContent } from "@/web/components/content/MarkdownContent";
import styles from "./HomeResources.module.css";

export interface HomeAnnouncement {
  date: string;
  title: string;
  version: string | null;
  brief: string;
  slug: string;
  content?: string;
}

export interface HomeNews {
  title: string;
  date: string;
  url: string;
}

interface BriefsProps {
  prefix: string;
  announcements: HomeAnnouncement[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  news: HomeNews[];
  newsLoaded: boolean;
  newsError: string | null;
  onRetryNews: () => void;
}

export function HomeTools({ prefix }: { prefix: string }) {
  return (
    <section className={styles.fieldGuide} aria-labelledby="toolbox-title">
      <h2 id="toolbox-title" className={styles.title}>常用工具</h2>
      <nav className={styles.tools} aria-label="赛前与赛后工具">
        <Link className={`${styles.atlas} ${styles.heroes}`} href={prefix + "/heroes"}>
          <span className={styles.tileLabel}>英雄图鉴<ArenaIcon name="arrow" /></span>
        </Link>
        <Link className={`${styles.atlas} ${styles.gear}`} href={prefix + "/equipment"}>
          <span className={styles.shield} aria-hidden="true"><ArenaIcon name="shield" /></span>
          <span className={styles.tileLabel}>装备图鉴<ArenaIcon name="arrow" /></span>
        </Link>
        <Link className={styles.feed} href={prefix + "/combat"}>
          <span className={styles.feedIcon}><ArenaIcon name="film" /></span>
          <span>演武动态</span>
          <ArenaIcon name="arrow" className={styles.toolArrow} />
        </Link>
      </nav>
      <h3 className={styles.laneTitle}>分路速查</h3>
      <nav className={styles.lanes} aria-label="按分路查看英雄">
        {ROLES.map(role => (
          <Link key={role} href={prefix + "/heroes?role=" + role}>
            <span className={styles.laneIcon}><ArenaIcon name={role} /></span>
            <span>{ROLE_LABELS[role]}</span>
          </Link>
        ))}
      </nav>
    </section>
  );
}

function ReadError({ label, retry }: { label: string; retry: () => void }) {
  return (
    <div className={styles.feedback} role="alert">
      <span>{label}</span>
      <button type="button" onClick={retry}>重新加载</button>
    </div>
  );
}

function newsHref(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
  } catch { /* The headline remains readable without a valid destination. */ }
  return undefined;
}

export function HomeBriefs({
  prefix, announcements, loading, error, onRetry, news, newsLoaded, newsError, onRetryNews,
}: BriefsProps) {
  const [openSlug, setOpenSlug] = useState<string | null>(null);

  return (
    <div className={styles.bulletins}>
      <section className={styles.section} aria-labelledby="announcements-title">
        <header className={styles.sectionHead}>
          <h2 id="announcements-title" className={styles.title}><span className={styles.noticeIcon}><ArenaIcon name="ticket" /></span>演武公告</h2>
          <Link className={styles.archive} href={prefix + "/changelog"}>
            更新记录<ArenaIcon name="chevron" width="12" height="12" />
          </Link>
        </header>
        {error ? <ReadError label="暂时无法读取公告" retry={onRetry} />
          : loading ? <p className={styles.message} role="status">正在读取公告…</p>
          : !announcements.length ? <p className={styles.message}>暂无新公告</p>
          : announcements.map(announcement => {
            const expanded = openSlug === announcement.slug;
            const bodyId = "announcement-" + announcement.slug;
            return (
              <article className={styles.notice} key={announcement.slug}>
                <button type="button" className={styles.noticeToggle} aria-expanded={expanded}
                  aria-controls={bodyId} onClick={() => setOpenSlug(expanded ? null : announcement.slug)}>
                  <span className={styles.noticeCopy}>
                    <small>{announcement.version || announcement.date}</small>
                    <strong>{announcement.title}</strong>
                    {announcement.brief && <span>{announcement.brief}</span>}
                  </span>
                  <ArenaIcon name="chevron" width="15" height="15" />
                </button>
                <div id={bodyId} hidden={!expanded} className={styles.noticeBody}>
                  {expanded && <>
                    <time dateTime={announcement.date}>{announcement.date}</time>
                    <MarkdownContent content={announcement.content || announcement.brief} compact />
                  </>}
                </div>
              </article>
            );
          })}
      </section>
      <section className={styles.section} aria-labelledby="news-title">
        <header className={styles.sectionHead}>
          <h2 id="news-title" className={styles.title}><span className={styles.newsIcon}><ArenaIcon name="news" /></span>峡谷情报</h2>
          <span className={styles.source}>王者官方资讯</span>
        </header>
        {error || newsError ? <ReadError label="暂时无法读取官方资讯" retry={error ? onRetry : onRetryNews} />
          : !newsLoaded ? <p className={styles.message} role="status">正在读取资讯…</p>
          : !news.length ? <p className={styles.message}>暂无官方资讯</p>
          : news.slice(0, 4).map((story, index) => {
            const url = newsHref(story.url);
            const headline = <><span className={styles.date}>{story.date}</span><strong>{story.title}</strong></>;
            const key = story.title + index;
            return url ? (
              <a className={styles.story} key={key} href={url} target="_blank" rel="noopener noreferrer">
                {headline}<ArenaIcon name="arrow" width="14" height="14" />
              </a>
            ) : <div className={styles.story} key={key}>{headline}</div>;
          })}
      </section>
    </div>
  );
}
