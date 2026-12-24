"use client";

import { useEffect, useState, type KeyboardEvent } from "react";
import { ROLE_LABELS, ROLES } from "@/core/game";
import { getTournamentPicks } from "@/features/tournaments/client/api";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";
import { UserAvatar } from "@/web/components/ui/UserAvatar";
import type { PlayerInfo, SplitResult, TeamColor } from "./TournamentDetail.types";

type Lane = (typeof ROLES)[number];
type Member = SplitResult["teamRed"][number];

interface LineupProps {
  tournamentId: number;
  pendingWrites: ReadonlyMap<number, Promise<void>>;
  splitResult: SplitResult;
  players: PlayerInfo[];
  currentUserId?: number;
  canReadPicks: boolean;
}

interface LineupPlayer {
  userId: number;
  name: string;
  avatar?: string | null;
  preferenceRank?: number;
}

const teamLabels = { red: "红队", blue: "蓝队" };

function LineupPerson({ player, currentUserId }: { player?: LineupPlayer; currentUserId?: number }) {
  if (!player) return <span className="room-empty-slot">空位</span>;
  return <div className="room-lineup-person" data-self={player.userId === currentUserId}>
    <UserAvatar avatar={player.avatar} name={player.name} size={30} />
    <div>
      <span className="room-player-name">{player.name}</span>
      {player.userId === currentUserId && <span className="room-player-self">（我）</span>}
      {player.preferenceRank != null && <small className="room-player-preference">
        {player.preferenceRank >= 1 && player.preferenceRank <= 5 ? `第 ${player.preferenceRank} 志愿` : "全局补位"}
      </small>}
    </div>
  </div>;
}

function selectWithKeyboard(event: KeyboardEvent<HTMLButtonElement>, index: number, select: (lane: Lane) => void) {
  const keys: Record<string, number> = {
    ArrowRight: index + 1, ArrowDown: index + 1, ArrowLeft: index - 1, ArrowUp: index - 1,
    Home: 0, End: ROLES.length - 1,
  };
  const next = keys[event.key];
  if (next === undefined) return;
  event.preventDefault();
  const position = (next + ROLES.length) % ROLES.length;
  select(ROLES[position]);
  event.currentTarget.parentElement?.querySelectorAll("button")[position]?.focus();
}

export function TournamentLineupPanel({ tournamentId, splitResult, players, currentUserId, canReadPicks, pendingWrites }: LineupProps) {
  const [selectedLane, setSelectedLane] = useState<Lane>(() => {
    const slot = [...splitResult.teamRed, ...splitResult.teamBlue].find(member => member.userId === currentUserId);
    return ROLES.find(lane => lane === (slot?.assignedRole ?? slot?.roleType)) ?? "mid";
  });
  const [heroes, setHeroes] = useState<Map<number, string> | null>(null);

  useEffect(() => {
    if (!canReadPicks) return;
    let active = true;
    void Promise.all(pendingWrites.values()).then(async () => {
      if (!active) return;
      const { ok, data } = await getTournamentPicks(tournamentId);
      if (!active || !ok || !Array.isArray(data.picks)) return;
      const names = new Map<number, string>();
      for (const pick of data.picks) {
        if (pick.heroId > 0 && typeof pick.heroName === "string" && pick.heroName && pick.heroName !== "?") {
          names.set(pick.userId, pick.heroName);
        }
      }
      setHeroes(names);
    }).catch(() => { /* The split roster is still available when picks cannot be read. */ });
    return () => { active = false; };
  }, [tournamentId, canReadPicks, pendingWrites]);

  function playerOnLane(team: Member[], lane: Lane): LineupPlayer | undefined {
    const slot = team.find(member => (member.assignedRole ?? member.roleType) === lane);
    if (!slot) return;
    const player = players.find(member => member.userId === slot.userId);
    const snapshot = splitResult.playerDetails?.find(member => member.userId === slot.userId);
    const name = player?.isTemporary ? player.tempName || "临时选手"
      : player?.user.gameNickname || snapshot?.username || player?.user.username || "未知选手";
    return { userId: slot.userId, name, avatar: player?.isTemporary ? null : player?.user.avatar, preferenceRank: slot.preferenceRank };
  }

  function matchupSide(side: TeamColor) {
    const player = playerOnLane(side === "red" ? splitResult.teamRed : splitResult.teamBlue, selectedLane);
    const hero = player && canReadPicks ? heroes?.get(player.userId) : undefined;
    return <div className="room-duel-side" data-team={side}>
      <span className="room-duel-team">{teamLabels[side]}</span>
      <LineupPerson player={player} currentUserId={currentUserId} />
      {hero && <span className="room-duel-hero">英雄 · {hero}</span>}
    </div>;
  }

  return <div className="room-lineup-workbench">
    <section className="room-lane-inspector" aria-labelledby="room-map-title">
      <div className="room-map-heading">
        <h3 id="room-map-title">分路对位图</h3><span>选择分路查看对位</span>
      </div>
      <div className="room-lane-map" role="group" aria-label="选择分路">
        {ROLES.map((lane, index) => <button key={lane} type="button" className="room-map-pin" data-lane={lane}
          aria-pressed={selectedLane === lane} aria-controls="room-lane-duel"
          onClick={() => setSelectedLane(lane)} onKeyDown={event => selectWithKeyboard(event, index, setSelectedLane)}>
          <ArenaIcon name={lane} width="16" height="16" />{ROLE_LABELS[lane]}
        </button>)}
      </div>
      <div className="room-lane-duel" id="room-lane-duel" aria-live="polite" aria-atomic="true">
        <h4><ArenaIcon name={selectedLane} width="16" height="16" />{ROLE_LABELS[selectedLane]}对位</h4>
        <div className="room-duel-pair">{matchupSide("red")}{matchupSide("blue")}</div>
      </div>
    </section>
    <table className="room-lineup" aria-labelledby="room-lineup-title">
      <colgroup><col /><col className="room-role-column" /><col /></colgroup>
      <thead><tr>
        <th scope="col"><span className="room-team-name">红队</span><small>{splitResult.teamRed.length} 人</small></th>
        <th scope="col"><span aria-hidden="true" className="room-vs">VS</span><span className="sr-only">分路</span></th>
        <th scope="col"><span className="room-team-name">蓝队</span><small>{splitResult.teamBlue.length} 人</small></th>
      </tr></thead>
      <tbody>
        {ROLES.map(lane => <tr key={lane} data-selected={selectedLane === lane}>
          <td><LineupPerson player={playerOnLane(splitResult.teamRed, lane)} currentUserId={currentUserId} /></td>
          <th scope="row">
            <button type="button" className="room-lane" aria-pressed={selectedLane === lane} aria-controls="room-lane-duel"
              aria-label={`查看${ROLE_LABELS[lane]}对位`} onClick={() => {
                setSelectedLane(lane);
                document.getElementById("room-lane-duel")?.scrollIntoView({ block: "nearest" });
              }}>
              <ArenaIcon name={lane} width="16" height="16" />{ROLE_LABELS[lane]}
            </button>
          </th>
          <td><LineupPerson player={playerOnLane(splitResult.teamBlue, lane)} currentUserId={currentUserId} /></td>
        </tr>)}
      </tbody>
    </table>
  </div>;
}
