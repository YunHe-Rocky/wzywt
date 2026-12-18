"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { updateSecurityQuestion } from "@/features/auth/client/api";
import { normalizeSecurityAnswer, PRESET_QUESTIONS } from "@/features/auth/model";
import { useToast } from "@/web/components/ui/Toast";

export function RecoverySettings({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [custom, setCustom] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { success } = useToast();

  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const values = new FormData(event.currentTarget);
    const securityAnswer = normalizeSecurityAnswer(values.get("answer"));
    if (!securityAnswer) { setError("答案不能为空，且不能超过 72 字节。"); return; }
    setBusy(true);
    setError("");
    try {
      const result = await updateSecurityQuestion({
        currentPassword: String(values.get("password")),
        securityQuestion: String(values.get("question")),
        customQuestion: custom ? String(values.get("customQuestion")) : undefined,
        securityAnswer,
      });
      if (!ref.current) return;
      if (!result.ok) { setError(result.data.error || "未能保存安全问题，请稍后重试。"); return; }
      success("安全问题已更新，其他设备需重新登录");
      onClose();
    } catch {
      setError("未收到保存结果，请检查网络并确认当前安全问题。");
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={ref} className="account-security-dialog recovery-settings" aria-labelledby="recovery-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <h2 id="recovery-title">设置安全问题</h2>
    <p className="account-note">问题会在找回密码时显示，请勿在问题中写入隐私信息。保存后，旧答案和重置凭证失效。</p>
    <form onSubmit={submit} aria-busy={busy}>
      <label htmlFor="recovery-password" className="account-label">当前密码</label>
      <input className="account-input" id="recovery-password" name="password" required autoComplete="current-password" type="password" />
      <label htmlFor="recovery-question" className="account-label">新安全问题</label>
      <select className="account-input" id="recovery-question" name="question" required defaultValue=""
        onChange={event => setCustom(event.target.value === "__custom__")}>
        <option value="" disabled>请选择问题</option>
        {PRESET_QUESTIONS.map(question => <option key={question}>{question}</option>)}
        <option value="__custom__">自定义问题</option>
      </select>
      {custom && <>
        <label htmlFor="recovery-custom" className="account-label">自定义问题</label>
        <input className="account-input" id="recovery-custom" name="customQuestion" required minLength={2} maxLength={255} />
      </>}
      <label htmlFor="recovery-answer" className="account-label">新安全答案</label>
      <input className="account-input" id="recovery-answer" name="answer" required type="password" autoComplete="off" />
      {error && <p role="alert" className="account-error">{error}</p>}
      <div className="account-dialog-actions">
        <button className="btn-subtle" type="button" disabled={busy} onClick={onClose}>取消</button>
        <button className="btn-primary" type="submit" disabled={busy}>{busy ? "保存中…" : "保存安全问题"}</button>
      </div>
    </form>
  </dialog>;
}
