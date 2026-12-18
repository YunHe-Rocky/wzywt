"use client";

import { useState } from "react";
import { TeamBuilder } from "./TeamBuilder";
import { SplitExplanation } from "./SplitExplanation";
import { TournamentLineupPanel } from "./TournamentLineupPanel";
import { MatchArchivePanel } from "@/web/MatchArchivePanel";
import type { Tournament, SplitResult, TournamentViewer, TeamColor } from "./TournamentDetail.types";

interface TournamentResultsProps {
  tournament: Tournament;
  splitResult: SplitResult | null;
  me: TournamentViewer | null;
  ownTeam: TeamColor | null;
  isAdmin: boolean;
  isOwner: boolean;
}

export function TournamentResults({ tournament, splitResult, me, ownTeam, isAdmin, isOwner }: TournamentResultsProps) {
  const [splitTab, setSplitTab] = useState("result");
  // Switching tabs unmounts the editor. Both views must wait for its last PUT before reading.
  const [pendingWrites] = useState(() => new Map<number, Promise<void>>());
  if (!splitResult) return null;
  const tabs = [
    { key: "result", label: "分队结果" },
    { key: "builder", label: "英雄阵容" },
    ...(ownTeam ? [{ key: "tactics", label: "本队战术" }] : []),
    { key: "archive", label: "比赛档案" },
  ];
  const { strengthDiff, preferenceSummary, preferenceScore } = splitResult;
  const canManageArchive = isAdmin || me?.role === "admin";

  return (
    <div className="room-results">
      <div className="room-results-tabs" role="group" aria-label="分队后可查看的内容">
        {tabs.map(({ key, label }) => (
          <button type="button" key={key} aria-pressed={splitTab === key} onClick={() => setSplitTab(key)}>
            {label}
          </button>
        ))}
      </div>
      {splitTab === "result" && (
        <div className="animate-slide-up">
          <section className="room-matchup" aria-labelledby="room-lineup-title">
            <h2 id="room-lineup-title">完整分队结果</h2>
            <TournamentLineupPanel key={`${tournament.id}-${me?.userId}`} tournamentId={tournament.id}
              pendingWrites={pendingWrites}
              splitResult={splitResult} players={tournament.players} currentUserId={me?.userId}
              canReadPicks={isAdmin || tournament.players.some(player => player.userId === me?.userId)} />
            <dl className="room-balance">
              <div>
                <dt>战力差</dt>
                <dd>
                  <strong>{Number.isFinite(strengthDiff) ? Math.round(strengthDiff) : "—"}</strong>
                  {Number.isFinite(strengthDiff) && <span>{strengthDiff <= 200 ? "完美平衡" : strengthDiff <= 500 ? "基本均衡" : "差距较大"}</span>}
                </dd>
              </div>
              <div>
                <dt>{preferenceSummary ? "第一志愿" : "偏好分"}</dt>
                <dd>
                  <strong>{preferenceSummary?.first ?? (Number.isFinite(preferenceScore) ? Math.round(preferenceScore) : "—")}</strong>
                  {preferenceSummary ? <span>第二 {preferenceSummary.second} · 第三 {preferenceSummary.third}</span>
                    : Number.isFinite(preferenceScore) && <span>{preferenceScore >= 20 ? "高度契合" : preferenceScore >= 10 ? "基本满足" : "一般"}</span>}
                </dd>
              </div>
            </dl>
          </section>
          <SplitExplanation explanation={splitResult.explanation} summary={splitResult.balanceSummary} />
        </div>
      )}
      {splitTab === "builder" && (
        <TeamBuilder
          key={`${tournament.id}-${me?.userId}-${ownTeam}`}
          pendingWrites={pendingWrites}
          tournamentId={tournament.id}
          teamRed={splitResult.teamRed}
          teamBlue={splitResult.teamBlue}
          players={tournament.players.map(p => ({
            userId: p.userId,
            username: p.isTemporary ? (p.tempName || "临时选手") : p.user.username,
            isTemp: p.isTemporary,
          }))}
          currentUserId={me?.userId || 0}
          isOwner={isOwner}
        />
      )}
      {splitTab === "archive" && <MatchArchivePanel tournamentId={tournament.id} canManage={canManageArchive} />}
      {splitTab === "tactics" && ownTeam && <MatchArchivePanel tournamentId={tournament.id} canManage={canManageArchive} mode="tactics" />}
    </div>
  );
}
