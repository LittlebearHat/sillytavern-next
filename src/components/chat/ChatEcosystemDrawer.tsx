"use client";

import { useState, useCallback } from "react";
import {
  X,
  StickyNote,
  FileText,
  Braces,
  Microscope,
  Sparkles,
  RefreshCw,
  Plus,
  Trash2,
  Save,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useChatStore } from "@/stores/chat-store";
import { useConnectionStore } from "@/lib/stores/connection-store";
import { resolveEffectiveBaseUrl } from "@/lib/ai/connection-utils";
import { useChatPresetStore } from "@/stores/chat-preset-store";
import { useWorldInfoStore } from "@/stores/worldinfo-store";
import { toast } from "@/stores/ui-store";
import { cn } from "@/lib/utils";

type DrawerTab = "note" | "summary" | "vars" | "inspector";

interface InspectorData {
  messages: Array<{ role: string; content: string; source?: string }>;
  sampling: Record<string, unknown>;
  inspection: {
    totalTokens: number;
    maxContext: number;
    trimmedMessages: number;
    segments: Array<{
      identifier: string;
      name: string;
      role: string;
      tokens: number;
      chars: number;
      preview: string;
    }>;
    regexTraces: Array<{ scriptId: string; scriptName: string; matched: boolean }>;
    activatedWorldInfoCount: number;
  } | null;
  activatedWorldInfo: Array<{
    uid: number;
    comment: string;
    key: string[];
    position: number;
    depth: number;
    order: number;
  }>;
}

interface ChatEcosystemDrawerProps {
  open: boolean;
  onClose: () => void;
  initialTab?: DrawerTab;
}

/**
 * 聊天页右侧生态工具抽屉：
 * 1. Author's Note（支持位置、深度、角色完整配置）
 * 2. 剧情摘要 / 记忆增强（一键 AI 总结 + 深度注入）
 * 3. 变量与 MVU 状态检视器（实时编辑 chat.metadata.variables）
 * 4. Prompt 透视调试器（dry-run 预览完整发送消息、Token 占用、命中世界书、正则追踪）
 */
export function ChatEcosystemDrawer({ open, onClose, initialTab = "note" }: ChatEcosystemDrawerProps) {
  const currentChat = useChatStore((s) => s.currentChat);
  if (!open) return null;
  const resetKey = `${currentChat?.id ?? "none"}-${JSON.stringify(currentChat?.metadata ?? {})}`;
  return <ChatEcosystemDrawerInner key={resetKey} onClose={onClose} initialTab={initialTab} />;
}

