"use client";

import NextImage from "next/image";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { STAT_LONG_LABELS, STAT_PCT_KEYS, CHAR_TAGS, type EquipListItem } from "@/core/game";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";

interface Props {
  items: EquipListItem[];
  value: number[];
  onChange: (ids: number[]) => void;
}

export function EquipSelect({ items, value, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [cat, setCat] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const maxSlots = expanded || value.length > 6 ? 24 : 6;

  useEffect(() => {
    const node = dialog.current;
    if (!open || !node) return;
    node.showModal();
    if (!window.matchMedia("(max-width: 640px), (pointer: coarse)").matches) node.querySelector("input")?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      node.close();
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  const query = search.toLowerCase().trim();
  const filtered = items.filter(eq => {
    if ((eq.meta.tier || 0) < 3 || (cat && !eq.tags.includes(cat))) return false;
    return !query || eq.name.toLowerCase().includes(query) || eq.stats.some(s => (STAT_LONG_LABELS[s.stat] || "").includes(query));
  });
  const selected = value.map(id => items.find(item => item.id === id));
  const toggle = (id: number) => {
    if (value.includes(id)) onChange(value.filter(v => v !== id));
    else if (value.length < maxSlots) onChange([...value, id]);
  };

  return <div className="room-equipment">
    <div className="room-equipment-heading">
      <span>三级装备 · {value.length} / {maxSlots}</span>
      <button type="button" disabled={value.length > 6} onClick={() => setExpanded(!expanded)}>
        切换至 {maxSlots === 6 ? 24 : 6} 格
      </button>
      {value.length > 0 && <button type="button" onClick={() => onChange([])}>清空</button>}
    </div>
    <div className="room-equipment-slots">
      {Array.from({ length: Math.min(maxSlots, Math.max(6, value.length + 1)) }, (_, index) => {
        const eq = selected[index];
        return <button key={index} type="button" onClick={() => setOpen(true)}
          aria-haspopup="dialog" aria-label={`选择装备，第 ${index + 1} 格${eq ? "，" + eq.name : ""}`}>
          {eq ? <NextImage unoptimized width={48} height={48} src={eq.meta.imageUrl || `/equipment/images/${eq.id}.png`} alt={eq.name} />
            : <ArenaIcon name="plus" width="16" height="16" />}
        </button>;
      })}
    </div>

    {open && createPortal(
      <dialog ref={dialog} className="room-equipment-dialog" aria-label="选择装备"
        onCancel={() => setOpen(false)} onClick={event => { if (event.target === event.currentTarget) setOpen(false); }}>
        <div className="room-equipment-picker">
          <header>
            <h3>选择装备 <small>{value.length} / {maxSlots}</small></h3>
            <button type="button" className="btn-subtle" onClick={() => setOpen(false)}>完成</button>
          </header>
          <input type="search" placeholder="搜索装备名称或属性" value={search}
            onChange={event => setSearch(event.target.value)} aria-label="搜索装备" />
          <div className="room-equipment-category" role="group" aria-label="装备分类">
            {["", ...CHAR_TAGS].map(tag => (
              <button key={tag} type="button" onClick={() => setCat(cat === tag ? "" : tag)}
                aria-pressed={cat === tag}>{tag || "全部"}</button>
            ))}
          </div>
          <div className="room-equipment-results">
            {!filtered.length && <p role="status">暂无匹配的三级装备</p>}
            {filtered.map(eq => {
              const sel = value.includes(eq.id);
              return <button key={eq.id} type="button" onClick={() => toggle(eq.id)}
                disabled={!sel && value.length >= maxSlots} aria-pressed={sel}>
                <NextImage unoptimized width={36} height={36} src={eq.meta.imageUrl || `/equipment/images/${eq.id}.png`} alt="" />
                <span>{eq.name}<small>
                  {eq.stats.map(s => `+${s.value}${STAT_PCT_KEYS.has(s.stat) ? "%" : ""} ${STAT_LONG_LABELS[s.stat] || s.stat}`).join(" ")}
                </small></span>
                <span>{sel ? "已选" : eq.meta.price + " 金"}</span>
              </button>;
            })}
          </div>
        </div>
      </dialog>, document.body
    )}
  </div>;
}
