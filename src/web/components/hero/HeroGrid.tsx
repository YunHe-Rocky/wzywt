"use client";

import NextImage from "next/image";
import Link from "next/link";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";
import { useToast } from "@/web/components/ui/Toast";
import { CatalogFilter, CatalogFilters, CatalogHeading } from "./CatalogLayout";

import { useEffect, useMemo, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useHeroes } from "@/features/heroes/client";
import { createHeroImageCandidates } from "@/features/heroes/model";

interface Hero {
  id: number;
  heroId?: number;
  name: string;
  title: string;
  roleType: string;
  heroType: number;
  heroType2: number;
  imageUrl: string;
  skinsJson?: string;
  mingge: boolean;
  minggeName?: string | null;
  minggeRelatedId?: number | null;
}

import { ROLES, ROLE_BADGES, CLASS_BADGES, ROLE_FILTERS, CLASS_FILTERS } from "@/core/game";
import { getHero } from "@/features/heroes/client/api";

function HeroImage({ hero }: { hero: Hero }) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [candidateIndex, setCandidateIndex] = useState(0);

  // Use user's preferred skin if stored in localStorage, otherwise DB default
  const skinIndex = (() => {
    try { return parseInt(localStorage.getItem(`hero_skin_${hero.id}`) || "") || 1; }
    catch { return 1; }
  })();
  const skin = useMemo(() => {
    try {
      const skins = JSON.parse(hero.skinsJson || "[]") as {
        index: number;
        imageUrls?: string[];
      }[];
      return skins.find((item) => item.index === skinIndex);
    } catch {
      return undefined;
    }
  }, [hero.skinsJson, skinIndex]);
  const generatedHigh = `https://game.gtimg.cn/images/yxzj/img201606/skin/hero-info/${hero.id}/${hero.id}-bigskin-${skinIndex}.jpg`;
  const candidates = createHeroImageCandidates({
    heroId: hero.heroId ?? hero.id,
    skinIndex,
    remoteImageUrl: hero.imageUrl,
    remoteSkinUrls: skin?.imageUrls ?? [
      generatedHigh,
      generatedHigh.replace("-bigskin-", "-mobileskin-"),
    ],
  });
  const imageUrl = candidates[candidateIndex];

  useEffect(() => {
    setCandidateIndex(0);
    setLoaded(false);
    setFailed(false);
  }, [hero.id, skinIndex]);

  return <div className="atlas-portrait" data-lane={hero.roleType}>
    {(!loaded || failed) && <span aria-hidden="true">{hero.name[0]}</span>}
    {imageUrl && !failed && <NextImage unoptimized width={270} height={180} src={imageUrl} alt={hero.name} loading="lazy" data-loaded={loaded}
      onLoad={() => setLoaded(true)} onError={() => {
        if (candidateIndex + 1 < candidates.length) setCandidateIndex(candidateIndex + 1);
        else setFailed(true);
      }} />}
  </div>;
}

