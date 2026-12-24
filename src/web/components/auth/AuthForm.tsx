"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { ArenaIcon } from "@/web/components/arena/ArenaIcon";
import { PRESET_QUESTIONS, AUTH_PASSWORD_MIN_LENGTH, AUTH_USERNAME_MIN_LENGTH, passwordValidationError } from "@/features/auth/model";
import { useToast } from "@/web/components/ui/Toast";
import { FeaturePortal } from "@/web/components/ui/FeaturePortal";
import { GlassShatter } from "./GlassShatter";
import { loginTransitionRedirect, safeAuthRedirect } from "@/features/auth/redirect";
import {
  getCurrentUser,
  getSecurityQuestion,
  resetPassword,
  submitAuthentication,
} from "@/features/auth/client/api";

const EyeIcon = ({ open }: { open: boolean }) => (
  <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    {open ? (
      <>
        <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
        <circle cx={12} cy={12} r={3} />
      </>
    ) : (
      <>
        <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
        <line x1={1} y1={1} x2={23} y2={23} />
      </>
    )}
  </svg>
);

interface PasswordFieldProps {
  id: string;
  label: string;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}

function PasswordField({ id, label, value, placeholder, onChange }: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  const current = id === "password";
  return (
    <div>
      <label htmlFor={id} className="account-label">{label}</label>
      <div className="account-secret">
        <input type={visible ? "text" : "password"} id={id} name={id.replace(/^forgot-/, "")}
          autoComplete={current ? "current-password" : "new-password"}
          placeholder={placeholder} value={value} required minLength={AUTH_PASSWORD_MIN_LENGTH}
          onChange={event => onChange(event.target.value)} className="auth-input account-input" />
        <button type="button" onClick={() => setVisible(!visible)} aria-controls={id}
          aria-label={`${visible ? "隐藏" : "显示"}${label}`}>
          <EyeIcon open={visible} />
        </button>
      </div>
    </div>
  );
}

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const prefix = /^\/m(?:\/|$)/.test(usePathname()) ? "/m" : "";
  const searchParams = useSearchParams();
  const { success } = useToast();
  const requestedRedirect = searchParams.get("redirect");
  const redirect = safeAuthRedirect(requestedRedirect);

  const [checking, setChecking] = useState(true);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  // Register
  const [securityQuestion, setSecurityQuestion] = useState("");
  const [customQuestion, setCustomQuestion] = useState("");
  const [securityAnswer, setSecurityAnswer] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  // Forgot password
  const [showForgot, setShowForgot] = useState(false);
  const [shatterRedirect, setShatterRedirect] = useState<string | null>(null);
  const didNavigateRef = useRef(false);
  const initialAuthCheckRef = useRef<AbortController | null>(null);
  const forgotButtonRef = useRef<HTMLButtonElement>(null);
  const closeRecovery = useCallback(() => {
    setShowForgot(false);
    forgotButtonRef.current?.focus();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    initialAuthCheckRef.current = controller;
    void getCurrentUser(controller.signal)
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        if (data.user) router.replace(redirect);
        else setChecking(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setChecking(false);
      });
    return () => {
      controller.abort();
      if (initialAuthCheckRef.current === controller) initialAuthCheckRef.current = null;
    };
  }, [router, redirect]);

  const finishLoginTransition = useCallback(() => {
    if (!shatterRedirect || didNavigateRef.current) return;
    didNavigateRef.current = true;
    router.replace(shatterRedirect);
  }, [router, shatterRedirect]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loading) return;
    setError(""); setLoading(true);
    initialAuthCheckRef.current?.abort();
    initialAuthCheckRef.current = null;
    const body: Record<string, string> = { username, password };
    if (mode === "register") {
      body.securityQuestion = securityQuestion;
      if (securityQuestion === "__custom__") body.customQuestion = customQuestion;
      body.securityAnswer = securityAnswer;
      body.confirmPassword = confirmPassword;
    }
    try {
      const { ok, data } = await submitAuthentication(mode, body);
      if (!ok) {
        setLoading(false);
        setError(data.error || "操作失败");
        return;
      }

      // 凭据校验成功不等于浏览器已经建立 Session。尤其在 production + HTTP
      // 下，Secure Cookie 可能被浏览器拒绝；跳转到公开首页会制造“登录成功”的假象。
      const confirmed = await getCurrentUser();
      const expectedUsername = data.username || username;
      if (!confirmed.ok || confirmed.data.user?.username !== expectedUsername) {
        setLoading(false);
        setError(mode === "register"
          ? "账户已创建，但登录状态未能保存。请返回登录；若通过 HTTP 内网地址访问，请联系管理员检查 Session Cookie 配置。"
          : "账号密码已验证，但登录状态未能保存。若通过 HTTP 内网地址访问，请联系管理员检查 Session Cookie 配置。");
        return;
      }

      if (mode === "register") success("欢迎加入王者演武堂！");
      if (mode === "login") {
        setShatterRedirect(loginTransitionRedirect(redirect));
      } else {
        router.replace(redirect);
      }
    } catch (requestError) {
      setLoading(false);
      setError(requestError instanceof Error ? requestError.message : "网络连接失败，请稍后重试");
    }
  }

  const title = mode === "login" ? "登录" : "注册";
  const switchText = mode === "login" ? "没有账号？前往注册" : "已有账号？返回登录";
  const switchPath = mode === "login" ? "/register" : "/login";
  const switchHref = prefix + switchPath + (requestedRedirect ? `?redirect=${encodeURIComponent(redirect)}` : "");

  const returningToRoom = redirect.endsWith("#join-room") || /^\/(m\/)?tournaments\/\d+(?:[?#]|$)/.test(redirect);

  return (
    <div className="auth-scene account-edition">
      <header className="account-masthead">
        {/* A sign-in can replace the session and redirect immediately. Avoid
            speculative requests under the outgoing session on WebKit. */}
        <Link prefetch={false} href={prefix || "/"} className="account-wordmark"><span className="edition-seal" aria-hidden="true" />王者演武堂</Link>
        <Link prefetch={false} href={prefix || "/"} className="account-back"><ArenaIcon name="home" width="16" height="16" />返回首页</Link>
      </header>
      <div className="account-spread" data-mode={mode}>
        {checking ? (
          <div className="skeleton account-loading" role="status" aria-label="正在检查登录状态" />
        ) : (
          <section className="auth-card account-form-sheet" aria-labelledby="account-title">
            <div className="account-heading">
              <h1 id="account-title">{title}</h1>
              <Link prefetch={false} href={switchHref}>{switchText}</Link>
            </div>
            {returningToRoom && (
              <p className="account-invite"><ArenaIcon name="ticket" width={18} height={18} />{title}后继续查看房间</p>
            )}
            <form onSubmit={handleSubmit} className="account-form" aria-busy={loading}>
              <div>
                <label htmlFor="username" className="account-label">召唤师名称</label>
                <input type="text" id="username" name="username" autoComplete="username" placeholder="请输入召唤师名称"
                  value={username} onChange={e => setUsername(e.target.value)} required
                  minLength={AUTH_USERNAME_MIN_LENGTH} className="auth-input account-input" />
              </div>
              <div className="account-passwords">
                <PasswordField id={mode === "register" ? "new-password" : "password"}
                  label="密码" value={password} onChange={setPassword}
                  placeholder={mode === "register" ? `至少 ${AUTH_PASSWORD_MIN_LENGTH} 位` : "请输入密码"} />
                {mode === "register" && (
                  <PasswordField id="confirm-password" label="确认密码" value={confirmPassword}
                    placeholder="再次输入密码" onChange={setConfirmPassword} />
                )}
              </div>
              {mode === "register" && (
                <div className="account-security-fields">
                  <div>
                    <label htmlFor="security-question" className="account-label">安全问题</label>
                    <div className="account-question-select">
                      <select id="security-question" name="security-question" value={securityQuestion}
                        onChange={e => setSecurityQuestion(e.target.value)} required className="auth-input account-input">
                        <option value="">请选择安全问题</option>
                        {PRESET_QUESTIONS.map(q => <option key={q} value={q}>{q}</option>)}
                        <option value="__custom__">自定义问题…</option>
                      </select>
                    </div>
                  </div>
                  {securityQuestion === "__custom__" && (
                    <div>
                      <label htmlFor="custom-question" className="account-label">自定义问题</label>
                      <input id="custom-question" name="custom-question" placeholder="请输入你的安全问题" value={customQuestion}
                        onChange={e => setCustomQuestion(e.target.value)} className="auth-input account-input" />
                    </div>
                  )}
                  <div>
                    <label htmlFor="security-answer-reg" className="account-label">安全答案</label>
                    <input id="security-answer-reg" name="security-answer" autoComplete="off" placeholder="请输入答案" value={securityAnswer}
                      onChange={e => setSecurityAnswer(e.target.value)} required className="auth-input account-input" aria-describedby="account-security-note" />
                    <span className="account-note" id="account-security-note">用于找回密码和注销账号验证</span>
                  </div>
                </div>
              )}
              {error && <p className="account-error" role="alert">{error}</p>}
              <button type="submit" disabled={loading} className="account-submit">
                {loading ? "请稍候…" : title}<ArenaIcon name="arrow" width={18} height={18} />
              </button>
            </form>
            {mode === "login" && (
              <button ref={forgotButtonRef} className="account-recover-link" type="button"
                onClick={() => setShowForgot(true)}>忘记密码？</button>
            )}
          </section>
        )}
        <Link className="account-atlas" href={`${prefix}/heroes`}>
          <ArenaIcon name="book" width={18} height={18} />浏览英雄图鉴<ArenaIcon name="chevron" width={15} height={15} />
        </Link>
      </div>
      {shatterRedirect && <GlassShatter cardSelector=".auth-card" onComplete={finishLoginTransition} />}
      {showForgot && <FeaturePortal><PasswordRecovery onClose={closeRecovery} /></FeaturePortal>}
    </div>
  );
}

const recoverySteps = ["找回密码", "验证安全问题", "重置密码"] as const;
const recoveryActions = ["下一步", "继续设置新密码", "确认重置"] as const;

function PasswordRecovery({ onClose }: { onClose: () => void }) {
  const { success } = useToast();
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [username, setUsername] = useState("");
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const modal = useRef<HTMLDivElement>(null);

  useEffect(() => {
    modal.current?.querySelector("input")?.focus();
  }, [step]);

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        if (!loading) onClose();
        return;
      }
      if (event.key !== "Tab" || !modal.current) return;
      const controls = modal.current.querySelectorAll<HTMLElement>("button:enabled, input:enabled");
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (!first || !last || !modal.current.contains(document.activeElement)
        || document.activeElement === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    }
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [loading, onClose]);

  async function advance(event: React.FormEvent) {
    event.preventDefault();
    if (loading) return;
    setLoading(true);
    setError("");
    try {
      if (step === 0) {
        const { ok, data } = await getSecurityQuestion(username);
        if (!ok || !data.question) { setError(data.error || "查询失败"); return; }
        setQuestion(data.question);
        setStep(1);
      } else if (step === 1) {
        const { ok, data } = await resetPassword({ username, answer });
        if (!ok || typeof data.resetToken !== "string") { setError(data.error || "验证失败"); return; }
        setResetToken(data.resetToken);
        setStep(2);
      } else {
        const passwordError = passwordValidationError(password);
        if (passwordError) { setError(passwordError); return; }
        if (password !== confirm) { setError("两次密码不一致"); return; }
        const { ok, data } = await resetPassword({ resetToken, newPassword: password, confirmPassword: confirm });
        if (!ok) { setError(data.error || "重置失败"); return; }
        success("密码已重置，请登录");
        onClose();
      }
    } catch {
      setError("网络连接失败，请稍后重试");
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <div onClick={() => { if (!loading) onClose(); }} className="modal-backdrop" aria-hidden="true" />
      <div ref={modal} className="modal-card account-recovery" role="dialog" aria-modal="true" aria-label="找回密码">
        <header aria-live="polite">
          <h2>{recoverySteps[step]}</h2><span>第 {step + 1} 步，共 3 步</span>
        </header>
        <form onSubmit={advance} aria-busy={loading}>
          {step === 0 ? (
            <div>
              <label htmlFor="forgot-username" className="account-label">召唤师名称</label>
              <input id="forgot-username" name="username" autoComplete="username" placeholder="请输入召唤师名称"
                value={username} onChange={e => setUsername(e.target.value)} className="account-input" readOnly={loading} required />
            </div>
          ) : step === 1 ? (
            <div>
              <dl className="account-question">
                <dt>{username} 的安全问题</dt><dd>{question}</dd>
              </dl>
              <label htmlFor="forgot-answer" className="account-label">安全答案</label>
              <input id="forgot-answer" name="security-answer" autoComplete="off" placeholder="请输入答案"
                value={answer} onChange={e => setAnswer(e.target.value)} className="account-input" readOnly={loading} required />
            </div>
          ) : (
            <>
              <p>为 {username} 设置新密码</p>
              <PasswordField id="forgot-new-password" label="新密码" placeholder={`至少 ${AUTH_PASSWORD_MIN_LENGTH} 位`}
                value={password} onChange={setPassword} />
              <PasswordField id="forgot-confirm-password" label="确认新密码" placeholder="再次输入" value={confirm} onChange={setConfirm} />
            </>
          )}
          {error && <p className="account-error" role="alert">{error}</p>}
          <div className="account-dialog-actions">
            <button type="button" disabled={loading} className="btn-subtle" onClick={onClose}>取消</button>
            <button type="submit" disabled={loading} className="btn-primary">{loading ? "请稍候…" : recoveryActions[step]}</button>
          </div>
        </form>
      </div>
    </>
  );
}
