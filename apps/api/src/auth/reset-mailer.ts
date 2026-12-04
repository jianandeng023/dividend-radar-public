import nodemailer from "nodemailer";

export interface PasswordResetMailer {
  send(to: string, resetUrl: string): Promise<void>;
}

export function createPasswordResetMailer(env: NodeJS.ProcessEnv): PasswordResetMailer | null {
  const host = env.SMTP_HOST?.trim();
  const from = env.SMTP_FROM?.trim();
  const user = env.SMTP_USER?.trim();
  const password = env.SMTP_PASSWORD;
  const port = Number(env.SMTP_PORT ?? "587");
  const secureValue = env.SMTP_SECURE?.trim() || (port === 465 ? "true" : "false");
  if (!host || !from || !user || !password || !Number.isInteger(port) || port < 1 || port > 65535 ||
      !["true", "false"].includes(secureValue)) return null;

  const secure = secureValue === "true";
  const transport = nodemailer.createTransport({
    host,
    port,
    secure,
    requireTLS: !secure,
    auth: { user, pass: password },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
  return {
    async send(to, resetUrl) {
      await transport.sendMail({
        from,
        to,
        subject: "股息雷达密码重置",
        text: `请在 30 分钟内打开以下链接重置密码：\n\n${resetUrl}\n\n如果这不是你的操作，可以忽略这封邮件。`,
      });
    },
  };
}
