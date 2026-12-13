"use client";

import { useEffect, useRef, useState } from "react";
import {
  Layers,
  Upload,
  Download,
  Plus,
  Trash2,
  Save,
  GripVertical,
  Eye,
  EyeOff,
  ChevronDown,
  ChevronUp,
  ArrowUp,
  ArrowDown,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { BackButton } from "@/components/ui/back-button";
import { useChatPresetStore } from "@/stores/chat-preset-store";
import {
  BUILTIN_PROMPT_MARKERS,
  getEffectivePromptOrder,
  setEffectivePromptOrder,
  type ChatCompletionPromptItem,
  type PromptPostProcessingMode,
} from "@/lib/chat-completion/preset";
import { toast, useUiStore } from "@/stores/ui-store";
import { cn } from "@/lib/utils";

function estimateTk(text?: string): number {
  if (!text) return 0;
  let total = 0;
  for (const ch of text) total += /[\u4e00-\u9fff]/.test(ch) ? 1 : 0.25;
  return Math.ceil(total);
}

export default function ChatPresetsPage() {
  const {
    presets,
    activeId,
    current,
    dirty,
    loadAll,
    selectPreset,
    updateCurrent,
    replaceCurrent,
    saveCurrent,
    createPreset,
    deletePreset,
    importPresetJson,
  } = useChatPresetStore();

  const fileRef = useRef<HTMLInputElement>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const dragRef = useRef<{ from: number | null }>({ from: null });

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const activePreset = presets.find((p) => p.id === activeId);
  const promptMap = new Map(current.prompts.map((p) => [p.identifier, p]));
  const order = getEffectivePromptOrder(current);

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const data = JSON.parse(await file.text()) as Record<string, unknown>;
      const baseName = file.name.replace(/\.json$/i, "");
      const res = await importPresetJson(data, baseName);
      if (res) {
        toast.success(`已导入并激活预设「${res.name}」`);
      } else {
        toast.error("未能识别该预设 JSON 格式（请确认是 SillyTavern Chat Completion 预设）");
      }
    } catch (err) {
      toast.error(`导入失败：${(err as Error).message}`);
    }
  };

  const handleExport = () => {
    const blob = new Blob([JSON.stringify(current, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${activePreset?.name ?? "chat-preset"}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCreateNew = async () => {
    const name = await useUiStore.getState().openDialog({
      type: "prompt",
      title: "新建 / 另存为预设",
      message: "请输入新预设名称（将基于当前参数复制）：",
      defaultValue: `${activePreset?.name ?? "Preset"} (Copy)`,
    });
    if (typeof name === "string" && name.trim()) {
      const created = await createPreset(name.trim(), current);
      if (created) toast.success(`已创建预设「${created.name}」`);
    }
  };

  const handleDelete = async () => {
    if (!activeId || presets.length <= 1) {
      toast.warning("至少需要保留一个对话预设");
      return;
    }
    const ok = await useUiStore.getState().openDialog({
      type: "confirm",
      title: "删除预设",
      message: `确定删除预设「${activePreset?.name}」吗？`,
    });
    if (!ok) return;
    const deleted = await deletePreset(activeId);
    if (deleted) toast.success("预设已删除");
  };

  const handleSave = async () => {
    const ok = await saveCurrent();
    if (ok) toast.success("预设已保存并生效");
    else toast.error("保存失败");
  };

  const toggleOrderItem = (identifier: string) => {
    const nextOrder = order.map((o) =>
      o.identifier === identifier ? { ...o, enabled: !o.enabled } : o,
    );
    replaceCurrent(setEffectivePromptOrder(current, nextOrder));
  };

  const moveOrderItem = (fromIdx: number, toIdx: number) => {
    if (toIdx < 0 || toIdx >= order.length || fromIdx === toIdx) return;
    const nextOrder = [...order];
    const [removed] = nextOrder.splice(fromIdx, 1);
    nextOrder.splice(toIdx, 0, removed);
    replaceCurrent(setEffectivePromptOrder(current, nextOrder));
  };

  const updatePromptItem = (identifier: string, patch: Partial<ChatCompletionPromptItem>) => {
    const nextPrompts = current.prompts.map((p) =>
      p.identifier === identifier ? { ...p, ...patch } : p,
    );
    replaceCurrent({ ...current, prompts: nextPrompts });
  };

  const addCustomPrompt = () => {
    const id = `custom_${crypto.randomUUID().slice(0, 8)}`;
    const newItem: ChatCompletionPromptItem = {
      identifier: id,
      name: "自定义提示词",
      role: "system",
      system_prompt: false,
      marker: false,
      content: "",
      injection_position: 0,
      injection_depth: 4,
      injection_order: 100,
    };
    const next = setEffectivePromptOrder(
      { ...current, prompts: [...current.prompts, newItem] },
      [...order, { identifier: id, enabled: true }],
    );
    replaceCurrent(next);
    setExpandedId(id);
  };

  const deleteCustomPrompt = (identifier: string) => {
    if (BUILTIN_PROMPT_MARKERS.has(identifier) || identifier === "main" || identifier === "jailbreak") {
      toast.warning("内置核心段不可删除，可通过眼睛图标禁用");
      return;
    }
    const next = setEffectivePromptOrder(
      { ...current, prompts: current.prompts.filter((p) => p.identifier !== identifier) },
      order.filter((o) => o.identifier !== identifier),
    );
    replaceCurrent(next);
    if (expandedId === identifier) setExpandedId(null);
  };

  const totalFixedTokens = order
    .filter((o) => o.enabled)
    .reduce((sum, o) => sum + estimateTk(promptMap.get(o.identifier)?.content), 0);

  return (
    <div className="min-h-screen bg-background text-foreground p-4 sm:p-6 max-w-7xl mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <div className="flex items-center gap-3">
          <BackButton />
          <div>
            <h1 className="text-lg font-semibold flex items-center gap-2">
              <Layers size={18} className="text-primary" />
              Chat Completion 预设 &amp; Prompt Manager
            </h1>
            <p className="text-xs text-muted-foreground">
              1:1 兼容 SillyTavern / 类脑社区 OpenAI・Claude・Gemini・DeepSeek 预设 JSON（prompts + prompt_order + 采样与后处理）。
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={activeId ?? ""}
            onChange={(e) => void selectPreset(e.target.value)}
            className="h-8 rounded-md border border-input bg-card px-3 text-xs focus:border-primary focus:outline-none min-w-[180px]"
          >
            {presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={handleImport} />
          <Button size="sm" variant="outline" className="gap-1.5" onClick={() => fileRef.current?.click()}>
            <Upload size={13} /> 导入预设 JSON
          </Button>
          <Button size="sm" variant="outline" className="gap-1.5" onClick={handleExport}>
            <Download size={13} /> 导出
          </Button>
          <Button size="sm" variant="outline" className="gap-1.5" onClick={handleCreateNew}>
            <Plus size={13} /> 另存为
          </Button>
          <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={handleDelete}>
            <Trash2 size={13} />
          </Button>
          <Button size="sm" className="gap-1.5" onClick={handleSave} disabled={!dirty}>
            <Save size={13} /> {dirty ? "保存更改 *" : "已保存"}
          </Button>
        </div>
      </div>

      {/* Main Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: Sampler & Post-Processing */}
        <div className="lg:col-span-4 space-y-4">
          <section className="rounded-xl border border-border bg-card p-4 space-y-3">
            <h2 className="text-sm font-semibold">采样与上下文参数</h2>
            <SliderField
              label="Temperature（温度）"
              value={current.temperature}
              min={0}
              max={2}
              step={0.05}
              onChange={(v) => updateCurrent({ temperature: v })}
            />
            <SliderField
              label="Top P"
              value={current.top_p}
              min={0}
              max={1}
              step={0.01}
              onChange={(v) => updateCurrent({ top_p: v })}
            />
            <SliderField
              label="Frequency Penalty"
              value={current.frequency_penalty}
              min={-2}
              max={2}
              step={0.05}
              onChange={(v) => updateCurrent({ frequency_penalty: v })}
            />
            <SliderField
              label="Presence Penalty"
              value={current.presence_penalty}
              min={-2}
              max={2}
              step={0.05}
              onChange={(v) => updateCurrent({ presence_penalty: v })}
            />
            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <div>
                <label className="block text-[11px] text-muted-foreground mb-1">上下文上限 (Context)</label>
                <input
                  type="number"
                  value={current.openai_max_context}
                  onChange={(e) => updateCurrent({ openai_max_context: Math.max(1024, Number(e.target.value) || 8192) })}
                  className="w-full rounded border border-input bg-background px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] text-muted-foreground mb-1">最大回复 (Max Tokens)</label>
                <input
                  type="number"
                  value={current.openai_max_tokens}
                  onChange={(e) => updateCurrent({ openai_max_tokens: Math.max(64, Number(e.target.value) || 2048) })}
                  className="w-full rounded border border-input bg-background px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] text-muted-foreground mb-1">Top K (0=关闭)</label>
                <input
                  type="number"
                  value={current.top_k}
                  onChange={(e) => updateCurrent({ top_k: Math.max(0, Number(e.target.value) || 0) })}
                  className="w-full rounded border border-input bg-background px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] text-muted-foreground mb-1">Seed (-1=随机)</label>
                <input
                  type="number"
                  value={current.seed}
                  onChange={(e) => updateCurrent({ seed: Number(e.target.value) })}
                  className="w-full rounded border border-input bg-background px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>
          </section>

          <section className="rounded-xl border border-border bg-card p-4 space-y-3">
            <h2 className="text-sm font-semibold">提示词后处理 &amp; Prefill</h2>
            <div>
              <label className="block text-[11px] text-muted-foreground mb-1">
                Prompt Post-Processing（适配 Claude/Gemini/DeepSeek 严格交替）
              </label>
              <select
                value={current.prompt_post_processing ?? ""}
                onChange={(e) => updateCurrent({ prompt_post_processing: e.target.value as PromptPostProcessingMode })}
                className="w-full rounded border border-input bg-background px-2.5 py-1.5 text-xs"
              >
                <option value="">None（保持原样）</option>
                <option value="merge">Merge consecutive roles（合并相邻同角色）</option>
                <option value="semi">Semi-strict（中间 System 转 User + 合并）</option>
                <option value="strict">Strict（严格交替 + 确保 User 开篇）</option>
                <option value="single">Single user message（合并为单条 User）</option>
              </select>
            </div>
            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={current.squash_system_messages}
                onChange={(e) => updateCurrent({ squash_system_messages: e.target.checked })}
              />
              <span>合并相邻 System 消息（Squash System Messages）</span>
            </label>
            <div>
              <label className="block text-[11px] text-muted-foreground mb-1">
                Assistant Prefill（破限 / 开头引导）
              </label>
              <textarea
                rows={3}
                value={current.assistant_prefill ?? ""}
                onChange={(e) => updateCurrent({ assistant_prefill: e.target.value })}
                placeholder="可选：在消息末尾追加一条预填 Assistant 开头..."
                className="w-full rounded border border-input bg-background p-2 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] text-muted-foreground mb-1">角色名称行为 (Names Behavior)</label>
              <select
                value={current.names_behavior}
                onChange={(e) => updateCurrent({ names_behavior: Number(e.target.value) })}
                className="w-full rounded border border-input bg-background px-2.5 py-1.5 text-xs"
              >
                <option value={-1}>None（不附加名字）</option>
                <option value={0}>Default（默认）</option>
                <option value={2}>Content（在消息正文前加 Name: ）</option>
              </select>
            </div>
          </section>
        </div>

        {/* Right: Real Prompt Manager */}
        <section className="lg:col-span-8 rounded-xl border border-border bg-card overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-muted/30">
            <div>
              <h2 className="text-sm font-semibold">提示词列表（Prompt Order）</h2>
              <p className="text-[11px] text-muted-foreground">
                启用 {order.filter((o) => o.enabled).length}/{order.length} 条 · 预设固定段约 ~{totalFixedTokens} tokens · 拖拽或点箭头调整顺序
              </p>
            </div>
            <Button size="sm" variant="outline" className="gap-1 text-xs" onClick={addCustomPrompt}>
              <Plus size={13} /> 新增条目
            </Button>
          </div>

          <div className="divide-y divide-border">
            {order.map((entry, idx) => {
              const item = promptMap.get(entry.identifier);
              if (!item) return null;
              const isMarker = Boolean(item.marker || BUILTIN_PROMPT_MARKERS.has(item.identifier));
              const isInChat = !isMarker && item.injection_position === 1;
              const expanded = expandedId === item.identifier;

              return (
                <div
                  key={item.identifier}
                  draggable
                  onDragStart={() => { dragRef.current.from = idx; }}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (dragRef.current.from !== null) {
                      moveOrderItem(dragRef.current.from, idx);
                    }
                    dragRef.current.from = null;
                  }}
                  className={cn(
                    "transition-colors",
                    !entry.enabled && "opacity-45 bg-muted/10",
                  )}
                >
                  <div className="flex items-center gap-2 px-3 py-2.5 hover:bg-muted/20">
                    <span className="cursor-grab text-muted-foreground hover:text-foreground">
                      <GripVertical size={14} />
                    </span>
                    <span className="text-[10px] font-mono text-muted-foreground w-5 text-right">
                      {idx + 1}
                    </span>

                    <button
                      type="button"
                      onClick={() => !isMarker && setExpandedId(expanded ? null : item.identifier)}
                      className={cn(
                        "flex-1 min-w-0 text-left flex items-center gap-2",
                        !isMarker && "cursor-pointer",
                      )}
                    >
                      <span className="text-xs font-medium truncate">{item.name}</span>
                      {isMarker ? (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-secondary text-secondary-foreground font-mono">
                          MARKER
                        </span>
                      ) : isInChat ? (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-mono">
                          @D{item.injection_depth ?? 4} · {item.role ?? "system"}
                        </span>
                      ) : (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-primary/15 text-primary font-mono">
                          {item.role ?? "system"}
                        </span>
                      )}
                      {!isMarker && item.content && (
                        <span className="text-[10px] text-muted-foreground font-mono shrink-0">
                          ~{estimateTk(item.content)} tk
                        </span>
                      )}
                    </button>

                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => moveOrderItem(idx, idx - 1)}
                        disabled={idx === 0}
                        className="p-1 text-muted-foreground hover:text-foreground disabled:opacity-25"
                        title="上移"
                      >
                        <ArrowUp size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveOrderItem(idx, idx + 1)}
                        disabled={idx === order.length - 1}
                        className="p-1 text-muted-foreground hover:text-foreground disabled:opacity-25"
                        title="下移"
                      >
                        <ArrowDown size={12} />
                      </button>
                      {!isMarker && (
                        <button
                          type="button"
                          onClick={() => setExpandedId(expanded ? null : item.identifier)}
                          className="p-1 text-muted-foreground hover:text-foreground"
                          title="展开编辑"
                        >
                          {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => toggleOrderItem(item.identifier)}
                        className={cn(
                          "p-1 transition-colors",
                          entry.enabled ? "text-primary" : "text-muted-foreground",
                        )}
                        title={entry.enabled ? "点击禁用" : "点击启用"}
                      >
                        {entry.enabled ? <Eye size={13} /> : <EyeOff size={13} />}
                      </button>
                      {!isMarker && item.identifier !== "main" && item.identifier !== "jailbreak" && (
                        <button
                          type="button"
                          onClick={() => deleteCustomPrompt(item.identifier)}
                          className="p-1 text-muted-foreground hover:text-destructive"
                          title="删除条目"
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Expanded Editor */}
                  {expanded && !isMarker && (
                    <div className="px-4 pb-4 pt-2 bg-muted/20 border-t border-border/50 space-y-2.5 text-xs">
                      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                        <div className="sm:col-span-2">
                          <label className="block text-[10px] text-muted-foreground mb-1">条目名称</label>
                          <input
                            value={item.name}
                            onChange={(e) => updatePromptItem(item.identifier, { name: e.target.value })}
                            className="w-full rounded border border-input bg-background px-2 py-1 text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] text-muted-foreground mb-1">角色 Role</label>
                          <select
                            value={item.role ?? "system"}
                            onChange={(e) =>
                              updatePromptItem(item.identifier, {
                                role: e.target.value as "system" | "user" | "assistant",
                              })
                            }
                            className="w-full rounded border border-input bg-background px-2 py-1 text-xs"
                          >
                            <option value="system">System</option>
                            <option value="user">User</option>
                            <option value="assistant">Assistant</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-[10px] text-muted-foreground mb-1">注入方式</label>
                          <select
                            value={item.injection_position ?? 0}
                            onChange={(e) =>
                              updatePromptItem(item.identifier, { injection_position: Number(e.target.value) })
                            }
                            className="w-full rounded border border-input bg-background px-2 py-1 text-xs"
                          >
                            <option value={0}>相对顺序 (Relative)</option>
                            <option value={1}>聊天深度 (In-Chat)</option>
                          </select>
                        </div>
                      </div>

                      {item.injection_position === 1 && (
                        <div className="grid grid-cols-2 gap-2 max-w-xs">
                          <div>
                            <label className="block text-[10px] text-muted-foreground mb-1">深度 Depth</label>
                            <input
                              type="number"
                              min={0}
                              max={999}
                              value={item.injection_depth ?? 4}
                              onChange={(e) =>
                                updatePromptItem(item.identifier, {
                                  injection_depth: Math.max(0, Number(e.target.value) || 0),
                                })
                              }
                              className="w-full rounded border border-input bg-background px-2 py-1 text-xs"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] text-muted-foreground mb-1">顺序 Order</label>
                            <input
                              type="number"
                              value={item.injection_order ?? 100}
                              onChange={(e) =>
                                updatePromptItem(item.identifier, {
                                  injection_order: Number(e.target.value) || 100,
                                })
                              }
                              className="w-full rounded border border-input bg-background px-2 py-1 text-xs"
                            />
                          </div>
                        </div>
                      )}

                      <div>
                        <label className="block text-[10px] text-muted-foreground mb-1">
                          提示词内容（支持 {`{{char}} {{user}} {{original}} {{outlet::name}} {{// 注释}} {{getvar::k}}`}）
                        </label>
                        <textarea
                          rows={6}
                          value={item.content ?? ""}
                          onChange={(e) => updatePromptItem(item.identifier, { content: e.target.value })}
                          className="w-full rounded border border-input bg-background p-2 text-xs font-mono leading-relaxed"
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}

function SliderField({
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
}) {
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-mono text-foreground">{value}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-full accent-primary h-1.5"
      />
    </div>
  );
}
