"use client";

import { useState } from "react";
import type { ChatMessage, Character } from "@/types";
import { cn } from "@/lib/utils";
import { useReadingStore } from "@/stores/reading-store";
import { MessageHeader } from "./MessageHeader";
import { MessageBody } from "./MessageBody";
import { MessageReasoning } from "./MessageReasoning";
import { MessageEditor } from "./MessageEditor";
import { SwipeArrows } from "./SwipeArrows";
import { SwipePicker } from "./SwipePicker";
import type { MessageButtonsProps } from "./MessageButtons";
import type { SlashCommandContext } from "@/lib/slash-commands/engine";

export interface MessageBubbleProps {
  message: ChatMessage;
  /** 当前会话角色（用于头像 fallback 与角色局部正则） */
  character?: Character | null;
  /** 消息深度（0 = 最新一条） */
  depth?: number;
  /** 透传给 Tavern Helper 前端卡片的斜杠命令上下文 */
  slashContext?: SlashCommandContext;
  /** 是否流式生成中 */
  streaming?: boolean;
  /** 是否最后一条（用于决定是否显示重生成 / Swipe 箭头 / 截断续写） */
  isLast?: boolean;
  /** 是否整个会话正在生成 */
  generating?: boolean;
  onContinue?: () => void;
  onSwipePrev?: () => void;
  onSwipeNext?: () => void;
  onSwipeOverflow?: () => void;
  onSwipeDelete?: (index: number) => void;
  onSwipeSelect?: (index: number) => void;
  onCopy?: () => void;
  onEdit?: (next: string) => void | Promise<void>;
  onDelete?: () => void;
  onToggleHide?: () => void;
  onRegenerate?: (e?: React.MouseEvent) => void;
  onCreateBranch?: () => void;
  onCreateBookmark?: () => void;
  onRemoveBookmark?: () => void;
  onTranslate?: () => void;
  onNarrate?: () => void;
  onGenerateImage?: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onAddReasoning?: () => void;
  highlightText?: string;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: () => void;
  className?: string;
}

/**
 * 沉浸式小说 / 文字游戏消息卡：
 * - 角色/旁白消息采用宽适阅读卡（rp-story-card），支持可缩放字号/行距/版心与高清头像灯箱预览
 * - 玩家行动消息采用暖色左强调线行动条（rp-user-card），与剧情正文形成清晰节奏层次
 */