function ChatEcosystemDrawerInner({
  onClose,
  initialTab = "note",
}: {
  onClose: () => void;
  initialTab: DrawerTab;
}) {
  const [tab, setTab] = useState<DrawerTab>(initialTab);
  const currentChat = useChatStore((s) => s.currentChat);
  const currentCharacter = useChatStore((s) => s.currentCharacter);
  const { config } = useConnectionStore();
  const activePresetId = useChatPresetStore((s) => s.activeId);
  const wiSettings = useWorldInfoStore((s) => s.settings);

  const meta = currentChat?.metadata ?? {};

  // Author's Note 本地编辑态
  const [notePrompt, setNotePrompt] = useState(meta.note_prompt ?? "");
  const [notePosition, setNotePosition] = useState<number>(
    typeof meta.note_position === "number" ? meta.note_position : 1,
  );
  const [noteDepth, setNoteDepth] = useState<number>(
    typeof meta.note_depth === "number" ? meta.note_depth : 4,
  );
  const [noteRole, setNoteRole] = useState<number>(
    typeof meta.note_role === "number" ? meta.note_role : 0,
  );

  // Summary 状态
  const summaryExt =
    (meta.extensions?.summary as { enabled?: boolean; text?: string; depth?: number } | undefined) ?? {};
  const [summaryEnabled, setSummaryEnabled] = useState<boolean>(Boolean(summaryExt.enabled));
  const [summaryText, setSummaryText] = useState<string>(summaryExt.text ?? "");
  const [summaryDepth, setSummaryDepth] = useState<number>(
    typeof summaryExt.depth === "number" ? summaryExt.depth : 2,
  );
  const [summarizing, setSummarizing] = useState(false);

  // Variables 编辑态
  const [varsJson, setVarsJson] = useState(() => JSON.stringify(meta.variables ?? {}, null, 2));
  const [newVarKey, setNewVarKey] = useState("");
  const [newVarVal, setNewVarVal] = useState("");

  // Prompt Inspector
  const [inspecting, setInspecting] = useState(false);
  const [inspectData, setInspectData] = useState<InspectorData | null>(null);

  const persistMetadata = useCallback(
    async (patch: Record<string, unknown>, successMsg?: string) => {
      if (!currentChat?.id) return;
      const nextMeta = { ...(currentChat.metadata ?? {}), ...patch };
      useChatStore.setState((s) =>
        s.currentChat ? { currentChat: { ...s.currentChat, metadata: nextMeta } } : s,
      );
      const res = await fetch(`/api/chats/${currentChat.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ metadata: nextMeta }),
      });
      if (res.ok && successMsg) toast.success(successMsg);
    },
    [currentChat],
  );

  const runInspect = useCallback(async () => {
    if (!currentChat) return;
    setInspecting(true);
    try {
      const activeProvider = config.activeProviders[config.activeCategory] ?? "openai";
      const activeModel = config.selectedModels[activeProvider] ?? "gpt-4o";
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: currentChat.id,
          characterId: currentCharacter?.id,
          presetId: activePresetId ?? undefined,
          provider: activeProvider,
          model: activeModel,
          messages: currentChat.messages.map((m) => ({
            id: m.id,
            role: m.role,
            name: m.name,
            content: m.content,
            isUser: m.isUser,
            isSystem: m.isSystem,
            attachments: m.extra?.files,
          })),
          worldInfo: {
            globalBookIds: wiSettings.globalSelect ?? [],
            characterBookId: currentCharacter?.worldInfoBookId ?? undefined,
            chatBookIds: currentChat.metadata?.world_info_book_ids ?? [],
            settings: wiSettings as unknown as Record<string, unknown>,
          },
          inspectOnly: true,
        }),
      });
      if (res.ok) {
        setInspectData((await res.json()) as InspectorData);
      } else {
        toast.error("Prompt 透视失败");
      }
    } finally {
      setInspecting(false);
    }
  }, [currentChat, currentCharacter, config, activePresetId, wiSettings]);

  const handleSelectTab = (next: DrawerTab) => {
    setTab(next);
    if (next === "inspector") {
      void runInspect();
    }
  };

  const handleAutoSummarize = async () => {
    if (!currentChat) return;
    const activeProvider = config.activeProviders[config.activeCategory] ?? "openai";
    const activeModel = config.selectedModels[activeProvider] ?? "";
    if (!activeModel) {
      toast.warning("请先在设置中配置并选择模型");
      return;
    }
    setSummarizing(true);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: currentChat.id,
          characterId: currentCharacter?.id,
          provider: activeProvider,
          model: activeModel,
          customBaseURL: resolveEffectiveBaseUrl(activeProvider, config),
          messages: currentChat.messages.map((m) => ({
            role: m.role,
            content: m.content,
            isSystem: m.isSystem,
          })),
          generationType: "quiet",
          quietPrompt:
            "请用简洁、客观的中文总结以上对话的关键剧情、重要设定与人物关系变化（250字以内），直接输出摘要正文：",
          streamFormat: "text",
        }),
      });
      if (!res.ok) throw new Error("摘要生成失败");
      const text = (await res.text()).trim();
      setSummaryText(text);
      setSummaryEnabled(true);
      await persistMetadata(
        {
          extensions: {
            ...(meta.extensions ?? {}),
            summary: { enabled: true, text, depth: summaryDepth },
          },
        },
        "剧情摘要已生成并启用注入",
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "摘要生成失败");
    } finally {
      setSummarizing(false);
    }
  };

  const currentVars = (meta.variables as Record<string, unknown> | undefined) ?? {};

  return (
    <aside className="w-80 xl:w-96 shrink-0 border-l border-border bg-card/70 backdrop-blur-sm flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2.5 border-b border-border">
        <span className="text-xs font-semibold flex items-center gap-1.5">
          <Sparkles size={13} className="text-primary" />
          酒馆生态工具箱
        </span>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded hover:bg-accent text-muted-foreground hover:text-foreground"
        >
          <X size={14} />
        </button>
      </div>

      {/* Tabs */}
      <div className="grid grid-cols-4 border-b border-border text-[11px]">
        {(
          [
            { id: "note", label: "注释", icon: StickyNote },
            { id: "summary", label: "摘要", icon: FileText },
            { id: "vars", label: "变量", icon: Braces },
            { id: "inspector", label: "透视", icon: Microscope },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => handleSelectTab(item.id)}
            className={cn(
              "flex items-center justify-center gap-1 py-2 border-b-2 transition-colors",
              tab === item.id
                ? "border-primary text-primary font-medium bg-primary/5"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            <item.icon size={12} />
            {item.label}
          </button>
        ))}
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3 text-xs">
        {!currentChat ? (
          <div className="text-center text-muted-foreground py-12">请先选择一个会话</div>
        ) : tab === "note" ? (
          <div className="space-y-3">
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">
                Author&apos;s Note（作者注释）
              </label>
              <textarea
                rows={6}
                value={notePrompt}
                onChange={(e) => setNotePrompt(e.target.value)}
                placeholder="支持宏变量（如 {{char}} / {{user}} / {{getvar::hp}}），可精确控制注入深度与角色..."
                className="w-full rounded-md border border-input bg-background p-2 text-xs focus:border-primary focus:outline-none resize-y"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] text-muted-foreground mb-1">注入位置</label>
                <select
                  value={notePosition}
                  onChange={(e) => setNotePosition(Number(e.target.value))}
                  className="w-full rounded border border-input bg-background px-2 py-1 text-xs"
                >
                  <option value={1}>聊天深度</option>
                  <option value={0}>场景之前</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-muted-foreground mb-1">深度 Depth</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={noteDepth}
                  onChange={(e) => setNoteDepth(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full rounded border border-input bg-background px-2 py-1 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] text-muted-foreground mb-1">角色 Role</label>
                <select
                  value={noteRole}
                  onChange={(e) => setNoteRole(Number(e.target.value))}
                  className="w-full rounded border border-input bg-background px-2 py-1 text-xs"
                >
                  <option value={0}>System</option>
                  <option value={1}>User</option>
                  <option value={2}>Assistant</option>
                </select>
              </div>
            </div>
            <Button
              size="sm"
              className="w-full gap-1.5"
              onClick={() =>
                void persistMetadata(
                  {
                    note_prompt: notePrompt,
                    note_position: notePosition,
                    note_depth: noteDepth,
                    note_role: noteRole,
                  },
                  "作者注释已保存",
                )
              }
            >
              <Save size={13} />
              保存作者注释
            </Button>
          </div>
        ) : tab === "summary" ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={summaryEnabled}
                  onChange={(e) => setSummaryEnabled(e.target.checked)}
                />
                <span className="font-medium">启用摘要自动注入</span>
              </label>
              <Button
                size="sm"
                variant="outline"
                disabled={summarizing}
                onClick={handleAutoSummarize}
                className="h-7 text-xs gap-1"
              >
                <Sparkles size={12} className={summarizing ? "animate-spin" : ""} />
                {summarizing ? "总结中..." : "AI 一键总结"}
              </Button>
            </div>
            <div>
              <label className="block text-[11px] text-muted-foreground mb-1">注入深度 (Depth)</label>
              <input
                type="number"
                min={0}
                max={50}
                value={summaryDepth}
                onChange={(e) => setSummaryDepth(Math.max(0, Number(e.target.value) || 0))}
                className="w-24 rounded border border-input bg-background px-2 py-1 text-xs"
              />
            </div>
            <textarea
              rows={8}
              value={summaryText}
              onChange={(e) => setSummaryText(e.target.value)}
              placeholder="点击「AI 一键总结」或手动编写剧情摘要..."
              className="w-full rounded-md border border-input bg-background p-2 text-xs focus:border-primary focus:outline-none resize-y"
            />
            <Button
              size="sm"
              className="w-full gap-1.5"
              onClick={() =>
                void persistMetadata(
                  {
                    extensions: {
                      ...(meta.extensions ?? {}),
                      summary: { enabled: summaryEnabled, text: summaryText, depth: summaryDepth },
                    },
                  },
                  "摘要配置已保存",
                )
              }
            >
              <Save size={13} />
              保存摘要设置
            </Button>
          </div>
        ) : tab === "vars" ? (
          <div className="space-y-3">
            <div className="text-[11px] text-muted-foreground">
              与 <code className="text-primary">{`{{getvar::key}}`}</code>、STscript、以及类脑 MVU 状态栏卡片实时双向同步。
            </div>
            {/* 快速新增键值 */}
            <div className="flex gap-1.5">
              <input
                value={newVarKey}
                onChange={(e) => setNewVarKey(e.target.value)}
                placeholder="键名 (如 hp)"
                className="w-28 rounded border border-input bg-background px-2 py-1 text-xs"
              />
              <input
                value={newVarVal}
                onChange={(e) => setNewVarVal(e.target.value)}
                placeholder="值"
                className="flex-1 rounded border border-input bg-background px-2 py-1 text-xs"
              />
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2"
                onClick={() => {
                  if (!newVarKey.trim()) return;
                  const next = { ...currentVars, [newVarKey.trim()]: newVarVal };
                  setNewVarKey("");
                  setNewVarVal("");
                  void persistMetadata({ variables: next }, "变量已添加");
                }}
              >
                <Plus size={12} />
              </Button>
            </div>
            {/* 列表速览 */}
            {Object.keys(currentVars).length > 0 && (
              <div className="space-y-1 max-h-40 overflow-y-auto border border-border/60 rounded p-1.5 bg-background/40">
                {Object.entries(currentVars).map(([k, v]) => (
                  <div key={k} className="flex items-center justify-between gap-2 px-1.5 py-1 rounded hover:bg-accent/40">
                    <span className="font-mono text-primary truncate">{k}</span>
                    <span className="truncate text-muted-foreground flex-1 text-right">
                      {typeof v === "object" ? JSON.stringify(v) : String(v)}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const next = { ...currentVars };
                        delete next[k];
                        void persistMetadata({ variables: next }, `已删除变量 ${k}`);
                      }}
                      className="text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {/* 原始 JSON 编辑器（支持编辑嵌套 MVU stat_data 对象） */}
            <div>
              <label className="block text-[11px] text-muted-foreground mb-1">JSON 原始编辑</label>
              <textarea
                rows={8}
                value={varsJson}
                onChange={(e) => setVarsJson(e.target.value)}
                className="w-full font-mono text-[11px] rounded-md border border-input bg-background p-2 focus:border-primary focus:outline-none"
              />
            </div>
            <Button
              size="sm"
              className="w-full gap-1.5"
              onClick={() => {
                try {
                  const parsed = JSON.parse(varsJson);
                  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                    throw new Error("必须是 JSON 对象");
                  }
                  void persistMetadata({ variables: parsed }, "变量 JSON 已保存");
                } catch (e) {
                  toast.error(`JSON 格式错误: ${(e as Error).message}`);
                }
              }}
            >
              <Save size={13} />
              应用 JSON 变量
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">实时 Dry-Run 组装预览</span>
              <Button size="sm" variant="outline" className="h-7 text-xs gap-1" onClick={runInspect} disabled={inspecting}>
                <RefreshCw size={11} className={inspecting ? "animate-spin" : ""} />
                刷新
              </Button>
            </div>
            {inspectData?.inspection && (
              <>
                <div className="rounded-md border border-border bg-background/60 p-2.5 space-y-1.5">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">总估算 Token</span>
                    <span className="font-mono font-semibold text-primary">
                      {inspectData.inspection.totalTokens.toLocaleString()} /{" "}
                      {inspectData.inspection.maxContext.toLocaleString()}
                    </span>
                  </div>
                  <div className="w-full h-1.5 bg-muted rounded-full overflow-hidden">
                    <div
                      className="h-full bg-primary transition-all"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round(
                            (inspectData.inspection.totalTokens /
                              Math.max(1, inspectData.inspection.maxContext)) *
                              100,
                          ),
                        )}%`,
                      }}
                    />
                  </div>
                  <div className="flex justify-between text-[11px] text-muted-foreground">
                    <span>命中世界书: {inspectData.inspection.activatedWorldInfoCount} 条</span>
                    <span>裁剪旧消息: {inspectData.inspection.trimmedMessages} 条</span>
                  </div>
                  {inspectData.inspection.regexTraces.length > 0 && (
                    <div className="text-[11px] text-emerald-400">
                      Prompt 正则触发: {inspectData.inspection.regexTraces.map((t) => t.scriptName).join(", ")}
                    </div>
                  )}
                </div>

                {inspectData.activatedWorldInfo.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-muted-foreground">已激活世界书词条</div>
                    {inspectData.activatedWorldInfo.map((w, i) => (
                      <div key={i} className="rounded border border-border/60 bg-background/40 px-2 py-1 text-[11px]">
                        <span className="font-medium text-amber-400">{w.comment || `UID #${w.uid}`}</span>
                        <span className="ml-2 text-muted-foreground">pos:{w.position} · order:{w.order}</span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-muted-foreground">
                    最终消息序列 ({inspectData.messages.length} 条)
                  </div>
                  {inspectData.messages.map((m, idx) => (
                    <details
                      key={idx}
                      className="rounded border border-border/70 bg-background/50 px-2 py-1.5"
                    >
                      <summary className="cursor-pointer flex items-center justify-between gap-2 text-[11px]">
                        <span className="flex items-center gap-1.5 truncate">
                          <span
                            className={cn(
                              "px-1 py-0.5 rounded text-[10px] font-mono uppercase",
                              m.role === "system"
                                ? "bg-purple-500/20 text-purple-300"
                                : m.role === "user"
                                  ? "bg-blue-500/20 text-blue-300"
                                  : "bg-emerald-500/20 text-emerald-300",
                            )}
                          >
                            {m.role}
                          </span>
                          <span className="truncate font-medium">{m.source || `#${idx}`}</span>
                        </span>
                        <span className="text-muted-foreground font-mono shrink-0">
                          ~{inspectData.inspection?.segments[idx]?.tokens ?? 0} tk
                        </span>
                      </summary>
                      <pre className="mt-1.5 pt-1.5 border-t border-border/50 whitespace-pre-wrap break-words font-mono text-[10.5px] text-foreground/80 max-h-48 overflow-y-auto">
                        {m.content}
                      </pre>
                    </details>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
