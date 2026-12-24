"use client";

import { createContext, createElement, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { getCurrentUser, logout as logoutRequest, type SessionUser } from "./api";

interface SessionState {
  user: SessionUser | null;
  loaded: boolean;
  error: string | null;
  retry: () => void;
}

const SessionContext = createContext<SessionState | null>(null);
const IDENTITY_CHANGED = "wzywt:auth-identity-changed";

// A header and its page can hydrate independently. One client-side owner
// covers both, even when one mounts after the response has already arrived.
export function SessionProvider({ pathname, children }: { pathname: string; children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<{
    pathname: string;
    user: SessionUser | null;
    error: string | null;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setSnapshot(null);
    setAttempt(value => value + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const clear = () => {
      controller.abort();
      setSnapshot(null);
    };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) retry(); };
    window.addEventListener(IDENTITY_CHANGED, clear);
    window.addEventListener("pageshow", restore);
    void getCurrentUser(controller.signal).then(({ ok, status, data }) => {
      if (controller.signal.aborted) return;
      if (!ok && status !== 401) {
        const error = status === 403 ? "当前账号无法访问" : "未能确认登录状态，请重试";
        setSnapshot({ pathname, user: null, error });
      } else {
        setSnapshot({ pathname, user: ok ? data.user ?? null : null, error: null });
      }
    }).catch(() => {
      if (!controller.signal.aborted) setSnapshot({ pathname, user: null, error: "登录状态检查失败，请检查网络" });
    });
    return () => {
      controller.abort();
      window.removeEventListener(IDENTITY_CHANGED, clear);
      window.removeEventListener("pageshow", restore);
    };
  }, [pathname, attempt, retry]);

  const current = snapshot?.pathname === pathname ? snapshot : null;
  return createElement(SessionContext.Provider, { value: {
    user: current?.user ?? null,
    loaded: current !== null && !current.error,
    error: current?.error ?? null,
    retry,
  } }, children);
}

export function useAuth() {
  const session = useContext(SessionContext);
  if (!session) throw new Error("useAuth requires a SessionProvider");
  return session;
}

export function useLogout() {
  const router = useRouter();
  return useCallback(async () => {
    const result = await logoutRequest();
    if (!result.ok) throw new Error(result.data.error || "退出失败，请重试");
    window.dispatchEvent(new Event(IDENTITY_CHANGED));
    router.push("/login");
    router.refresh();
  }, [router]);
}
