"use client";

import { useState } from "react";
import { Brain, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { MarkdownRenderer } from "@/components/chat/markdown/MarkdownRenderer";

export interface MessageReasoningProps {
  reasoning?: string;
  durationMs?: number;
  /** 是否流式中 */
  streaming?: boolean;
  /** 默认折叠状态 */
  defaultOpen?: boolean;
  className?: string;
}

function formatDuration(ms?: number): string {
  if (!ms || ms <= 0) return "已记录思考过程";
  const sec = ms / 1000;
  if (sec < 60) return `思考过程 · ${sec.toFixed(1)}s`;
  const min = Math.floor(sec / 60);
  const rem = (sec - min * 60).toFixed(0);
  return `思考过程 · ${min}m ${rem}s`;
}

/**
 * 推理（Reasoning）折叠块：流式中展开，正文开始后默认收起，避免抢占小说阅读视线。
 */
export function MessageReasoning({
  reasoning,
  durationMs,
  streaming,
  defaultOpen,
  className,
}: MessageReasoningProps) {
  const [open, setOpen] = useState<boolean>(defaultOpen ?? !!streaming);
  if (!reasoning?.trim()) return null;

  return (
    <details
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
      className={cn(
        "group rounded-xl border border-border/55 bg-muted/25 px-3 py-2 text-xs mb-3",
        className,
      )}
    >
      <summary className="flex items-center gap-1.5 cursor-pointer select-none list-none text-muted-foreground hover:text-foreground transition-colors">
        <Brain size={13} className={cn("text-primary/80", streaming && "animate-pulse")} />
        <span className="flex-1 font-medium">
          {streaming ? "正在深度思考…" : formatDuration(durationMs)}
        </span>
        <ChevronDown
          size={13}
          className={cn("transition-transform", open && "rotate-180")}
        />
      </summary>
      <div className="mt-2 pt-2 border-t border-border/40 text-muted-foreground max-h-72 overflow-y-auto pr-1">
        <MarkdownRenderer content={reasoning} compact />
      </div>
    </details>
  );
}
