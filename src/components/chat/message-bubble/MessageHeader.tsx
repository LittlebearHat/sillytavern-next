"use client";

import { Ghost } from "lucide-react";
import type { ChatMessage } from "@/types";
import { cn } from "@/lib/utils";
import { MessageButtons, type MessageButtonsProps } from "./MessageButtons";

export interface MessageHeaderProps {
  message: ChatMessage;
  /** 是否最新一条 */
  isLast?: boolean;
  /** 生成中 */
  generating?: boolean;
  /** 当前是否处于编辑模式（编辑模式下 buttons 隐藏） */
  editing?: boolean;
  /** 操作按钮回调（透传给 MessageButtons） */
  buttons?: Omit<MessageButtonsProps, "isLast" | "generating" | "hidden">;
  className?: string;
}

function formatTimestamp(input?: string): string {
  if (!input) return "";
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return input;
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/**
 * 消息卡顶部横条：醒目角色名 + 弱化元信息（悬浮清晰） + 操作按钮组
 */
export function MessageHeader({
  message,
  isLast,
  generating,
  editing,
  buttons,
  className,
}: MessageHeaderProps) {
  const isUser = message.isUser || message.role === "user";
  const ts = formatTimestamp(message.sendDate ?? message.createdAt?.toISOString?.());
  const tokenCount = message.extra?.token_count;
  const model = message.extra?.model;
  const api = message.extra?.api;
  const ttftMs = message.extra?.time_to_first_token;
  const reasoningDuration = message.extra?.reasoning_duration;

  return (
    <div
      className={cn(
        "flex items-center justify-between gap-2 mb-2.5",
        className,
      )}
    >
      <div className="flex items-baseline gap-2 flex-1 min-w-0">
        <span
          className={cn(
            "text-[15px] font-semibold tracking-tight truncate",
            isUser ? "text-primary" : "text-foreground",
          )}
        >
          {message.name}
        </span>
        {message.isSystem && (
          <span
            title="此消息对 AI 不可见"
            className="shrink-0 inline-flex items-center gap-0.5 text-[11px] text-muted-foreground"
            aria-label="此消息对 AI 不可见"
          >
            <Ghost size={12} />
            <span>已隐藏</span>
          </span>
        )}
        {ts && (
          <span
            className="text-[11px] text-muted-foreground/55 group-hover/mes:text-muted-foreground/85 transition-colors shrink-0"
            title={message.sendDate ?? ts}
          >
            {ts}
          </span>
        )}
        {/* 遥测元信息：默认静默弱化，悬停卡片时清晰展示，避免阅读分心 */}
        <span className="hidden sm:flex items-center gap-2 ml-auto text-[11px] text-muted-foreground/40 group-hover/mes:text-muted-foreground/85 transition-opacity truncate">
          {typeof tokenCount === "number" && tokenCount > 0 && (
            <span title="输出 Token 数">{tokenCount} tok</span>
          )}
          {typeof ttftMs === "number" && ttftMs > 0 && (
            <span title="首字延迟">⏱ {(ttftMs / 1000).toFixed(1)}s</span>
          )}
          {typeof reasoningDuration === "number" && reasoningDuration > 0 && (
            <span title="思考耗时">🧠 {(reasoningDuration / 1000).toFixed(1)}s</span>
          )}
          {model && (
            <span className="font-mono truncate max-w-[140px]" title={`${api ? api + " · " : ""}${model}`}>
              {model}
            </span>
          )}
        </span>
      </div>
      {!editing && buttons && (
        <MessageButtons
          {...buttons}
          isLast={isLast}
          generating={generating}
          hidden={message.isSystem}
        />
      )}
    </div>
  );
}
