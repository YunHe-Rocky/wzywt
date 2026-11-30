"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { useEquipment } from "@/features/equipment/client";
import { CatalogFilter, CatalogFilters, CatalogHeading, EquipmentIcon } from "@/web/components/hero/CatalogLayout";
import { PageEntrance } from "@/web/components/layout/PageEntrance";
import { CHAR_TAGS, STAT_LONG_LABELS, STAT_PCT_KEYS, TIER_FILTERS, TIER_LABELS, type EquipListItem, type EquipmentExtra } from "@/core/game";

type EquipmentEntry = EquipListItem & { extraJson?: EquipmentExtra };

function matches(item: EquipmentEntry, tier: number, tag: string, search: string) {
  return (!tier || (item.meta?.tier ?? item.extraJson?.tier) === tier)
    && (!tag || (item.tags ?? item.extraJson?.tags ?? []).includes(tag))
    && item.name.includes(search.trim());
}

export default function EquipmentPage() {
  const { items, loading, error, refetch } = useEquipment();
  const prefix = usePathname().startsWith("/m/") ? "/m" : "";
  const [tier, setTier] = useState(0);
  const [tag, setTag] = useState("");
  const [search, setSearch] = useState("");
  const filtered = items.filter(item => matches(item, tier, tag, search));

  return <PageEntrance><div className="press-directory page-shell page-shell--wide">
    <CatalogHeading section="equipment" matches={loading || error ? undefined : filtered.length} />
    <div className="atlas-layout">
      <CatalogFilters entity="装备" search={search} onSearch={setSearch} placeholder="装备名称"
        selectedLabels={[TIER_LABELS[tier], tag].filter(Boolean)}
        onReset={() => { setSearch(""); setTier(0); setTag(""); }}>
        <CatalogFilter label="等级">{TIER_FILTERS.map(option => <button key={option.value} type="button" aria-pressed={tier === option.value} onClick={() => setTier(option.value)}>{option.label}</button>)}</CatalogFilter>
        <CatalogFilter label="特性">{["", ...CHAR_TAGS].map(option => <button key={option} type="button" aria-pressed={tag === option} onClick={() => setTag(option === tag ? "" : option)}>{option || "全部"}</button>)}</CatalogFilter>
      </CatalogFilters>
      <section aria-label="装备名录">
        {loading ? <p className="press-message" role="status">正在读取装备…</p> :
          error ? <div className="press-message" role="alert">装备数据加载失败，请检查网络后重试<button className="btn-ghost" onClick={() => void refetch()}>重新加载</button></div> :
          !filtered.length ? <p className="press-message">{search ? `未找到匹配“${search}”的装备` : "没有匹配的装备"}</p> :
          <div className="atlas-gear-list">{filtered.map(item => <article key={item.id} className="atlas-gear-entry">
            <EquipmentIcon key={item.meta?.imageUrl || item.id} id={item.id} name={item.name} url={item.meta?.imageUrl} />
            <div><div className="atlas-gear-title"><h2><Link href={`${prefix}/equipment/${item.id}`}>{item.name}</Link></h2>
              {item.meta?.tier && <small>{TIER_LABELS[item.meta.tier]}</small>}</div>
              {!!item.stats?.length && <ul className="atlas-stats-inline">{item.stats.map(stat => <li key={stat.stat}>+{stat.value}{STAT_PCT_KEYS.has(stat.stat) ? "%" : ""} {STAT_LONG_LABELS[stat.stat] || stat.stat}</li>)}</ul>}
              {item.effects?.map((effect, index) => <p className="atlas-effect" key={index}><b>{effect.unique && "唯一"}被动 · {effect.name}</b> {effect.desc}</p>)}
            </div>
            {item.meta?.price != null && <div className="atlas-price"><strong>{item.meta.price}</strong><span>金币</span></div>}
          </article>)}</div>}
      </section>
    </div>
  </div></PageEntrance>;
}
