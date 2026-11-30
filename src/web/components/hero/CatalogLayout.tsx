"use client";

import { type ReactNode, useId, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";

export function CatalogHeading({ section, matches }: { section: "heroes" | "equipment"; matches?: number }) {
  const prefix = usePathname().startsWith("/m/") ? "/m" : "";
  const isHeroes = section === "heroes";
  return <header className="atlas-title" data-catalog={section}>
    <div className="atlas-heading-copy"><h1>{isHeroes ? "英雄图鉴" : "装备图鉴"}</h1>
      {matches !== undefined && <p role="status">当前结果 <strong>{matches}</strong> {isHeroes ? "位英雄" : "件装备"}</p>}
    </div>
    <nav aria-label="图鉴目录">
      <Link aria-current={isHeroes ? "page" : undefined} href={prefix + "/heroes"}><ArenaIcon name="crest" />英雄</Link>
      <Link aria-current={!isHeroes ? "page" : undefined} href={prefix + "/equipment"}><ArenaIcon name="swords" />装备</Link>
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
  const searchId = useId();
  const choicesId = useId();
  return <aside className="atlas-filters" aria-label={`筛选${entity}`}>
    <label htmlFor={searchId}>搜索{entity}</label>
    <div className="atlas-query-row">
      <div className="atlas-search"><ArenaIcon name="search" width="18" height="18" />
        <input ref={searchInput} id={searchId} type="search" aria-label={`搜索${entity}名称`} placeholder={placeholder} value={search} onChange={event => onSearch(event.target.value)} />
      </div>
      <button type="button" className="atlas-filter-toggle" aria-controls={choicesId} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        筛选{selectedLabels.length > 0 && <b>{selectedLabels.length}</b>}<ArenaIcon name="chevron" width="14" height="14" />
      </button>
    </div>
    <div className="atlas-choices" id={choicesId} data-expanded={expanded}>
      {children}
    </div>
    {(search || selectedLabels.length > 0) && <div className="atlas-filter-summary">
      {!expanded && selectedLabels.length > 0 && <span>{selectedLabels.join(" · ")}</span>}
      <button type="button" className="atlas-reset" onClick={event => {
        onReset();
        if (event.detail === 0) searchInput.current?.focus();
      }}>清除筛选</button>
    </div>}
  </aside>;
}

export function CatalogFilter({ label, children }: { label: string; children: ReactNode }) {
  return <fieldset className="atlas-filter"><legend>{label}</legend><div>{children}</div></fieldset>;
}

export function EquipmentIcon({ id, name, url }: { id: number; name: string; url?: string }) {
  const [failed, setFailed] = useState(false);
  return <span className="atlas-item-icon" aria-hidden="true">
    {failed ? name[0] : <img src={url || `/equipment/images/${id}.png`} alt="" width="72" height="72" loading="lazy" onError={() => setFailed(true)} />}
  </span>;
}
