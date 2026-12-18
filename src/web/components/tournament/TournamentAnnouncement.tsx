"use client";

import { useState } from "react";
import { useToast } from "@/web/components/ui/Toast";
import { updateTournament } from "@/features/tournaments/client/api";
import { TOURNAMENT_ANNOUNCEMENT_MAX_LENGTH } from "@/features/tournaments/model";
import type { Tournament } from "./TournamentDetail.types";

interface TournamentAnnouncementProps {
  id: string;
  tournament: Tournament;
  isPlayer: boolean;
  isAdmin: boolean;
  refreshTournament: () => Promise<void>;
}

export function TournamentAnnouncement({ id, tournament, isPlayer, isAdmin, refreshTournament }: TournamentAnnouncementProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { success, error: showError } = useToast();

  async function save() {
    if (draft === null || !isAdmin || saving) return;
    setSaving(true);
    try {
      const { ok, data } = await updateTournament(id, { announcement: draft || null });
      if (!ok) { showError(data.error || "更新失败"); return; }
      success("公告已更新");
      setDraft(null);
      await refreshTournament();
    } catch (error) {
      showError(error instanceof Error ? error.message : "公告更新失败，请重试");
    } finally {
      setSaving(false);
    }
  }

  if (!isAdmin && (!isPlayer || !tournament.announcement)) return null;
  if (isAdmin && draft !== null) return <form className="room-notice" onSubmit={event => { event.preventDefault(); void save(); }}>
    <div className="room-panel-heading"><h2>编辑公告</h2><span>{draft.length} / {TOURNAMENT_ANNOUNCEMENT_MAX_LENGTH}</span></div>
    <textarea aria-label="房间公告" rows={4} maxLength={TOURNAMENT_ANNOUNCEMENT_MAX_LENGTH}
      value={draft} disabled={saving} onChange={event => setDraft(event.target.value)} />
    <div className="room-admin-actions">
      <button type="submit" className="btn-primary" disabled={saving}>{saving ? "保存中…" : "保存"}</button>
      <button type="button" className="btn-ghost" disabled={saving} onClick={() => setDraft(null)}>取消</button>
    </div>
  </form>;
  return <section className="room-notice">
    <div className="room-panel-heading">
      <h2>房间公告</h2>
      {isAdmin && <button type="button" className="btn-subtle" onClick={() => setDraft(tournament.announcement || "")}>编辑</button>}
    </div>
    <p>{tournament.announcement || "房主暂未发布公告"}</p>
  </section>;
}
