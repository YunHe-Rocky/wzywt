"use client";

import { useRef, useCallback, useState } from "react";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";
import { useToast } from "@/web/components/ui/Toast";
import { HeroSelect } from "@/web/components/hero/HeroSelect";
import { HeroPortrait } from "@/web/components/hero/HeroPortrait";
import { useRolePreferences } from "@/features/profile/client";
import {
  calculateLanePowerRank,
  formatLanePowerRank,
  ROLE_LABELS,
  ROLES,
} from "@/core/game";
import {
  hasPeakTournamentAccess,
  PEAK_TOURNAMENT_MIN_SCORE,
} from "@/features/profile/model";

const RANK_TIERS = [
  { label: "未设置", value: 0 },
  { label: "倔强青铜", value: 1 },
  { label: "秩序白银", value: 2 },
  { label: "荣耀黄金", value: 3 },
  { label: "尊贵铂金", value: 4 },
  { label: "永恒钻石", value: 5 },
  { label: "至尊星耀", value: 6 },
  { label: "最强王者", value: 7 },
  { label: "无双王者", value: 8 },
  { label: "荣耀王者", value: 9 },
  { label: "传奇王者", value: 10 },
];

function RankBadge({ value, size = 48 }: { value: number; size?: number }) {
  const tier = RANK_TIERS.find(t => t.value === value) || RANK_TIERS[0];
  const s = size;
  const colors: Record<number, string> = {
    1: "#CD853F", 2: "#B0C4DE", 3: "#FFD700", 4: "#34C8E0",
    5: "#5B8DEE", 6: "#BB5BE0", 7: "#E8453C", 8: "#F0A030", 9: "#FF4444", 10: "#FF2222",
  };
  const color = colors[value] || "#666";
  return (
    <svg aria-hidden="true" width={s} height={s} viewBox="0 0 48 48" className="shrink-0">
      <path d="M24 4 L38 14 L38 26 C38 34 31 40 24 44 C17 40 10 34 10 26 L10 14 Z" fill="none" stroke={color} strokeWidth={1.8} opacity={0.7} />
      <path d="M24 8 L34 15 L34 26 C34 32 28 37 24 40 C20 37 14 32 14 26 L14 15 Z" fill="none" stroke={color} strokeWidth={0.6} opacity={0.3} />
      {value >= 7 ? <path d="M16 22 L20 16 L24 20 L28 16 L32 22 L30 27 L18 27 Z" fill={color} opacity={0.8} />
        : value > 0 ? <text x={24} y={31} textAnchor="middle" fill={color} fontSize={value >= 6 ? 18 : 16} fontWeight={700} fontFamily="serif">{["", "III", "II", "I", "IV", "V", "VI"][value]}</text>
          : <text x={24} y={31} textAnchor="middle" fill="#555" fontSize={11} fontWeight={600}>?</text>}
    </svg>
  );
}

function LaneIcon({ role }: { role: string }) {
  const lane = ROLES.find(value => value === role);
  return <ArenaIcon name={lane ?? "crest"} width={18} height={18} />;
}

