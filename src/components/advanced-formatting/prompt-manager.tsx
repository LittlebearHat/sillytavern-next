"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { GripVertical, Eye, EyeOff, LayoutList, Save, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useChatPresetStore } from "@/stores/chat-preset-store";
import {
  BUILTIN_PROMPT_MARKERS,
  getEffectivePromptOrder,
  setEffectivePromptOrder,
} from "@/lib/chat-completion/preset";
import { toast } from "@/stores/ui-store";

function estimateTokens(text?: string): number {
  if (!text) return 0;
  const chinese = text.match(/[\u4e00-\u9fff]/g)?.length ?? 0;
  const other = text.length - chinese;
  return Math.ceil(chinese / 1.5 + other / 4);
}

/**
 * 真实接入 Chat Completion Preset 持久化状态的 Prompt Manager
 * （同步联动 /presets 完整编辑器与 /api/chat 实际组装链路）
 */
export function PromptManager() {
  const { presets, activeId, current, dirty, loadAll, replaceCurrent, saveCurrent } =
    useChatPresetStore();
  const dragRef = useRef<{ fromIdx: number | null }>({ fromIdx: null });

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const activePreset = presets.find((p) => p.id === activeId);
  const promptMap = new Map(current.prompts.map((p) => [p.identifier, p]));
  const order = getEffectivePromptOrder(current);

  const toggleSegment = (identifier: string) => {
    const next = order.map((o) =>
      o.identifier === identifier ? { ...o, enabled: !o.enabled } : o,
    );
    replaceCurrent(setEffectivePromptOrder(current, next));
  };

  const handleDrop = (toIdx: number) => {
    const fromIdx = dragRef.current.fromIdx;
    dragRef.current.fromIdx = null;
    if (fromIdx === null || fromIdx === toIdx) return;
    const next = [...order];
    const [removed] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, removed);
    replaceCurrent(setEffectivePromptOrder(current, next));
  };

  const totalTokens = order
    .filter((o) => o.enabled)
    .reduce((sum, o) => sum + estimateTokens(promptMap.get(o.identifier)?.content), 0);

  return (
    <div className="border border-border rounded-lg bg-card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-border bg-muted/30">
        <div className="flex items-center gap-2">
          <LayoutList size={16} className="text-primary" />
          <h3 className="text-sm font-semibold">
            Prompt Manager · {activePreset?.name ?? "Default"}
          </h3>
          <span className="text-[10px] text-muted-foreground bg-muted px-1.5 py-0.5 rounded">
            {order.filter((s) => s.enabled).length}/{order.length} 段 · ~{totalTokens} tokens
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/presets"
            className="text-xs text-primary hover:underline flex items-center gap-1"
          >
            完整预设编辑器 <ExternalLink size={11} />
          </Link>
          <Button
            size="sm"
            className="h-7 text-xs gap-1"
            disabled={!dirty}
            onClick={async () => {
              const ok = await saveCurrent();
              if (ok) toast.success("Prompt 顺序已保存到当前对话预设");
            }}
          >
            <Save size={12} /> {dirty ? "保存 *" : "已保存"}
          </Button>
        </div>
      </div>

      <div className="divide-y divide-border">
        {order.map((seg, idx) => {
          const item = promptMap.get(seg.identifier);
          if (!item) return null;
          const isMarker = Boolean(item.marker || BUILTIN_PROMPT_MARKERS.has(item.identifier));
          return (
            <div
              key={seg.identifier}
              draggable
              onDragStart={() => { dragRef.current.fromIdx = idx; }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => handleDrop(idx)}
              className={cn(
                "flex items-center gap-2 px-3 py-2 transition-colors",
                !seg.enabled && "opacity-40",
                "hover:bg-muted/30",
              )}
            >
              <div className="cursor-grab active:cursor-grabbing text-muted-foreground hover:text-foreground">
                <GripVertical size={14} />
              </div>
              <span className="text-[10px] text-muted-foreground font-mono w-5 text-right shrink-0">
                {idx + 1}
              </span>
              <div className="flex-1 min-w-0 flex items-center gap-2">
                <span className="text-sm font-medium truncate">{item.name}</span>
                <code className="text-[10px] text-muted-foreground bg-muted px-1 py-0.5 rounded font-mono">
                  {isMarker ? "MARKER" : item.injection_position === 1 ? `@D${item.injection_depth ?? 4}` : item.role ?? "system"}
                </code>
                {!isMarker && item.content && (
                  <span className="text-[10px] text-muted-foreground">
                    ~{estimateTokens(item.content)} tk
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => toggleSegment(seg.identifier)}
                className={cn(
                  "p-1 transition-colors",
                  seg.enabled ? "text-primary hover:text-primary/70" : "text-muted-foreground hover:text-foreground",
                )}
                title={seg.enabled ? "禁用" : "启用"}
              >
                {seg.enabled ? <Eye size={13} /> : <EyeOff size={13} />}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
