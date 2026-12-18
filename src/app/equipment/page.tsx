"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { useEquipment } from "@/features/equipment/client";
import { CatalogFilter, CatalogFilters, CatalogHeading, EquipmentIcon } from "@/web/components/hero/CatalogLayout";
import { PageEntrance } from "@/web/components/layout/PageEntrance";
import { CHAR_TAGS, STAT_LONG_LABELS, STAT_SHORT_LABELS, STAT_PCT_KEYS, TIER_FILTERS, TIER_LABELS, type EquipListItem, type EquipmentExtra } from "@/core/game";

type EquipmentEntry = EquipListItem & { extraJson?: EquipmentExtra };
const priceOrders = [
  { value: 0, label: "默认" },
  { value: 1, label: "从低到高" },
  { value: -1, label: "从高到低" },
];

function matches(item: EquipmentEntry, tier: number, tag: string, search: string) {
  const tags = item.tags ?? item.extraJson?.tags ?? [];
  if (tier && (item.meta?.tier ?? item.extraJson?.tier) !== tier) return false;
  if (tag && !tags.includes(tag)) return false;
  return !search || item.name.includes(search) || tags.some(label => label.includes(search))
    || item.stats?.some(({ stat }) => STAT_LONG_LABELS[stat]?.includes(search) || STAT_SHORT_LABELS[stat]?.includes(search))
    || item.effects?.some(effect => effect.name?.includes(search) || effect.desc?.includes(search));
}

export default function EquipmentPage() {
  const { items, loading, error, refetch } = useEquipment();
  const prefix = usePathname().startsWith("/m/") ? "/m" : "";
  const [tier, setTier] = useState(0);
  const [tag, setTag] = useState("");
  const [order, setOrder] = useState(priceOrders[0]);
  const [search, setSearch] = useState("");
  const filtered = items.filter(item => matches(item, tier, tag, search.trim()));
  if (order.value) filtered.sort((a, b) => order.value * (a.meta.price - b.meta.price));

  return <PageEntrance><div className="press-directory page-shell page-shell--wide">
    <CatalogHeading section="equipment" matches={loading || error ? undefined : filtered.length} />
    <div className="atlas-layout">
      <CatalogFilters entity="装备" search={search} onSearch={setSearch} placeholder="名称、属性或被动"
        selectedLabels={[TIER_LABELS[tier], tag, order.value ? `价格${order.label}` : ""].filter(Boolean)}
        onReset={() => { setSearch(""); setTier(0); setTag(""); setOrder(priceOrders[0]); }}>
        <div className="atlas-gear-options">
          <CatalogFilter label="等级">{TIER_FILTERS.map(option => <button key={option.value} type="button" aria-pressed={tier === option.value} onClick={() => setTier(option.value)}>{option.label}</button>)}</CatalogFilter>
          <CatalogFilter label="价格">{priceOrders.map(option => <button key={option.value} type="button" aria-pressed={order === option} onClick={() => setOrder(option)}>{option.label}</button>)}</CatalogFilter>
        </div>
        <CatalogFilter label="特性">{["", ...CHAR_TAGS].map(option => <button key={option} type="button" aria-pressed={tag === option} onClick={() => setTag(option === tag ? "" : option)}>{option || "全部"}</button>)}</CatalogFilter>
      </CatalogFilters>
      <section aria-label="装备名录">
        {loading ? <p className="press-message" role="status">正在读取装备…</p> :
          error ? <div className="press-message" role="alert">装备数据加载失败，请检查网络后重试<button className="btn-ghost" onClick={() => void refetch()}>重新加载</button></div> :
          !filtered.length ? <p className="press-message">{search ? `未找到匹配“${search}”的装备` : "没有匹配的装备"}</p> :
          <div className="atlas-gear-list">{filtered.map(item => <article key={item.id} className="atlas-gear-entry">
            <EquipmentIcon key={item.meta?.imageUrl || item.id} id={item.id} name={item.name} url={item.meta?.imageUrl} />
            <div className="atlas-gear-title"><h2><Link href={`${prefix}/equipment/${item.id}`}>{item.name}</Link></h2>
              {item.meta?.tier && <small>{TIER_LABELS[item.meta.tier]}</small>}</div>
            {item.meta?.price != null && <div className="atlas-price"><strong>{item.meta.price}</strong><span>金币</span></div>}
            {!!item.stats?.length && <ul className="atlas-stats-inline">{item.stats.map(stat => <li key={stat.stat}>+{stat.value}{STAT_PCT_KEYS.has(stat.stat) ? "%" : ""} {STAT_LONG_LABELS[stat.stat] || stat.stat}</li>)}</ul>}
            {item.effects?.map((effect, index) => <p className="atlas-effect" key={index}><b>{effect.unique && "唯一"}被动 · {effect.name}</b> {effect.desc}</p>)}
          </article>)}</div>}
      </section>
    </div>
  </div></PageEntrance>;
}
