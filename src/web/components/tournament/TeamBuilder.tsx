"use client";

import NextImage from "next/image";
import { useEffect, useMemo, useState } from "react";
import {
  ROLE_LABELS, HERO_STAT_PROFILES, calcFinalStats, calcSkillDamage,
  type SkillEffect, type HeroBaseStats, type HeroGrowth, type EquipListItem,
} from "@/core/game";
import { HeroSelect } from "@/web/components/hero/HeroSelect";
import { EquipSelect } from "@/web/components/hero/EquipSelect";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";
import { useToast } from "@/web/components/ui/Toast";
import { getEquipment } from "@/features/equipment/client/api";
import { getHero } from "@/features/heroes/client/api";
import { getTournamentPicks, updateTournamentPick } from "@/features/tournaments/client/api";
import type { SplitResult } from "./TournamentDetail.types";

interface HeroDetail {
  heroType?: number;
  meta?: { heroType?: number };
  effects?: SkillEffect[];
  baseJson?: HeroBaseStats & Partial<HeroGrowth>;
}

interface Pick {
  heroId: number;
  heroName: string;
  equipIds: number[];
}

const stats = [
  ["atk", "物理攻击", ""], ["ap", "法术攻击", ""],
  ["hp", "最大生命", ""], ["mp", "最大法力", ""],
  ["def", "物理防御", ""], ["mdef", "法术防御", ""],
  ["cdReduce", "冷却缩减", "%"], ["atkSpeed", "攻击速度", "%"],
  ["critRate", "暴击率", "%"], ["lifesteal", "物理吸血", "%"],
  ["moveSpeed", "移动速度", ""],
] as const;

