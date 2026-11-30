"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { ArenaIcon, type ArenaIconName } from "@/web/components/arena/ArenaIcon";
import styles from "./QuickNavigation.module.css";

interface Destination {
  path: string;
  label: string;
  icon: ArenaIconName;
  keywords: string;
}

export const mainSections: Destination[] = [
  { path: "/", label: "演武首页", icon: "home", keywords: "内战组局 home" },
  { path: "/tournaments", label: "赛事大厅", icon: "users", keywords: "公开房间 比赛 tournaments" },
  { path: "/combat", label: "演武动态", icon: "film", keywords: "战报 视频 combat" },
  { path: "/heroes", label: "英雄图鉴", icon: "crest", keywords: "分路 角色 heroes" },
  { path: "/equipment", label: "装备图鉴", icon: "swords", keywords: "出装 道具 equipment" },
  { path: "/me", label: "我的", icon: "user", keywords: "个人档案 账户 账号 资料 战绩 profile" },
];

const roomActions: Destination[] = [
  { path: "/tournaments#join-room", label: "凭号进房", icon: "ticket", keywords: "输入房间号 邀请码 加入房间 报名 join" },
  { path: "/tournaments#create-room", label: "创建房间", icon: "plus", keywords: "开房 建房 组局 create" },
  { path: "/tournaments#lobby-tournaments", label: "我的房间", icon: "users", keywords: "已报名 我的比赛 参赛 mine" },
];
const destinations: Destination[] = [
  ...roomActions, ...mainSections,
  { path: "/changelog", label: "更新日志", icon: "news", keywords: "版本 公告 更新记录 changelog" },
  { path: "/monitor", label: "数据监控中心", icon: "clock", keywords: "状态 资源 monitor" },
];

function fitSheet(dialog: HTMLDialogElement | null) {
  const viewport = window.visualViewport;
  if (!dialog?.open || !viewport) return;
  // Some mobile keyboards shrink only the visual viewport, leaving the dialog behind them.
  const overlap = document.documentElement.clientHeight - viewport.offsetTop - viewport.height;
  dialog.style.setProperty("--keyboard-inset", Math.max(0, overlap) + "px");
  dialog.style.setProperty("--visible-height", viewport.height + "px");
}

function openSearch(dialog: HTMLDialogElement | null, input: HTMLInputElement | null) {
  if (!dialog || document.querySelector('dialog[open], [aria-modal="true"]')) return false;
  dialog.showModal();
  fitSheet(dialog);
  input?.focus({ preventScroll: true });
  return true;
}

export function QuickNavigation({ pathname, prefix }: { pathname: string; prefix: string }) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [shortcut, setShortcut] = useState("Ctrl K");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const term = query.trim().toLowerCase();
  const results = destinations.filter(item => (item.label + " " + item.keywords).toLowerCase().includes(term));
  const optionId = (index: number) => id + "-result-" + index;

  useEffect(() => {
    if (/Mac|iPhone|iPad/i.test(navigator.platform)) setShortcut("⌘ K");
    function shortcutKey(event: globalThis.KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.shiftKey ||
          !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]'))) return;
      if (openSearch(dialog.current, input.current)) event.preventDefault();
    }
    const viewport = window.visualViewport;
    const fit = () => fitSheet(dialog.current);
    viewport?.addEventListener("resize", fit);
    viewport?.addEventListener("scroll", fit);
    document.addEventListener("keydown", shortcutKey);
    return () => {
      viewport?.removeEventListener("resize", fit);
      viewport?.removeEventListener("scroll", fit);
      document.removeEventListener("keydown", shortcutKey);
    };
  }, []);

  useEffect(() => {
    if (dialog.current?.open) list.current?.children[selected]?.scrollIntoView({ block: "nearest" });
  }, [query, selected]);

  function searchKeys(event: KeyboardEvent<HTMLInputElement>) {
    if (!results.length || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      (list.current?.children[selected] as HTMLAnchorElement | undefined)?.click();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setSelected(index => (index + step + results.length) % results.length);
    }
  }

  function closeSearch() {
    setQuery("");
    setSelected(0);
    dialog.current?.close();
  }

  function follow(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const { pathname: target, hash } = event.currentTarget;
    closeSearch();
    if (target !== pathname || !hash) return;
    // The lobby handles these anchors in its hashchange listener after it has loaded.
    event.preventDefault();
    if (window.location.hash === hash) window.dispatchEvent(new HashChangeEvent("hashchange"));
    else window.location.hash = hash;
    const anchor = document.getElementById(hash.slice(1));
    anchor?.scrollIntoView({ block: "nearest" });
    anchor?.focus({ preventScroll: true });
  }

  return <>
    <button type="button" className={styles.trigger} aria-label="快速导航" aria-haspopup="dialog"
      aria-controls={id} aria-keyshortcuts="Control+K Meta+K" onClick={() => openSearch(dialog.current, input.current)}>
      <ArenaIcon name="search" width="19" height="19" /><span>搜索页面</span><kbd>{shortcut}</kbd>
    </button>
    <dialog ref={dialog} id={id} className={styles.dialog} aria-labelledby={id + "-title"}
      onClick={event => { if (event.target === event.currentTarget) closeSearch(); }}
      onCancel={event => { event.preventDefault(); closeSearch(); }}>
      <div className={styles.panel}>
        <div className={styles.heading}>
          <h2 id={id + "-title"}>快速导航</h2>
          <button type="button" onClick={closeSearch}>关闭</button>
        </div>
        <label className={styles.search}>
          <ArenaIcon name="search" /><input ref={input} role="combobox" type="text" placeholder="搜索页面或房间操作"
            aria-label="搜索页面或房间操作" aria-expanded="true" aria-autocomplete="list" aria-controls={id + "-list"}
            aria-activedescendant={results.length ? optionId(selected) : undefined}
            value={query} autoComplete="off" onKeyDown={searchKeys}
            onChange={event => { setQuery(event.target.value); setSelected(0); }} />
        </label>
        <div id={id + "-list"} ref={list} className={styles.results} role="listbox" aria-label="导航结果">
          {results.map((item, index) => (
            <Link key={item.path} id={optionId(index)} role="option" tabIndex={-1} aria-selected={index === selected}
              className={styles.option} prefetch={false} href={item.path === "/" ? prefix || "/" : prefix + item.path}
              onClick={follow}>
              <span className={styles.icon}><ArenaIcon name={item.icon} width="18" height="18" /></span>
              <span>{item.label}</span><ArenaIcon name="arrow" className={styles.arrow} width="16" height="16" />
            </Link>
          ))}
        </div>
        {!results.length && <p className={styles.empty} role="status">没有匹配的页面或操作</p>}
        <div className={styles.hints} aria-hidden="true"><span>↑ ↓ 选择</span><span>Enter 打开</span><span>Esc 关闭</span></div>
      </div>
    </dialog>
  </>;
}
