"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import { useToast } from "@/web/components/ui/Toast";
import { useAuth, useLogout } from "@/features/auth/client";
import { getCurrentUser } from "@/features/auth/client/api";
import { protectedPageLoginRedirect } from "@/features/auth/redirect";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";
import { DeleteAccountModal } from "@/web/components/auth/DeleteAccountModal";
import dynamic from "next/dynamic";
import { SecurityQuestionModal } from "@/web/components/auth/SecurityQuestionModal";
import { UserAvatar } from "@/web/components/ui/UserAvatar";
import { mainSections, QuickNavigation } from "./QuickNavigation";

const RecoverySettings = dynamic(() => import("@/web/components/auth/RecoverySettings").then(mod => mod.RecoverySettings));

function loginAddress() {
  return protectedPageLoginRedirect(window.location.pathname + window.location.search + window.location.hash);
}

function LoginLink({ pathname }: { pathname: string }) {
  const [href, setHref] = useState(() => protectedPageLoginRedirect(pathname));
  useEffect(() => {
    const update = () => setHref(loginAddress());
    update();
    window.addEventListener("hashchange", update);
    window.addEventListener("popstate", update);
    return () => { window.removeEventListener("hashchange", update); window.removeEventListener("popstate", update); };
  }, [pathname]);
  function syncAddress(event: SyntheticEvent<HTMLAnchorElement>) {
    event.currentTarget.href = loginAddress();
  }
  return <a className="header-login-link edition-login" href={href} aria-label="登录"
    onClick={syncAddress} onAuxClick={syncAddress} onContextMenu={syncAddress} onFocus={syncAddress}>
    登录 <ArenaIcon name="arrow" width={15} height={15} />
  </a>;
}

export function Header() {
  const pathname = usePathname();
  const prefix = /^\/m(?:\/|$)/.test(pathname) ? "/m" : "";
  const basePath = pathname.slice(prefix.length) || "/";
  const home = prefix || "/";
  const { user, loaded, error, retry } = useAuth();
  const logout = useLogout();
  const { error: notify } = useToast();
  const [menuOpen, setMenuOpen] = useState(false);
  const [dialog, setDialog] = useState<"password" | "recovery" | "delete" | null>(null);
  const [securityQuestion, setSecurityQuestion] = useState("");
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => { setMenuOpen(false); }, [pathname, user?.userId]);
  useEffect(() => {
    if (!menuOpen) return;
    function outside(event: PointerEvent) {
      if (!menu.current?.contains(event.target as Node)) setMenuOpen(false);
    }
    function keydown(event: KeyboardEvent) {
      if (event.key === "Escape") { setMenuOpen(false); trigger.current?.focus(); }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", keydown);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!user || dialog !== "password") return;
    const controller = new AbortController();
    setSecurityQuestion("正在读取问题…");
    getCurrentUser(controller.signal).then(({ data }) => {
      if (!controller.signal.aborted) setSecurityQuestion(data.user?.securityQuestion || "请先在用户菜单中设置安全问题");
    }).catch(() => { if (!controller.signal.aborted) setSecurityQuestion("读取失败，请重新打开窗口"); });
    return () => controller.abort();
  }, [user, dialog]);

  function openDialog(next: "password" | "recovery" | "delete") {
    setMenuOpen(false);
    setDialog(next);
  }

  function closeDialog() {
    setDialog(null);
    window.requestAnimationFrame(() => trigger.current?.focus());
  }

  return <>
    <header className="edition-header">
      <div className="edition-masthead">
        <Link prefetch={false} href={home} className="header-brand-link edition-brand" aria-label="王者演武堂首页">
          <span className="edition-seal" aria-hidden="true" />
          <span>王者演武堂</span>
        </Link>
        <nav className="edition-sections" aria-label="主导航">
          {mainSections.map(({ path, label }) => {
            const selected = path === "/" ? basePath === "/" : basePath === path || basePath.startsWith(path + "/");
            return <Link key={path} href={path === "/" ? home : prefix + path}
              prefetch={false}
              aria-current={selected ? "page" : undefined}>{path === "/" ? "首页" : label}</Link>;
          })}
        </nav>
        <div className="edition-account">
          <QuickNavigation key={pathname} pathname={pathname} prefix={prefix} />
          {loaded && (user
            ? <div className="edition-account-menu" ref={menu}
                onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setMenuOpen(false); }}>
                <button type="button" className="edition-user" ref={trigger}
                  aria-label={menuOpen ? "关闭用户菜单" : "打开用户菜单"} aria-expanded={menuOpen}
                  aria-controls={menuOpen ? "header-user-menu" : undefined} onClick={() => setMenuOpen(!menuOpen)}>
                  <UserAvatar name={user.username} avatar={user.avatar} size={26} />
                  <span className="edition-user-name">{user.username}</span>
                  <ArenaIcon name="chevron" width={12} height={12} />
                </button>
                {menuOpen && <div className="edition-menu" id="header-user-menu" aria-label="用户操作">
                  <strong>{user.username}</strong>
                  <Link prefetch={false} href={prefix + "/me"}>我的档案</Link>
                  <Link prefetch={false} href={prefix + "/combat"}>演武动态</Link>
                  {user.role === "admin" && <Link prefetch={false} href={prefix + "/admin"}>后台管理</Link>}
                  <button type="button" onClick={() => openDialog("password")}>修改密码</button>
                  <button type="button" onClick={() => openDialog("recovery")}>设置安全问题</button>
                  {user.role !== "admin" && <button type="button" onClick={() => openDialog("delete")}>注销账户</button>}
                  <button type="button" onClick={() => { setMenuOpen(false); void logout().catch(() => notify("退出失败，请重试")); }}>退出登录</button>
                </div>}
              </div>
            : <LoginLink pathname={pathname} />)}
        </div>
      </div>
    </header>
    {error && <p role="alert" className="session-warning">{error}<button type="button" onClick={retry}>重新连接</button></p>}
    {user && dialog === "recovery" && <RecoverySettings onClose={closeDialog} />}
    <SecurityQuestionModal question={securityQuestion} open={dialog === "password"} onClose={closeDialog} />
    <DeleteAccountModal open={dialog === "delete"} onClose={closeDialog} />
  </>;
}
