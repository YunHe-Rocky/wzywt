"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import { EquipmentIcon } from "@/web/components/hero/CatalogLayout";
import { getEquipmentItem } from "@/features/equipment/client/api";

type NumericStat = "atk" | "ap" | "def" | "mdef" | "hp" | "mp" | "cdReduce" | "atkSpeed" | "moveSpeed" | "critRate" | "lifesteal";

interface Equipment {
  itemId: number;
  name: string;
  price: number;
  imageUrl: string;
  atk: number; ap: number; def: number; mdef: number;
  hp: number; mp: number; cdReduce: number; atkSpeed: number;
  moveSpeed: number; critRate: number; lifesteal: number;
  passiveJson: Array<{ name: string; desc: string; unique?: boolean }> | null;
  components: number[] | null;
}

const STATS: { key: NumericStat; label: string; suffix?: string }[] = [
  { key: "atk", label: "物理攻击" },
  { key: "ap", label: "法术攻击" },
  { key: "def", label: "物理防御" },
  { key: "mdef", label: "法术防御" },
  { key: "hp", label: "最大生命" },
  { key: "mp", label: "最大法力" },
  { key: "cdReduce", label: "冷却缩减", suffix: "%" },
  { key: "atkSpeed", label: "攻击速度", suffix: "%" },
  { key: "moveSpeed", label: "移动速度", suffix: "%" },
  { key: "critRate", label: "暴击率", suffix: "%" },
  { key: "lifesteal", label: "物理吸血", suffix: "%" },
];

export default function EquipmentDetailPage() {
  const params = useParams();
  const prefix = usePathname().startsWith("/m/") ? "/m" : "";
  const itemId = params.id as string;
  const [item, setItem] = useState<Equipment | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    void getEquipmentItem<Equipment>(itemId, controller.signal)
      .then(({ ok, status, data }) => {
        if (controller.signal.aborted) return;
        if (!ok && status !== 404) throw new Error("加载装备失败");
        setItem(ok && !data.error ? data : null);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [itemId, attempt]);

  const stats = item ? STATS.filter(stat => item[stat.key] > 0) : [];
  return <div className="press-directory page-shell page-shell--medium atlas-item-detail">
    <Link className="press-link" href={prefix + "/equipment"}>← 返回装备图鉴</Link>
    {loading ? <p className="press-message" role="status">正在读取装备…</p> :
      failed ? <div className="press-message" role="alert">装备加载失败<button className="btn-ghost" onClick={() => setAttempt(attempt + 1)}>重新加载</button></div> :
      !item ? <p className="press-message">装备不存在</p> : <>
        <header className="atlas-gear-feature"><EquipmentIcon key={item.itemId} id={item.itemId} name={item.name} url={item.imageUrl} />
          <div><span>装备档案</span><h1>{item.name}</h1></div><p className="atlas-price"><strong>{item.price}</strong><span>金币</span></p>
        </header>
        {!!stats.length && <section><h2>属性</h2><dl className="atlas-stat-table">{stats.map(stat => <div key={stat.key}><dt>{stat.label}</dt><dd>+{item[stat.key]}{stat.suffix}</dd></div>)}</dl></section>}
        {!!item.passiveJson?.length && <section><h2>被动效果</h2>{item.passiveJson.map((effect, index) => <article className="atlas-passive" key={index}><h3>{effect.name}</h3>{effect.unique && <small>唯一被动</small>}<p>{effect.desc}</p></article>)}</section>}
      </>}
  </div>;
}
