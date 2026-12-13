"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Regex as RegexIcon,
  Plus,
  Upload,
  Download,
  Trash2,
  Save,
  Play,
  Eye,
  EyeOff,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { BackButton } from "@/components/ui/back-button";
import { useRegexStore } from "@/stores/regex-store";
import {
  applyRegexScripts,
  exportRegexScriptToSTJson,
  REGEX_PLACEMENT,
  SUBSTITUTE_FIND_REGEX,
  type RegexPlacement,
  type RegexScript,
} from "@/lib/regex/engine";
import { MarkdownRenderer } from "@/components/chat/markdown/MarkdownRenderer";
import { toast, useUiStore } from "@/stores/ui-store";
import type { Character } from "@/types";
import { cn } from "@/lib/utils";

const PLACEMENT_OPTIONS: Array<{ value: RegexPlacement; label: string }> = [
  { value: REGEX_PLACEMENT.USER_INPUT, label: "用户输入 (User Input)" },
  { value: REGEX_PLACEMENT.AI_OUTPUT, label: "AI 输出 (AI Output)" },
  { value: REGEX_PLACEMENT.SLASH_COMMAND, label: "斜杠命令 (Slash)" },
  { value: REGEX_PLACEMENT.WORLD_INFO, label: "世界书 (World Info)" },
  { value: REGEX_PLACEMENT.REASONING, label: "思维链 (Reasoning)" },
];

