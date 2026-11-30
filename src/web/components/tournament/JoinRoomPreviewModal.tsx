"use client";

import { useEffect, useRef } from "react";
import type { JoinRoomPreview } from "@/features/tournaments/client/api";
import { TOURNAMENT_CAPACITY } from "@/features/tournaments/model";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";

interface JoinRoomPreviewModalProps {
  preview: JoinRoomPreview;
  joining: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

export function JoinRoomPreviewModal({ preview, joining, onClose, onConfirm }: JoinRoomPreviewModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const { room } = preview;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  return <dialog ref={dialogRef} className="room-ticket" aria-labelledby="join-room-preview-title"
      onCancel={event => { event.preventDefault(); if (!joining) onClose(); }}
      onClick={event => { if (!joining && event.target === event.currentTarget) onClose(); }}>
      <div className="room-ticket-body">
        <header className="room-ticket-heading">
          <div><span><ArenaIcon name="ticket" width="16" height="16" /> 房间号 #{room.code}</span><h2 id="join-room-preview-title">{room.name}</h2></div>
          <button type="button" onClick={onClose} disabled={joining} aria-label="关闭房间预览" className="btn-subtle">关闭</button>
        </header>
        <dl>
          <div><dt>参战席位</dt><dd><strong>{room.playerCount}</strong> / {TOURNAMENT_CAPACITY} 人</dd></div>
          <div><dt>报名截止</dt><dd><time dateTime={room.deadline}>{new Date(room.deadline).toLocaleString("zh-CN", { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</time></dd></div>
        </dl>
        <section className="room-ticket-notice"><h3>房间公告</h3><p>{room.announcement || "房主暂未发布公告"}</p></section>
        {!preview.canJoin && !preview.existing && <p role="status" className="room-ticket-warning">{preview.unavailableReason}</p>}
        <footer><button type="button" onClick={onClose} disabled={joining} className="btn-ghost">取消</button>
          <button type="button" onClick={onConfirm} disabled={joining || (!preview.canJoin && !preview.existing)} className="btn-primary">
            {joining ? "处理中..." : preview.existing ? "进入房间" : "确认加入"}
          </button>
        </footer>
      </div>
    </dialog>;
}
