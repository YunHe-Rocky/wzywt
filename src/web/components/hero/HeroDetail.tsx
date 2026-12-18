"use client";

import NextImage from "next/image";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import { CLASS_LABELS, HERO_STAT_PROFILES, ROLE_LABELS, calcFinalStats, type HeroBaseStats, type HeroGrowth, type HeroMeta } from "@/core/game";
import { useHero } from "@/features/heroes/client";
import { getHero } from "@/features/heroes/client/api";
import { createHeroImageCandidates } from "@/features/heroes/model";

interface Skill {
  name: string;
  cd: string;
  cost: string;
  desc: string;
  skillIndex?: number;
  damageType?: string | null;
}

interface HeroSkin {
  name: string;
  index: number;
  imageUrls?: string[];
}

interface Hero {
  id: number;
  heroId: number;
  name: string;
  title: string;
  roleType: string;
  imageUrl: string;
  skinsJson?: string;
  skills: Skill[];
  mingge?: boolean;
  minggeName?: string | null;
  minggeRelatedId?: number | null;
  heroType?: number;
  baseJson?: Partial<HeroBaseStats & HeroGrowth> | null;
}

const statRows = [
  ["hp", "最大生命", "hpPerLv"], ["mp", "最大法力", "mpPerLv"],
  ["atk", "物理攻击", "atkPerLv"], ["ap", "法术攻击", "apPerLv"],
  ["def", "物理防御", "defPerLv"], ["mdef", "法术防御", "mdefPerLv"],
  ["atkSpeed", "攻击速度", "atkSpeedPerLv"], ["moveSpeed", "移动速度", null],
] as const;
const statNumber = new Intl.NumberFormat("zh-CN", { useGrouping: false, maximumFractionDigits: 2 });

function HeroStatPreview({ baseJson, heroType }: Pick<Hero, "baseJson" | "heroType">) {
  const [level, setLevel] = useState(15);
  const classId = heroType && HERO_STAT_PROFILES[heroType] ? heroType : 1;
  const reference = HERO_STAT_PROFILES[classId];
  const values = { ...reference.base, ...reference.growth };
  let usesFallback = false;
  let matchesReference = true;
  for (const key of Object.keys(values) as (keyof typeof values)[]) {
    const recorded = baseJson?.[key];
    if (typeof recorded === "number" && Number.isFinite(recorded)) {
      if (key !== "critRate" && recorded !== values[key]) matchesReference = false;
      values[key] = recorded;
    } else if (key !== "critRate") {
      usesFallback = true;
    }
  }
  const classReference = CLASS_LABELS[classId] + "职业参考值";
  const baseline = calcFinalStats(values, values, 1, []);
  const current = calcFinalStats(values, values, level, []);
  return <section className="atlas-attributes" aria-labelledby="hero-stat-title">
    <h2 id="hero-stat-title">基础属性</h2>
    <div className="hero-stat-level">
      <label htmlFor="hero-stat-level">预览等级</label>
      <input id="hero-stat-level" type="range" min={1} max={15} step={1} value={level}
        aria-valuetext={level + " 级"} onChange={event => setLevel(event.currentTarget.valueAsNumber)} />
      <output htmlFor="hero-stat-level">{level} 级</output>
    </div>
    {(usesFallback || matchesReference) && <p className="hero-stat-source">
      {usesFallback ? `未收录的属性使用${classReference}。` : `当前属性与${classReference}一致。`}
    </p>}
    <dl className="hero-stat-grid">
      {statRows.map(([key, label, growthKey]) => {
        const unit = key === "atkSpeed" ? "%" : "";
        const growth = growthKey ? values[growthKey] : 0;
        return <div className="hero-stat-row" key={key}>
          <dt>{label}</dt>
          <dd className="hero-stat-values">
            <strong>{statNumber.format(current[key])}{unit}</strong>
            <small>1 级 {statNumber.format(baseline[key])}{unit} · 每级 {growth > 0 && "+"}{statNumber.format(growth)}{unit}</small>
          </dd>
        </div>;
      })}
    </dl>
  </section>;
}

