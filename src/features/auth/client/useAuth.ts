"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { getCurrentUser, logout as logoutRequest, type SessionUser } from "./api";

// Header and page content mount in the same turn. Share only their in-flight
// read. Never retain session data between requests or share a server-side read.
let pending: {
  controller: AbortController;
  result: ReturnType<typeof getCurrentUser>;
  readers: number;
} | null = null;

function watchSession(onUser: (user: SessionUser | null) => void) {
  if (!pending) {
    const controller = new AbortController();
    const result = getCurrentUser(controller.signal).finally(() => {
      if (pending?.controller === controller) pending = null;
    });
    pending = { controller, result, readers: 0 };
  }
  const read = pending;
  let active = true;
  read.readers++;
  read.result.then(
    ({ data }) => { if (active) onUser(data.user ?? null); },
    () => { if (active) onUser(null); },
  );
  return () => {
    if (!active) return;
    active = false;
    if (--read.readers === 0 && pending === read) {
      pending = null;
      read.controller.abort();
    }
  };
}

export function useAuth() {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loaded, setLoaded] = useState(false);
  const router = useRouter();

  useEffect(() => {
    const stop = watchSession((current) => {
      setUser(current);
      setLoaded(true);
    });
    const clear = () => {
      stop();
      setUser(null);
      setLoaded(true);
    };
    window.addEventListener("wzywt:auth-identity-changed", clear);
    return () => {
      window.removeEventListener("wzywt:auth-identity-changed", clear);
      stop();
    };
  }, []);

  const logout = useCallback(async () => {
    const result = await logoutRequest();
    if (!result.ok) throw new Error(result.data.error || "退出失败，请重试");
    window.dispatchEvent(new Event("wzywt:auth-identity-changed"));
    router.push("/login"); router.refresh();
  }, [router]);

  return { user, loaded, logout };
}
