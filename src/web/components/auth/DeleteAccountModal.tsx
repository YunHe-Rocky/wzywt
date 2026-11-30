"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/web/components/ui/Toast";
import { FeaturePortal } from "@/web/components/ui/FeaturePortal";
import { deleteAccount, getCurrentUser } from "@/features/auth/client/api";


export function DeleteAccountModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [confirmText, setConfirmText] = useState("");
  const [answer, setAnswer] = useState("");
  const [question, setQuestion] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();
  const { success } = useToast();
  const titleId = useId();
  const descriptionId = useId();
  const errorId = useId();
  const confirmInputId = useId();
  const answerInputId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const confirmInputRef = useRef<HTMLInputElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const loadingRef = useRef(loading);

  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  useEffect(() => { loadingRef.current = loading; }, [loading]);

  const closeDialog = useCallback(() => {
    if (loadingRef.current) return;
    setConfirmText("");
    setAnswer("");
    setError("");
    onCloseRef.current();
  }, []);

  useEffect(() => {
    if (!open) return;
    setConfirmText(""); setAnswer(""); setQuestion(""); setError("");
    getCurrentUser()
      .then(({ data }) => {
        if (data.user?.securityQuestion) setQuestion(data.user.securityQuestion);
        else setError("未读取到安全问题，请关闭后重试。");
      })
      .catch(() => setError("安全问题加载失败，请检查网络后关闭并重试。"));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = window.requestAnimationFrame(() => confirmInputRef.current?.focus());
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeDialog();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')];
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable.at(-1)!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("keydown", handleKeyDown);
      window.requestAnimationFrame(() => returnFocusRef.current?.focus());
    };
  }, [closeDialog, open]);

  if (!open) return null;

  const canDelete = confirmText === "DELETE" && answer.length > 0;

  async function doDelete() {
    if (!canDelete) return;
    setLoading(true); setError("");
    try {
      const { ok, data } = await deleteAccount(answer);
      if (!ok) { setError(data.error || "注销失败，请核对安全答案后重试。"); return; }
      success("账号已注销");
      setConfirmText(""); setAnswer(""); setError("");
      onCloseRef.current();
      router.push("/");
      router.refresh();
    } catch {
      setError("注销请求未完成，请检查网络后重试。账号尚未被删除。");
    } finally {
      setLoading(false);
    }
  }

  return (
    <FeaturePortal>
      <div onMouseDown={closeDialog} className="modal-backdrop" aria-hidden="true" />
      <div ref={dialogRef} className="modal-card account-security-dialog account-danger-dialog" role="alertdialog" aria-modal="true"
        aria-labelledby={titleId} aria-describedby={`${descriptionId}${error ? ` ${errorId}` : ""}`} aria-busy={loading}>
        <h2 id={titleId}>注销账号</h2>
        <p id={descriptionId}>此操作<strong>不可撤销</strong>，全部数据将被永久删除</p>
        <p className="account-danger-details">将删除：账号 · 密码 · 安全问题 · 分路偏好 · 段位 · 英雄战力 · 赛事记录 · 管理权限</p>
        <label htmlFor={confirmInputId} className="account-label">输入 <code>DELETE</code> 确认删除</label>
        <input ref={confirmInputRef} id={confirmInputId} className="account-input" type="text" inputMode="text" autoComplete="off"
          placeholder="DELETE" value={confirmText} onChange={event => setConfirmText(event.target.value)} />
        <label htmlFor={answerInputId} className="account-label">验证安全问题</label>
        {question ? <dl className="account-question"><dt>安全问题</dt><dd>{question}</dd></dl>
          : <p className="account-note">加载安全问题中...</p>}
        <input id={answerInputId} className="account-input" type="text" placeholder="安全答案" autoComplete="off"
          value={answer} onChange={event => setAnswer(event.target.value)} />
        {error && <p id={errorId} role="alert" className="account-error">{error}</p>}
        <p className="account-note">输入 DELETE 和安全答案后可确认注销。</p>
        <div className="account-dialog-actions">
          <button type="button" onClick={closeDialog} disabled={loading} className="btn-subtle">取消</button>
          <button type="button" onClick={() => void doDelete()} disabled={!canDelete || loading} className="btn-danger">{loading ? "注销中…" : "确认注销"}</button>
        </div>
      </div>
    </FeaturePortal>
  );
}
