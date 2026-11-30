"use client";

import { ArenaIcon } from "@/web/components/arena/ArenaIcon";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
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

const PRESET_QUESTIONS = [
  "你的出生城市是？", "你母亲的名字是？", "你父亲的名字是？",
  "你第一只宠物的名字是？", "你最喜欢的电影角色是？",
  "你的小学名称是？", "你最好的朋友的名字是？", "你的座右铭是？",
];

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

const inputClass = "auth-input account-input";
const labelClass = "account-label";
const submitClass = "account-submit";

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
  const [showPassword, setShowPassword] = useState(false);

  // Register
  const [securityQuestion, setSecurityQuestion] = useState("");
  const [customQuestion, setCustomQuestion] = useState("");
  const [securityAnswer, setSecurityAnswer] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  // Forgot password
  const [showForgot, setShowForgot] = useState(false);
  const [forgotStep, setForgotStep] = useState<1 | 2 | 3>(1);
  const [forgotUsername, setForgotUsername] = useState("");
  const [forgotQuestion, setForgotQuestion] = useState("");
  const [forgotAnswer, setForgotAnswer] = useState("");
  const [forgotResetToken, setForgotResetToken] = useState("");
  const [forgotPassword, setForgotPassword] = useState("");
  const [forgotConfirm, setForgotConfirm] = useState("");
  const [forgotError, setForgotError] = useState("");
  const [forgotLoading, setForgotLoading] = useState(false);
  const [showForgotPw, setShowForgotPw] = useState(false);
  const [shatterRedirect, setShatterRedirect] = useState<string | null>(null);
  const didNavigateRef = useRef(false);
  const initialAuthCheckRef = useRef<AbortController | null>(null);
  const forgotModalRef = useRef<HTMLDivElement>(null);
  const forgotUserRef = useRef<HTMLInputElement>(null);
  const forgotAnswerRef = useRef<HTMLInputElement>(null);
  const forgotNewPwRef = useRef<HTMLInputElement>(null);

  // Focus management and Esc for forgot password modal
  useEffect(() => {
    if (!showForgot) return;
    setTimeout(() => {
      if (forgotStep === 1) forgotUserRef.current?.focus();
      else if (forgotStep === 2) forgotAnswerRef.current?.focus();
      else forgotNewPwRef.current?.focus();
    }, 100);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setShowForgot(false); return; }
      if (e.key === "Tab" && forgotModalRef.current) {
        const focusable = forgotModalRef.current.querySelectorAll<HTMLElement>(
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
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [showForgot, forgotStep]);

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
    e.preventDefault(); setError(""); setLoading(true);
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

  async function lookupQuestion() {
    if (!forgotUsername) { setForgotError("请输入用户名"); return; }
    setForgotLoading(true); setForgotError("");
    const { ok, data } = await getSecurityQuestion(forgotUsername);
    setForgotLoading(false);
    if (!ok || !data.question) { setForgotError(data.error || "查询失败"); return; }
    setForgotQuestion(data.question); setForgotStep(2);
  }

  async function verifyAndReset() {
    if (!forgotAnswer) { setForgotError("请输入安全答案"); return; }
    if (forgotPassword.length < 11) { setForgotError("密码至少11位"); return; }
    if (forgotPassword !== forgotConfirm) { setForgotError("两次密码不一致"); return; }
    setForgotLoading(true); setForgotError("");
    const { ok, data } = await resetPassword({
      resetToken: forgotResetToken,
      newPassword: forgotPassword,
      confirmPassword: forgotConfirm,
    });
    setForgotLoading(false);
    if (!ok) { setForgotError(data.error || "重置失败"); return; }
    success("密码已重置，请登录");
    setShowForgot(false); setForgotStep(1); setForgotUsername(""); setForgotQuestion("");
    setForgotAnswer(""); setForgotPassword(""); setForgotConfirm(""); setForgotError("");
  }

  const title = mode === "login" ? "登录" : "注册";
  const switchText = mode === "login" ? "没有账号？前往注册" : "已有账号？返回登录";
  const switchPath = mode === "login" ? "/register" : "/login";
  const switchHref = prefix + switchPath + (requestedRedirect ? `?redirect=${encodeURIComponent(redirect)}` : "");

  return (
    <div className="auth-scene account-edition">
      <header className="account-masthead">
        <Link href={prefix || "/"} className="account-wordmark"><span className="edition-seal" aria-hidden="true" />王者演武堂</Link>
        <Link href={prefix || "/"} className="account-back"><ArenaIcon name="home" width="16" height="16" />返回首页</Link>
      </header>
      <div className="account-spread">
      {checking ? (
        <div className="skeleton account-loading" role="status" aria-label="正在检查登录状态" />
      ) : (
        <section className="auth-card account-form-sheet" aria-labelledby="account-title">
          <h1 id="account-title">{title}</h1>
          <form onSubmit={handleSubmit} className="account-form">
            <div>
              <label htmlFor="username" className={labelClass}>召唤师名称</label>
              <input type="text" id="username" name="username" autoComplete="username" placeholder="请输入召唤师名称" value={username}
                onChange={e => setUsername(e.target.value)} required minLength={2} className={inputClass} />
            </div>

            {/* Password */}
            <div>
              <label htmlFor={mode === "register" ? "new-password" : "password"} className={labelClass}>密码</label>
              <div className="relative">
                <input type={showPassword ? "text" : "password"} id={mode === "register" ? "new-password" : "password"}
                  name={mode === "register" ? "new-password" : "password"}
                  autoComplete={mode === "register" ? "new-password" : "current-password"}
                  placeholder={mode === "register" ? "至少 11 位" : "请输入密码"}
                  value={password} onChange={e => setPassword(e.target.value)} required minLength={11} className={`${inputClass} pr-10`} />
                <button type="button" onClick={() => setShowPassword(!showPassword)}
                  className={`absolute right-0 top-0 bottom-0 w-10 flex items-center justify-center bg-transparent border-none cursor-pointer ${showPassword ? "text-gold" : "text-text-muted"}`}
                  aria-label={showPassword ? "隐藏密码" : "显示密码"}>
                  <EyeIcon open={showPassword} />
                </button>
              </div>
            </div>

            {mode === "register" && (
              <>
                <div>
                  <label htmlFor="confirm-password" className={labelClass}>确认密码</label>
                  <div className="relative">
                    <input type={showPassword ? "text" : "password"} id="confirm-password" name="confirm-password" autoComplete="new-password"
                      placeholder="再次输入密码" value={confirmPassword}
                      onChange={e => setConfirmPassword(e.target.value)} required minLength={11} className={`${inputClass} pr-10`} />
                    <button type="button" onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? "隐藏确认密码" : "显示确认密码"}
                      className={`absolute right-0 top-0 bottom-0 w-10 flex items-center justify-center bg-transparent border-none cursor-pointer ${showPassword ? "text-gold" : "text-text-muted"}`}>
                      <EyeIcon open={showPassword} />
                    </button>
                  </div>
                </div>
                <div className="account-security-fields">
                  <div>
                    <label htmlFor="security-question" className={labelClass}>安全问题</label>
                    <div className="account-question-select">
                      <select id="security-question" name="security-question" value={securityQuestion} onChange={e => setSecurityQuestion(e.target.value)} required className={`${inputClass} cursor-pointer`}>
                        <option value="">请选择安全问题</option>
                        {PRESET_QUESTIONS.map(q => <option key={q} value={q}>{q}</option>)}
                        <option value="__custom__">自定义问题...</option>
                      </select>
                    </div>
                  </div>
                  {securityQuestion === "__custom__" && (
                    <div>
                      <label htmlFor="custom-question" className={labelClass}>自定义问题</label>
                      <input id="custom-question" name="custom-question" placeholder="请输入你的安全问题" value={customQuestion}
                        onChange={e => setCustomQuestion(e.target.value)} className={inputClass} />
                    </div>
                  )}
                  <div>
                    <label htmlFor="security-answer-reg" className={labelClass}>安全答案</label>
                    <input id="security-answer-reg" name="security-answer" autoComplete="off" placeholder="请输入答案" value={securityAnswer}
                      onChange={e => setSecurityAnswer(e.target.value)} required className={inputClass} aria-describedby="account-security-note" />
                    <span className="account-note" id="account-security-note">用于找回密码和注销账号验证</span>
                  </div>
                </div>
              </>
            )}

            {error && (
              <div className="account-error" role="alert">
                <p className="m-0 text-[13px] font-medium text-red text-center">{error}</p>
              </div>
            )}

            <button type="submit" disabled={loading} className={submitClass}>
              {loading ? "请稍候..." : title}
            </button>
          </form>

          <div className="account-secondary">
            {mode === "login" ? (
              <>
                <button type="button" onClick={() => { setShowForgot(true); setForgotStep(1); setForgotUsername(""); setForgotQuestion(""); setForgotAnswer(""); setForgotResetToken(""); setForgotPassword(""); setForgotConfirm(""); setForgotError(""); }}
                  className="bg-transparent border-none text-gold-dim font-semibold cursor-pointer text-sm p-0">忘记密码？</button>
                <Link href={switchHref} className="text-gold-dim font-semibold no-underline">{switchText}</Link>
              </>
            ) : (
              <Link href={switchHref} className="text-gold-dim font-semibold no-underline mx-auto">{switchText}</Link>
            )}
          </div>
        </section>
      )}
        <Link className="account-atlas" href={`${prefix}/heroes`}>
          <span className="account-atlas-art" aria-hidden="true" />
          <span>浏览英雄图鉴</span><ArenaIcon name="chevron" width="15" height="15" />
        </Link>
      </div>

      {/* ── 登录过渡 ── */}
      {shatterRedirect && (
        <GlassShatter cardSelector=".auth-card" onComplete={finishLoginTransition} />
      )}

      {/* ── Forgot Password Modal ── */}
      {showForgot && (
        <FeaturePortal>
          <>
          <div onClick={() => setShowForgot(false)} className="modal-backdrop" aria-hidden="true" />
          <div ref={forgotModalRef} className="modal-card account-recovery" role="dialog" aria-modal="true" aria-label="找回密码">

            {forgotStep === 1 ? (
              <>
                <h3 className="text-lg font-bold text-text text-center mb-1.5">找回密码</h3>
                <p className="text-[11px] text-text-muted text-center mb-[18px]">输入用户名以验证身份</p>
                <div className="mb-3.5">
                  <label htmlFor="forgot-username" className={labelClass}>召唤师名称</label>
                  <input ref={forgotUserRef} id="forgot-username" name="username" autoComplete="username" placeholder="请输入召唤师名称" value={forgotUsername} onChange={e => setForgotUsername(e.target.value)} className={inputClass} />
                </div>
                {forgotError && <p className="text-xs text-red text-center mb-3">{forgotError}</p>}
                <div className="flex gap-2.5">
                  <button onClick={() => setShowForgot(false)} className="flex-1 py-2.5 rounded-md border border-border text-[13px] text-text-muted bg-transparent cursor-pointer hover:bg-hover transition-colors">取消</button>
                  <button onClick={lookupQuestion} disabled={forgotLoading}
                    className="account-submit flex-1">下一步</button>
                </div>
              </>
            ) : forgotStep === 2 ? (
              <>
                <h3 className="text-lg font-bold text-text text-center mb-1.5">验证安全问题</h3>
                <p className="text-[11px] text-text-muted text-center mb-3.5">账号：<span className="text-gold">{forgotUsername}</span></p>
                <div className="bg-gold/5 border border-gold/15 rounded-lg p-3 mb-3.5">
                  <span className="block text-[10px] font-semibold text-gold-dim mb-1">安全问题</span>
                  <span className="text-[13px] text-text font-medium">{forgotQuestion}</span>
                </div>
                <div className="mb-3.5">
                  <label htmlFor="forgot-answer" className={labelClass}>安全答案</label>
                  <input ref={forgotAnswerRef} id="forgot-answer" name="security-answer" autoComplete="off" placeholder="请输入答案" value={forgotAnswer} onChange={e => setForgotAnswer(e.target.value)} className={inputClass} />
                </div>
                {forgotError && <p className="text-xs text-red text-center mb-3">{forgotError}</p>}
                <button onClick={async () => {
                    if (!forgotAnswer) { setForgotError("请输入安全答案"); return; }
                    setForgotLoading(true); setForgotError("");
                    const { ok, data } = await resetPassword({
                      username: forgotUsername,
                      answer: forgotAnswer,
                    });
                    setForgotLoading(false);
                    if (!ok || typeof data.resetToken !== "string") { setForgotError(data.error || "验证失败"); return; }
                    setForgotResetToken(data.resetToken);
                    setForgotStep(3); setForgotError("");
                  }}
                  className={submitClass}>继续设置新密码</button>
                <div className="text-center">
                  <button onClick={() => setShowForgot(false)} className="bg-transparent border-none text-text-muted text-[11px] cursor-pointer">取消</button>
                </div>
              </>
            ) : (
              <>
                <h3 className="text-lg font-bold text-text text-center mb-1.5">重置密码</h3>
                <p className="text-[11px] text-text-muted text-center mb-[18px]">为 <span className="text-gold">{forgotUsername}</span> 设置新密码</p>
                <div className="flex flex-col gap-3 mb-[18px]">
                  <div>
                    <label htmlFor="forgot-new-password" className={labelClass}>新密码</label>
                    <div className="relative">
                      <input ref={forgotNewPwRef} type={showForgotPw ? "text" : "password"} placeholder="至少 11 位" value={forgotPassword}
                        id="forgot-new-password" name="new-password" autoComplete="new-password"
                        onChange={e => setForgotPassword(e.target.value)} className={`${inputClass} pr-10`} />
                      <button type="button" onClick={() => setShowForgotPw(!showForgotPw)}
                        aria-label={showForgotPw ? "隐藏新密码" : "显示新密码"}
                        className={`absolute right-0 top-0 bottom-0 w-10 flex items-center justify-center bg-transparent border-none cursor-pointer ${showForgotPw ? "text-gold" : "text-text-muted"}`}>
                        <EyeIcon open={showForgotPw} />
                      </button>
                    </div>
                  </div>
                  <div>
                    <label htmlFor="forgot-confirm-password" className={labelClass}>确认新密码</label>
                    <div className="relative">
                      <input id="forgot-confirm-password" name="confirm-password" autoComplete="new-password" type={showForgotPw ? "text" : "password"} placeholder="再次输入" value={forgotConfirm}
                        onChange={e => setForgotConfirm(e.target.value)} className={`${inputClass} pr-10`} />
                      <button type="button" onClick={() => setShowForgotPw(!showForgotPw)}
                        aria-label={showForgotPw ? "隐藏确认新密码" : "显示确认新密码"}
                        className={`absolute right-0 top-0 bottom-0 w-10 flex items-center justify-center bg-transparent border-none cursor-pointer ${showForgotPw ? "text-gold" : "text-text-muted"}`}>
                        <EyeIcon open={showForgotPw} />
                      </button>
                    </div>
                  </div>
                </div>
                {forgotError && <p className="text-xs text-red text-center mb-3">{forgotError}</p>}
                <button onClick={verifyAndReset} disabled={forgotLoading}
                  className={submitClass}>确认重置</button>
                <div className="text-center mt-3.5">
                  <button onClick={() => setShowForgot(false)} className="bg-transparent border-none text-text-muted text-[11px] cursor-pointer">取消</button>
                </div>
              </>
            )}
          </div>
          </>
        </FeaturePortal>
      )}
    </div>
  );
}
