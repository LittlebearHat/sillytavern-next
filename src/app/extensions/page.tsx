"use client";

import { useEffect, useRef, useState } from "react";
import {
  Puzzle,
  GitBranch,
  Upload,
  RefreshCw,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Zap,
  Plus,
  Download,
  Terminal,
  Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { BackButton } from "@/components/ui/back-button";
import { useExtensionStore } from "@/stores/extension-store";
import { useQuickReplyStore } from "@/stores/quick-reply-store";
import {
  loadEnabledThirdPartyExtensions,
  getLoadedExtensionStates,
  type LoadedExtensionState,
} from "@/lib/extensions/st-compat";
import { SlashCommandParser } from "@/lib/slash-commands/engine";
import { exportQuickReplySetToSTJson, type QuickReplyEntry } from "@/types/quick-replies";
import { toast, useUiStore } from "@/stores/ui-store";
import { cn } from "@/lib/utils";

type PageTab = "extensions" | "quick-replies" | "runtime";

export default function ExtensionsPage() {
  const [tab, setTab] = useState<PageTab>("extensions");
  const { extensions, loadAll, toggleExtension, uninstall } = useExtensionStore();
  const {
    sets: qrSets,
    loadAll: loadQr,
    createSet,
    updateSet,
    deleteSet,
    importSetJson,
  } = useQuickReplyStore();

  const [gitUrl, setGitUrl] = useState("");
  const [installing, setInstalling] = useState(false);
  const [runtimeStates, setRuntimeStates] = useState<LoadedExtensionState[]>([]);
  const zipRef = useRef<HTMLInputElement>(null);
  const qrImportRef = useRef<HTMLInputElement>(null);
  const stSettingsHostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void loadAll().then(async () => {
      const states = await loadEnabledThirdPartyExtensions();
      setRuntimeStates(states);
    });
    void loadQr();
  }, [loadAll, loadQr]);

  // 将全局隐藏的 #extensions_settings 挂载节点实时映射到本页展示区，让第三方 ST 插件 UI 可直接交互
  useEffect(() => {
    if (tab !== "extensions" || !stSettingsHostRef.current) return;
    const node = document.getElementById("extensions_settings");
    const host = stSettingsHostRef.current;
    if (!node) return;
    const prevParent = node.parentElement;
    node.style.display = "block";
    host.appendChild(node);
    return () => {
      node.style.display = "none";
      if (prevParent && prevParent !== host) prevParent.appendChild(node);
      else document.body.appendChild(node);
    };
  }, [tab, runtimeStates]);

  const handleInstallGit = async () => {
    if (!gitUrl.trim()) {
      toast.warning("请输入 Git 仓库地址");
      return;
    }
    setInstalling(true);
    try {
      const res = await fetch("/api/extensions/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gitUrl: gitUrl.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "安装失败");
      setGitUrl("");
      await loadAll();
      const states = await loadEnabledThirdPartyExtensions();
      setRuntimeStates(states);
      toast.success(`已安装并加载扩展「${data.displayName}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "安装失败");
    } finally {
      setInstalling(false);
    }
  };

  const handleInstallZip = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setInstalling(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/extensions/install", { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "ZIP 安装失败");
      await loadAll();
      const states = await loadEnabledThirdPartyExtensions();
      setRuntimeStates(states);
      toast.success(`已安装扩展「${data.displayName}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "ZIP 安装失败");
    } finally {
      setInstalling(false);
    }
  };

  const handleGitUpdate = async (id: string, name: string) => {
    try {
      const res = await fetch(`/api/extensions/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "update" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "更新失败");
      await loadAll();
      toast.success(`已更新「${name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新失败");
    }
  };

  const handleUninstall = async (id: string, displayName: string) => {
    const ok = await useUiStore.getState().openDialog({
      type: "confirm",
      title: "卸载扩展",
      message: `确定卸载第三方扩展「${displayName}」并删除其文件吗？`,
    });
    if (!ok) return;
    const res = await uninstall(id);
    if (res) toast.success(`已卸载「${displayName}」`);
    else toast.error("卸载失败");
  };

  const handleImportQr = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const data = JSON.parse(await file.text()) as Record<string, unknown>;
      const created = await importSetJson(data, file.name.replace(/\.json$/i, ""));
      if (created) toast.success(`已导入快速回复集「${created.name}」(${created.entries.length} 条)`);
      else toast.error("导入失败");
    } catch (err) {
      toast.error(`导入失败：${(err as Error).message}`);
    }
  };

  const builtins = extensions.filter((e) => e.type === "builtin");
  const thirdParty = extensions.filter((e) => e.type !== "builtin");
  const runtimeMap = new Map(
    (runtimeStates.length > 0 ? runtimeStates : getLoadedExtensionStates()).map((s) => [s.name, s]),
  );

  return (
    <div className="min-h-screen bg-background text-foreground p-4 sm:p-6 max-w-6xl mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <div className="flex items-center gap-3">
          <BackButton />
          <div>
            <h1 className="text-lg font-semibold flex items-center gap-2">
              <Puzzle size={18} className="text-primary" />
              插件与扩展中心 (Extensions)
            </h1>
            <p className="text-xs text-muted-foreground">
              管理内置生态引擎、通过 Git URL 或 ZIP 安装第三方 SillyTavern / 原生插件，以及配置 Quick Replies。
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-border bg-card p-1 text-xs">
          {(
            [
              { id: "extensions", label: "扩展管理", icon: Puzzle },
              { id: "quick-replies", label: "Quick Replies", icon: Zap },
              { id: "runtime", label: "运行时诊断", icon: Terminal },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={cn(
                "flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-colors",
                tab === t.id ? "bg-primary text-primary-foreground font-medium" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <t.icon size={13} />
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {tab === "extensions" && (
        <div className="space-y-6">
          {/* Install Card */}
          <section className="rounded-xl border border-border bg-card p-4 space-y-3">
            <h2 className="text-sm font-semibold flex items-center gap-1.5">
              <Sparkles size={14} className="text-primary" />
              安装第三方插件（支持 ST Compat &amp; 原生插件）
            </h2>
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative flex-1">
                <GitBranch size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <input
                  value={gitUrl}
                  onChange={(e) => setGitUrl(e.target.value)}
                  placeholder="粘贴 Git 仓库地址（例如 https://github.com/user/st-extension.git）"
                  className="w-full rounded-md border border-input bg-background pl-9 pr-3 py-2 text-xs focus:border-primary focus:outline-none"
                />
              </div>
              <Button size="sm" onClick={handleInstallGit} disabled={installing} className="gap-1.5 shrink-0">
                <GitBranch size={13} />
                {installing ? "安装中..." : "Git 安装"}
              </Button>
              <input ref={zipRef} type="file" accept=".zip" hidden onChange={handleInstallZip} />
              <Button
                size="sm"
                variant="outline"
                disabled={installing}
                onClick={() => zipRef.current?.click()}
                className="gap-1.5 shrink-0"
              >
                <Upload size={13} />
                上传 .zip 安装
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground">
              内置 ST Compat Shim 自动重写插件对 <code className="text-foreground/80">script.js / extensions.js / SlashCommandParser.js / popup.js</code> 的 ES Module 引用，并提供 <code className="text-foreground/80">window.SillyTavern.getContext()</code> 与隔离设置容器。
            </p>
          </section>

          {/* Third-party Extensions */}
          <section className="space-y-3">
            <h2 className="text-sm font-semibold">第三方已安装插件 ({thirdParty.length})</h2>
            {thirdParty.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
                尚未安装任何第三方插件。可在上方通过 Git URL 或上传 `.zip` 压缩包立即安装。
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {thirdParty.map((ext) => {
                  const st = runtimeMap.get(ext.name);
                  return (
                    <div key={ext.id} className="rounded-xl border border-border bg-card p-4 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-semibold truncate">{ext.displayName}</span>
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-secondary font-mono">
                              v{ext.version}
                            </span>
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-primary/15 text-primary">
                              {ext.type === "native" ? "Native" : "ST Compat"}
                            </span>
                          </div>
                          <p className="text-xs text-muted-foreground mt-1">{ext.description}</p>
                        </div>
                        <label className="relative inline-flex items-center cursor-pointer shrink-0">
                          <input
                            type="checkbox"
                            checked={ext.enabled}
                            onChange={(e) => void toggleExtension(ext.id, e.target.checked)}
                            className="sr-only peer"
                          />
                          <div className="w-9 h-5 bg-muted rounded-full peer peer-checked:bg-primary transition-colors after:content-[''] after:absolute after:top-[2px] after:start-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:after:translate-x-full" />
                        </label>
                      </div>

                      <div className="flex items-center justify-between text-[11px] pt-1 border-t border-border/50">
                        <span className="flex items-center gap-1 text-muted-foreground truncate">
                          {st?.status === "loaded" ? (
                            <span className="text-emerald-400 flex items-center gap-1">
                              <CheckCircle2 size={12} /> 运行时已加载
                            </span>
                          ) : st?.status === "error" ? (
                            <span className="text-red-400 flex items-center gap-1" title={st.error}>
                              <AlertCircle size={12} /> 加载异常: {st.error?.slice(0, 40)}
                            </span>
                          ) : (
                            <span>作者: {ext.author || "Unknown"}</span>
                          )}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          {ext.sourceUrl.startsWith("http") && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-6 px-2 text-[11px] gap-1"
                              onClick={() => void handleGitUpdate(ext.id, ext.displayName)}
                            >
                              <RefreshCw size={11} /> 更新
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-6 px-2 text-[11px] text-destructive hover:text-destructive gap-1"
                            onClick={() => void handleUninstall(ext.id, ext.displayName)}
                          >
                            <Trash2 size={11} /> 卸载
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* ST Compat Extension Settings Panel Mount */}
          <section className="rounded-xl border border-border bg-card p-4 space-y-2">
            <h3 className="text-xs font-semibold text-muted-foreground">
              第三方 ST 插件设置面板挂载区（#extensions_settings）
            </h3>
            <div ref={stSettingsHostRef} className="text-xs space-y-2 min-h-[24px]" />
          </section>

          {/* Built-in Official Extensions */}
          <section className="space-y-3">
            <h2 className="text-sm font-semibold">内置官方生态模块 ({builtins.length})</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {builtins.map((ext) => (
                <div key={ext.id} className="rounded-xl border border-border bg-card p-4 flex items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium">{ext.displayName}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400">
                        内置
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground leading-relaxed">{ext.description}</p>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer shrink-0 mt-0.5">
                    <input
                      type="checkbox"
                      checked={ext.enabled}
                      onChange={(e) => void toggleExtension(ext.id, e.target.checked)}
                      className="sr-only peer"
                    />
                    <div className="w-9 h-5 bg-muted rounded-full peer peer-checked:bg-primary transition-colors after:content-[''] after:absolute after:top-[2px] after:start-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:after:translate-x-full" />
                  </label>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {tab === "quick-replies" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-xs text-muted-foreground">
              兼容 SillyTavern Quick Replies v2 JSON。启用的快速回复集合会自动显示在聊天输入框上方。
            </p>
            <div className="flex gap-2">
              <input ref={qrImportRef} type="file" accept=".json" hidden onChange={handleImportQr} />
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => qrImportRef.current?.click()}>
                <Upload size={13} /> 导入 ST QR JSON
              </Button>
              <Button
                size="sm"
                className="gap-1.5"
                onClick={async () => {
                  const name = await useUiStore.getState().openDialog({
                    type: "prompt",
                    title: "新建快速回复集",
                    message: "输入集合名称：",
                    defaultValue: "常用跑团快捷指令",
                  });
                  if (typeof name === "string" && name.trim()) {
                    await createSet(name.trim(), [
                      {
                        id: 1,
                        label: "🎲 检定 1d20",
                        title: "掷 1d20 并记录到变量",
                        message: "/roll 1d20 | /setvar key=last_roll {{pipe}} | /echo 检定结果: {{pipe}}",
                      },
                      {
                        id: 2,
                        label: "继续推进",
                        title: "续写上一条",
                        message: "/continue",
                      },
                    ]);
                    toast.success("已创建快速回复集");
                  }
                }}
              >
                <Plus size={13} /> 新建集合
              </Button>
            </div>
          </div>

          {qrSets.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-10 text-center text-xs text-muted-foreground">
              暂无快速回复集，可点击右上角新建或导入社区 Quick Replies v2 JSON。
            </div>
          ) : (
            <div className="space-y-4">
              {qrSets.map((set) => (
                <div key={set.id} className="rounded-xl border border-border bg-card p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={set.enabled}
                        onChange={(e) => void updateSet(set.id, { enabled: e.target.checked })}
                      />
                      <span className="text-sm font-semibold">{set.name}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-secondary">
                        {set.entries.length} 个按钮
                      </span>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 text-xs gap-1"
                        onClick={() => {
                          const nextEntries: QuickReplyEntry[] = [
                            ...set.entries,
                            {
                              id: Date.now(),
                              label: "新按钮",
                              title: "",
                              message: "/echo Hello from QR!",
                            },
                          ];
                          void updateSet(set.id, { entries: nextEntries });
                        }}
                      >
                        <Plus size={12} /> 加按钮
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 text-xs gap-1"
                        onClick={() => {
                          const blob = new Blob([JSON.stringify(exportQuickReplySetToSTJson(set), null, 2)], {
                            type: "application/json",
                          });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement("a");
                          a.href = url;
                          a.download = `${set.name}.json`;
                          a.click();
                          URL.revokeObjectURL(url);
                        }}
                      >
                        <Download size={12} /> 导出
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 text-xs text-destructive"
                        onClick={() => void deleteSet(set.id)}
                      >
                        <Trash2 size={12} />
                      </Button>
                    </div>
                  </div>

                  <div className="space-y-2">
                    {set.entries.map((entry, idx) => (
                      <div key={entry.id ?? idx} className="grid grid-cols-12 gap-2 items-center text-xs">
                        <input
                          value={entry.label}
                          onChange={(e) => {
                            const next = set.entries.map((it, i) =>
                              i === idx ? { ...it, label: e.target.value } : it,
                            );
                            void updateSet(set.id, { entries: next });
                          }}
                          placeholder="按钮名称"
                          className="col-span-3 rounded border border-input bg-background px-2 py-1"
                        />
                        <input
                          value={entry.message}
                          onChange={(e) => {
                            const next = set.entries.map((it, i) =>
                              i === idx ? { ...it, message: e.target.value } : it,
                            );
                            void updateSet(set.id, { entries: next });
                          }}
                          placeholder="发送文本或 STscript 命令（如 /roll 1d20 | /echo {{pipe}}）"
                          className="col-span-8 rounded border border-input bg-background px-2 py-1 font-mono"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const next = set.entries.filter((_, i) => i !== idx);
                            void updateSet(set.id, { entries: next });
                          }}
                          className="col-span-1 text-muted-foreground hover:text-destructive justify-self-center"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === "runtime" && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <section className="rounded-xl border border-border bg-card p-4 space-y-2.5">
            <h2 className="text-sm font-semibold">已注册斜杠命令 ({SlashCommandParser.list().length})</h2>
            <div className="max-h-96 overflow-y-auto divide-y divide-border/50">
              {SlashCommandParser.list().map((c) => (
                <div key={c.name} className="py-1.5 flex items-baseline justify-between gap-2">
                  <div>
                    <code className="text-primary font-mono">/{c.name}</code>
                    <span className="ml-2 text-muted-foreground">{c.helpString}</span>
                  </div>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground shrink-0">
                    {c.source}
                  </span>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-xl border border-border bg-card p-4 space-y-2.5">
            <h2 className="text-sm font-semibold">原生 / ST 兼容插件开发示例</h2>
            <pre className="p-3 rounded-lg bg-muted/40 border border-border font-mono text-[11px] overflow-x-auto leading-relaxed">
{`// manifest.json
{
  "display_name": "My ST Extension",
  "version": "1.0.0",
  "js": "index.js",
  "css": "style.css",
  "author": "You"
}

// index.js (1:1 兼容 SillyTavern ES Module 写法)
import { eventSource, event_types } from "../../../../script.js";
import { SlashCommandParser } from "../../../slash-commands/SlashCommandParser.js";

SlashCommandParser.addCommandObject({
  name: "hello",
  helpString: "来自插件的问候",
  callback: () => {
    window.toastr.success("插件命令执行成功！");
    return "Hello from plugin";
  },
});

eventSource.on(event_types.MESSAGE_RECEIVED, (msg) => {
  console.log("[MyPlugin] received:", msg);
});`}
            </pre>
          </section>
        </div>
      )}
    </div>
  );
}
