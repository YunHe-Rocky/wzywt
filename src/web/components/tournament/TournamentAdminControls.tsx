"use client";

import { useState, type ReactNode } from "react";
import { useToast } from "@/web/components/ui/Toast";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";
import { addTemporaryPlayer, resignTournamentAdmin, updateTournament } from "@/features/tournaments/client/api";
import { TOURNAMENT_CAPACITY } from "@/features/tournaments/model";
import type { Tournament, SplitResult } from "./TournamentDetail.types";

interface TournamentAdminControlsProps {
  id: string;
  tournament: Tournament;
  splitResult: SplitResult | null;
  isOwner: boolean;
  playerCount: number;
  tempCount: number;
  splitAction: ReactNode;
  refreshTournament: () => Promise<void>;
}

export function TournamentAdminControls({
  id, tournament, splitResult, isOwner, playerCount, tempCount, splitAction, refreshTournament,
}: TournamentAdminControlsProps) {
  const [pending, setPending] = useState<"fill" | "visibility" | "resign" | null>(null);
  const { success, error: showError } = useToast();
  const canFill = isOwner && !splitResult && playerCount < TOURNAMENT_CAPACITY
    && (tournament.status === "recruiting" || tournament.status === "locked");

  async function change(kind: NonNullable<typeof pending>) {
    if (pending) return;
    if (kind === "resign" && !confirm("确定辞去管理权限吗？你将变为普通选手。")) return;
    setPending(kind);
    try {
      const tempName = `补位${tempCount + 1}`;
      const { ok, data } = await (kind === "fill" ? addTemporaryPlayer(id, tempName)
        : kind === "visibility" ? updateTournament(id, { isPublic: !tournament.isPublic })
        : resignTournamentAdmin(id));
      if (!ok) { showError(data.error || "操作失败，请重试"); return; }
      success(kind === "fill" ? `已添加${tempName}` : kind === "resign" ? "已辞去管理权限"
        : tournament.isPublic ? "已设为私有" : "已设为公开");
      await refreshTournament();
    } catch (error) {
      showError(error instanceof Error ? error.message : "操作失败，请稍后重试");
    } finally {
      setPending(null);
    }
  }

  return <section className="room-admin-panel" id="room-management" tabIndex={-1}>
    <div className="room-panel-heading"><h2>房间管理</h2><span>{isOwner ? "房主" : "管理"}</span></div>
    <div className="room-admin-actions">
      {splitAction}
      {canFill && <button type="button" onClick={() => void change("fill")} disabled={!!pending} className="btn-ghost">
        <ArenaIcon name="plus" width="16" height="16" />{pending === "fill" ? "添加中…" : "添加补位"}
      </button>}
      {tournament.status !== "finished" && <button type="button" onClick={() => void change("visibility")}
        aria-pressed={tournament.isPublic} disabled={!!pending} className="btn-ghost">
        <ArenaIcon name={tournament.isPublic ? "users" : "shield"} width="16" height="16" />
        {pending === "visibility" ? "更新中…" : tournament.isPublic ? "公开中" : "私有"}
      </button>}
      {!isOwner && <button type="button" onClick={() => void change("resign")} disabled={!!pending} className="btn-subtle">
        {pending === "resign" ? "处理中…" : "辞去管理"}
      </button>}
    </div>
  </section>;
}