function getSkinCandidates(hero: Hero, skin: HeroSkin): string[] {
  const heroId = hero.heroId;
  const high = `https://game.gtimg.cn/images/yxzj/img201606/skin/hero-info/${heroId}/${heroId}-bigskin-${skin.index}.jpg`;
  return createHeroImageCandidates({
    heroId,
    skinIndex: skin.index,
    remoteImageUrl: hero.imageUrl,
    remoteSkinUrls: skin.imageUrls ?? [
      high,
      high.replace("-bigskin-", "-mobileskin-"),
    ],
  });
}

function SkinThumbnail({ hero, skin }: { hero: Hero; skin: HeroSkin }) {
  const candidates = getSkinCandidates(hero, skin);
  const [candidateIndex, setCandidateIndex] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setCandidateIndex(0);
    setFailed(false);
  }, [hero.heroId, skin.index]);

  if (failed || !candidates[candidateIndex]) return null;
  return (
    <NextImage unoptimized width={56} height={56}
      src={candidates[candidateIndex]}
      alt={skin.name}
      style={{ width: "100%", height: "100%", objectFit: "cover" }}
      onError={() => {
        if (candidateIndex + 1 < candidates.length) {
          setCandidateIndex((current) => current + 1);
        } else {
          setFailed(true);
        }
      }}
    />
  );
}

