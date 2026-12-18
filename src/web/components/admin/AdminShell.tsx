"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { useAuth } from "@/features/auth/client";
import { ADMIN_NAVIGATION, adminRoutePrefix, isAdminRouteActive } from "@/features/admin/navigation";
import { ArenaIcon, type ArenaIconName } from "@/web/components/arena/ArenaIcon";

const adminIcons = {
  "/admin": "home",
  "/admin/users": "users",
  "/admin/tournaments": "swords",
  "/admin/combat": "film",
  "/admin/announcements": "news",
  "/admin/heroes": "crest",
  "/admin/monitor": "clock",
  "/admin/settings": "shield",
} satisfies Record<(typeof ADMIN_NAVIGATION)[number]["path"], ArenaIconName>;

const groups = [...new Set(ADMIN_NAVIGATION.map(item => item.group))];

export function AdminShell({ username, children }: { username: string; children: React.ReactNode }) {
  const pathname = usePathname();
  const prefix = adminRoutePrefix(pathname);
  const { logout } = useAuth();
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState("");
  const active = ADMIN_NAVIGATION.find(item => isAdminRouteActive(pathname, item.path));
  async function leave() {
    setLoggingOut(true); setLogoutError("");
    try { await logout(); } catch { setLogoutError("退出失败，请重试"); } finally { setLoggingOut(false); }
  }
  return (
    <div className="admin-workspace operations-edition">
      <a className="arena-skip" href="#admin-content">跳至管理内容</a>
      <header className="operations-masthead">
        <div className="operations-masthead-inner">
          <Link className="operations-wordmark" href={prefix || "/"}>
            <span className="edition-seal" aria-hidden="true" />王者演武堂
          </Link>
          <Link className="operations-title" href={`${prefix}/admin`}>管理中心</Link>
          <div className="operations-account">
            <span>{username}</span>
            <button type="button" disabled={loggingOut} onClick={() => void leave()}>{loggingOut ? "正在退出…" : "退出登录"}</button>
          </div>
        </div>
      </header>
      <div className="operations-grid">
        <aside className="admin-rail">
          <nav aria-label="后台导航" className="admin-navigation">
            {groups.map(group => (
              <div className="admin-nav-group" key={group}>
                <p>{group}</p>
                {ADMIN_NAVIGATION.filter(item => item.group === group).map(item => (
                  <Link key={item.path} href={`${prefix}${item.path}`} prefetch={false}
                    aria-current={isAdminRouteActive(pathname, item.path) ? "page" : undefined}>
                    <ArenaIcon name={adminIcons[item.path]} width={18} height={18} />{item.label}
                  </Link>
                ))}
              </div>
            ))}
          </nav>
          <Link className="admin-back" href={prefix || "/"}>返回前台 <ArenaIcon name="arrow" width={16} height={16} /></Link>
        </aside>
        <div className="admin-workspace-body">
          {logoutError && <p role="alert" className="admin-error">{logoutError}</p>}
          <div id="admin-content" className="admin-content" aria-label={active?.label} role="region" tabIndex={-1}>
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
