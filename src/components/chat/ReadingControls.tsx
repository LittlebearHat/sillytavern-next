"use client";

import { useEffect, useRef, useState } from "react";
import { Brain, Check, RotateCcw, Sparkles, Type } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  READING_THEMES,
  useReadingStore,
  type ReadingWidthId,
} from "@/stores/reading-store";
import type { ThinkingMode } from "@/lib/ai/providers";

const THINKING_OPTIONS: Array<{
  id: ThinkingMode;
  short: string;
  label: string;
  desc: string;
}> = [
  {
    id: "off",
    short: "纯剧情",
    label: "关闭思考（推荐文游）",
    desc: "跳过深度思考，响应更快，100% 额度用于剧情描写与状态栏",
  },
  {
    id: "low",
    short: "轻思考",
    label: "轻度思考",
    desc: "简短构思后直接展开剧情，兼顾逻辑与篇幅",
  },
  {
    id: "medium",
    short: "中思考",
    label: "中等深度思考",
    desc: "适合复杂多线设定与数值推理卡",
  },
  {
    id: "high",
    short: "深思考",
    label: "深度思考",
    desc: "充分推演后再动笔（建议将最大字数调至 8192 以上）",
  },
  {
    id: "auto",
    short: "跟随模型",
    label: "跟随服务端默认",
    desc: "不发送思考控制参数，由模型/预设自行决定",
  },
];

/**
 * 顶部「思考模式」快捷切换胶囊
 */
