"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { PageEntrance } from "@/web/components/layout/PageEntrance";
import { listChangelogEntries, type ChangelogEntry } from "@/features/announcements/client/api";

export default function ChangelogPage() {
  const pathname = usePathname();
  const prefix = /^\/m(?:\/|$)/.test(pathname) ? "/m" : "";
  const [entries, setEntries] = useState<ChangelogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(false);
    void listChangelogEntries(controller.signal)
      .then(({ ok, data }) => {
        if (!ok || !Array.isArray(data.entries)) throw new Error("Invalid changelog response");
        if (!controller.signal.aborted) setEntries(data.entries);
      })
      .catch(() => { if (!controller.signal.aborted) setError(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [attempt]);

  return <PageEntrance><div className="press-document page-shell page-shell--medium">
    <Link href={prefix || "/"} className="press-link">← 返回首页</Link>
    <header className="press-article-head"><h1>更新日志</h1></header>
    {loading ? <p className="press-message" role="status">正在加载更新日志…</p> :
      error ? <div className="press-message" role="alert">更新日志加载失败，请稍后重试。<button type="button" className="btn-ghost" onClick={() => setAttempt(value => value + 1)}>重新加载</button></div> :
      !entries.length ? <p className="press-message">暂无已发布的更新日志</p> :
      <div className="press-register">{entries.map(entry => <article key={entry.slug}>
        <div className="press-record-date"><time dateTime={entry.date}>{entry.date}</time>{entry.version && <span>{entry.version}</span>}</div>
        <div><h2><Link href={`${prefix}/changelog/${encodeURIComponent(entry.slug)}`}>{entry.title}</Link></h2><p>{entry.desc}</p></div>
      </article>)}</div>}
  </div></PageEntrance>;
}
