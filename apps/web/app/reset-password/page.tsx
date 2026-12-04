"use client";

import { useEffect, useState, type FormEvent } from "react";
import { BrandIcon } from "../../components/BrandIcon";
import { Eye, EyeOff } from "lucide-react";
import { apiRequest } from "../../lib/api-client";
import { ThemePicker } from "../../components/ThemePicker";
import styles from "../../components/AuthEntryScreens.module.css";

export default function ResetPasswordPage() {
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isComplete, setIsComplete] = useState(false);

  useEffect(() => {
    const readToken = () => {
      const params = new URLSearchParams(window.location.hash.slice(1));
      setToken(params.get("token"));
      setIsComplete(false);
      setError(null);
      setIsLoading(false);
    };
    readToken();
    window.addEventListener("hashchange", readToken);
    return () => window.removeEventListener("hashchange", readToken);
  }, []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!token || isSubmitting) return;
    if (password !== confirmation) {
      setError("两次密码输入不一致");
      return;
    }
    if (new TextEncoder().encode(password).length > 128) {
      setError("密码过长，请使用不超过 128 字节的密码。");
      return;
    }
    setError(null);
    setIsSubmitting(true);
    try {
      await apiRequest("/api/auth/password-reset/confirm", "POST", { token, password });
      window.history.replaceState(null, "", window.location.pathname);
      setToken(null);
      setPassword("");
      setConfirmation("");
      setIsComplete(true);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "重置密码失败，请重试。");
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
        <h1>重置密码</h1>
        {isLoading ? <p className="auth-intro" role="status">正在读取重置链接…</p>
          : isComplete ? <p className="auth-success" role="status">密码已重置，请使用新密码登录。</p>
            : !token ? <p className="auth-error" role="alert">重置链接无效，请重新申请。</p>
              : <>
                <p className="auth-intro">设置新密码后，请使用新密码登录。</p>
                <form className="auth-form" onSubmit={submit} aria-busy={isSubmitting}>
                  <div className={styles.passwordField}>
                    <label htmlFor="new-password">新密码</label>
                    <div className={styles.passwordControl}>
                      <input id="new-password" type={showPassword ? "text" : "password"} value={password}
                        onChange={(event) => setPassword(event.target.value)} autoComplete="new-password"
                        minLength={10} aria-describedby="reset-password-hint" spellCheck={false} autoCapitalize="none"
                        readOnly={isSubmitting} required />
                      <button className="icon-button" type="button" aria-label="显示密码" aria-pressed={showPassword}
                        onClick={() => setShowPassword((shown) => !shown)} disabled={isSubmitting}>
                        {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                      </button>
                    </div>
                    <span className="field-hint" id="reset-password-hint">至少 10 位字符，建议包含字母、数字与符号。</span>
                  </div>
                  <label>确认新密码<input type={showPassword ? "text" : "password"} value={confirmation}
                    onChange={(event) => setConfirmation(event.target.value)} autoComplete="new-password" minLength={10}
                    spellCheck={false} autoCapitalize="none" readOnly={isSubmitting} required /></label>
                  {error && <p className="auth-error" role="alert">{error}</p>}
                  <button className="primary-button auth-submit" type="submit" disabled={isSubmitting}>
                    {isSubmitting ? "正在重置…" : "重置密码"}
                  </button>
                </form>
              </>}
        <div className="auth-switch"><a className="text-button auth-switch-button" href="/">返回登录</a></div>
      </section>
    </main>
  );
}
