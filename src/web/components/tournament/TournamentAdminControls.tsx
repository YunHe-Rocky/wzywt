"use client";

import { useState } from "react";
import { useToast } from "@/web/components/ui/Toast";
import { addTemporaryPlayer, resignTournamentAdmin, updateTournament } from "@/features/tournaments/client/api";
import type { Tournament, SplitResult } from "./TournamentDetail.types";

interface TournamentAdminControlsProps {
  id: string;
  tournament: Tournament;
  splitResult: SplitResult | null;
  isAdmin: boolean;
  isOwner: boolean;
  playerCount: number;
  tempCount: number;
  doSplit: () => Promise<void>;
  refreshTournament: () => Promise<void>;
}

export function TournamentAdminControls({
  id, tournament, splitResult, isAdmin, isOwner, playerCount, tempCount, doSplit, refreshTournament,
}: TournamentAdminControlsProps) {
  const [addingFiller, setAddingFiller] = useState(false);
  const { success, error: showError } = useToast();
  return (
    <>
      {isAdmin && (
        <section className="room-admin-panel">
          <div className="room-panel-heading"><h2>房间管理</h2><span>{isOwner ? "房主" : "管理"}</span></div>
          <div className="room-admin-actions">
              {/* Split button */}
              {(tournament.status === "recruiting" || tournament.status === "locked") && !splitResult && (
                <button
                  onClick={doSplit}
                  className="btn-primary"
                  disabled={playerCount !== 10}
                  title={playerCount !== 10 ? `需要正好10人，当前${playerCount}人` : "开始分队"}
                  style={{ fontSize: 13, padding: "8px 18px" }}
                >
                  分队 ({playerCount}/10)
                </button>
              )}
              {splitResult && (
                <span className="badge badge-gold" style={{ fontSize: 13, padding: "8px 18px" }}>
                  已分队
                </span>
              )}
              {/* Add filler player — owner only, recruiting/locked, not yet split */}
              {isOwner && (tournament.status === "recruiting" || tournament.status === "locked") && !splitResult && (
                <button
                  onClick={async () => {
                    setAddingFiller(true);
                    const n = tempCount + 1;
                    const { ok, data } = await addTemporaryPlayer(id, `补位${n}`);
                    setAddingFiller(false);
                    if (ok) { void refreshTournament(); success(`已添加补位${n}`); }
                    else showError(data.error || "添加补位失败");
                  }}
                  disabled={addingFiller}
                  className="btn-ghost"
                  style={{ fontSize: 13, padding: "8px 18px", opacity: addingFiller ? 0.6 : 1 }}
                >
                  {addingFiller ? "..." : "添加补位"}
                </button>
              )}

              {/* Public toggle */}
              {tournament.status !== "finished" && (
                <button
                  onClick={async () => {
                    const { ok, data } = await updateTournament(id, {
                      isPublic: !tournament.isPublic,
                    });
                    if (ok) { void refreshTournament(); success(tournament.isPublic ? "已设为私有" : "已设为公开"); }
                    else showError(data.error || "修改房间状态失败");
                  }}
                  className="btn-ghost"
                  style={{ fontSize: 13, padding: "8px 18px" }}
                >
                  {tournament.isPublic ? "🔓 公开中" : "🔒 私有"}
                </button>
              )}
              {/* Resign button -- only for co-owners */}
              {!isOwner && (
                <button
                  onClick={async () => {
                    if (!confirm("确定辞去管理权限吗？你将变为普通选手。")) return;
                    const { ok, data } = await resignTournamentAdmin(id);
                    if (ok) { void refreshTournament(); success("已辞去管理权限"); }
                    else showError(data.error || "辞去管理失败");
                  }}
                  className="btn-subtle"
                  style={{ fontSize: 13, padding: "8px 18px", color: "var(--red)" }}
                >
                  辞去管理
                </button>
              )}
          </div>
        </section>
      )}
    </>
  );
}
