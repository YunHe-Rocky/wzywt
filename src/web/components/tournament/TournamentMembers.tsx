"use client";

import { useState } from "react";
import { useToast } from "@/web/components/ui/Toast";
import { UserAvatar } from "@/web/components/ui/UserAvatar";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";
import { ROLE_LABELS } from "@/core/game";
import { TOURNAMENT_CAPACITY } from "@/features/tournaments/model";
import { kickTournamentPlayer, updateTournamentAdmin } from "@/features/tournaments/client/api";
import type { PlayerInfo, Tournament, SplitResult, TournamentViewer } from "./TournamentDetail.types";

interface TournamentMembersProps {
  id: string;
  tournament: Tournament;
  splitResult: SplitResult | null;
  me: TournamentViewer | null;
  isAdmin: boolean;
  isOwner: boolean;
  playerCount: number;
  tempCount: number;
  refreshTournament: () => Promise<void>;
}

export function TournamentMembers({
  id, tournament, splitResult, me, isAdmin, isOwner, playerCount, tempCount, refreshTournament,
}: TournamentMembersProps) {
  const [changingRole, setChangingRole] = useState<number | null>(null);
  const { success, error: showError } = useToast();
  const rosterFrozen = splitResult !== null || tournament.status === "completed";
  const players = tournament.players.filter(player => !player.isSpectator);
  const spectators = tournament.players.filter(player => player.isSpectator);
  const openSeats = rosterFrozen || tournament.status === "finished" ? 0 : Math.max(0, TOURNAMENT_CAPACITY - playerCount);

  async function changeRole(player: PlayerInfo, promote: boolean) {
    const name = player.user.username;
    if (!confirm(promote ? `确定将 ${name} 设为管理吗？管理可以管理房间、踢人、分队。` : `确定撤销 ${name} 的管理权限吗？`)) return;
    setChangingRole(player.userId);
    try {
      const { ok, data } = await updateTournamentAdmin(id, player.userId, promote ? "promote" : "demote");
      if (!ok) { showError(data.error || (promote ? "设置管理失败" : "撤销管理失败")); return; }
      void refreshTournament();
      success(promote ? `已将 ${name} 设为管理` : `已撤销 ${name} 的管理权限`);
    } finally {
      setChangingRole(null);
    }
  }

  async function removePlayer(player: PlayerInfo, isCoOwner: boolean) {
    const name = player.isTemporary ? player.tempName || "补位选手" : player.user.username;
    const message = player.isTemporary ? `确定移除补位选手 ${name} 吗？`
      : isCoOwner ? `确定将管理 ${name} 降级并踢出吗？` : `确定踢出 ${name} 吗？`;
    if (!confirm(message)) return;
    const { ok, data } = await kickTournamentPlayer(id, player.userId);
    if (!ok) { showError(data.error || "踢出失败"); return; }
    void refreshTournament();
    success(player.isTemporary ? "已移除补位" : isCoOwner ? "已降级并踢出" : "已踢出");
  }

  function renderMember(player: PlayerInfo) {
    const { userId } = player;
    const name = player.isTemporary ? player.tempName || "临时选手" : player.user.gameNickname || player.user.username;
    const admin = tournament.admins.find(member => member.userId === userId);
    const isMe = userId === me?.userId;
    const isCoOwner = admin?.role === "co_owner";
    const canPromote = isOwner && !admin && !isMe && !player.isSpectator && !player.isTemporary;
    const canDemote = isOwner && isCoOwner;
    const canKick = isAdmin && !isMe && admin?.role !== "owner" && (player.isSpectator || !rosterFrozen);
    const redSlot = splitResult?.teamRed.find(slot => slot.userId === userId);
    const slot = redSlot ?? splitResult?.teamBlue.find(member => member.userId === userId);
    const lane = slot && ROLE_LABELS[slot.assignedRole ?? slot.roleType];
    return <li key={userId} className="room-member" data-self={isMe} data-tint={userId % 5}>
      <div className="room-seat-avatar"><UserAvatar avatar={player.isTemporary ? null : player.user.avatar} name={name} size={player.isSpectator ? 30 : 40} /></div>
      <div className="room-person-labels">
        <strong className="room-member-name">{name}{isMe && <small className="room-member-me">我</small>}</strong>
        {admin && <small className="room-staff">{isCoOwner ? "管理" : "房主"}</small>}
        {player.isTemporary && <small>补位</small>}
        {slot && <small className={redSlot ? "room-red" : "room-blue"}>{redSlot ? "红队" : "蓝队"}{lane && <> · <span>{lane}</span></>}</small>}
      </div>
      {(canPromote || canDemote || canKick) && <div className="room-member-actions">
        {(canPromote || canDemote) && <button type="button" disabled={changingRole === userId} onClick={() => void changeRole(player, canPromote)}>
          {changingRole === userId ? "处理中" : canPromote ? "设为管理" : "撤销管理"}
        </button>}
        {canKick && <button type="button" className="room-member-remove" onClick={() => void removePlayer(player, isCoOwner)}>
          {player.isTemporary ? "移除补位" : isCoOwner ? "降级并踢出" : "踢出"}
        </button>}
      </div>}
    </li>;
  }

  return <section className="room-roster" aria-labelledby="room-roster-title">
    <header className="room-roster-heading">
      <h2 id="room-roster-title" className="room-panel-title"><ArenaIcon name="users" />选手列表</h2>
      <span>{playerCount} 人参战{tempCount > 0 && ` · 含 ${tempCount} 位补位`}</span>
    </header>
    <ul className="room-seats" data-manage={isAdmin} aria-label="参战席位">
      {players.map(renderMember)}
      {Array.from({ length: openSeats }, (_, index) => <li key={`vacant-${index}`} className="room-empty-seat">
        <span aria-hidden="true"><ArenaIcon name="user" /></span><small>空位</small>
      </li>)}
    </ul>
    {spectators.length > 0 && <div className="room-spectators">
      <h3>观战席 <small>{spectators.length} 人</small></h3>
      <ul aria-label="观战成员">{spectators.map(renderMember)}</ul>
    </div>}
  </section>;
}
