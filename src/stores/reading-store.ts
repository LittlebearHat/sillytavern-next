"use client";

import { create } from "zustand";
import type { ThinkingMode } from "@/lib/ai/providers";

export type ReadingThemeId = "nocturne" | "twilight" | "velvet" | "parchment";
export type ReadingWidthId = "compact" | "comfort" | "wide" | "full";
export type ReadingFontId = "sans" | "serif";

export interface ReadingPreferences {
  theme: ReadingThemeId;
  fontSize: number;
  lineHeight: number;
  contentWidth: ReadingWidthId;
  fontFamily: ReadingFontId;
  highlightDialogue: boolean;
  ambientBackdrop: boolean;
  stageSidebarOpen: boolean;
  focusMode: boolean;
  /** 思考模式：文游默认 off（关闭深度思考，直出丰富剧情正文，不浪费 token 也不截断） */
  thinkingMode: ThinkingMode;
  /** 快捷最大输出 token 上限（覆盖默认 4096 防止长文/状态栏截断） */
  maxOutputTokens: number;
  /** 防复读保护：自动为本地/自定义模型注入温和重复惩罚 + semi 角色合并 + 流式死循环熔断 */
  antiRepetition: boolean;
}

export const READING_THEMES: Array<{
  id: ReadingThemeId;
  name: string;
  desc: string;
  swatch: [string, string, string];
}> = [
  {
    id: "nocturne",
    name: "午夜酒馆",
    desc: "暖炭深色 · 琥珀金点缀，久读不刺眼",
    swatch: ["#181512", "#25201b", "#e3a857"],
  },
  {
    id: "twilight",
    name: "深海墨蓝",
    desc: "低眩光靛蓝 · 深夜长文护眼",
    swatch: ["#111722", "#1a2232", "#6ea8fe"],
  },
  {
    id: "velvet",
    name: "暗夜绯红",
    desc: "丝绒深紫红 · 暧昧沉浸氛围",
    swatch: ["#1a1217", "#271b22", "#e57399"],
  },
  {
    id: "parchment",
    name: "柔光书卷",
    desc: "暖羊皮纸 · 日间轻阅读",
    swatch: ["#f4efe6", "#fbf8f2", "#9a5b25"],
  },
];

export const CONTENT_WIDTH_MAP: Record<ReadingWidthId, string> = {
  compact: "780px",
  comfort: "920px",
  wide: "1080px",
  full: "100%",
};

export const FONT_FAMILY_MAP: Record<ReadingFontId, string> = {
  sans: '"PingFang SC", "Microsoft YaHei UI", "Hiragino Sans GB", "Noto Sans SC", "Inter", system-ui, sans-serif',
  serif: '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif',
};

export const DEFAULT_READING_PREFS: ReadingPreferences = {
  theme: "nocturne",
  fontSize: 17,
  lineHeight: 1.9,
  contentWidth: "comfort",
  fontFamily: "sans",
  highlightDialogue: true,
  ambientBackdrop: true,
  stageSidebarOpen: true,
  focusMode: false,
  thinkingMode: "off",
  maxOutputTokens: 8192,
  antiRepetition: true,
};

const STORAGE_KEY = "st_next_reading_prefs_v1";

function loadPersistedPrefs(): Partial<ReadingPreferences> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<ReadingPreferences>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function savePersistedPrefs(prefs: ReadingPreferences) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore quota errors
  }
}

export function applyReadingPrefsToDocument(prefs: ReadingPreferences) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.readingTheme = prefs.theme;
  if (prefs.theme === "parchment") {
    root.classList.remove("dark");
  } else {
    root.classList.add("dark");
  }
  root.style.setProperty("--rp-font-size", `${prefs.fontSize}px`);
  root.style.setProperty("--rp-line-height", String(prefs.lineHeight));
  root.style.setProperty("--rp-max-width", CONTENT_WIDTH_MAP[prefs.contentWidth] || "920px");
  root.style.setProperty("--rp-font-family", FONT_FAMILY_MAP[prefs.fontFamily] || FONT_FAMILY_MAP.sans);
}

interface ReadingStoreState extends ReadingPreferences {
  hydrated: boolean;
  portraitLightbox: { url: string; name?: string } | null;
  hydrate: () => void;
  updatePrefs: (patch: Partial<ReadingPreferences>) => void;
  resetPrefs: () => void;
  openPortraitLightbox: (url: string, name?: string) => void;
  closePortraitLightbox: () => void;
}

function extractPrefs(s: ReadingStoreState): ReadingPreferences {
  return {
    theme: s.theme,
    fontSize: s.fontSize,
    lineHeight: s.lineHeight,
    contentWidth: s.contentWidth,
    fontFamily: s.fontFamily,
    highlightDialogue: s.highlightDialogue,
    ambientBackdrop: s.ambientBackdrop,
    stageSidebarOpen: s.stageSidebarOpen,
    focusMode: s.focusMode,
    thinkingMode: s.thinkingMode,
    maxOutputTokens: s.maxOutputTokens,
    antiRepetition: s.antiRepetition,
  };
}

export const useReadingStore = create<ReadingStoreState>((set, get) => ({
  ...DEFAULT_READING_PREFS,
  hydrated: false,
  portraitLightbox: null,

  hydrate: () => {
    if (get().hydrated) return;
    const saved = loadPersistedPrefs();
    const merged: ReadingPreferences = { ...DEFAULT_READING_PREFS, ...saved };
    set({ ...merged, hydrated: true });
    applyReadingPrefsToDocument(merged);
  },

  updatePrefs: (patch) => {
    const next: ReadingPreferences = { ...extractPrefs(get()), ...patch };
    set(next);
    savePersistedPrefs(next);
    applyReadingPrefsToDocument(next);
  },

  resetPrefs: () => {
    set({ ...DEFAULT_READING_PREFS });
    savePersistedPrefs(DEFAULT_READING_PREFS);
    applyReadingPrefsToDocument(DEFAULT_READING_PREFS);
  },

  openPortraitLightbox: (url, name) => set({ portraitLightbox: { url, name } }),
  closePortraitLightbox: () => set({ portraitLightbox: null }),
}));
