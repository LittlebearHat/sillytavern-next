"use client";

import { useMemo } from "react";
import { Zap } from "lucide-react";
import { useQuickReplyStore } from "@/stores/quick-reply-store";
import { useExtensionStore } from "@/stores/extension-store";
import type { QuickReplyEntry } from "@/types/quick-replies";

interface QuickReplyBarProps {
  characterId?: string | null;
  disabled?: boolean;
  onExecute: (entry: QuickReplyEntry) => void;
}

/** 聊天输入框上方的 Quick Replies 快捷按钮栏 */
export function QuickReplyBar({ characterId, disabled, onExecute }: QuickReplyBarProps) {
  const sets = useQuickReplyStore((s) => s.sets);
  const qrEnabled = useExtensionStore((s) => s.isEnabled("quick-replies"));

  const visibleEntries = useMemo(() => {
    if (!qrEnabled) return [];
    const list: Array<{ setName: string; entry: QuickReplyEntry }> = [];
    for (const set of sets) {
      if (!set.enabled) continue;
      if (!set.isGlobal && set.characterId && set.characterId !== characterId) continue;
      for (const entry of set.entries) {
        if (entry.isHidden || !entry.label) continue;
        list.push({ setName: set.name, entry });
      }
    }
    return list;
  }, [sets, characterId, qrEnabled]);

  if (visibleEntries.length === 0) return null;

  return (
    <div className="flex items-center gap-1.5 pb-2 overflow-x-auto scrollbar-thin">
      <span className="text-[10px] text-muted-foreground flex items-center gap-1 shrink-0 select-none">
        <Zap size={11} className="text-primary" />
        快捷回复
      </span>
      {visibleEntries.map(({ setName, entry }, i) => (
        <button
          key={`${setName}-${entry.id}-${i}`}
          type="button"
          disabled={disabled}
          onClick={() => onExecute(entry)}
          title={entry.title || entry.message}
          className="shrink-0 rounded-full border border-border/80 bg-card/80 hover:bg-accent hover:border-primary/40 px-2.5 py-0.5 text-xs text-foreground/90 transition-colors disabled:opacity-40"
        >
          {entry.label}
        </button>
      ))}
    </div>
  );
}