export function MessageBubble({
  message,
  character,
  depth = 0,
  slashContext,
  streaming,
  isLast,
  generating,
  onContinue,
  onSwipePrev,
  onSwipeNext,
  onSwipeOverflow,
  onSwipeDelete,
  onSwipeSelect,
  onCopy,
  onEdit,
  onDelete,
  onToggleHide,
  onRegenerate,
  onCreateBranch,
  onCreateBookmark,
  onRemoveBookmark,
  onTranslate,
  onNarrate,
  onGenerateImage,
  onMoveUp,
  onMoveDown,
  onAddReasoning,
  highlightText,
  selectable,
  selected,
  onToggleSelect,
  className,
}: MessageBubbleProps) {
  const [editing, setEditing] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const openPortraitLightbox = useReadingStore((s) => s.openPortraitLightbox);

  const isUser = message.isUser || message.role === "user";
  const isSys = message.isSystem;
  const swipes = message.swipes ?? [];
  const swipeId = message.swipeId ?? 0;
  const total = Math.max(swipes.length, 1);

  const avatarSrc = message.forceAvatar || (!isUser ? character?.avatar ?? null : null);
  const initial = (message.name?.[0] ?? (isUser ? "U" : character?.name?.[0] ?? "A")).toUpperCase();
  const isBookmarked = !!message.bookmarkLink;

  const buttons: MessageButtonsProps = {
    onCopy,
    onEdit: onEdit ? () => setEditing(true) : undefined,
    onDelete,
    onToggleHide,
    onRegenerate,
    onCreateBranch,
    onCreateBookmark,
    onRemoveBookmark,
    onTranslate,
    onNarrate,
    onGenerateImage,
    bookmarked: isBookmarked,
  };

  return (
    <div
      data-mesid={message.id}
      data-is-user={isUser ? "true" : "false"}
      data-is-system={isSys ? "true" : "false"}
      style={{ maxWidth: "var(--rp-max-width, 920px)" }}
      className={cn(
        "group/mes relative mx-auto flex gap-3.5 sm:gap-4 rounded-2xl border transition-all duration-150",
        isUser
          ? "rp-user-card border-l-[3px] border-l-primary/80 px-4 sm:px-5 py-3.5"
          : "rp-story-card px-4 sm:px-7 py-5 shadow-sm backdrop-blur-md",
        isSys && "opacity-55 border-dashed",
        isBookmarked && "ring-1 ring-primary/50",
        className,
      )}
    >
      {/* Avatar / 多选 Checkbox */}
      <div className="shrink-0 flex flex-col items-center gap-1 pt-0.5">
        {selectable ? (
          <button
            type="button"
            onClick={onToggleSelect}
            className={cn(
              "w-10 h-10 rounded-xl border-2 flex items-center justify-center transition-colors",
              selected
                ? "bg-primary border-primary text-primary-foreground"
                : "border-muted-foreground/40 hover:border-primary",
            )}
          >
            {selected && <span className="text-sm font-bold">✓</span>}
          </button>
        ) : (
          <Avatar
            src={avatarSrc}
            initial={initial}
            isUser={isUser}
            name={message.name || character?.name}
            onZoom={openPortraitLightbox}
          />
        )}
      </div>

      {/* 左 swipe（仅非用户、最后一条、且 swipes>1） */}
      {!isUser && isLast && total > 1 && (
        <SwipeArrows
          activeIndex={swipeId}
          total={total}
          side="left"
          disabled={generating}
          onPrev={onSwipePrev}
        />
      )}

      {/* 主体 */}
      <div className="flex-1 min-w-0">
        <MessageHeader
          message={message}
          isLast={isLast}
          generating={generating}
          editing={editing}
          buttons={buttons}
        />
        {message.extra?.reasoning && (
          <MessageReasoning
            reasoning={message.extra.reasoning}
            durationMs={message.extra.reasoning_duration}
            streaming={streaming && !message.content}
          />
        )}
        {editing && onEdit ? (
          <MessageEditor
            initialValue={message.content}
            onSave={async (next) => {
              await onEdit(next);
              setEditing(false);
            }}
            onCancel={() => setEditing(false)}
            onCopy={onCopy}
            onMoveUp={onMoveUp}
            onMoveDown={onMoveDown}
            onAddReasoning={onAddReasoning}
            onDelete={
              onDelete
                ? () => {
                    setEditing(false);
                    onDelete();
                  }
                : undefined
            }
          />
        ) : (
          <MessageBody
            message={message}
            character={character}
            depth={depth}
            streaming={streaming}
            isLast={isLast}
            generating={generating}
            onContinue={onContinue}
            onRegenerate={onRegenerate ? () => onRegenerate() : undefined}
            highlightText={highlightText}
            slashContext={slashContext}
          />
        )}
      </div>

      {/* 右 swipe（仅非用户、最后一条） */}
      {!isUser && isLast && (
        <div className="relative shrink-0">
          <SwipeArrows
            activeIndex={swipeId}
            total={total}
            side="right"
            disabled={generating}
            onNext={onSwipeNext}
            onOverflow={onSwipeOverflow}
            onCounterClick={total > 1 ? () => setPickerOpen((v) => !v) : undefined}
          />
          <SwipePicker
            open={pickerOpen}
            swipes={swipes}
            activeIndex={swipeId}
            onSelect={(i) => onSwipeSelect?.(i)}
            onDelete={onSwipeDelete}
            onClose={() => setPickerOpen(false)}
          />
        </div>
      )}
    </div>
  );
}

function Avatar({
  src,
  initial,
  isUser,
  name,
  onZoom,
}: {
  src?: string | null;
  initial: string;
  isUser: boolean;
  name?: string;
  onZoom: (url: string, name?: string) => void;
}) {
  const url = normalizeAvatarUrl(src);
  if (url) {
    return (
      <button
        type="button"
        onClick={() => onZoom(url, name)}
        className="group/av relative block rounded-xl overflow-hidden ring-1 ring-primary/25 hover:ring-primary/70 shadow-sm transition-all cursor-zoom-in shrink-0"
        title="点击查看高清立绘"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={url}
          alt={initial}
          className="w-11 h-11 object-cover group-hover/av:scale-105 transition-transform duration-200"
          onError={(e) => {
            (e.currentTarget as HTMLImageElement).style.display = "none";
          }}
        />
      </button>
    );
  }
  return (
    <div
      className={cn(
        "w-10 h-10 rounded-xl flex items-center justify-center text-sm font-semibold ring-1 shadow-xs shrink-0",
        isUser
          ? "bg-primary/20 text-primary ring-primary/35"
          : "bg-secondary text-secondary-foreground ring-border",
      )}
    >
      {initial}
    </div>
  );
}

function normalizeAvatarUrl(src?: string | null): string | undefined {
  if (!src) return undefined;
  if (src.startsWith("data:") || src.startsWith("http") || src.startsWith("/")) {
    return src;
  }
  return `/api/characters/avatar/${src}`;
}
