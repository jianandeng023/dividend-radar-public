"use client";

import { useState } from "react";
import { BrandIcon } from "./BrandIcon";
import { Eye, EyeOff } from "lucide-react";
import { apiRequest } from "../lib/api-client";
import { ThemePicker } from "./ThemePicker";
import styles from "./AuthEntryScreens.module.css";

interface AuthSubmitResult {
  error: string | null;
  notice: string | null;
}

interface LoginScreenProps {
  onLogin: (email: string, password: string) => Promise<AuthSubmitResult>;
  onRegister: (email: string, password: string) => Promise<AuthSubmitResult>;
}

export function LoginScreen({ onLogin, onRegister }: LoginScreenProps) {
  const [mode, setMode] = useState<"login" | "register" | "recover">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isRegistering = mode === "register";
  const isRecovering = mode === "recover";

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) return;
    const normalizedEmail = email.trim();

    if (mode === "register" && password !== confirmPassword) {
      setError("两次密码输入不一致");
      setNotice(null);
      return;
    }

    setIsSubmitting(true);
    setError(null);
    setNotice(null);

    try {
      if (mode === "recover") {
        await apiRequest("/api/auth/password-reset/request", "POST", { email: normalizedEmail });
        setNotice("如果该邮箱已注册，请查看邮箱中的密码重置邮件。");
        return;
      }
      const result = mode === "login"
        ? await onLogin(normalizedEmail, password)
        : await onRegister(normalizedEmail, password);
      setError(result.error);
      setNotice(result.notice);
      if (mode === "register" && !result.error && result.notice) {
        setMode("login");
        setPassword("");
        setConfirmPassword("");
        setShowPassword(false);
      }
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "认证请求失败");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="auth-shell">
      <section className={`auth-panel ${styles.panel}`}>
        <div className={styles.brandRow}>
          <div className="auth-brand">
            <BrandIcon />
            <div><strong>股息雷达</strong><span>A 股股息纪律</span></div>
          </div>
          <ThemePicker />
        </div>
        <div className="eyebrow">个人投资工作区</div>
        <h1>{isRecovering ? "找回密码" : mode === "login" ? "登录你的股息看板" : "注册你的股息看板"}</h1>
        <p className="auth-intro">{isRecovering ? "输入注册时使用的邮箱，获取密码重置链接。" : mode === "login" ? "查看已保存的自选股、每股分红和买入档位。" : "创建账户后即可保存自选股、档位和提醒记录。"}</p>
        <form className="auth-form" onSubmit={handleSubmit} aria-busy={isSubmitting}>
          <label>邮箱<input type="email" name="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="username" required readOnly={isSubmitting} /></label>
          {!isRecovering && <div className={styles.passwordField}>
            <label htmlFor="auth-password">密码</label>
            <div className={styles.passwordControl}>
              <input
                id="auth-password"
                name="password"
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete={isRegistering ? "new-password" : "current-password"}
                aria-describedby={isRegistering ? "auth-password-hint" : undefined}
                minLength={isRegistering ? 10 : undefined}
                spellCheck={false}
                autoCapitalize="none"
                readOnly={isSubmitting}
                required
              />
              <button
                className="icon-button"
                type="button"
                aria-label="显示密码"
                aria-pressed={showPassword}
                onClick={() => setShowPassword((shown) => !shown)}
              >
                {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
            {isRegistering && <span className="field-hint" id="auth-password-hint">至少 10 位字符，建议包含字母、数字与符号。</span>}
          </div>}
          {isRegistering && <label>确认密码<input type={showPassword ? "text" : "password"} name="confirmPassword" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} autoComplete="new-password" minLength={10} spellCheck={false} autoCapitalize="none" readOnly={isSubmitting} required /></label>}
          {error && <p className="auth-error" role="alert">{error}</p>}
          {notice && <p className="auth-success" role="status">{notice}</p>}
          <button className="primary-button auth-submit" type="submit" disabled={isSubmitting}>
            {isSubmitting ? (isRecovering ? "发送中…" : mode === "login" ? "登录中…" : "注册中…") : (isRecovering ? "发送重置链接" : mode === "login" ? "登录" : "注册")}
          </button>
        </form>
        {mode === "login" && (
          <button className={`text-button ${styles.recovery}`} type="button" disabled={isSubmitting} onClick={() => {
            setMode("recover");
            setPassword("");
            setError(null);
            setNotice(null);
          }}>忘记密码？</button>
        )}
        <div className="auth-switch">
          <span>{mode === "login" ? "没有账号？" : "已有账号？"}</span>
          <button
            className="text-button auth-switch-button"
            type="button"
            disabled={isSubmitting}
            onClick={() => {
              setMode((current) => current === "login" ? "register" : "login");
              setError(null);
              setNotice(null);
              setPassword("");
              setConfirmPassword("");
              setShowPassword(false);
            }}
          >
            {mode === "login" ? "去注册" : "去登录"}
          </button>
        </div>
      </section>
    </main>
  );
}

export function LoadingScreen() {
  return <main className="auth-shell"><section className="loading-panel" role="status"><div className="loading-spinner" aria-hidden="true" /><strong>正在连接你的股息看板</strong><span>读取账户与自选股数据</span></section></main>;
}

export function DataErrorScreen({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <main className="auth-shell"><section className="loading-panel"><div className="error-mark" aria-hidden="true">!</div><strong>数据暂时无法加载</strong><span role="alert">{message}</span><button className="outline-button" type="button" onClick={onRetry}>重新加载</button></section></main>;
}
