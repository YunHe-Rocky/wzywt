"use client";

import { useEffect, useRef, useState } from "react";
import { useToast } from "@/web/components/ui/Toast";
import { FeaturePortal } from "@/web/components/ui/FeaturePortal";
import { changePassword as changePasswordRequest } from "@/features/auth/client/api";
import { normalizeSecurityAnswer, passwordValidationError } from "@/features/auth/model";



export function SecurityQuestionModal({
  question,
  open,
  onClose,
}: {
  question: string;
  open: boolean;
  onClose: () => void;
}) {
  const [step, setStep] = useState<1 | 2>(1);
  const [answer, setAnswer] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const { success } = useToast();
  const modalRef = useRef<HTMLDivElement>(null);
  const answerRef = useRef<HTMLInputElement>(null);
  const newPwRef = useRef<HTMLInputElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const loadingRef = useRef(loading);

  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  useEffect(() => { loadingRef.current = loading; }, [loading]);

  useEffect(() => {
    if (!open) return;
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => { window.requestAnimationFrame(() => returnFocusRef.current?.focus()); };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // Focus first input on open
    const focusTimer = window.setTimeout(() => {
      if (step === 1) answerRef.current?.focus();
      else newPwRef.current?.focus();
    }, 100);

    // Esc to close and focus trap
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); handleClose(); return; }
      if (e.key === "Tab" && modalRef.current) {
        const focusable = modalRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => { window.clearTimeout(focusTimer); document.removeEventListener("keydown", handleKeyDown); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, step]);

  if (!open) return null;

  async function verifyAnswer() {
    if (!normalizeSecurityAnswer(answer)) { setError("安全答案不能为空且不能超过 72 字节"); return; }
    setLoading(true); setError("");
    try {
      const { ok, data } = await changePasswordRequest({ answer, verifyOnly: true });
      if (!ok) { setError(data.error || "验证失败，请核对答案后重试。"); return; }
      if (data.verified) setStep(2);
    } catch {
      setError("验证请求未完成，请检查网络后重试。");
    } finally {
      setLoading(false);
    }
  }

  async function changePassword() {
    const passwordError = passwordValidationError(newPassword);
    if (passwordError) { setError(passwordError); return; }
    if (newPassword !== confirmPassword) { setError("两次密码不一致"); return; }
    setLoading(true); setError("");
    try {
      const { ok, data } = await changePasswordRequest({ answer, newPassword, confirmPassword });
      if (!ok) { setError(data.error || "修改失败，请检查输入后重试。"); return; }
      success("密码已修改");
      setStep(1); setAnswer(""); setNewPassword(""); setConfirmPassword(""); setError("");
      onCloseRef.current();
    } catch {
      setError("未收到修改结果，请检查网络并确认密码状态。");
    } finally {
      setLoading(false);
    }
  }

  function handleClose() {
    if (loadingRef.current) return;
    setStep(1); setAnswer(""); setNewPassword(""); setConfirmPassword(""); setError(""); onCloseRef.current();
  }

  return (
    <FeaturePortal>
      <div onMouseDown={handleClose} className="modal-backdrop" aria-hidden="true" />
      <div ref={modalRef} className="modal-card account-security-dialog" role="dialog" aria-modal="true" aria-label="修改密码" aria-busy={loading}>
        <h2>{step === 1 ? "修改密码" : "设置新密码"}</h2>
        <p className="account-note">{step === 1 ? "请回答以下安全问题确认身份" : "身份验证通过，请输入新密码"}</p>
        <form onSubmit={event => { event.preventDefault(); if (!loading) void (step === 1 ? verifyAnswer() : changePassword()); }}>
          {step === 1 ? <>
            <dl className="account-question"><dt>安全问题</dt><dd>{question}</dd></dl>
            <label htmlFor="security-answer" className="account-label">安全答案</label>
            <input ref={answerRef} id="security-answer" name="security-answer" type="password" className="account-input" autoComplete="off"
              placeholder="请输入你的答案" value={answer} onChange={event => setAnswer(event.target.value)} />
          </> : <>
            <label htmlFor="new-password" className="account-label">新密码</label>
            <input ref={newPwRef} id="new-password" name="new-password" className="account-input" type="password" autoComplete="new-password"
              placeholder="至少 11 位" value={newPassword} onChange={event => setNewPassword(event.target.value)} />
            <label htmlFor="confirm-password" className="account-label">确认新密码</label>
            <input id="confirm-password" name="confirm-password" className="account-input" type="password" autoComplete="new-password"
              placeholder="再次输入" value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} />
          </>}
          {error && <p role="alert" className="account-error">{error}</p>}
          <div className="account-dialog-actions">
            <button type="button" onClick={handleClose} disabled={loading} className="btn-subtle">取消</button>
            <button type="submit" disabled={loading} className="btn-primary">
              {step === 1 ? (loading ? "验证中..." : "验证并继续") : (loading ? "修改中..." : "确认修改")}
            </button>
          </div>
        </form>
      </div>
    </FeaturePortal>
  );
}