function HeroStats({ detail, equipment }: { detail: HeroDetail; equipment: EquipListItem[] }) {
  const [target, setTarget] = useState({ def: 400, mdef: 200, hp: 6000 });
  const base = detail.baseJson;
  const reference = HERO_STAT_PROFILES[detail.meta?.heroType || detail.heroType || 1];
  const profile = base ? {
    base,
    growth: {
      hpPerLv: base.hpPerLv || 0, mpPerLv: base.mpPerLv || 0, atkPerLv: base.atkPerLv || 0,
      apPerLv: base.apPerLv || 0, defPerLv: base.defPerLv || 0, mdefPerLv: base.mdefPerLv || 0,
      atkSpeedPerLv: base.atkSpeedPerLv || 0,
    },
  } : reference;
  if (!profile) return null;
  const final = calcFinalStats(profile.base, profile.growth, 15, equipment.flatMap(item => item.stats));
  const baseline = calcFinalStats(profile.base, profile.growth, 15, []);
  const damageGroups = (["physical", "magic"] as const).map(type => {
    const values = new Map<string, number>();
    for (const skill of detail.effects || []) {
      if (skill.type !== type) continue;
      const damage = calcSkillDamage({ skill, stats: final, target }).afterReduction;
      values.set(skill.skillName, (values.get(skill.skillName) || 0) + damage);
    }
    return { type, values };
  }).filter(group => group.values.size > 0);

  return <details className="room-build-stats">
    <summary>15 级属性预览{!base && " · 职业参考值"}</summary>
    <dl>{stats.map(([key, label, unit]) => {
      const bonus = Math.round(final[key] - baseline[key]);
      return <div key={key}>
        <dt>{label}</dt>
        <dd>{Math.round(final[key])}{unit}{bonus > 0 && <small> +{bonus}{unit}</small>}</dd>
      </div>;
    })}</dl>
    {damageGroups.map(({ type, values }) => {
      const resistance = type === "physical" ? "def" : "mdef";
      const label = type === "physical" ? "物理" : "法术";
      return <div key={type} className="room-build-damage">
        <h4>{label}伤害</h4>
        <dl>{Array.from(values, ([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
        <div role="group" aria-label={`目标${label}防御`}>
          <span>目标{label}防御</span>
          {[100, 200, 400, 600, 800].map(n => (
            <button key={n} type="button" onClick={() => setTarget({ ...target, [resistance]: n })}
              aria-pressed={target[resistance] === n}>{n}</button>
          ))}
        </div>
      </div>;
    })}
  </details>;
}

export function TeamBuilder({
  tournamentId, teamRed, teamBlue, players, currentUserId, isOwner, pendingWrites,
}: {
  pendingWrites: Map<number, Promise<void>>;
  tournamentId: number; teamRed: SplitResult["teamRed"]; teamBlue: SplitResult["teamBlue"];
  players: { userId: number; username: string; isTemp?: boolean }[]; currentUserId: number; isOwner: boolean;
}) {
  const [picks, setPicks] = useState<Record<number, Pick>>({});
  const [equipment, setEquipment] = useState<EquipListItem[]>([]);
  const [details, setDetails] = useState<Record<number, HeroDetail>>({});
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const { toast, error: showError } = useToast();
  const playerMap = useMemo(() => new Map(players.map(p => [p.userId, p])), [players]);
  const team = teamRed.some(p => p.userId === currentUserId) ? "red" : teamBlue.some(p => p.userId === currentUserId) ? "blue" : null;

  useEffect(() => {
    if (!team) return;
    const controller = new AbortController();
    const report = (message: string) => toast(message, "error");
    void getEquipment(controller.signal).then(({ data, ok }) => {
      if (ok && Array.isArray(data)) setEquipment(data);
      else report("装备数据暂时无法读取");
    }).catch(() => { if (!controller.signal.aborted) report("装备数据暂时无法读取"); });

    void Promise.all(pendingWrites.values()).then(async () => {
      if (controller.signal.aborted) return;
      const { data, ok } = await getTournamentPicks(tournamentId);
      if (controller.signal.aborted) return;
      if (!ok || !Array.isArray(data.picks)) { setLoadError(data.error || "阵容暂时无法读取"); return; }
      const map: Record<number, Pick> = {};
      for (const pick of data.picks) {
        map[pick.userId] = { heroId: pick.heroId, heroName: pick.heroName, equipIds: pick.equipJson || [] };
        if (pick.heroId > 0) {
          void getHero<HeroDetail>(pick.heroId, controller.signal).then(({ ok, data: hero }) => {
            if (ok) setDetails(prev => ({ ...prev, [pick.heroId]: hero }));
          }).catch(() => { /* A missing hero preview must not block the lineup. */ });
        }
      }
      setPicks(map);
      setReady(true);
    }).catch(() => { if (!controller.signal.aborted) setLoadError("阵容暂时无法读取"); });
    return () => controller.abort();
  }, [tournamentId, team, toast, pendingWrites, attempt]);

  if (!team) return <p className="card">分队后的参战选手可以在这里选择英雄和装备。</p>;
  if (loadError) return <div className="card" role="alert">{loadError} <button className="btn-subtle" type="button"
    onClick={() => { setLoadError(""); setAttempt(n => n + 1); }}>重新加载阵容</button></div>;
  if (!ready) return <p className="card" role="status">正在读取本队阵容…</p>;

  const members = team === "red" ? teamRed : teamBlue;

  function save(uid: number, data: Partial<Pick>) {
    const next = { ...(picks[uid] || { heroId: 0, heroName: "", equipIds: [] }), ...data };
    setPicks(prev => ({ ...prev, [uid]: next }));
    if (!next.heroId) return;
    const member = members.find(item => item.userId === uid);
    // Each PUT replaces all slots. Serialize writes for this player and skip superseded drafts.
    const queue = pendingWrites;
    const previous = queue.get(uid) ?? Promise.resolve();
    const write = previous.then(async () => {
      if (queue.get(uid) !== write) return;
      try {
        const result = await updateTournamentPick(tournamentId, {
          targetUserId: uid, team, roleType: member?.assignedRole ?? member?.roleType,
          heroId: next.heroId, equipIds: next.equipIds,
        });
        if (!result.ok && queue.get(uid) === write) showError(result.data.error || "阵容未保存，请重试");
      } catch {
        if (queue.get(uid) === write) showError("阵容未保存，请检查网络");
      } finally {
        if (queue.get(uid) === write) queue.delete(uid);
      }
    });
    queue.set(uid, write);
  }

  async function chooseHero(uid: number, id: string, heroName: string) {
    const heroId = Number(id);
    save(uid, { heroId, heroName });
    if (details[heroId]) return;
    try {
      const { ok, data } = await getHero<HeroDetail>(heroId);
      if (ok) setDetails(prev => ({ ...prev, [heroId]: data }));
    } catch { showError("英雄属性暂时无法读取"); }
  }

  return <section className="room-builder" data-team={team}>
    <h3><ArenaIcon name="crest" />{team === "red" ? "红队" : "蓝队"}阵容</h3>
    {members.map(member => {
      const lane = member.assignedRole ?? member.roleType;
      const player = playerMap.get(member.userId);
      const pick = picks[member.userId];
      const self = member.userId === currentUserId;
      const canEdit = self || (isOwner && player?.isTemp);
      const items = (pick?.equipIds ?? []).map(id => equipment.find(item => item.id === id))
        .filter(item => item !== undefined);
      return <article key={member.userId} className="card room-build-player" data-self={self}>
        <header>
          <span>{ROLE_LABELS[lane]}</span>
          <strong>{player?.username || "未知选手"}</strong>
          {self && <small>我</small>}
          {player?.isTemp && <small>补位</small>}
          {!canEdit && <b>{pick?.heroId ? pick.heroName : "待选英雄"}</b>}
        </header>
        {canEdit ? <>
          <HeroSelect roleType={lane} value={String(pick?.heroId || "")} onChange={(id, name) => void chooseHero(member.userId, id, name)} />
          <EquipSelect items={equipment} value={pick?.equipIds || []} onChange={ids => save(member.userId, { equipIds: ids })} />
          {!pick?.heroId && !!pick?.equipIds.length && <p>选好英雄后会一起保存装备。</p>}
        </> : items.length > 0 && <div className="room-team-equipment">
          {items.map(item => <NextImage unoptimized width={36} height={36} key={item.id} alt={item.name} title={item.name}
            src={item.meta.imageUrl || `/equipment/images/${item.id}.png`} />)}
        </div>}
        {pick?.heroId > 0 && details[pick.heroId] && <HeroStats detail={details[pick.heroId]} equipment={items} />}
      </article>;
    })}
  </section>;
}
