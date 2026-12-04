import type { Metadata } from "next";
import "@fontsource-variable/noto-sans-sc";
import "@fontsource-variable/inter";
import "./globals.css";
import { QueryProvider } from "../components/QueryProvider";
import { ThemeProvider } from "../components/ThemePicker";

export const metadata: Metadata = {
  title: "股息雷达",
  description: "A 股股息率自选与提醒看板",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>
        <ThemeProvider><QueryProvider>{children}</QueryProvider></ThemeProvider>
      </body>
    </html>
  );
}