export function RolePreferenceEditor() {
  const {
    prefs, heroesByRole, sharedRank, activeTab, selHero, selHeroName, selPower, saving,
    setActiveTab, setSelHero, setSelHeroName, setSelPower,
    moveUp, moveDown, setSharedRankAndSync, setPeakScore, setPeakRank, savePrefs, addHero, removeHero,
  } = useRolePreferences();
  const { success, error } = useToast();
  const [adding, setAdding] = useState(false);

  // ── FLIP 动画：记录旧位置 → 偏移 → 滑到新位置 ──
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const flip = useCallback((cb: () => void) => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      cb();
      return;
    }
    // First: 记录旧位置
    const olds: { key: string; top: number }[] = [];
    rowRefs.current.forEach((el, key) => { olds.push({ key, top: el.getBoundingClientRect().top }); });

    // 触发重排
    cb();

    // Last + Invert: 计算偏移并应用反向 transform
    requestAnimationFrame(() => {
      rowRefs.current.forEach((el, key) => {
        const old = olds.find(o => o.key === key);
        if (!old) return;
        const delta = old.top - el.getBoundingClientRect().top;
        if (Math.abs(delta) < 1) return;
        el.style.transition = "none";
        el.style.transform = `translateY(${delta}px)`;
        // Play
        requestAnimationFrame(() => {
          el.style.transition = "transform 0.25s ease-out";
          el.style.transform = "translateY(0)";
        });
      });
    });
  }, []);

  const activePref = prefs.find(p => p.roleType === activeTab);
  const activeHeroes = heroesByRole[activeTab] || [];
  const isFull = activeHeroes.length >= 3;
  const peakRank = prefs[0]?.peakRank || 0;
  const canSetPeakScore = hasPeakTournamentAccess(peakRank);

  async function addSelectedHero() {
    if (adding || !selHero || !selHeroName || !selPower) return;
    setAdding(true);
    try {
      await addHero(activeTab, () => success("英雄已添加"), error);
    } finally {
      setAdding(false);
    }
  }

  return (
    <section className="dossier-section dossier-preferences" id="player-roles" aria-label="分路与英雄">
      <h2>段位信息</h2>
      <div className="dossier-ranks">
        <div>
          <label htmlFor="player-current-rank" className="account-label">当前段位</label>
          <div className="dossier-rank">
            <RankBadge value={sharedRank} size={34} />
            <select id="player-current-rank" value={sharedRank} onChange={e => setSharedRankAndSync(Number(e.target.value))}>
              {RANK_TIERS.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
          </div>
        </div>
        <div>
          <label htmlFor="player-peak-rank" className="account-label">历史最高段位</label>
          <div className="dossier-rank">
            <RankBadge value={peakRank} size={34} />
            <select id="player-peak-rank" value={peakRank} onChange={e => setPeakRank("all", Number(e.target.value))}>
              {RANK_TIERS.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
          </div>
        </div>
      </div>

      <h2 className="dossier-subheading">分路配置与英雄战力</h2>
      <p className="dossier-caption">用箭头调整分路优先级，点击分路设置常用英雄和巅峰分数。</p>
      <div className="dossier-lanes">
        <div className="lane-order" role="group" aria-label="分路优先级排序">
          {prefs.map((p, i) => {
            const label = ROLE_LABELS[p.roleType];
            const heroes = heroesByRole[p.roleType] ?? [];
            const rank = formatLanePowerRank(calculateLanePowerRank(heroes));
            return (
              <div key={p.roleType} className="lane-order-row"
                ref={el => { if (el) rowRefs.current.set(p.roleType, el); else rowRefs.current.delete(p.roleType); }}>
                <button className="lane-pick" type="button" onClick={() => setActiveTab(p.roleType)}
                  aria-label={`${label} 优先级 ${p.preferenceRank}，已选 ${heroes.length} 位英雄，${rank} 段`}
                  aria-pressed={activeTab === p.roleType} aria-controls="lane-profile" disabled={adding}>
                  <span className="lane-position">{p.preferenceRank}</span>
                  <LaneIcon role={p.roleType} />
                  <span>{label}</span>
                  <span className="lane-count">{heroes.length}/3 <span>· {rank}段</span></span>
                </button>
                <button type="button" className="lane-up" aria-label={`上移${label}`}
                  onClick={() => flip(() => moveUp(i))} disabled={i === 0}>
                  <ArenaIcon name="chevron" width={17} height={17} />
                </button>
                <button type="button" className="lane-down" aria-label={`下移${label}`}
                  onClick={() => flip(() => moveDown(i))} disabled={i === prefs.length - 1}>
                  <ArenaIcon name="chevron" width={17} height={17} />
                </button>
              </div>
            );
          })}
        </div>

        {activePref && (
          <section className="lane-details" id="lane-profile" aria-labelledby="lane-label">
            <header>
              <h3 id="lane-label" aria-live="polite"><LaneIcon role={activeTab} />{ROLE_LABELS[activeTab]}</h3>
              <span>优先级 {activePref.preferenceRank} · {formatLanePowerRank(calculateLanePowerRank(activeHeroes))}段</span>
            </header>
            {!!activeHeroes.length && <ul className="lane-roster">
              {activeHeroes.map(h => (
                <li key={h.id}>
                  <HeroPortrait heroId={h.heroId} name={h.heroName} size={34} />
                  <span>{h.heroName}</span>
                  <strong>{h.powerScore.toLocaleString("zh-CN")}</strong>
                  <button type="button" onClick={() => removeHero(h.id, activeTab, () => success("已删除"))}
                    aria-label={`删除${h.heroName}`}>×</button>
                </li>
              ))}
            </ul>}
            {!isFull && (
              <div className="lane-add">
                <HeroSelect roleType={activeTab} value={selHero}
                  excludedHeroIds={activeHeroes.map(hero => hero.heroId)}
                  onChange={(hid, hn) => { setSelHero(hid); setSelHeroName(hn); }} />
                <input type="number" aria-label="英雄战力" placeholder="英雄战力" value={selPower}
                  min={1} max={999999} step={1} inputMode="numeric"
                  onChange={e => setSelPower(e.target.value)} />
                <button type="button" className="btn-primary" disabled={adding || !selHero || !selPower}
                  onClick={() => void addSelectedHero()}>{adding ? "添加中…" : "添加"}</button>
              </div>
            )}
            <p className="dossier-caption">{isFull ? "已满 3 个英雄，删除后可继续添加。" : "每路最多添加 3 位英雄，增删即时保存。"}</p>
            <div className="lane-peak">
              <label htmlFor="peak-score" className="account-label">巅峰分数</label>
              <input id="peak-score" type="number" placeholder={canSetPeakScore ? `${PEAK_TOURNAMENT_MIN_SCORE} 起` : "达到最强王者后解锁"}
                value={canSetPeakScore && activePref.peakScore ? Math.round(activePref.peakScore) : ""}
                min={PEAK_TOURNAMENT_MIN_SCORE} step={1} inputMode="numeric" disabled={!canSetPeakScore}
                aria-describedby="peak-score-hint"
                onFocus={event => event.currentTarget.select()}
                onChange={e => setPeakScore(activeTab, Math.round(parseInt(e.target.value) || 0))} />
              <p id="peak-score-hint" className="dossier-caption" aria-live="polite">
                {canSetPeakScore
                  ? `已解锁巅峰赛，分数最低从 ${PEAK_TOURNAMENT_MIN_SCORE} 起。`
                  : "历史最高段位尚未达到最强王者。"}
              </p>
            </div>
          </section>
        )}
      </div>

      <footer className="dossier-actions">
        <p className="dossier-caption">保存段位、分路顺序和各路巅峰分数</p>
        <button type="button" className="btn-primary" onClick={() => savePrefs(() => success("已保存"), error)}
          disabled={saving || !prefs.length}>{saving ? "保存中…" : "保存配置"}</button>
      </footer>
    </section>
  );
}
