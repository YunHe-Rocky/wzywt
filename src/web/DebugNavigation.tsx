"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const tools = [
  { path: "/debug", label: "陀螺仪" },
  { path: "/debug/login-effect", label: "登录动效" },
  { path: "/debug/orb-colors", label: "光球配色" },
];

export function DebugNavigation() {
  const pathname = usePathname();
  const prefix = /^\/m(?:\/|$)/.test(pathname) ? "/m" : "";
  return <header className="diagnostic-masthead">
    <Link className="account-wordmark" href={prefix || "/"}>王者演武堂</Link>
    <nav aria-label="调试工具">{tools.map(item => <Link key={item.path} href={prefix + item.path} aria-current={pathname === prefix + item.path ? "page" : undefined}>{item.label}</Link>)}</nav>
  </header>;
}