export function HeroGrid() {
  const prefix = usePathname().startsWith("/m/") ? "/m" : "";
  const requestedRole = useSearchParams().get("role");
  const roleFilter = ROLE_FILTERS.find(option => option.value === requestedRole)?.value ?? "";
  const [classFilter, setClassFilter] = useState("");
  const [search, setSearch] = useState("");
  const [cardForms, setCardForms] = useState<Record<number, "base" | "mingge">>({});
  const [minggeHeroes, setMinggeHeroes] = useState<Record<number, Hero>>({});
  const [switching, setSwitching] = useState<Record<number, boolean>>({});
  const { error: showError } = useToast();
  const { heroes, loading, error: fetchError, refetch } = useHeroes(roleFilter || undefined, classFilter || undefined);

  function setRoleFilter(role: string) {
    const url = new URL(window.location.href);
    if (role) url.searchParams.set("role", role);
    else url.searchParams.delete("role");
    if (url.href !== window.location.href) window.history.pushState(null, "", url);
  }

  const toggleCardForm = async (hero: Hero) => {
    const current = cardForms[hero.id] || "base";
    if (current === "base") {
      // 切换到命格 — 先检查是否已加载
      if (!minggeHeroes[hero.id] && hero.minggeRelatedId) {
        setSwitching(prev => ({ ...prev, [hero.id]: true }));
        try {
          const { ok, data } = await getHero<Hero>(hero.minggeRelatedId);
          if (!ok || !data.heroId) return showError("命格资料暂时不可用，请重试");
          setMinggeHeroes(prev => ({ ...prev, [hero.id]: data }));
        } catch {
          return showError("命格资料加载失败，请重试");
        } finally {
          setSwitching(prev => ({ ...prev, [hero.id]: false }));
        }
      }
      setCardForms(prev => ({ ...prev, [hero.id]: "mingge" }));
    } else {
      setCardForms(prev => ({ ...prev, [hero.id]: "base" }));
    }
  };

  // SSE: auto-refresh when hero data changes
  useEffect(() => {
    if (loading || fetchError) return;
    const es = new EventSource("/api/heroes/watch");
    es.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === "heroes-updated") {
          void refetch();
        }
      } catch {}
    };
    return () => es.close();
  }, [fetchError, loading, refetch]);

  // 只隐藏被本命英雄明确指向的命格记录，避免依赖名称推断。
  const minggeFormIds = new Set(
    heroes
      .filter((hero) => hero.mingge && hero.minggeName && hero.minggeRelatedId)
      .map((hero) => hero.minggeRelatedId as number),
  );

  const query = search.trim();
  const filtered = heroes
    .filter((hero) => !minggeFormIds.has(hero.id))
    .filter((hero) => (
      hero.name.includes(query)
      || (hero.title ?? "").includes(query)
      || hero.minggeName?.includes(query)
    ));

  return <div className="press-directory page-shell page-shell--wide">
    <CatalogHeading section="heroes" matches={loading || fetchError ? undefined : filtered.length} />
    <div className="atlas-layout">
      <CatalogFilters entity="英雄" search={search} onSearch={setSearch} placeholder="英雄名、称号或命格"
        selectedLabels={[ROLE_BADGES[roleFilter]?.label, CLASS_BADGES[Number(classFilter)]?.label].filter(Boolean)}
        onReset={() => { setSearch(""); setRoleFilter(""); setClassFilter(""); }}>
        <CatalogFilter label="分路">{ROLE_FILTERS.map(option => {
          const lane = ROLES.find(value => value === option.value);
          return <button type="button" key={option.value} aria-pressed={roleFilter === option.value} onClick={() => setRoleFilter(option.value)}>
            {lane && <ArenaIcon name={lane} width={17} height={17} />}{option.label}
          </button>;
        })}</CatalogFilter>
        <CatalogFilter label="职业">{CLASS_FILTERS.map(option =>
          <button type="button" key={option.value} aria-pressed={classFilter === option.value} onClick={() => setClassFilter(option.value)}>{option.label}</button>)}</CatalogFilter>
      </CatalogFilters>
      <section aria-label="英雄名册">
        {fetchError ? <div className="press-message" role="alert">加载失败，请检查网络后重试<button type="button" className="btn-ghost" onClick={() => void refetch()}>重新加载</button></div> :
          loading ? <p className="press-message" role="status">正在读取英雄…</p> :
          !filtered.length ? <p className="press-message">{search ? `未找到匹配“${search}”的英雄` : "暂无匹配的英雄"}</p> :
          <div className="atlas-portraits">{filtered.map(hero => {
            const alternate = cardForms[hero.id] === "mingge";
            const current = alternate && minggeHeroes[hero.id] || hero;
            const role = current.roleType ? ROLE_BADGES[current.roleType]?.label : undefined;
            const secondary = !alternate && hero.secondaryRoleTypes?.includes(roleFilter) ? ROLE_BADGES[roleFilter]?.label : undefined;
            const profession = current.heroType ? CLASS_BADGES[current.heroType]?.label : undefined;
            return <article key={hero.id} className="atlas-hero-entry">
              <Link prefetch={false} href={`${prefix}/heroes/${hero.id}`} aria-label={`查看${hero.name}详情`}>
                <HeroImage hero={current as Hero} />
                <div className="atlas-caption">
                  <div><h2>{current.name}</h2>{current.title && <p>{current.title}</p>}</div>
                  {(role || secondary || profession || alternate) && <small>{[role, secondary && `兼${secondary}`, profession, alternate && "命格"].filter(Boolean).join(" · ")}</small>}
                </div>
              </Link>
              {hero.mingge && hero.minggeRelatedId && <button type="button" className="atlas-form-switch" onClick={() => void toggleCardForm(hero as Hero)}
                disabled={switching[hero.id]} aria-busy={Boolean(switching[hero.id])}
                aria-label={alternate ? `切回${hero.name}本命形态` : `切换${hero.name}命格形态`}>{switching[hero.id] ? "正在切换…" : alternate ? "切回本命" : "切换命格"}</button>}
            </article>;
          })}</div>}
      </section>
    </div>
  </div>;
}
