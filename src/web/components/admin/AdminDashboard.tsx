"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { getAdminOverview, type AdminOverview } from "@/features/admin/client/api";
import { ADMIN_NAVIGATION, adminRoutePrefix } from "@/features/admin/navigation";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";

export function AdminDashboard() {
  const prefix = adminRoutePrefix(usePathname());
  const [stats, setStats] = useState<AdminOverview | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError("");
    void getAdminOverview(controller.signal).then(result => {
      if (controller.signal.aborted) return;
      if (!result.ok) throw new Error(result.data.error || "概览加载失败");
      setStats(result.data);
    }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "概览加载失败"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [version]);
  const cards = [
    { label: "正式成员", value: stats?.userCount, href: "/admin/users", icon: "users" },
    { label: "进行中赛事", value: stats?.activeTournamentCount, href: "/admin/tournaments", icon: "swords" },
    { label: "已发布动态", value: stats?.postCount, href: "/admin/combat", icon: "film" },
    { label: "已隐藏动态", value: stats?.hiddenPostCount, href: "/admin/combat", icon: "shield" },
  ] as const;

  return (
    <div className="admin-page">
      <header className="admin-page-heading">
        <h1>运营工作台</h1>
        <button type="button" className="btn-ghost" disabled={loading} onClick={() => setVersion(v => v + 1)}>
          {loading ? "正在刷新…" : "刷新概览"}
        </button>
      </header>
      {error && <p className="admin-error" role="alert">{error}，可点击刷新重试。</p>}
      <div className="admin-stat-grid" aria-busy={loading}>
        {cards.map(card => (
          <Link className="admin-stat" key={card.label} href={`${prefix}${card.href}`} prefetch={false}>
            <span><ArenaIcon name={card.icon} width={18} height={18} />{card.label}</span>
            <strong>{loading || error ? "—" : card.value ?? 0}</strong>
            <ArenaIcon name="arrow" width={18} height={18} />
          </Link>
        ))}
      </div>
      <div className="admin-overview-grid">
        <section className="admin-panel">
          <h2>常用管理</h2>
          <div className="admin-shortcuts">
            {ADMIN_NAVIGATION.slice(1).map(item => (
              <Link href={`${prefix}${item.path}`} key={item.path} prefetch={false}>
                <strong>{item.label} <ArenaIcon name="chevron" width={15} height={15} /></strong>
                <small>{item.description}</small>
              </Link>
            ))}
          </div>
        </section>
        <div className="admin-overview-side" aria-busy={loading}>
          <section className="admin-panel">
            <div className="admin-panel-heading">
              <h2>最新动态</h2>
              <Link href={`${prefix}/admin/combat`} prefetch={false}>管理全部<ArenaIcon name="chevron" width={14} height={14} /></Link>
            </div>
            {loading && <p className="admin-post-note">正在读取动态…</p>}
            {!loading && error && <p className="admin-post-note">暂时无法读取动态</p>}
            {!loading && !error && stats?.recentPosts.length === 0 && <p className="admin-post-note">暂未发布动态</p>}
            {!loading && !error && stats?.recentPosts.map(post => (
              <Link className="admin-recent-post" key={post.id} href={`${prefix}/combat/${post.id}`} prefetch={false}>
                <strong>{post.title}</strong>
                <small>{post.author.username} · {post.status === "hidden" ? "已隐藏" : "已发布"}</small>
              </Link>
            ))}
          </section>
          {stats && !loading && !error && (
            <section className="admin-panel">
              <h2>站内数据</h2>
              <dl className="admin-storage">
                <div><dt>赛事总数</dt><dd>{stats.tournamentCount} 场</dd></div>
                <div><dt>英雄总数</dt><dd>{stats.heroCount} 位</dd></div>
                <div><dt>原始视频占用</dt><dd>{(stats.videoBytes / 1024 ** 2).toFixed(1)} MiB</dd></div>
              </dl>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
