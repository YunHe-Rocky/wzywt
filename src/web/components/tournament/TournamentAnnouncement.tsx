"use client";

import { useState } from "react";
import { useToast } from "@/web/components/ui/Toast";
import { updateTournament } from "@/features/tournaments/client/api";
import type { Tournament } from "./TournamentDetail.types";

interface TournamentAnnouncementProps {
  id: string;
  tournament: Tournament;
  isPlayer: boolean;
  isAdmin: boolean;
  refreshTournament: () => Promise<void>;
}

export function TournamentAnnouncement({ id, tournament, isPlayer, isAdmin, refreshTournament }: TournamentAnnouncementProps) {
  const [editingAnnouncement, setEditingAnnouncement] = useState(false);
  const [announcementText, setAnnouncementText] = useState("");
  const { success, error: showError } = useToast();
  return (
    <>
      {editingAnnouncement ? (
        <div className="room-notice">
          <span style={{ fontSize: 15, fontWeight: 700, color: "var(--text)", display: "block", marginBottom: 12 }}>
            编辑公告
          </span>
          <textarea
            aria-label="房间公告"
            value={announcementText}
            onChange={(e) => setAnnouncementText(e.target.value)}
            style={{
              width: "100%",
              minHeight: 100,
              background: "var(--bg-input)",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius-sm)",
              color: "var(--text)",
              fontSize: 13,
              padding: "10px 14px",
              resize: "vertical" as const,
              outline: "none",
              boxSizing: "border-box" as const,
              marginBottom: 12,
            }}
          />
          <div style={{ display: "flex", gap: 8 }}>
            <button
              onClick={async () => {
                const { ok, data } = await updateTournament(id, {
                  announcement: announcementText || null,
                });
                if (ok) {
                  success("公告已更新");
                  setEditingAnnouncement(false);
                  void refreshTournament();
                } else {
                  showError(data.error || "更新失败");
                }
              }}
              className="btn-primary"
              style={{ fontSize: 13, padding: "8px 20px" }}
            >
              保存
            </button>
            <button
              onClick={() => setEditingAnnouncement(false)}
              className="btn-ghost"
              style={{ fontSize: 13, padding: "8px 20px" }}
            >
              取消
            </button>
          </div>
        </div>
      ) : (tournament.announcement || isAdmin) && (isPlayer || isAdmin) ? (
        <div className="room-notice">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
            <span style={{ fontSize: 15, fontWeight: 700, color: "var(--text)" }}>
              房间公告
            </span>
            {isAdmin && (
              <button
                onClick={() => { setEditingAnnouncement(true); setAnnouncementText(tournament.announcement || ""); }}
                className="btn-subtle"
                style={{ fontSize: 12, padding: "4px 12px" }}
              >
                编辑
              </button>
            )}
          </div>
          {(tournament.announcement || "房主暂未发布公告").split("\n").map((line, i) => (
            <p key={i} style={{ fontSize: 13, color: "var(--text-secondary)", margin: "0 0 4px", lineHeight: 1.6 }}>
              {line}
            </p>
          ))}
        </div>
      ) : null}

    </>
  );
}
