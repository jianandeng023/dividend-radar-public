"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Palette } from "lucide-react";

const themes = {
  light: "浅色",
  dark: "深色",
  warm: "暖色",
  sage: "清新绿",
  ocean: "雾霾蓝",
  lavender: "淡紫",
} as const;
export type Theme = keyof typeof themes;
const themeKey = "dividend-radar-theme";

const ThemeContext = createContext<{ theme: Theme; changeTheme: (theme: Theme) => void }>({
  theme: "light",
  changeTheme: () => {},
});

function isTheme(value: string | null): value is Theme {
  return value !== null && Object.hasOwn(themes, value);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>("light");

  useEffect(() => {
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      let saved: string | null = null;
      try { saved = window.localStorage.getItem(themeKey); } catch { /* storage may be blocked */ }
      const selected = isTheme(saved) ? saved : system.matches ? "dark" : "light";
      setTheme(selected);
      document.documentElement.dataset.theme = selected;
    };
    sync();
    system.addEventListener("change", sync);
    window.addEventListener("storage", sync);
    return () => {
      system.removeEventListener("change", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const changeTheme = (selected: Theme) => {
    setTheme(selected);
    document.documentElement.dataset.theme = selected;
    try { window.localStorage.setItem(themeKey, selected); } catch { /* current page still applies */ }
  };

  return <ThemeContext.Provider value={{ theme, changeTheme }}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  return useContext(ThemeContext).theme;
}

export function ThemePicker() {
  const { theme, changeTheme } = useContext(ThemeContext);
  return (
    <label className="theme-picker">
      <Palette size={16} aria-hidden="true" />
      <select aria-label="界面主题" value={theme} onChange={(event) => {
        if (isTheme(event.target.value)) changeTheme(event.target.value);
      }}>
        {Object.entries(themes).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
      </select>
    </label>
  );
}
