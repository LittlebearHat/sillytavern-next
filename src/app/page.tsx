"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import Link from "next/link";
import {
  ChevronDown,
  RefreshCw,
  Layers,
  Sparkles,
  Download,
  Upload,
  Maximize2,
  Minimize2,
  PanelRight,
} from "lucide-react";
import { Sidebar } from "@/components/layout/sidebar";
import { ChatArea } from "@/components/chat/chat-area";
import { GroupSettingsPanel } from "@/components/groups/group-settings-panel";
import { ChatEcosystemDrawer } from "@/components/chat/ChatEcosystemDrawer";
import { CharacterStagePanel } from "@/components/chat/CharacterStagePanel";
import {
  ReadingAppearancePopover,
  ThinkingModeSwitch,
} from "@/components/chat/ReadingControls";
import { useChatStore } from "@/stores/chat-store";
import { useConnectionStore } from "@/lib/stores/connection-store";
import { resolveEffectiveBaseUrl } from "@/lib/ai/connection-utils";
import { useChatPresetStore } from "@/stores/chat-preset-store";
import { useRegexStore } from "@/stores/regex-store";
import { useQuickReplyStore } from "@/stores/quick-reply-store";
import { useExtensionStore } from "@/stores/extension-store";
import { useReadingStore } from "@/stores/reading-store";
import { toast } from "@/stores/ui-store";
import { cn } from "@/lib/utils";

function resolveAvatarUrl(src?: string | null): string | null {
  if (!src || src === "none") return null;
  if (src.startsWith("data:") || src.startsWith("http") || src.startsWith("/")) return src;
  return `/api/characters/avatar/${src}`;
}

