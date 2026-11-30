"use client";

import { useEffect, useMemo, useState } from "react";
import { useParams, usePathname } from "next/navigation";
import Link from "next/link";
import {
  extractMarkdownHeadings,
  MarkdownContent,
} from "@/web/components/content/MarkdownContent";
import { apiRequest } from "@/features/shared/client/api";
import { createAnnouncementDetailApiPath } from "@/features/announcements/client";

export default function ChangelogDetailPage() {
  const { slug } = useParams<{ slug: string }>();
  const prefix = usePathname().startsWith("/m/") ? "/m" : "";
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [mdContent, setMdContent] = useState("");
  const [loading, setLoading] = useState(true);
  const [activeId, setActiveId] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    void apiRequest<{ content?: string; error?: string }>(createAnnouncementDetailApiPath(slug), { signal: controller.signal })
      .then(({ ok, data }) => {
        if (!ok || data.error) throw new Error("无法读取更新");
        if (!controller.signal.aborted) setMdContent(data.content || "");
      })
      .catch(() => { if (!controller.signal.aborted) { setFailed(true); setMdContent(""); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [slug, attempt]);

  const toc = useMemo(() => extractMarkdownHeadings(mdContent, true), [mdContent]);
  const title = mdContent.match(/^#\s+(.+)$/m)?.[1] || slug;
  const date = mdContent.match(/\*\*日期\*\*[：:]\s*(.+)/)?.[1] || "";

  useEffect(() => {
    if (toc.length === 0) return;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) setActiveId(entry.target.id);
      }
    }, { rootMargin: "-80px 0px -60% 0px" });
    toc.forEach(({ id }) => {
      const element = document.getElementById(id);
      if (element) observer.observe(element);
    });
    return () => observer.disconnect();
  }, [toc]);

  return <div className="press-document page-shell page-shell--wide">
    <nav aria-label="更新日志导航"><Link href={prefix + "/changelog"} className="press-link">← 更新日志</Link></nav>
    {loading ? <p className="press-message" role="status">正在读取更新…</p> :
      failed ? <div className="press-message" role="alert">无法读取这篇更新<button className="btn-ghost" onClick={() => setAttempt(attempt + 1)}>重新加载</button></div> :
      <div className="press-reading-layout"><article>
        <header className="press-article-head"><h1>{title}</h1>{date && <time>{date}</time>}</header>
        <div className="press-reading"><MarkdownContent content={mdContent} skipFirstHeading skipLeadingMetadata /></div>
      </article>
      {!!toc.length && <nav className="press-toc" aria-label="文章目录"><h2>目录</h2>{toc.map(item =>
        <a key={item.id} href={`#${item.id}`} aria-current={activeId === item.id ? "location" : undefined} data-level={item.level}>{item.text}</a>)}</nav>}
      </div>}
  </div>;
}
