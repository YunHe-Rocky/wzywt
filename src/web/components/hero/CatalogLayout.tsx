"use client";

import NextImage from "next/image";
import { type ReactNode, useId, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";

export function CatalogHeading({ section, matches }: { section: "heroes" | "equipment"; matches?: number }) {
  const prefix = usePathname().startsWith("/m/") ? "/m" : "";
  const isHeroes = section === "heroes";
  return <header className="atlas-title">
    <div className="atlas-heading-copy"><h1>{isHeroes ? "英雄图鉴" : "装备图鉴"}</h1>
      <p role="status">{matches !== undefined && <><strong>{matches}</strong> {isHeroes ? "位英雄" : "件装备"}</>}</p>
    </div>
    <nav aria-label="图鉴目录">
      <Link prefetch={false} aria-current={isHeroes ? "page" : undefined} href={prefix + "/heroes"}><ArenaIcon name="crest" />英雄</Link>
      <Link prefetch={false} aria-current={!isHeroes ? "page" : undefined} href={prefix + "/equipment"}><ArenaIcon name="swords" />装备</Link>
    </nav>
  </header>;
}

type CatalogFiltersProps = {
  entity: "英雄" | "装备";
  search: string;
  placeholder: string;
  onSearch: (value: string) => void;
  selectedLabels: string[];
  onReset: () => void;
  children: ReactNode;
};

export function CatalogFilters({ entity, search, placeholder, onSearch, selectedLabels, onReset, children }: CatalogFiltersProps) {
  const [expanded, setExpanded] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const filters = useRef<HTMLElement>(null);
  const searchId = useId();
  const choicesId = useId();
  const active = Boolean(search || selectedLabels.length);

  function showFirstResult() {
    // A pinned filter bar can change the result set while the list is scrolled.
    const list = filters.current?.closest(".atlas-layout");
    if (list && list.getBoundingClientRect().top < 0) {
      list.scrollIntoView({ block: "start", behavior: "instant" });
    }
  }

  return <aside ref={filters} className="atlas-filters" aria-label={`筛选${entity}`}>
    <div className="atlas-query">
      <label htmlFor={searchId}>搜索{entity}</label>
      <div className="atlas-query-row">
        <div className="atlas-search"><ArenaIcon name="search" width="18" height="18" />
          <input ref={searchInput} id={searchId} type="search" aria-label={`搜索${entity}名称`} placeholder={placeholder} value={search}
            onChange={event => { onSearch(event.target.value); showFirstResult(); }} enterKeyHint="search" />
        </div>
        <button type="button" className="atlas-filter-toggle" aria-controls={choicesId} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          筛选{selectedLabels.length > 0 && <b>{selectedLabels.length}</b>}<ArenaIcon name="chevron" width="14" height="14" />
        </button>
      </div>
      {active && <div className="atlas-filter-summary">
        {selectedLabels.length > 0 && <span>{selectedLabels.join(" · ")}</span>}
        <button type="button" className="atlas-reset" onClick={event => {
          onReset();
          showFirstResult();
          if (event.detail === 0) searchInput.current?.focus();
        }}>清除筛选</button>
      </div>}
    </div>
    <div className="atlas-choices" id={choicesId} data-expanded={expanded} onClick={event => {
      if (event.target instanceof Element && event.target.closest("button")) showFirstResult();
    }}>
      {children}
    </div>
  </aside>;
}

export function CatalogFilter({ label, children }: { label: string; children: ReactNode }) {
  return <fieldset className="atlas-filter"><legend>{label}</legend><div>{children}</div></fieldset>;
}

export function EquipmentIcon({ id, name, url }: { id: number; name: string; url?: string }) {
  const [failed, setFailed] = useState(false);
  return <span className="atlas-item-icon" aria-hidden="true">
    {failed ? name[0] : <NextImage unoptimized src={url || `/equipment/images/${id}.png`} alt="" width="72" height="72" loading="lazy" onError={() => setFailed(true)} />}
  </span>;
}