export default function Home() {
  const { currentCharacter, currentChat, loadChat, loadChatsForCharacter } = useChatStore();
  const {
    config,
    connectionStatus,
    connectedModels,
    configLoaded,
    setSelectedModel,
    setConnectedModels,
    setConnectionStatus,
    loadConfig,
  } = useConnectionStore();

  const chatPresets = useChatPresetStore((s) => s.presets);
  const activePresetId = useChatPresetStore((s) => s.activeId);
  const loadChatPresets = useChatPresetStore((s) => s.loadAll);
  const selectChatPreset = useChatPresetStore((s) => s.selectPreset);
  const loadRegex = useRegexStore((s) => s.loadAll);
  const loadQuickReplies = useQuickReplyStore((s) => s.loadAll);
  const loadExtensions = useExtensionStore((s) => s.loadAll);

  const focusMode = useReadingStore((s) => s.focusMode);
  const stageSidebarOpen = useReadingStore((s) => s.stageSidebarOpen);
  const updateReadingPrefs = useReadingStore((s) => s.updatePrefs);
  const openPortraitLightbox = useReadingStore((s) => s.openPortraitLightbox);
  const closePortraitLightbox = useReadingStore((s) => s.closePortraitLightbox);

  const activeProvider = config.activeProviders[config.activeCategory] ?? "openai";
  const activeModel = config.selectedModels[activeProvider] ?? "";
  const isConnected = connectionStatus[activeProvider] === "connected";
  const models = connectedModels[activeProvider] ?? [];
  const activePreset = chatPresets.find((p) => p.id === activePresetId);

  const [showModelDropdown, setShowModelDropdown] = useState(false);
  const [showPresetDropdown, setShowPresetDropdown] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const presetDropdownRef = useRef<HTMLDivElement>(null);
  const jsonlInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void loadChatPresets();
    void loadRegex();
    void loadQuickReplies();
    void loadExtensions();
  }, [loadChatPresets, loadRegex, loadQuickReplies, loadExtensions]);

  useEffect(() => {
    if (configLoaded) return;
    (async () => {
      try {
        const res = await fetch("/api/settings");
        if (res.ok) {
          const data = await res.json();
          if (data && typeof data === "object" && data.activeCategory) {
            loadConfig(data);
          }
        }
      } catch (err) {
        console.error("Failed to load settings:", err);
      }
    })();
  }, [configLoaded, loadConfig]);

  // Esc 退出灯箱或沉浸模式
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (useReadingStore.getState().portraitLightbox) {
        closePortraitLightbox();
      } else if (useReadingStore.getState().focusMode) {
        updateReadingPrefs({ focusMode: false });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closePortraitLightbox, updateReadingPrefs]);

  // 点击外部关闭下拉
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setShowModelDropdown(false);
      }
      if (presetDropdownRef.current && !presetDropdownRef.current.contains(e.target as Node)) {
        setShowPresetDropdown(false);
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  // 从 API 刷新模型列表
  const handleFetchModels = useCallback(async () => {
    setFetchingModels(true);
    try {
      const baseUrl = resolveEffectiveBaseUrl(activeProvider, config);
      const res = await fetch(
        "/api/connections/models?" +
          new URLSearchParams({
            provider: activeProvider,
            ...(baseUrl ? { baseUrl } : {}),
          }),
      );
      if (res.ok) {
        const data = await res.json();
        const rawModels: Array<string | { id?: string }> = Array.isArray(data.models)
          ? data.models
          : [];
        const modelIds = rawModels
          .map((m) => (typeof m === "string" ? m : m?.id ?? ""))
          .filter(Boolean);
        if (modelIds.length > 0) {
          setConnectedModels(activeProvider, modelIds);
          setConnectionStatus(activeProvider, "connected");
          if (!activeModel || !modelIds.includes(activeModel)) {
            setSelectedModel(activeProvider, modelIds[0]);
          }
        }
      }
    } catch (err) {
      console.error("Failed to fetch models:", err);
    } finally {
      setFetchingModels(false);
    }
  }, [
    activeProvider,
    activeModel,
    config,
    setConnectedModels,
    setConnectionStatus,
    setSelectedModel,
  ]);

  // 导入 SillyTavern .jsonl 聊天记录
  const handleImportJsonl = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const form = new FormData();
    form.append("file", file);
    if (currentCharacter?.id) form.append("characterId", currentCharacter.id);
    try {
      const res = await fetch("/api/chats/import", { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "导入失败");
      if (currentCharacter?.id) await loadChatsForCharacter(currentCharacter.id);
      if (data.chat?.id) await loadChat(data.chat.id);
      toast.success(`已导入 ${data.importedCount ?? 0} 条聊天消息`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "JSONL 导入失败");
    }
  };

  const avatarUrl = resolveAvatarUrl(currentCharacter?.avatar);
  const showStagePanel =
    !focusMode && !drawerOpen && !currentChat?.groupId && stageSidebarOpen && !!currentCharacter;

  return (
    <div className="flex h-screen overflow-hidden bg-background text-foreground">
      {!focusMode && <Sidebar />}
      <main className="flex-1 flex flex-col overflow-hidden min-w-0 min-h-0">
        {/* Top Bar */}
        <header className="sticky top-0 z-20 h-14 border-b border-border/70 flex items-center px-4 gap-3 shrink-0 bg-background/88 backdrop-blur-md">
          <div className="flex items-center gap-2.5 min-w-0">
            {avatarUrl ? (
              <button
                type="button"
                onClick={() => openPortraitLightbox(avatarUrl, currentCharacter?.name)}
                className="w-8 h-8 rounded-lg overflow-hidden ring-1 ring-primary/35 hover:ring-primary/80 transition-all shrink-0 cursor-zoom-in"
                title="点击查看角色高清立绘"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={avatarUrl}
                  alt={currentCharacter?.name ?? "avatar"}
                  className="w-full h-full object-cover"
                />
              </button>
            ) : (
              <div className="w-8 h-8 rounded-lg bg-secondary flex items-center justify-center text-xs font-semibold text-primary shrink-0">
                {currentCharacter?.name?.[0] ?? "ST"}
              </div>
            )}
            <div className="min-w-0">
              <div className="text-sm font-semibold tracking-tight truncate text-foreground">
                {currentCharacter?.name ?? (currentChat?.groupId ? currentChat.title : "选择角色开始剧场")}
              </div>
              {currentChat?.title && currentCharacter && (
                <div className="text-[11px] text-muted-foreground truncate hidden sm:block">
                  {currentChat.title}
                </div>
              )}
            </div>
          </div>

          <div className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
            {/* 思考模式一键开关（文游推荐「纯剧情 · 关思考」） */}
            {config.activeCategory !== "text_completion" && <ThinkingModeSwitch />}

            {/* 阅读排版与主题浮层 */}
            <ReadingAppearancePopover />

            {/* 角色剧场立绘侧栏开关（宽屏 PC） */}
            {currentCharacter && !currentChat?.groupId && !focusMode && (
              <button
                type="button"
                onClick={() => {
                  if (drawerOpen) setDrawerOpen(false);
                  updateReadingPrefs({ stageSidebarOpen: !stageSidebarOpen });
                }}
                className={cn(
                  "hidden xl:flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border transition-colors",
                  showStagePanel
                    ? "border-primary/50 bg-primary/14 text-primary"
                    : "border-border/70 bg-card/70 hover:bg-accent text-foreground",
                )}
                title="显示 / 隐藏右侧角色立绘伴读栏"
              >
                <PanelRight size={13} />
                <span>立绘</span>
              </button>
            )}

            {/* 一键沉浸阅读模式（隐藏侧边栏全屏阅读） */}
            <button
              type="button"
              onClick={() => updateReadingPrefs({ focusMode: !focusMode })}
              className={cn(
                "flex items-center gap-1 px-2.5 py-1.5 rounded-lg border transition-colors",
                focusMode
                  ? "border-primary/60 bg-primary text-primary-foreground font-medium"
                  : "border-border/70 bg-card/70 hover:bg-accent text-foreground",
              )}
              title={focusMode ? "退出沉浸模式 (Esc)" : "进入全屏沉浸阅读模式"}
            >
              {focusMode ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              <span className="hidden lg:inline">{focusMode ? "退出沉浸" : "沉浸"}</span>
            </button>

            {/* Chat Completion Preset 快捷切换 */}
            {!focusMode && config.activeCategory !== "text_completion" && (
              <div className="relative hidden lg:block" ref={presetDropdownRef}>
                <button
                  type="button"
                  onClick={() => setShowPresetDropdown((v) => !v)}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border/70 bg-card/70 hover:bg-accent text-foreground transition-colors"
                  title="切换 Chat Completion 预设（支持导入社区破限/文风 JSON）"
                >
                  <Layers size={12} className="text-primary" />
                  <span className="max-w-[110px] truncate">{activePreset?.name ?? "Default"}</span>
                  <ChevronDown size={11} />
                </button>
                {showPresetDropdown && (
                  <div className="absolute right-0 top-full mt-1.5 w-60 bg-popover border border-border rounded-xl shadow-xl z-50 overflow-hidden">
                    <div className="flex items-center justify-between px-3 py-2 border-b border-border text-[11px]">
                      <span className="text-muted-foreground">对话预设</span>
                      <Link
                        href="/presets"
                        className="text-primary hover:underline"
                        onClick={() => setShowPresetDropdown(false)}
                      >
                        管理 / 导入
                      </Link>
                    </div>
                    <div className="max-h-60 overflow-y-auto py-1">
                      {chatPresets.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            void selectChatPreset(p.id);
                            setShowPresetDropdown(false);
                            toast.success(`已切换预设：${p.name}`);
                          }}
                          className={cn(
                            "w-full text-left px-3 py-1.5 text-xs hover:bg-accent truncate flex items-center justify-between",
                            p.id === activePresetId && "bg-accent text-accent-foreground font-medium",
                          )}
                        >
                          <span className="truncate">{p.name}</span>
                          {p.id === activePresetId && (
                            <span className="text-[10px] text-primary shrink-0">当前</span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* JSONL 聊天导入/导出 */}
            <input
              ref={jsonlInputRef}
              type="file"
              accept=".jsonl,.json"
              hidden
              onChange={handleImportJsonl}
            />
            {!focusMode && (
              <>
                <button
                  type="button"
                  onClick={() => jsonlInputRef.current?.click()}
                  className="p-1.5 rounded-lg hover:bg-accent text-muted-foreground hover:text-foreground transition-colors"
                  title="导入 SillyTavern .jsonl 聊天记录"
                >
                  <Upload size={14} />
                </button>
                {currentChat?.id && (
                  <a
                    href={`/api/chats/${currentChat.id}/export?format=jsonl`}
                    className="p-1.5 rounded-lg hover:bg-accent text-muted-foreground hover:text-foreground transition-colors"
                    title="导出当前聊天为 SillyTavern .jsonl"
                  >
                    <Download size={14} />
                  </a>
                )}
              </>
            )}

            {/* 生态工具抽屉按钮（作者注释 / 摘要 / 变量 / Prompt 透视） */}
            <button
              type="button"
              onClick={() => setDrawerOpen((v) => !v)}
              className={cn(
                "flex items-center gap-1 px-2.5 py-1.5 rounded-lg border transition-colors",
                drawerOpen
                  ? "border-primary/50 bg-primary/15 text-primary"
                  : "border-border/70 bg-card/70 hover:bg-accent text-foreground",
              )}
              title="打开酒馆生态工具箱（作者注释 / 摘要 / 变量 / Prompt 透视）"
            >
              <Sparkles size={12} />
              <span className="hidden 2xl:inline">工具箱</span>
            </button>

            <span className="hidden sm:inline text-border/70">|</span>

            {/* Model Selector */}
            <div className="relative" ref={dropdownRef}>
              <button
                onClick={() => setShowModelDropdown(!showModelDropdown)}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border/70 bg-card/70 hover:bg-accent transition-colors text-foreground"
                title={`提供商：${activeProvider}`}
              >
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${isConnected ? "bg-emerald-500" : "bg-amber-500"}`}
                />
                <span className="max-w-[130px] truncate font-mono text-[11px]">
                  {activeModel || "未选模型"}
                </span>
                <ChevronDown size={12} />
              </button>
              {showModelDropdown && (
                <div className="absolute right-0 top-full mt-1.5 w-72 bg-popover border border-border rounded-xl shadow-xl z-50 overflow-hidden">
                  <div className="flex items-center justify-between px-3 py-2 border-b border-border">
                    <span className="text-xs text-muted-foreground">
                      模型列表 ({activeProvider})
                    </span>
                    <button
                      onClick={handleFetchModels}
                      disabled={fetchingModels}
                      className="flex items-center gap-1 text-xs text-primary hover:underline disabled:opacity-50"
                    >
                      <RefreshCw size={12} className={fetchingModels ? "animate-spin" : ""} />
                      {fetchingModels ? "获取中..." : "刷新"}
                    </button>
                  </div>
                  <div className="max-h-72 overflow-y-auto py-1">
                    {models.length === 0 ? (
                      <div className="p-3 text-xs text-muted-foreground">
                        暂无模型。点击上方「刷新」或前往{" "}
                        <Link href="/settings" className="text-primary underline">
                          API 连接配置
                        </Link>
                        。
                      </div>
                    ) : (
                      models.map((m) => (
                        <button
                          key={m}
                          onClick={() => {
                            setSelectedModel(activeProvider, m);
                            setShowModelDropdown(false);
                          }}
                          className={`w-full text-left px-3 py-2 text-xs hover:bg-accent transition-colors truncate ${
                            m === activeModel ? "bg-accent text-accent-foreground font-medium" : ""
                          }`}
                        >
                          {m}
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Chat + Side Panels */}
        <div className="flex-1 min-h-0 flex flex-row">
          <div className="flex-1 min-w-0 flex flex-col">
            <ChatArea />
          </div>
          {showStagePanel && currentCharacter && (
            <CharacterStagePanel
              character={currentCharacter}
              activeModel={activeModel}
              onClose={() => updateReadingPrefs({ stageSidebarOpen: false })}
            />
          )}
          {drawerOpen && <ChatEcosystemDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} />}
          {currentChat?.groupId && !drawerOpen && <GroupSettingsPanel />}
        </div>
      </main>
    </div>
  );
}
