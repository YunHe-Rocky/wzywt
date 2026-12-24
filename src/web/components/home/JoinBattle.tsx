"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "@/features/auth/client";
import { protectedPageLoginRedirect } from "@/features/auth/redirect";
import type { ApiResult } from "@/features/shared/client/api";
import { joinTournament, joinTournamentByCode, type JoinRoomPreview } from "@/features/tournaments/client/api";
import { JoinRoomPreviewModal } from "@/web/components/tournament/JoinRoomPreviewModal";
import { RoomCodeInput } from "@/web/components/tournament/RoomCodeInput";
import { ROOM_CODE_PATTERN } from "@/features/tournaments/model";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";
import styles from "./HomePage.module.css";

const draftKey = "wzywt:home:join-room";

export function JoinBattle({ onBusyChange }: { onBusyChange: (busy: boolean) => void }) {
  const router = useRouter();
  const pathname = usePathname();
  const { user, loaded } = useAuth();
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<JoinRoomPreview | null>(null);
  const [working, setWorking] = useState(false);
  const [navigating, startTransition] = useTransition();
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const busy = working || navigating;
  useEffect(() => { onBusyChange(busy || Boolean(preview)); }, [busy, preview, onBusyChange]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const enterRoom = useCallback((id: number) => {
    const prefix = /^\/m(?:\/|$)/.test(pathname) ? "/m" : "";
    startTransition(() => router.push(prefix + "/tournaments/" + id));
  }, [pathname, router]);

  const requestRoom = useCallback(async <T extends { error?: string },>(
    roomCode: string, request: () => Promise<ApiResult<T>>, onSuccess: (data: T) => void,
  ) => {
    if (!loaded || inFlight.current) return;
    inFlight.current = true;
    setWorking(true);
    setError("");
    try {
      if (user) {
        const result = await request();
        if (!mounted.current) return;
        if (result.ok) {
          onSuccess(result.data);
          return;
        }
        if (result.status !== 401) throw new Error(result.data.error || "房间请求失败，请重试");
      }
      // The invite stays in this tab while authentication changes the current page.
      try { sessionStorage.setItem(draftKey, roomCode); } catch { /* Storage may be disabled. */ }
      const target = pathname + window.location.search + "#join-room";
      startTransition(() => router.push(protectedPageLoginRedirect(target)));
    } catch (cause) {
      if (mounted.current) {
        setPreview(null);
        setError(cause instanceof Error ? cause.message : "网络连接失败，请重试");
      }
    } finally {
      inFlight.current = false;
      if (mounted.current) setWorking(false);
    }
  }, [loaded, pathname, router, user]);

  const lookup = useCallback((value: string) => {
    const roomCode = value.trim();
    if (!ROOM_CODE_PATTERN.test(roomCode)) {
      setError("请输入 6 位数字或字母组成的房间号");
      input.current?.focus();
      return;
    }
    void requestRoom(roomCode, () => joinTournamentByCode(roomCode), data => {
      if (data.existing) enterRoom(data.room.id);
      else setPreview(data);
    });
  }, [enterRoom, requestRoom]);

  useEffect(() => {
    if (!loaded || !user || window.location.hash !== "#join-room") return;
    let draft: string | null = null;
    try {
      draft = sessionStorage.getItem(draftKey);
      sessionStorage.removeItem(draftKey);
    } catch { /* Manual entry also works when storage is unavailable. */ }
    if (draft && ROOM_CODE_PATTERN.test(draft)) {
      setCode(draft);
      lookup(draft);
    } else {
      input.current?.focus();
    }
  }, [loaded, lookup, user]);

  function confirmJoin() {
    if (!preview?.canJoin || busy) return;
    const { room } = preview;
    void requestRoom(room.code, () => joinTournament(room.id, room.code), () => enterRoom(room.id));
  }

  return <>
    <form id="join-room" className={styles.codeForm} onSubmit={event => {
      event.preventDefault();
      if (!busy && !preview) lookup(code);
    }}>
      <label htmlFor="entry-code">房间号</label>
      <div className={styles.codeControls}>
        <span aria-hidden="true">#</span>
        <RoomCodeInput ref={input} id="entry-code" value={code} placeholder="输入 6 位房间号"
          aria-invalid={Boolean(error)}
          aria-describedby={error ? "entry-code-error" : undefined}
          onValueChange={value => { setCode(value); setError(""); }}
          onPasteError={() => setError("请粘贴一个完整的 6 位房间号或组队邀请")} disabled={busy} />
        {code ? <button type="button" className={styles.clearCode} aria-label="清空房间号" disabled={busy}
          onClick={() => { setCode(""); setError(""); input.current?.focus(); }}>
          <ArenaIcon name="plus" width="18" height="18" />
        </button> : <span className={styles.pasteHint}>也可粘贴组队邀请</span>}
        <button type="submit" aria-label="进房" disabled={!loaded || busy}>
          {busy ? "查询中…" : <>进房<ArenaIcon name="arrow" width="18" height="18" /></>}
        </button>
      </div>
      {error && <p id="entry-code-error" className={styles.codeError} role="alert">{error}</p>}
    </form>
    {preview && <JoinRoomPreviewModal preview={preview} joining={busy}
      onClose={() => setPreview(null)} onConfirm={confirmJoin} />}
  </>;
}