export default function RegexPage() {
  const { scripts, loadAll, createScript, updateScript, deleteScript, importJson } = useRegexStore();
  const [characters, setCharacters] = useState<Character[]>([]);
  const [filterScope, setFilterScope] = useState<"all" | "global" | string>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // 编辑态（基于选中脚本派生，避免在 useEffect 中同步 setState）
  const [edited, setEdited] = useState<{ id: string; draft: RegexScript; trimText: string } | null>(null);

  // 实时测试台
  const [testInput, setTestInput] = useState(
    `<think>让我先思考一下当前数值...</think>\n她微笑着望向你。\n<status>\nHP: 95/100\n好感度: 72\n</status>`,
  );
  const [testStage, setTestStage] = useState<"markdown" | "prompt">("markdown");
  const [testPlacement, setTestPlacement] = useState<RegexPlacement>(REGEX_PLACEMENT.AI_OUTPUT);
  const [testDepth, setTestDepth] = useState(0);
  const [previewRendered, setPreviewRendered] = useState(true);

  useEffect(() => {
    void loadAll();
    fetch("/api/characters")
      .then((r) => (r.ok ? r.json() : []))
      .then((list) => setCharacters(Array.isArray(list) ? list : []))
      .catch(() => {});
  }, [loadAll]);

  const filteredScripts = useMemo(() => {
    if (filterScope === "all") return scripts;
    if (filterScope === "global") return scripts.filter((s) => !s.characterId);
    return scripts.filter((s) => s.characterId === filterScope);
  }, [scripts, filterScope]);

  const selectedScript = useMemo(
    () => scripts.find((s) => s.id === selectedId) ?? filteredScripts[0] ?? null,
    [scripts, selectedId, filteredScripts],
  );

  const draft: RegexScript | null =
    selectedScript
      ? edited && edited.id === selectedScript.id
        ? edited.draft
        : selectedScript
      : null;

  const trimText: string =
    selectedScript
      ? edited && edited.id === selectedScript.id
        ? edited.trimText
        : (selectedScript.trimStrings ?? []).join("\n")
      : "";

  const setDraft = (next: RegexScript) => {
    setEdited({ id: next.id, draft: next, trimText });
  };
  const setTrimText = (nextTrim: string) => {
    if (!draft) return;
    setEdited({ id: draft.id, draft, trimText: nextTrim });
  };

  // 实时测试台结果（叠加所有当前筛选范围启用正则，如正在编辑则用 draft 实时预览）
  const testResult = useMemo(() => {
    const activeList = filteredScripts.map((s) => (draft && s.id === draft.id ? draft : s));
    return applyRegexScripts(testInput, {
      scripts: activeList,
      placement: testPlacement,
      isMarkdown: testStage === "markdown",
      isPrompt: testStage === "prompt",
      depth: testDepth,
      macros: { user: "旅行者", char: "测试角色" },
    });
  }, [filteredScripts, draft, testInput, testPlacement, testStage, testDepth]);

  const handleCreate = async () => {
    const cid = filterScope !== "all" && filterScope !== "global" ? filterScope : null;
    const created = await createScript({
      scriptName: "新建正则脚本",
      findRegex: "/<think>[\\s\\S]*?<\\/think>/gi",
      replaceString: "",
      placement: [REGEX_PLACEMENT.AI_OUTPUT],
      markdownOnly: true,
      promptOnly: false,
      characterId: cid,
    });
    if (created) {
      setSelectedId(created.id);
      toast.success("已创建正则脚本");
    }
  };

  const handleSave = async () => {
    if (!draft) return;
    const trimStrings = trimText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const updated = await updateScript(draft.id, { ...draft, trimStrings });
    if (updated) toast.success("正则脚本已保存");
    else toast.error("保存失败");
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const cid = filterScope !== "all" && filterScope !== "global" ? filterScope : null;
      const count = await importJson(data, cid);
      if (count > 0) toast.success(`成功导入 ${count} 条 SillyTavern 正则脚本`);
      else toast.error("文件中未找到有效的正则脚本");
    } catch (err) {
      toast.error(`导入失败：${(err as Error).message}`);
    }
  };

  const handleExport = () => {
    const payload = filteredScripts.map(exportRegexScriptToSTJson);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `st-regex-scripts-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const charNameOf = (cid?: string | null) =>
    cid ? characters.find((c) => c.id === cid)?.name ?? "角色" : "全局";

  return (
    <div className="min-h-screen bg-background text-foreground p-4 sm:p-6 max-w-7xl mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <div className="flex items-center gap-3">
          <BackButton />
          <div>
            <h1 className="text-lg font-semibold flex items-center gap-2">
              <RegexIcon size={18} className="text-primary" />
              Regex 正则脚本引擎
            </h1>
            <p className="text-xs text-muted-foreground">
              1:1 兼容 SillyTavern 全局正则与角色卡内嵌局部正则（markdownOnly / promptOnly / minDepth / maxDepth / trimStrings）。
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={filterScope}
            onChange={(e) => setFilterScope(e.target.value)}
            className="h-8 rounded-md border border-input bg-card px-2.5 text-xs"
          >
            <option value="all">全部范围 ({scripts.length})</option>
            <option value="global">仅全局正则</option>
            {characters.map((c) => (
              <option key={c.id} value={c.id}>
                角色：{c.name}
              </option>
            ))}
          </select>

          <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={handleImport} />
          <Button size="sm" variant="outline" className="gap-1.5" onClick={() => fileRef.current?.click()}>
            <Upload size={13} /> 导入 ST 正则 JSON
          </Button>
          <Button size="sm" variant="outline" className="gap-1.5" onClick={handleExport}>
            <Download size={13} /> 导出
          </Button>
          <Button size="sm" className="gap-1.5" onClick={handleCreate}>
            <Plus size={13} /> 新建脚本
          </Button>
        </div>
      </div>

      {/* 3-Column Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left: Script List */}
        <div className="lg:col-span-3 rounded-xl border border-border bg-card overflow-hidden">
          <div className="px-3 py-2.5 border-b border-border bg-muted/30 text-xs font-medium">
            脚本列表 ({filteredScripts.length})
          </div>
          <div className="divide-y divide-border max-h-[640px] overflow-y-auto">
            {filteredScripts.length === 0 && (
              <div className="p-6 text-center text-xs text-muted-foreground">
                暂无正则脚本，点击右上角「新建」或「导入 ST 正则 JSON」
              </div>
            )}
            {filteredScripts.map((s) => (
              <div
                key={s.id}
                onClick={() => setSelectedId(s.id)}
                className={cn(
                  "px-3 py-2.5 cursor-pointer transition-colors space-y-1",
                  selectedScript?.id === s.id ? "bg-accent/70" : "hover:bg-muted/30",
                  s.disabled && "opacity-50",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium truncate">{s.scriptName}</span>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void updateScript(s.id, { disabled: !s.disabled });
                      }}
                      className={cn("p-0.5", s.disabled ? "text-muted-foreground" : "text-primary")}
                      title={s.disabled ? "点击启用" : "点击禁用"}
                    >
                      {s.disabled ? <EyeOff size={12} /> : <Eye size={12} />}
                    </button>
                    <button
                      type="button"
                      onClick={async (e) => {
                        e.stopPropagation();
                        const ok = await useUiStore.getState().openDialog({
                          type: "confirm",
                          title: "删除正则",
                          message: `确定删除「${s.scriptName}」吗？`,
                        });
                        if (ok) void deleteScript(s.id);
                      }}
                      className="p-0.5 text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1 text-[10px]">
                  <span className="px-1.5 py-0.5 rounded bg-secondary text-secondary-foreground">
                    {charNameOf(s.characterId)}
                  </span>
                  {s.markdownOnly && (
                    <span className="px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300">仅显示</span>
                  )}
                  {s.promptOnly && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300">仅提示词</span>
                  )}
                  {(s.minDepth !== null || s.maxDepth !== null) && (
                    <span className="px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300 font-mono">
                      D:{s.minDepth ?? 0}..{s.maxDepth ?? "∞"}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Middle: Editor */}
        <div className="lg:col-span-5 rounded-xl border border-border bg-card p-4 space-y-3 text-xs">
          {!draft ? (
            <div className="py-20 text-center text-muted-foreground">请选择或新建一条正则脚本</div>
          ) : (
            <>
              <div className="flex items-center justify-between border-b border-border pb-2.5">
                <span className="font-semibold text-sm">编辑脚本</span>
                <Button size="sm" className="gap-1.5 h-7" onClick={handleSave}>
                  <Save size={12} /> 保存
                </Button>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] text-muted-foreground mb-1">脚本名称</label>
                  <input
                    value={draft.scriptName}
                    onChange={(e) => setDraft({ ...draft, scriptName: e.target.value })}
                    className="w-full rounded border border-input bg-background px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-muted-foreground mb-1">作用域</label>
                  <select
                    value={draft.characterId ?? ""}
                    onChange={(e) => setDraft({ ...draft, characterId: e.target.value || null })}
                    className="w-full rounded border border-input bg-background px-2.5 py-1.5 text-xs"
                  >
                    <option value="">全局生效 (Global)</option>
                    {characters.map((c) => (
                      <option key={c.id} value={c.id}>
                        仅角色：{c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11px] text-muted-foreground mb-1">
                  查找正则 (Find Regex，支持 /pattern/flags 语法)
                </label>
                <input
                  value={draft.findRegex}
                  onChange={(e) => setDraft({ ...draft, findRegex: e.target.value })}
                  className="w-full rounded border border-input bg-background px-2.5 py-1.5 text-xs font-mono"
                />
              </div>

              <div>
                <label className="block text-[11px] text-muted-foreground mb-1">
                  替换为 (Replace With，支持 {`{{match}}`} / $1 / $2 / HTML / 宏)
                </label>
                <textarea
                  rows={6}
                  value={draft.replaceString}
                  onChange={(e) => setDraft({ ...draft, replaceString: e.target.value })}
                  className="w-full rounded border border-input bg-background p-2 text-xs font-mono leading-relaxed"
                />
              </div>

              <div>
                <label className="block text-[11px] text-muted-foreground mb-1">
                  Trim Out（每行一个裁剪子串）
                </label>
                <textarea
                  rows={2}
                  value={trimText}
                  onChange={(e) => setTrimText(e.target.value)}
                  className="w-full rounded border border-input bg-background p-2 text-xs font-mono"
                />
              </div>

              <div>
                <label className="block text-[11px] text-muted-foreground mb-1">作用位置 (Affects)</label>
                <div className="flex flex-wrap gap-2">
                  {PLACEMENT_OPTIONS.map((opt) => {
                    const checked = draft.placement.includes(opt.value);
                    return (
                      <label key={opt.value} className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const next = e.target.checked
                              ? Array.from(new Set([...draft.placement, opt.value]))
                              : draft.placement.filter((x) => x !== opt.value);
                            setDraft({ ...draft, placement: next });
                          }}
                        />
                        <span>{opt.label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap gap-4 pt-1">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.markdownOnly}
                    onChange={(e) => setDraft({ ...draft, markdownOnly: e.target.checked })}
                  />
                  <span>仅格式显示 (Alter Display Only)</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.promptOnly}
                    onChange={(e) => setDraft({ ...draft, promptOnly: e.target.checked })}
                  />
                  <span>仅提示词 (Alter Prompt Only)</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.runOnEdit}
                    onChange={(e) => setDraft({ ...draft, runOnEdit: e.target.checked })}
                  />
                  <span>编辑时运行</span>
                </label>
              </div>

              <div className="grid grid-cols-3 gap-2 pt-1">
                <div>
                  <label className="block text-[11px] text-muted-foreground mb-1">宏替换方式</label>
                  <select
                    value={draft.substituteRegex}
                    onChange={(e) => setDraft({ ...draft, substituteRegex: Number(e.target.value) })}
                    className="w-full rounded border border-input bg-background px-2 py-1 text-xs"
                  >
                    <option value={SUBSTITUTE_FIND_REGEX.NONE}>不替换</option>
                    <option value={SUBSTITUTE_FIND_REGEX.RAW}>原始替换</option>
                    <option value={SUBSTITUTE_FIND_REGEX.ESCAPED}>转义正则</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-muted-foreground mb-1">最小深度 Min</label>
                  <input
                    type="number"
                    placeholder="不限"
                    value={draft.minDepth ?? ""}
                    onChange={(e) =>
                      setDraft({ ...draft, minDepth: e.target.value === "" ? null : Number(e.target.value) })
                    }
                    className="w-full rounded border border-input bg-background px-2 py-1 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-muted-foreground mb-1">最大深度 Max</label>
                  <input
                    type="number"
                    placeholder="不限"
                    value={draft.maxDepth ?? ""}
                    onChange={(e) =>
                      setDraft({ ...draft, maxDepth: e.target.value === "" ? null : Number(e.target.value) })
                    }
                    className="w-full rounded border border-input bg-background px-2 py-1 text-xs"
                  />
                </div>
              </div>
            </>
          )}
        </div>

        {/* Right: Live Regex Test Bench */}
        <div className="lg:col-span-4 rounded-xl border border-border bg-card p-4 space-y-3 text-xs">
          <div className="flex items-center justify-between border-b border-border pb-2.5">
            <span className="font-semibold text-sm flex items-center gap-1.5">
              <Play size={13} className="text-primary" /> 实时测试台
            </span>
            <label className="flex items-center gap-1.5 text-[11px] cursor-pointer">
              <input
                type="checkbox"
                checked={previewRendered}
                onChange={(e) => setPreviewRendered(e.target.checked)}
              />
              <span>渲染 HTML/卡片</span>
            </label>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <select
              value={testStage}
              onChange={(e) => setTestStage(e.target.value as "markdown" | "prompt")}
              className="rounded border border-input bg-background px-2 py-1 text-xs"
            >
              <option value="markdown">展示阶段</option>
              <option value="prompt">提示词阶段</option>
            </select>
            <select
              value={testPlacement}
              onChange={(e) => setTestPlacement(Number(e.target.value) as RegexPlacement)}
              className="rounded border border-input bg-background px-2 py-1 text-xs"
            >
              {PLACEMENT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label.split(" ")[0]}
                </option>
              ))}
            </select>
            <input
              type="number"
              min={0}
              value={testDepth}
              onChange={(e) => setTestDepth(Math.max(0, Number(e.target.value) || 0))}
              title="测试深度（0 = 最新一条）"
              className="rounded border border-input bg-background px-2 py-1 text-xs"
            />
          </div>

          <div>
            <label className="block text-[11px] text-muted-foreground mb-1">测试输入文本</label>
            <textarea
              rows={5}
              value={testInput}
              onChange={(e) => setTestInput(e.target.value)}
              className="w-full rounded border border-input bg-background p-2 text-xs font-mono"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span>输出结果</span>
              <span className="text-emerald-400">
                命中 {testResult.traces.length} 条
                {testResult.traces.length > 0 && ` (${testResult.traces.map((t) => t.scriptName).join(", ")})`}
              </span>
            </div>
            <div className="rounded-lg border border-border bg-background/70 p-2.5 min-h-[120px] max-h-80 overflow-y-auto">
              {previewRendered ? (
                <MarkdownRenderer content={testResult.output} />
              ) : (
                <pre className="font-mono text-[11px] whitespace-pre-wrap break-words">{testResult.output}</pre>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
