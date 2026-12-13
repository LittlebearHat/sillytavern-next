"use client";

import Link from "next/link";
import { BookOpen, Maximize2, Pencil, Sparkles, Tag, X } from "lucide-react";
import type { Character } from "@/types";
import { useReadingStore } from "@/stores/reading-store";

interface CharacterStagePanelProps {
  character: Character;
  activeModel?: string;
  onClose: () => void;
}

function resolvePortraitUrl(src?: string | null): string | null {
  if (!src || src === "none") return null;
  if (src.startsWith("data:") || src.startsWith("http") || src.startsWith("/")) return src;
  return `/api/characters/avatar/${src}`;
}

/**
 * PC 宽屏右侧「角色立绘伴读栏」：
 * 展示高质感竖版角色立绘（点击灯箱放大）、角色标签、世界设定摘要与当前生成模式状态，
 * 让文字游戏在宽屏 PC 上更有 Galgame / 互动小说剧场感。
 */
export function CharacterStagePanel({
  character,
  activeModel,
  onClose,
}: CharacterStagePanelProps) {
  const openPortraitLightbox = useReadingStore((s) => s.openPortraitLightbox);
  const thinkingMode = useReadingStore((s) => s.thinkingMode);
  const maxOutputTokens = useReadingStore((s) => s.maxOutputTokens);

  const portraitUrl = resolvePortraitUrl(character.avatar);
  const tags = Array.isArray(character.tags) ? character.tags.slice(0, 8) : [];
  const synopsis =
    character.creatorNotes?.trim() ||
    character.scenario?.trim() ||
    character.description?.trim() ||
    "";

  const thinkingBadge =
    thinkingMode === "off"
      ? "纯剧情 · 关思考"
      : thinkingMode === "auto"
        ? "思考 · 跟随模型"
        : `深度思考 · ${thinkingMode}`;

  return (
    <aside className="hidden xl:flex w-[290px] 2xl:w-[320px] shrink-0 border-l border-border/70 bg-card/55 backdrop-blur-md flex-col h-full overflow-hidden">
      {/* 顶栏 */}
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-border/60 shrink-0">
        <span className="text-xs font-semibold text-foreground/90 flex items-center gap-1.5">
          <Sparkles size={13} className="text-primary" />
          角色剧场
        </span>
        <div className="flex items-center gap-1">
          <Link
            href={`/characters/${character.id}`}
            className="p-1.5 rounded-md hover:bg-accent text-muted-foreground hover:text-foreground transition-colors"
            title="编辑角色卡设定"
          >
            <Pencil size={13} />
          </Link>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md hover:bg-accent text-muted-foreground hover:text-foreground transition-colors"
            title="收起角色剧场栏"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* 内容滚动区 */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* 竖版高清角色立绘卡 */}
        <div className="relative group rounded-2xl overflow-hidden border border-border/70 bg-muted/40 shadow-lg aspect-[3/4]">
          {portraitUrl ? (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={portraitUrl}
                alt={character.name}
                onClick={() => openPortraitLightbox(portraitUrl, character.name)}
                className="w-full h-full object-cover object-top cursor-zoom-in group-hover:scale-[1.03] transition-transform duration-500"
              />
              <button
                type="button"
                onClick={() => openPortraitLightbox(portraitUrl, character.name)}
                className="absolute top-2.5 right-2.5 p-1.5 rounded-lg bg-black/45 text-white/90 opacity-0 group-hover:opacity-100 hover:bg-black/65 transition-all backdrop-blur-sm"
                title="点击放大查看高清立绘"
              >
                <Maximize2 size={14} />
              </button>
            </>
          ) : (
            <div className="w-full h-full flex items-center justify-center text-5xl font-bold text-primary/40">
              {character.name?.[0] ?? "?"}
            </div>
          )}
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent p-3.5 pt-10 pointer-events-none">
            <div className="text-base font-bold text-white tracking-tight truncate">
              {character.name}
            </div>
            {character.creator && (
              <div className="text-[11px] text-white/70 truncate mt-0.5">
                by {character.creator}
              </div>
            )}
          </div>
        </div>

        {/* 生成状态摘要 */}
        <div className="rounded-xl border border-border/70 bg-background/45 p-3 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">当前模型</span>
            <span className="font-mono text-foreground truncate max-w-[160px]">
              {activeModel || "未选择"}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">生成策略</span>
            <span className="text-primary font-medium">{thinkingBadge}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">输出上限</span>
            <span className="font-mono text-foreground/90">{maxOutputTokens} tokens</span>
          </div>
        </div>

        {/* 标签 */}
        {tags.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-muted-foreground flex items-center gap-1">
              <Tag size={11} />
              角色标签
            </div>
            <div className="flex flex-wrap gap-1.5">
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="px-2 py-0.5 rounded-full text-[11px] bg-secondary/80 text-secondary-foreground border border-border/60"
                >
                  {tag}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* 作者说明 / 场景简介 */}
        {synopsis && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-muted-foreground flex items-center gap-1">
              <BookOpen size={11} />
              简介 / 玩法说明
            </div>
            <div className="rounded-xl border border-border/60 bg-background/40 p-3 text-xs text-muted-foreground leading-relaxed max-h-52 overflow-y-auto whitespace-pre-wrap break-words">
              {synopsis.slice(0, 600)}
              {synopsis.length > 600 ? "…" : ""}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