export function ThinkingModeSwitch() {
  const thinkingMode = useReadingStore((s) => s.thinkingMode);
  const updatePrefs = useReadingStore((s) => s.updatePrefs);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  const current = THINKING_OPTIONS.find((o) => o.id === thinkingMode) ?? THINKING_OPTIONS[0];
  const isStoryDirect = thinkingMode === "off";

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-all",
          isStoryDirect
            ? "border-primary/40 bg-primary/12 text-primary hover:bg-primary/20"
            : "border-border/80 bg-card/70 text-foreground hover:bg-accent",
        )}
        title={current.desc}
      >
        {isStoryDirect ? <Sparkles size={13} /> : <Brain size={13} />}
        <span>{current.short}</span>
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-1.5 w-72 rounded-xl border border-border bg-popover/98 backdrop-blur-md shadow-2xl z-50 p-1.5 animate-stream-in">
          <div className="px-2.5 py-1.5 border-b border-border/60 mb-1">
            <div className="text-xs font-semibold text-foreground">生成与思考模式</div>
            <div className="text-[11px] text-muted-foreground mt-0.5">
              文游 / 互动小说建议选「关闭思考」，避免正文被思维链挤占截断
            </div>
          </div>
          {THINKING_OPTIONS.map((opt) => {
            const active = opt.id === thinkingMode;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  updatePrefs({ thinkingMode: opt.id });
                  setOpen(false);
                }}
                className={cn(
                  "w-full text-left px-2.5 py-2 rounded-lg transition-colors flex items-start gap-2",
                  active ? "bg-primary/15 text-foreground" : "hover:bg-accent/70 text-foreground/90",
                )}
              >
                <div className="flex-1 min-w-0">
                  <div className="text-xs font-medium flex items-center gap-1.5">
                    <span>{opt.label}</span>
                  </div>
                  <div className="text-[11px] text-muted-foreground leading-snug mt-0.5">
                    {opt.desc}
                  </div>
                </div>
                {active && <Check size={14} className="text-primary shrink-0 mt-0.5" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

const FONT_SIZES = [15, 16, 17, 18, 20];
const LINE_HEIGHTS = [
  { value: 1.75, label: "紧凑" },
  { value: 1.9, label: "舒适" },
  { value: 2.05, label: "宽松" },
];
const WIDTH_OPTIONS: Array<{ id: ReadingWidthId; label: string }> = [
  { id: "compact", label: "窄版" },
  { id: "comfort", label: "舒适" },
  { id: "wide", label: "宽屏" },
  { id: "full", label: "铺满" },
];
const MAX_TOKEN_OPTIONS = [4096, 8192, 12288, 16384];

/**
 * PC 端小说阅读排版 & 氛围主题调节面板
 */
export function ReadingAppearancePopover() {
  const theme = useReadingStore((s) => s.theme);
  const fontSize = useReadingStore((s) => s.fontSize);
  const lineHeight = useReadingStore((s) => s.lineHeight);
  const contentWidth = useReadingStore((s) => s.contentWidth);
  const fontFamily = useReadingStore((s) => s.fontFamily);
  const highlightDialogue = useReadingStore((s) => s.highlightDialogue);
  const ambientBackdrop = useReadingStore((s) => s.ambientBackdrop);
  const maxOutputTokens = useReadingStore((s) => s.maxOutputTokens);
  const antiRepetition = useReadingStore((s) => s.antiRepetition);
  const updatePrefs = useReadingStore((s) => s.updatePrefs);
  const resetPrefs = useReadingStore((s) => s.resetPrefs);

  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors",
          open
            ? "border-primary/60 bg-primary/15 text-primary"
            : "border-border/80 bg-card/70 text-foreground hover:bg-accent",
        )}
        title="调节字号、主题、行距、版心与输出上限"
      >
        <Type size={13} />
        <span className="hidden md:inline">阅读排版</span>
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-1.5 w-[340px] rounded-2xl border border-border bg-popover/98 backdrop-blur-md shadow-2xl z-50 p-4 space-y-4 animate-stream-in">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-sm font-semibold text-foreground">阅读与视觉体验</div>
              <div className="text-[11px] text-muted-foreground">实时生效并自动保存</div>
            </div>
            <button
              type="button"
              onClick={resetPrefs}
              className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground px-2 py-1 rounded hover:bg-accent transition-colors"
              title="恢复默认排版"
            >
              <RotateCcw size={11} />
              恢复默认
            </button>
          </div>

          {/* 氛围主题 */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-muted-foreground">氛围主题</div>
            <div className="grid grid-cols-2 gap-2">
              {READING_THEMES.map((t) => {
                const active = theme === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => updatePrefs({ theme: t.id })}
                    className={cn(
                      "flex items-center gap-2.5 p-2 rounded-xl border text-left transition-all",
                      active
                        ? "border-primary bg-primary/12 shadow-xs"
                        : "border-border/70 bg-background/50 hover:bg-accent/60",
                    )}
                  >
                    <span
                      className="w-6 h-6 rounded-lg border border-white/15 shrink-0 flex items-center justify-center"
                      style={{ backgroundColor: t.swatch[0] }}
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-full"
                        style={{ backgroundColor: t.swatch[2] }}
                      />
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-foreground truncate">{t.name}</div>
                      <div className="text-[10px] text-muted-foreground truncate">{t.desc.split("·")[0]}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 字号 */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-muted-foreground">正文字号</span>
              <span className="text-primary font-mono">{fontSize}px</span>
            </div>
            <div className="grid grid-cols-5 gap-1.5">
              {FONT_SIZES.map((sz) => (
                <button
                  key={sz}
                  type="button"
                  onClick={() => updatePrefs({ fontSize: sz })}
                  className={cn(
                    "py-1.5 rounded-lg text-xs font-medium border transition-colors",
                    fontSize === sz
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border/70 bg-background/50 text-foreground hover:bg-accent",
                  )}
                >
                  {sz}
                </button>
              ))}
            </div>
          </div>

          {/* 行距 & 字体 */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-muted-foreground">行距</div>
              <div className="grid grid-cols-3 gap-1">
                {LINE_HEIGHTS.map((lh) => (
                  <button
                    key={lh.value}
                    type="button"
                    onClick={() => updatePrefs({ lineHeight: lh.value })}
                    className={cn(
                      "py-1 rounded-lg text-[11px] border transition-colors",
                      lineHeight === lh.value
                        ? "border-primary bg-primary/18 text-primary font-medium"
                        : "border-border/70 bg-background/50 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {lh.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-muted-foreground">字体</div>
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  onClick={() => updatePrefs({ fontFamily: "sans" })}
                  className={cn(
                    "py-1 rounded-lg text-[11px] border transition-colors",
                    fontFamily === "sans"
                      ? "border-primary bg-primary/18 text-primary font-medium"
                      : "border-border/70 bg-background/50 text-muted-foreground hover:text-foreground",
                  )}
                >
                  清晰黑体
                </button>
                <button
                  type="button"
                  onClick={() => updatePrefs({ fontFamily: "serif" })}
                  className={cn(
                    "py-1 rounded-lg text-[11px] border transition-colors font-serif",
                    fontFamily === "serif"
                      ? "border-primary bg-primary/18 text-primary font-medium"
                      : "border-border/70 bg-background/50 text-muted-foreground hover:text-foreground",
                  )}
                >
                  文学衬线
                </button>
              </div>
            </div>
          </div>

          {/* 版心宽度 */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-muted-foreground">PC 版心宽度</div>
            <div className="grid grid-cols-4 gap-1.5">
              {WIDTH_OPTIONS.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => updatePrefs({ contentWidth: w.id })}
                  className={cn(
                    "py-1 rounded-lg text-[11px] border transition-colors",
                    contentWidth === w.id
                      ? "border-primary bg-primary/18 text-primary font-medium"
                      : "border-border/70 bg-background/50 text-muted-foreground hover:text-foreground",
                  )}
                >
                  {w.label}
                </button>
              ))}
            </div>
          </div>

          {/* 单轮输出上限 */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-muted-foreground">单轮最大输出上限</span>
              <span className="text-muted-foreground font-mono">{maxOutputTokens} tok</span>
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {MAX_TOKEN_OPTIONS.map((tok) => (
                <button
                  key={tok}
                  type="button"
                  onClick={() => updatePrefs({ maxOutputTokens: tok })}
                  className={cn(
                    "py-1 rounded-lg text-[11px] font-mono border transition-colors",
                    maxOutputTokens === tok
                      ? "border-primary bg-primary/18 text-primary font-medium"
                      : "border-border/70 bg-background/50 text-muted-foreground hover:text-foreground",
                  )}
                >
                  {tok >= 1024 ? `${Math.round(tok / 1024)}K` : tok}
                </button>
              ))}
            </div>
          </div>

          {/* 沉浸阅读小开关 */}
          <div className="pt-2 border-t border-border/60 space-y-2">
            <label className="flex items-center justify-between text-xs cursor-pointer">
              <span className="text-foreground/90">对话引号高亮（“...” / 「...」）</span>
              <input
                type="checkbox"
                checked={highlightDialogue}
                onChange={(e) => updatePrefs({ highlightDialogue: e.target.checked })}
                className="accent-primary w-4 h-4 rounded"
              />
            </label>
            <label className="flex items-center justify-between text-xs cursor-pointer">
              <span className="text-foreground/90">角色立绘微光氛围背景</span>
              <input
                type="checkbox"
                checked={ambientBackdrop}
                onChange={(e) => updatePrefs({ ambientBackdrop: e.target.checked })}
                className="accent-primary w-4 h-4 rounded"
              />
            </label>
            <label
              className="flex items-center justify-between text-xs cursor-pointer"
              title="为本地/自定义模型自动启用重复惩罚、系统消息合并与流式复读熔断，防止“你问了/我没问”式死循环"
            >
              <span className="text-foreground/90">防复读保护（本地模型推荐）</span>
              <input
                type="checkbox"
                checked={antiRepetition}
                onChange={(e) => updatePrefs({ antiRepetition: e.target.checked })}
                className="accent-primary w-4 h-4 rounded"
              />
            </label>
          </div>
        </div>
      )}
    </div>
  );
}
