"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ArenaIcon, type ArenaIconName } from "@/web/components/arena/ArenaIcon";

const tabs: { path: string; label: string; icon: ArenaIconName }[] = [
  { path: "/", label: "首页", icon: "home" },
  { path: "/tournaments", label: "赛事", icon: "swords" },
  { path: "/catalog", label: "图鉴", icon: "book" },
  { path: "/combat", label: "动态", icon: "news" },
  { path: "/me", label: "我的", icon: "user" },
];

export function Dock() {
  const pathname = usePathname();
  const prefix = /^\/m(?:\/|$)/.test(pathname) ? "/m" : "";
  const path = pathname.slice(prefix.length) || "/";
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLElement>(null);
  const isActive = (to: string) => path === to || (to !== "/" && path.startsWith(to + "/"));
  const catalogActive = isActive("/heroes") || isActive("/equipment");

  useEffect(() => { setOpen(false); }, [pathname]);
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) { if (!root.current?.contains(event.target as Node)) setOpen(false); }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") { setOpen(false); trigger.current?.focus(); }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return <nav className="edition-dock dock-shell" ref={root} aria-label="底部导航">
    <div className="edition-dock-bar">
      {tabs.map(({ path: to, label, icon }) => to === "/catalog"
        ? <div key={to} className="edition-dock-catalog" data-current={catalogActive || open}
            onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
            <button type="button" ref={trigger} className="edition-tab" data-current={catalogActive || open}
              aria-current={!open && catalogActive ? "true" : undefined}
              aria-label={open ? "关闭图鉴菜单" : "打开图鉴菜单"} aria-expanded={open}
              aria-controls={open ? "dock-catalog-menu" : undefined} onClick={() => setOpen(value => !value)}>
              <ArenaIcon name={icon} />{label}
            </button>
            {open && <div id="dock-catalog-menu" className="edition-dock-menu">
              <Link href={prefix + "/heroes"} onClick={() => setOpen(false)} aria-current={isActive("/heroes") ? "page" : undefined}>
                <ArenaIcon name="crest" />英雄<ArenaIcon name="chevron" />
              </Link>
              <Link href={prefix + "/equipment"} onClick={() => setOpen(false)} aria-current={isActive("/equipment") ? "page" : undefined}>
                <ArenaIcon name="swords" />装备<ArenaIcon name="chevron" />
              </Link>
            </div>}
          </div>
        : <Link className="edition-tab" key={to} href={to === "/" ? prefix || "/" : prefix + to}
            prefetch={to === "/me" || to === "/combat" ? false : undefined}
            aria-current={isActive(to) ? "page" : undefined} data-current={!open && isActive(to)} onClick={() => setOpen(false)}>
            <ArenaIcon name={icon} width={20} height={20} />{label}
          </Link>)}
    </div>
  </nav>;
}