export function HeroDetailView() {
  const params = useParams();
  const prefix = usePathname().startsWith("/m/") ? "/m" : "";
  const heroId = params.id as string;
  const [minggeHero, setMinggeHero] = useState<Hero | null>(null);
  const [activeForm, setActiveForm] = useState<"base" | "mingge">("base");
  const { hero, loading, refetch } = useHero(heroId);

  // Skin selection (localStorage keyed by heroId)
  const storageKey = `hero_skin_${heroId}`;
  const [selectedIndex, setSelectedIndex] = useState<number>(1);
  // 命格：当前展示的英雄
  const displayHero = activeForm === "mingge" && minggeHero ? minggeHero : hero;
  const displayStorageKey = displayHero ? `hero_skin_${(displayHero as Hero).heroId}` : storageKey;

  const skinJson = (displayHero as Hero | null)?.skinsJson ?? (displayHero as { meta?: HeroMeta } | null)?.meta?.skinsJson;
  const displaySkins = useMemo((): HeroSkin[] => {
    try {
      const skins: unknown = JSON.parse(skinJson || "[]");
      return Array.isArray(skins) ? skins : [];
    } catch { return []; }
  }, [skinJson]);
  const selectedSkin = displaySkins.find((skin) => skin.index === selectedIndex)
    ?? { name: displayHero?.name ?? "", index: selectedIndex };
  const displayHeroId = (displayHero as Hero | null)?.heroId;
  const imageCandidates = displayHero
    ? getSkinCandidates(displayHero as Hero, selectedSkin)
    : [];
  const [imageCandidateIndex, setImageCandidateIndex] = useState(0);
  const currentImageUrl = imageCandidates[imageCandidateIndex] ?? "";
  const [imgFailed, setImgFailed] = useState(false);

  const handleImgError = () => {
    if (imageCandidateIndex + 1 < imageCandidates.length) {
      setImageCandidateIndex((current) => current + 1);
      return;
    }
    setImgFailed(true);
  };

  useEffect(() => {
    setImageCandidateIndex(0);
    setImgFailed(false);
  }, [selectedIndex, displayHeroId]);

  useEffect(() => {
    const fallback = displaySkins[0]?.index ?? 1;
    try {
      const saved = Number(localStorage.getItem(displayStorageKey));
      setSelectedIndex(displaySkins.some(skin => skin.index === saved) ? saved : fallback);
    } catch { setSelectedIndex(fallback); }
  }, [displayStorageKey, displaySkins]);

  function chooseSkin(index: number) {
    setSelectedIndex(index);
    try { localStorage.setItem(displayStorageKey, String(index)); } catch { /* Browser storage is optional. */ }
  }

  const alternateId = hero?.meta?.mingge?.relatedId ?? (hero as Hero | null)?.minggeRelatedId;
  useEffect(() => {
    setActiveForm("base");
    setMinggeHero(null);
    if (!alternateId) return;
    const controller = new AbortController();
    void getHero<Hero>(alternateId, controller.signal)
      .then(({ ok, data }) => { if (!controller.signal.aborted && ok) setMinggeHero(data); })
      .catch(() => {});
    return () => controller.abort();
  }, [heroId, alternateId]);

  // SSE: auto-refresh when hero data changes
  useEffect(() => {
    const es = new EventSource("/api/heroes/watch");
    es.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === "heroes-updated" && msg.changes?.some((c: { heroId: number }) => c.heroId === parseInt(heroId))) {
          refetch();
        }
      } catch {}
    };
    return () => es.close();
  }, [heroId, refetch]);

  if (loading || !hero) return <div className="page-shell page-shell--medium press-directory">
    <Link className="press-link" href={prefix + "/heroes"}>← 返回英雄图鉴</Link>
    <p className="press-message" role="status">{loading ? "正在读取英雄…" : "英雄不存在"}</p>
  </div>;

  const skillLabels = ["被动", "一技能", "二技能", "三技能"];
  const detail = (displayHero || hero) as Hero & { meta?: HeroMeta };
  const base = hero as typeof hero & Partial<Hero>;
  const role = detail.roleType || detail.meta?.roleType || "";
  const hasAlternate = Boolean(base.minggeRelatedId || base.meta?.mingge?.relatedId);

  return <div className="hero-detail page-shell page-shell--medium press-directory atlas-hero-detail">
    <Link className="press-link" href={prefix + "/heroes"}>← 返回英雄图鉴</Link>
    <header className="atlas-hero-head">
      <div className="atlas-hero-image">{imgFailed || !currentImageUrl ? <span>{detail.name[0]}</span> :
        <NextImage unoptimized width={720} height={480} loading="eager" src={currentImageUrl} alt={detail.name} onError={handleImgError} />}</div>
      <div className="atlas-hero-bio">
        <span>{ROLE_LABELS[role] || role || "英雄档案"}</span>
        <h1>{detail.name}</h1><p>{detail.title || detail.meta?.title}</p>
        {hasAlternate && <div className="atlas-forms" aria-label="英雄形态">
          <button type="button" aria-pressed={activeForm === "base"} onClick={() => setActiveForm("base")}>本命 · {hero.name}</button>
          <button type="button" aria-pressed={activeForm === "mingge"} onClick={() => setActiveForm("mingge")}>命格 · {minggeHero?.name || base.minggeName || base.meta?.mingge?.name}</button>
        </div>}
        {displaySkins.length > 1 && <div className="atlas-skins" aria-label="皮肤"><span>皮肤</span><div>{displaySkins.map((skin: HeroSkin) =>
          <button key={skin.index} type="button" aria-pressed={selectedIndex === skin.index} aria-label={skin.name} title={skin.name} onClick={() => chooseSkin(skin.index)}><SkinThumbnail hero={detail} skin={skin} /></button>)}</div></div>}
      </div>
    </header>

    <HeroStatPreview baseJson={detail.baseJson} heroType={detail.heroType || detail.meta?.heroType} />

    <h2>技能介绍</h2>
    <div className="atlas-skill-list">{detail.skills.map(skill => <article className="atlas-skill" key={skill.skillIndex ?? skill.name}>
      <span>{skillLabels[skill.skillIndex ?? 0] || "技能"}</span>
      <div><h3>{skill.name}</h3>{(skill.cd || skill.cost) && <small>{[skill.cd && `冷却 ${skill.cd}`, skill.cost && `消耗 ${skill.cost}`].filter(Boolean).join(" · ")}</small>}<p>{skill.desc}</p></div>
    </article>)}</div>
  </div>;
}
