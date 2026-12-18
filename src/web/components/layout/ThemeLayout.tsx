"use client";

import { Suspense } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { SessionProvider } from "@/features/auth/client";
import { Header } from "./Header";
import { Dock } from "./alternate/Dock";
import { LoginReveal } from "@/web/components/home/LoginReveal";
import { ArenaIntro, replayArenaIntro } from "@/web/components/arena/ArenaIntro";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";

const FULLSCREEN_PATHS = ["/login", "/register", "/admin", "/debug"];
const SQUAD_ROUTES = /^\/(?:login|register|tournaments(?:\/[^/]+)?)?$/;

function returnToTop() {
  document.querySelector<HTMLAnchorElement>(".header-brand-link")?.focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
}

export function ThemeLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  const basePath = pathname.replace(/^\/m(?=\/|$)/, "") || "/";
  const prefix = /^\/m(?:\/|$)/.test(pathname) ? "/m" : "";
  const isFullscreen = FULLSCREEN_PATHS.some(p => basePath.startsWith(p));
  const squadSurface = SQUAD_ROUTES.test(basePath);

  if (isFullscreen) {
    return <main id="main-content" className={`main-content main-content--fullscreen${squadSurface ? " squad-surface" : ""}`}>{children}</main>;
  }

  return (
    <SessionProvider pathname={pathname}>
      <div className={squadSurface ? "edition-frame squad-surface" : "edition-frame"}>
        <Suspense fallback={null}>
          <LoginReveal />
        </Suspense>
        <a className="arena-skip" href="#main-content">跳至内容</a>
        <ArenaIntro />
        <Header />
        <main className="main-content" id="main-content" tabIndex={-1}>{children}</main>
        <div className="edition-footer-wrap">
          <footer className="edition-footer arena-footer">
            <nav className="edition-footer-links" aria-label="页脚导航">
              <div className="edition-footer-head">
                <Link prefetch={false} className="edition-signature" href={prefix || "/"}>王者演武堂</Link>
                <Link prefetch={false} className="edition-footer-lobby" href={prefix + "/tournaments"}>赛事大厅<span><ArenaIcon name="arrow" /></span></Link>
              </div>
              <div className="edition-footer-base">
                <div className="edition-footer-tools">
                  <Link prefetch={false} href={prefix + "/changelog"}>更新日志</Link>
                  <button type="button" onClick={replayArenaIntro}>重播开场</button>
                </div>
                <button type="button" className="edition-footer-top" onClick={returnToTop}>回到顶部<ArenaIcon name="arrow" /></button>
              </div>
            </nav>
          </footer>
        </div>
        <Dock />
      </div>
    </SessionProvider>
  );
}
