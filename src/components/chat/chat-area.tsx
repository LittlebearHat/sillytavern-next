"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Send, RotateCcw, Square, BookOpen, ArrowDown, ArrowRight, Wand2, Paperclip, X, Search as SearchIcon, CheckSquare, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useChatStore } from "@/stores/chat-store";
import { useChatPresetStore } from "@/stores/chat-preset-store";
import { useExtensionStore } from "@/stores/extension-store";
import { useReadingStore } from "@/stores/reading-store";
import { MessageBubble } from "@/components/chat/message-bubble";
import { useGroupGeneration } from "@/hooks/useGroupGeneration";
import { ChatSearchBar } from "@/components/chat/ChatSearchBar";
import { ChatStats } from "@/components/chat/ChatStats";
import { ChatMultiSelectBar, exportMessagesAsMarkdown, selectedMessagesToText } from "@/components/chat/ChatMultiSelect";
import { SlashCommandHints, type SlashCommand } from "@/components/chat/SlashCommandHints";
import { QuickReplyBar } from "@/components/chat/QuickReplyBar";
import { MentionPicker, extractMentionQuery } from "@/components/chat/MentionPicker";
import { DragOverlay } from "@/components/chat/MessageAttachments";
import type { ChatMessage } from "@/types";
import type { QuickReplyEntry } from "@/types/quick-replies";
import { useConnectionStore } from "@/lib/stores/connection-store";
import { resolveEffectiveBaseUrl } from "@/lib/ai/connection-utils";
import { useWorldInfoStore } from "@/stores/worldinfo-store";
import { useTextGenPresetStore } from "@/stores/textgen-preset-store";
import { useFormattingStore } from "@/stores/formatting-store";
import { usePersonaStore } from "@/stores/persona-store";
import {
  consumeChatNdjsonStream,
  consumePlainTextStream,
  consumeTextgenStream,
} from "@/lib/textgen/parse-stream";
import {
  buildInstructPrompt,
  buildSimplePrompt,
  collectStopStrings,
  type MacroContext,
} from "@/lib/formatting/build-prompt";
import { executeSlashScript, type SlashCommandContext } from "@/lib/slash-commands/engine";
import { eventSource, event_types } from "@/lib/extensions/event-bus";
import {
  bindTavernHelperSlashContext,
  collectInjectedPrompts,
  syncCharacterTavernHelperScripts,
} from "@/lib/extensions/tavern-helper-runtime";
import { toast, useUiStore } from "@/stores/ui-store";
import { DEFAULT_FORMATTING_GLOBAL } from "@/types/advanced-formatting";

export function ChatArea() {
  const router = useRouter();
  const {
    currentChat,
    currentCharacter,
    isGenerating,
    addMessage,
    updateLastMessage,
    setIsGenerating,
    persistMessage,
    updateMessage,
    deleteMessage,
    setMessageHidden,
    setActiveSwipe,
    appendSwipe,
    deleteSwipe,
    moveMessage,
    addEmptyReasoning,
    createBranch,
    createBookmark,
  } = useChatStore();

  const { config, connectionStatus } = useConnectionStore();
  const activePresetId = useChatPresetStore((s) => s.activeId);
  const tavernHelperEnabled = useExtensionStore((s) => s.isEnabled("tavern-helper"));
  const wiSettings = useWorldInfoStore(s => s.settings);
  const loadWiSettings = useWorldInfoStore(s => s.loadSettings);
  const wiBooks = useWorldInfoStore(s => s.books);
  const loadWiBooks = useWorldInfoStore(s => s.loadBooks);

  // text_completion 分类时联动 textgen-preset-store
  const textgenSettings = useTextGenPresetStore((s) => s.currentSettings);
  const setTextgenApiType = useTextGenPresetStore((s) => s.setApiType);
  const loadTextgenPresets = useTextGenPresetStore((s) => s.loadAll);

  // 高级格式化：4 类模板当前值 + 全局设置
  const contextTpl = useFormattingStore((s) => s.context.current);
  const instructTpl = useFormattingStore((s) => s.instruct.current);
  const syspromptTpl = useFormattingStore((s) => s.sysprompt.current);
  const loadAllFormatting = useFormattingStore((s) => s.loadAllKinds);

  // 激活的 Persona
  const activePersona = usePersonaStore((s) => s.activePersona);
  const loadActivePersona = usePersonaStore((s) => s.loadActive);

  // 群聊生成 hook（内部根据 currentChat.groupId 自动识别）
  const groupGen = useGroupGeneration();
  const isGroupChat = groupGen.isGroupChat;
  const groupMembers = groupGen.members;

  useEffect(() => { loadWiSettings(); }, [loadWiSettings]);
  useEffect(() => { void loadWiBooks(); }, [loadWiBooks]);
  useEffect(() => { void loadAllFormatting(); }, [loadAllFormatting]);
  useEffect(() => { void loadActivePersona(); }, [loadActivePersona]);
  // 自动挂载/卸载当前角色卡内嵌的 extensions.tavern_helper.scripts（如调度器脚本）
  useEffect(() => {
    syncCharacterTavernHelperScripts(currentCharacter, tavernHelperEnabled);
  }, [currentCharacter, tavernHelperEnabled]);

  // 在进入 text_completion 分类时预加载 textgen 预设 + 同步 apiType
  useEffect(() => {
    if (config.activeCategory === "text_completion") {
      const provider = config.activeProviders.text_completion;
      if (provider) {
        // 尝试将 connection 的 provider id 同步到 textgen-preset-store。
        // 如果 provider id 与 textgen 枚举不一致 store 会忙使用默认 apiType。
        try { void setTextgenApiType(provider as never); } catch { /* noop */ }
      }
      void loadTextgenPresets();
    }
  }, [config.activeCategory, config.activeProviders, setTextgenApiType, loadTextgenPresets]);

  /** 构造 worldInfo 请求字段：全局 + 角色 + 聊天三级联动 */
  const buildWorldInfoPayload = useCallback(() => {
    const globalBookIds = wiSettings.globalSelect ?? [];
    const characterBookId = currentCharacter?.worldInfoBookId ?? undefined;
    const chatBookIds = currentChat?.metadata?.world_info_book_ids ?? [];
    if (!globalBookIds.length && !characterBookId && !chatBookIds.length) return undefined;
    return {
      globalBookIds,
      characterBookId: characterBookId ?? undefined,
      chatBookIds,
      settings: wiSettings as unknown as Record<string, unknown>,
    };
  }, [wiSettings, currentCharacter, currentChat]);

  const [input, setInput] = useState("");
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const [isAtBottom, setIsAtBottom] = useState(true);
  // 消息搜索状态
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchMatchIds, setSearchMatchIds] = useState<string[]>([]);
  const [searchActiveIndex, setSearchActiveIndex] = useState(0);
  // 多选模式状态
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  // 附件预贴（Task 12 骨架）：选中后转 base64 入 attachments，发送时写进 message.extra.files
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [attachments, setAttachments] = useState<Array<{ name: string; size: number; mimeType: string; text?: string; url: string }>>([]);
  const [dragOver, setDragOver] = useState(false);
  // @ 提及状态
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionAtIndex, setMentionAtIndex] = useState(-1);
  const [mentionSelectedIndex, setMentionSelectedIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const messages = currentChat?.messages ?? [];

  // Ctrl+F 快捷键唤出搜索栏
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "f") {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // 搜索匹配逻辑
  const handleSearch = useCallback((query: string) => {
    setSearchQuery(query);
    if (!query.trim()) {
      setSearchMatchIds([]);
      setSearchActiveIndex(0);
      return;
    }
    const q = query.toLowerCase();
    const matched = (currentChat?.messages ?? []).filter(m => m.content.toLowerCase().includes(q)).map(m => m.id);
    setSearchMatchIds(matched);
    setSearchActiveIndex(0);
    // 跳转到第一个匹配
    if (matched.length > 0) {
      document.getElementById(`msg-${matched[0]}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [currentChat?.messages]);

  const handleSearchNavigate = useCallback((index: number) => {
    setSearchActiveIndex(index);
    const id = searchMatchIds[index];
    if (id) {
      document.getElementById(`msg-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [searchMatchIds]);

  // 从 connection-store 获取当前活跃的 provider/model/baseUrl（自动兼容反向代理预设）
  const activeProvider = config.activeProviders[config.activeCategory] ?? "openai";
  const activeModel = config.selectedModels[activeProvider] ?? "";
  const activeBaseUrl = resolveEffectiveBaseUrl(activeProvider, config) ?? "";
  const isConnected = connectionStatus[activeProvider] === "connected";
  const thinkingMode = useReadingStore((s) => s.thinkingMode);
  const maxOutputTokens = useReadingStore((s) => s.maxOutputTokens);
  const antiRepetition = useReadingStore((s) => s.antiRepetition);
  const ambientBackdrop = useReadingStore((s) => s.ambientBackdrop);
  const focusMode = useReadingStore((s) => s.focusMode);
  const openPortraitLightbox = useReadingStore((s) => s.openPortraitLightbox);

  /** text_completion 分类下把 chat 消息列表拼接为单一 prompt（instruct mode 优先） */
  const buildTextgenPrompt = useCallback(
    (history: { role: string; content: string }[], systemPrompt: string | undefined) => {
      const formatting = config.formatting ?? DEFAULT_FORMATTING_GLOBAL;
      const charName = currentCharacter?.name ?? "Assistant";
      const userName = activePersona?.name || "User";
      // 根据描述注入位置计算 persona 描述
      // 0=IN_PROMPT (默认填入 {{persona}} 宏), 9=NONE (不注入), 其他位置需后续处理
      const personaDesc = activePersona?.description ?? "";
      const personaInPrompt = activePersona && activePersona.descriptionPosition === 0 ? personaDesc : "";
      const macros: MacroContext = {
        user: userName,
        char: charName,
        persona: personaInPrompt,
        description: currentCharacter?.description ?? "",
        personality: currentCharacter?.personality ?? "",
        scenario: currentCharacter?.scenario ?? "",
        system: systemPrompt,
        model: activeModel,
        mesExamples: currentCharacter?.exampleDialogue ?? "",
        lastMessage: messages.length > 0 ? messages[messages.length - 1].content : "",
        lastUserMessage: [...messages].reverse().find(m => m.role === "user")?.content ?? "",
        lastCharMessage: [...messages].reverse().find(m => m.role === "assistant")?.content ?? "",
        input: input,
        chatVariables: (currentChat?.metadata as Record<string, unknown>)?.variables as Record<string, string> | undefined ?? {},
      };

      // sysprompt content 作为 system 默认（未启用时也使用）
      const effectiveSystem =
        formatting.sysprompt_enabled && syspromptTpl?.content
          ? syspromptTpl.content
          : systemPrompt;

      if (formatting.instruct_enabled) {
        const typedHistory = history.map((m) => ({
          role: (m.role === "user" || m.role === "assistant" || m.role === "system" ? m.role : "user") as
            | "user"
            | "assistant"
            | "system",
          content: m.content,
        }));
        return buildInstructPrompt({
          context: contextTpl,
          instruct: instructTpl,
          sysprompt: syspromptTpl,
          formatting,
          systemPrompt: effectiveSystem,
          history: typedHistory,
          macros,
          isImpersonating: false,
        });
      }

      return buildSimplePrompt({
        context: contextTpl,
        sysprompt: syspromptTpl,
        formatting,
        systemPrompt: effectiveSystem,
        history,
        charName,
        userName,
        macros,
      });
    },
    [config.formatting, currentCharacter, contextTpl, instructTpl, syspromptTpl],
  );

  /** 调用 textgen 后端：返回 stream Response */
  const callTextgen = useCallback(
    async (
      history: { role: string; content: string }[],
      systemPrompt: string | undefined,
      signal: AbortSignal,
    ) => {
      const apiType = activeProvider; // text_completion 下同名
      const apiServer = activeBaseUrl || "";
      const prompt = buildTextgenPrompt(history, systemPrompt);

      // 合成 stop strings 并并入 textgen settings
      const formatting = config.formatting ?? DEFAULT_FORMATTING_GLOBAL;
      const charName = currentCharacter?.name ?? "Assistant";
      const stops = collectStopStrings({
        context: contextTpl,
        instruct: instructTpl,
        formatting,
        charName,
        userName: activePersona?.name || "User",
        instructEnabled: formatting.instruct_enabled,
      });
      const mergedSettings = stops.length
        ? {
            ...textgenSettings,
            stop: Array.from(
              new Set([
                ...(((textgenSettings as Record<string, unknown>).stop as string[] | undefined) ?? []),
                ...stops,
              ]),
            ),
          }
        : textgenSettings;

      return fetch("/api/text-completions/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiType,
          apiServer,
          model: activeModel || undefined,
          prompt,
          settings: mergedSettings,
          worldInfo: buildWorldInfoPayload()
            ? { ...buildWorldInfoPayload(), chatTexts: history.map((m) => `${m.role}: ${m.content}`) }
            : undefined,
        }),
        signal,
      });
    },
    [activeProvider, activeBaseUrl, activeModel, textgenSettings, buildTextgenPrompt, config.formatting, contextTpl, instructTpl, currentCharacter, activePersona, buildWorldInfoPayload],
  );

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    messagesEndRef.current?.scrollIntoView({ behavior });
  }, []);

  // 监听容器滚动：距底 < 80px 认为在底部
  const handleScroll = () => {
    const el = messagesContainerRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setIsAtBottom(distance < 80);
  };

  useEffect(() => {
    if (isAtBottom) scrollToBottom("smooth");
  }, [messages, isAtBottom, scrollToBottom]);

  // 初次进入会话时直接跳到底
  useEffect(() => {
    scrollToBottom("auto");
  }, [currentChat?.id, scrollToBottom]);

  const handleStop = () => {
    abortControllerRef.current?.abort();
    setIsGenerating(false);
    void eventSource.emit(event_types.GENERATION_STOPPED);
  };

  /** 调用浏览器 SpeechSynthesis 朗读文本 */
  const speakText = useCallback((text: string) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      toast.warning("当前浏览器不支持语音合成");
      return;
    }
    const trimmed = (text || "").trim();
    if (!trimmed) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(trimmed);
    window.speechSynthesis.speak(u);
  }, []);

  /** 构造发送给 /api/chat 的完整结构化请求体（支持预设、角色全字段、多模态附件、NDJSON 思考链流） */
  const buildChatRequestBody = useCallback(
    (
      chatMessages: Array<{
        id?: string;
        role: "user" | "assistant" | "system";
        name?: string;
        content: string;
        isUser?: boolean;
        isSystem?: boolean;
        attachments?: Array<{ name?: string; mimeType?: string; url?: string; text?: string }>;
      }>,
      extra?: {
        generationType?: "normal" | "continue" | "impersonate" | "quiet";
        quietPrompt?: string;
        streamFormat?: "text" | "ndjson";
        extraInjections?: Array<{
          content: string;
          role: "system" | "user" | "assistant";
          depth: number;
          order?: number;
          source?: string;
        }>;
      },
    ) => ({
      chatId: currentChat?.id,
      characterId: currentCharacter?.id,
      personaId: activePersona?.id,
      presetId: activePresetId ?? undefined,
      messages: chatMessages,
      provider: activeProvider,
      model: activeModel,
      customBaseURL: activeBaseUrl || undefined,
      thinkingMode,
      maxTokens: maxOutputTokens,
      antiRepetition,
      worldInfo: buildWorldInfoPayload(),
      generationType: extra?.generationType ?? "normal",
      quietPrompt: extra?.quietPrompt,
      extraInjections: extra?.extraInjections,
      streamFormat: extra?.streamFormat ?? "ndjson",
    }),
    [
      currentChat?.id,
      currentCharacter?.id,
      activePersona?.id,
      activePresetId,
      activeProvider,
      activeModel,
      activeBaseUrl,
      thinkingMode,
      maxOutputTokens,
      antiRepetition,
      buildWorldInfoPayload,
    ],
  );

  /** 同步服务端宏执行产生的变量变更到本地 store */
  const syncReturnedVariables = useCallback((vars?: Record<string, unknown>) => {
    if (!vars) return;
    useChatStore.setState((state) =>
      state.currentChat
        ? {
            currentChat: {
              ...state.currentChat,
              metadata: { ...(state.currentChat.metadata ?? {}), variables: vars },
            },
          }
        : state,
    );
  }, []);

  const slashHandlersRef = useRef<{
    sendMessageContent: (text: string) => Promise<void>;
    triggerAssistantReply: () => Promise<void>;
    handleContinue: () => Promise<void>;
    handleImpersonate: () => Promise<void>;
    handleRegenerate: () => Promise<void>;
  }>({
    sendMessageContent: async () => {},
    triggerAssistantReply: async () => {},
    handleContinue: async () => {},
    handleImpersonate: async () => {},
    handleRegenerate: async () => {},
  });

  /** 构建统一 STscript 斜杠命令执行上下文（聊天输入 / Quick Replies / Tavern Helper 卡片共用） */
  const buildSlashContext = useCallback((): SlashCommandContext => {
    const getGlobalVars = (): Record<string, unknown> => {
      if (typeof window === "undefined") return {};
      try {
        return JSON.parse(window.localStorage.getItem("st_global_vars") || "{}") as Record<string, unknown>;
      } catch {
        return {};
      }
    };
    const setGlobalVars = (vars: Record<string, unknown>) => {
      if (typeof window === "undefined") return;
      window.localStorage.setItem("st_global_vars", JSON.stringify(vars));
    };

    return {
      getChatVars: () =>
        ((useChatStore.getState().currentChat?.metadata?.variables as Record<string, unknown> | undefined) ?? {}),
      setChatVars: async (vars) => {
        const chat = useChatStore.getState().currentChat;
        if (!chat?.id) return;
        const meta = { ...(chat.metadata ?? {}), variables: vars };
        useChatStore.setState((s) => (s.currentChat ? { currentChat: { ...s.currentChat, metadata: meta } } : s));
        await fetch(`/api/chats/${chat.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ metadata: meta }),
        }).catch(() => {});
        void eventSource.emit(event_types.VARIABLE_UPDATED, vars);
      },
      getGlobalVars,
      setGlobalVars,
      notify: (msg, level = "info") => toast[level](msg),
      actions: {
        sendUserMessage: async (text) => {
          await slashHandlersRef.current.sendMessageContent(text);
        },
        sendAs: async (name, text) => {
          const chat = useChatStore.getState().currentChat;
          if (!chat?.id) return;
          const m = await persistMessage(chat.id, {
            name,
            isUser: false,
            content: text,
            role: "assistant",
          });
          if (m) addMessage(m);
        },
        addSystemMessage: async (text) => {
          const chat = useChatStore.getState().currentChat;
          if (!chat?.id) return;
          const m = await persistMessage(chat.id, {
            name: "System",
            isUser: false,
            content: text,
            role: "system",
            isSystem: true,
          });
          if (m) addMessage(m);
        },
        renameLastMessage: async (name) => {
          const chat = useChatStore.getState().currentChat;
          const last = chat?.messages[chat.messages.length - 1];
          if (!last) return;
          useChatStore.getState().patchMessage(last.id, { name });
        },
        clearChat: async () => {
          const chat = useChatStore.getState().currentChat;
          if (!chat?.id) return;
          const ok = await useUiStore.getState().openDialog({
            type: "confirm",
            title: "清空会话",
            message: "确定要清空当前会话的所有消息吗？",
          });
          if (!ok) return;
          for (const m of chat.messages) await deleteMessage(chat.id, m.id);
          toast.success("已清空会话");
        },
        hideMessages: async (n) => {
          const chat = useChatStore.getState().currentChat;
          if (!chat?.id) return;
          const visible = chat.messages.filter((m) => !m.isSystem).slice(-n);
          for (const m of visible) await setMessageHidden(chat.id, m.id, true);
          toast.info(`已隐藏 ${visible.length} 条消息`);
        },
        unhideMessages: async (n) => {
          const chat = useChatStore.getState().currentChat;
          if (!chat?.id) return;
          const hidden = chat.messages.filter((m) => m.isSystem).slice(-n);
          for (const m of hidden) await setMessageHidden(chat.id, m.id, false);
          toast.info(`已取消隐藏 ${hidden.length} 条消息`);
        },
        deleteMessages: async (n) => {
          const chat = useChatStore.getState().currentChat;
          if (!chat?.id) return;
          const toDel = chat.messages.slice(-n);
          for (const m of toDel) await deleteMessage(chat.id, m.id);
          toast.info(`已删除 ${toDel.length} 条消息`);
        },
        continueGen: async () => {
          await slashHandlersRef.current.handleContinue();
        },
        impersonate: async () => {
          await slashHandlersRef.current.handleImpersonate();
        },
        triggerGen: async () => {
          if (isGroupChat) {
            setIsGenerating(true);
            const ac = new AbortController();
            abortControllerRef.current = ac;
            try {
              await groupGen.runGroupGeneration({ type: "auto", signal: ac.signal });
            } finally {
              setIsGenerating(false);
              abortControllerRef.current = null;
            }
          } else {
            const list = useChatStore.getState().currentChat?.messages ?? [];
            const last = list[list.length - 1];
            if (last && last.role === "assistant") {
              await slashHandlersRef.current.handleRegenerate();
            } else {
              await slashHandlersRef.current.triggerAssistantReply();
            }
          }
        },
        createBranch: async () => {
          const chat = useChatStore.getState().currentChat;
          const last = chat?.messages[chat.messages.length - 1];
          if (!last || !chat?.id) return;
          const newId = await createBranch(chat.id, last.id);
          if (newId) {
            const ok = await useUiStore.getState().openDialog({
              type: "confirm",
              title: "分支已创建",
              message: "是否立即切换到新分支？",
            });
            if (ok) await useChatStore.getState().loadChat(newId);
          }
        },
        goToMessage: (idx) => {
          const list = useChatStore.getState().currentChat?.messages ?? [];
          if (idx < 1 || idx > list.length) {
            toast.warning(`消息序号超出范围 (1~${list.length})`);
            return;
          }
          document
            .getElementById(`msg-${list[idx - 1].id}`)
            ?.scrollIntoView({ behavior: "smooth", block: "center" });
        },
        setAuthorsNote: async (text, depth) => {
          const chat = useChatStore.getState().currentChat;
          if (!chat?.id) return;
          const meta = {
            ...(chat.metadata ?? {}),
            note_prompt: text,
            ...(depth !== undefined ? { note_depth: depth } : {}),
          };
          useChatStore.setState((s) => (s.currentChat ? { currentChat: { ...s.currentChat, metadata: meta } } : s));
          await fetch(`/api/chats/${chat.id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ metadata: meta }),
          }).catch(() => {});
        },
        speakLast: (text) => {
          if (text) {
            speakText(text);
            return;
          }
          const last = [...(useChatStore.getState().currentChat?.messages ?? [])]
            .reverse()
            .find((m) => m.role === "assistant");
          if (last) speakText(last.content);
        },
        exportChat: (fmt = "jsonl") => {
          const chat = useChatStore.getState().currentChat;
          if (!chat?.id) return;
          const a = document.createElement("a");
          a.href = `/api/chats/${chat.id}/export?format=${encodeURIComponent(fmt)}`;
          a.click();
        },
        showModelInfo: () =>
          `当前模型：${activeModel || "未选择"} | 提供商：${activeProvider} | 模式：${config.activeCategory}`,
        estimateTokens: (argText) => {
          const text =
            argText ||
            (useChatStore.getState().currentChat?.messages ?? []).map((m) => m.content).join("\n");
          let cjk = 0;
          let other = 0;
          for (const ch of text) {
            if (/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(ch)) cjk++;
            else other++;
          }
          const est = Math.ceil(cjk / 1.5 + other / 4);
          return `字符数：${text.length.toLocaleString()} · 估算 Token：~${est.toLocaleString()}`;
        },
        getMacroContext: () => ({
          user: activePersona?.name || "User",
          char: currentCharacter?.name || "Assistant",
          persona: activePersona?.description ?? "",
          model: activeModel,
        }),
      },
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeModel, activeProvider, config.activeCategory, activePersona, currentCharacter, isGroupChat, speakText]);

  const sendMessageContent = async (userContentRaw: string) => {
    const userContent = userContentRaw.trim();
    if (!userContent && attachments.length === 0) return;

    if (!activeModel) {
      toast.warning("请先在「API 连接配置」中选择模型");
      return;
    }

    // 【群聊分支】
    if (isGroupChat) {
      setIsGenerating(true);
      const abortController = new AbortController();
      abortControllerRef.current = abortController;
      try {
        await groupGen.runGroupGeneration({
          userContent,
          type: "normal",
          signal: abortController.signal,
          onError: (m) => toast.error(`群聊生成失败: ${m}`),
        });
      } finally {
        setIsGenerating(false);
        abortControllerRef.current = null;
      }
      return;
    }

    const chatId = currentChat?.id;
    const currentAttach = [...attachments];
    const userName = activePersona?.name || "User";

    const userMsg: Parameters<typeof addMessage>[0] = {
      id: crypto.randomUUID(),
      name: userName,
      isUser: true,
      role: "user",
      content: userContent,
      createdAt: new Date(),
      extra: currentAttach.length > 0 ? { files: currentAttach } : undefined,
    };
    addMessage(userMsg);
    void eventSource.emit(event_types.MESSAGE_SENT, userMsg);

    if (chatId) {
      void persistMessage(
        chatId,
        {
          name: userName,
          isUser: true,
          content: userContent,
          role: "user",
          extra: currentAttach.length > 0 ? { files: currentAttach } : undefined,
        },
        userMsg.id,
      );
    }

    setAttachments([]);
    await triggerAssistantReply();
  };

  /** 基于当前聊天历史直接触发一次新的 AI 回复（供普通发送与 TavernHelper `/trigger` 共用） */
  const triggerAssistantReply = async () => {
    if (!activeModel) {
      toast.warning("请先在「API 连接配置」中选择模型");
      return;
    }

    const chatId = useChatStore.getState().currentChat?.id;
    const charName = currentCharacter?.name ?? "Assistant";
    const assistantMsgId = crypto.randomUUID();
    const genStarted = new Date().toISOString();

    // 触发角色内嵌 TavernHelper 脚本的生成前事件（如海潮调度器 injectPrompts）
    await eventSource.emit(event_types.GENERATION_AFTER_COMMANDS, { type: "normal" });
    await eventSource.emit(event_types.GENERATE_BEFORE_COMBINE_PROMPTS, { type: "normal" });
    const dynamicInjections = collectInjectedPrompts(true);

    addMessage({
      id: assistantMsgId,
      name: charName,
      isUser: false,
      role: "assistant",
      content: "",
      genStarted,
      createdAt: new Date(),
    });

    setIsGenerating(true);
    void eventSource.emit(event_types.GENERATION_STARTED, { type: "normal" });

    try {
      const abortController = new AbortController();
      abortControllerRef.current = abortController;

      const latestMsgs = useChatStore.getState().currentChat?.messages ?? [];
      const historyForApi = latestMsgs
        .filter((m) => m.id !== assistantMsgId)
        .map((m) => ({
          id: m.id,
          role: m.role,
          name: m.name,
          content: m.content,
          isUser: m.isUser,
          isSystem: m.isSystem,
          attachments: m.extra?.files,
        }));

      const useTextgen = config.activeCategory === "text_completion";
      const response = useTextgen
        ? await callTextgen(
            historyForApi.filter((m) => !m.isSystem).map((m) => ({ role: m.role, content: m.content })),
            currentCharacter?.systemPrompt || currentCharacter?.description || undefined,
            abortController.signal,
          )
        : await fetch("/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(
              buildChatRequestBody(historyForApi, {
                extraInjections: dynamicInjections.length > 0 ? dynamicInjections : undefined,
              }),
            ),
            signal: abortController.signal,
          });

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error?.error || "Generation failed");
      }

      const reader = response.body?.getReader();
      if (!reader) throw new Error("No response body");

      let fullContent = "";
      let extraMeta: Record<string, unknown> = { api: activeProvider, model: activeModel };

      if (useTextgen) {
        fullContent = await consumeTextgenStream(reader, { onChunk: (s) => updateLastMessage(s) });
      } else {
        const ndRes = await consumeChatNdjsonStream(reader, {
          onChunk: (s) => updateLastMessage(s),
          onReasoning: (r) => {
            useChatStore.getState().patchMessage(assistantMsgId, {
              extra: { api: activeProvider, model: activeModel, reasoning: r },
            });
          },
          onMeta: (m) => syncReturnedVariables(m.updatedVariables),
        });
        fullContent = ndRes.content;
        extraMeta = {
          api: activeProvider,
          model: activeModel,
          ...(ndRes.reasoning ? { reasoning: ndRes.reasoning } : {}),
          ...(ndRes.reasoningDuration ? { reasoning_duration: ndRes.reasoningDuration } : {}),
          ...(ndRes.timeToFirstToken ? { time_to_first_token: ndRes.timeToFirstToken } : {}),
          ...(ndRes.tokenCount ? { token_count: ndRes.tokenCount } : {}),
          ...(ndRes.finishReason ? { finish_reason: ndRes.finishReason } : {}),
        };
        useChatStore.getState().patchMessage(assistantMsgId, {
          content: fullContent,
          genFinished: new Date().toISOString(),
          extra: extraMeta,
        });
      }

      const genFinished = new Date().toISOString();
      if (chatId && (fullContent || extraMeta.reasoning)) {
        const saved = await persistMessage(
          chatId,
          {
            name: charName,
            isUser: false,
            content: fullContent,
            role: "assistant",
            genStarted,
            genFinished,
            extra: extraMeta,
          },
          assistantMsgId,
        );
        void eventSource.emit(event_types.MESSAGE_RECEIVED, saved ?? { id: assistantMsgId, content: fullContent });
      }
    } catch (error: unknown) {
      if (error instanceof Error && error.name === "AbortError") {
        // 用户主动停止
      } else {
        const errMsg = error instanceof Error ? error.message : "Unknown error";
        updateLastMessage(`[Error: ${errMsg}]`);
        toast.error(errMsg, "生成失败");
      }
    } finally {
      setIsGenerating(false);
      abortControllerRef.current = null;
      void eventSource.emit(event_types.GENERATION_ENDED);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((!input.trim() && attachments.length === 0) || isGenerating) return;

    const raw = input.trim();

    // 斜杠命令 / STscript 优先处理（支持 | 管道与第三方插件命令）
    if (raw.startsWith("/")) {
      setInput("");
      const res = await executeSlashScript(raw, buildSlashContext());
      if (res.handled) return;
    }

    setInput("");
    await sendMessageContent(raw);
  };

  const handleExecuteQuickReply = async (entry: QuickReplyEntry) => {
    const msg = (entry.message || "").trim();
    if (!msg) return;
    if (msg.startsWith("/")) {
      await executeSlashScript(msg, buildSlashContext());
    } else if (entry.preventAutoExecute) {
      setInput((prev) => (prev ? `${prev}\n${msg}` : msg));
    } else {
      await sendMessageContent(msg);
    }
  };

  /**
   * 核心生成 helper：发起 1 个请求并把流式结果实时写到
   * currentChat.messages[lastMsg.id].swipes[newSwipeId]。
   * - 如果 newSwipeId 是当前激活的 swipe，content 同步更新；
   * - 返回该 swipe 的最终 content + abort 状态。
   * 多个 swipe 并发时，每个 Promise 各守其位，互不干扰。
   */
  const streamRegenInto = useCallback(
    async (
      lastMsg: ChatMessage,
      newSwipeId: number,
      signal: AbortSignal,
    ): Promise<{
      content: string;
      aborted: boolean;
      error?: string;
      reasoning?: string;
      reasoningDuration?: number;
      timeToFirstToken?: number;
      tokenCount?: number;
      finishReason?: string;
    }> => {
      const useTextgen = config.activeCategory === "text_completion";
      const chatMessages = messages
        .slice(0, -1)
        .map((m) => ({
          id: m.id,
          role: m.role,
          name: m.name,
          content: m.content,
          isUser: m.isUser,
          isSystem: m.isSystem,
          attachments: m.extra?.files,
        }));

      let fullContent = "";

      const onChunk = (s: string) => {
        fullContent = s;
        const cur = useChatStore
          .getState()
          .currentChat?.messages.find((m) => m.id === lastMsg.id);
        if (!cur) return;
        const swipes = Array.isArray(cur.swipes) ? [...cur.swipes] : [];
        if (newSwipeId < swipes.length) swipes[newSwipeId] = s;
        const isActive = (cur.swipeId ?? 0) === newSwipeId;
        useChatStore
          .getState()
          .patchMessage(
            lastMsg.id,
            isActive ? { swipes, content: s } : { swipes },
          );
      };

      try {
        const response = useTextgen
          ? await callTextgen(
              chatMessages.filter((m) => !m.isSystem).map((m) => ({ role: m.role, content: m.content })),
              currentCharacter?.systemPrompt || currentCharacter?.description || undefined,
              signal,
            )
          : await fetch("/api/chat", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(buildChatRequestBody(chatMessages)),
              signal,
            });

        if (!response.ok) {
          const err = await response.json().catch(() => ({}));
          throw new Error(err?.error || "Regeneration failed");
        }

        const reader = response.body?.getReader();
        if (!reader) throw new Error("No response body");

        if (useTextgen) {
          const textResult = await consumeTextgenStream(reader, { onChunk });
          return { content: textResult, aborted: false };
        }
        const ndRes = await consumeChatNdjsonStream(reader, {
          onChunk,
          onMeta: (m) => syncReturnedVariables(m.updatedVariables),
        });
        return {
          content: ndRes.content,
          aborted: false,
          reasoning: ndRes.reasoning,
          reasoningDuration: ndRes.reasoningDuration,
          timeToFirstToken: ndRes.timeToFirstToken,
          tokenCount: ndRes.tokenCount,
          finishReason: ndRes.finishReason,
        };
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          return { content: fullContent, aborted: true };
        }
        const errMsg = error instanceof Error ? error.message : "Unknown error";
        return { content: `[Error: ${errMsg}]`, aborted: false, error: errMsg };
      }
    },
    [
      messages,
      config.activeCategory,
      currentCharacter,
      callTextgen,
      buildChatRequestBody,
      syncReturnedVariables,
    ],
  );

  /**
   * 并发生成 N 个新 swipe 版本：
   * 1. 为最后一条 assistant 消息创建 N 个空 swipe 占位；
   * 2. 并发走 streamRegenInto 填充每个 swipe；
   * 3. 全部完成后一次性 updateMessage 持久化、默认激活第 1 个新 swipe。
   */
  const handleRegenerateMany = async (n: number = 1) => {
    if (isGenerating || messages.length === 0) return;
    const lastMsg = messages[messages.length - 1];
    if (lastMsg?.role !== "assistant") return;
    if (!currentChat?.id) return;

    // 【群聊分支】普通点击 = swipe（创建新版本），Shift+点击 = 整批 gen_id 重生
    if (isGroupChat) {
      if (n > 1) {
        // Shift+Click: 整批重生（原有行为）
        setIsGenerating(true);
        const abortController = new AbortController();
        abortControllerRef.current = abortController;
        try {
          await groupGen.runGroupRegenerate(abortController.signal, (m) => console.warn("[group regen]", m));
        } finally {
          setIsGenerating(false);
          abortControllerRef.current = null;
        }
        return;
      }
      // 普通点击: 对最后一条做 swipe
      const newId = await appendSwipe(currentChat.id, lastMsg.id, "", {
        send_date: new Date().toISOString(),
        gen_started: new Date().toISOString(),
        extra: { api: activeProvider, model: activeModel },
      });
      if (newId == null) return;
      setIsGenerating(true);
      const abortController = new AbortController();
      abortControllerRef.current = abortController;
      try {
        await groupGen.runGroupGeneration({
          type: "swipe",
          signal: abortController.signal,
          onError: (m) => console.warn("[group swipe]", m),
        });
        // 持久化 swipe 内容（同步到 swipes 数组 + 保留头像字段）
        const latestMsg = useChatStore.getState().currentChat?.messages.slice(-1)[0];
        if (latestMsg?.content) {
          const swipes = [...(latestMsg.swipes ?? [])];
          const swipeId = latestMsg.swipeId ?? 0;
          if (swipeId >= 0 && swipeId < swipes.length) {
            swipes[swipeId] = latestMsg.content;
          }
          await updateMessage(currentChat.id, lastMsg.id, {
            content: latestMsg.content,
            swipes,
            swipeId,
            originalAvatar: latestMsg.originalAvatar,
            forceAvatar: latestMsg.forceAvatar,
          });
        }
      } finally {
        setIsGenerating(false);
        abortControllerRef.current = null;
      }
      return;
    }

    const startedAt = new Date().toISOString();
    const count = Math.max(1, Math.min(8, Math.floor(n)));

    // 串行创建 N 个空占位（appendSwipe 内部会 PATCH DB，串行可保证 newId 递增）
    const swipeIds: number[] = [];
    for (let i = 0; i < count; i++) {
      const id = await appendSwipe(currentChat.id, lastMsg.id, "", {
        send_date: startedAt,
        gen_started: startedAt,
        extra: { api: activeProvider, model: activeModel },
      });
      if (id == null) break;
      swipeIds.push(id);
    }
    if (swipeIds.length === 0) return;

    setIsGenerating(true);
    const abortController = new AbortController();
    abortControllerRef.current = abortController;

    try {
      const results = await Promise.all(
        swipeIds.map((id) =>
          streamRegenInto(lastMsg, id, abortController.signal),
        ),
      );

      const finishedAt = new Date().toISOString();
      const cur = useChatStore
        .getState()
        .currentChat?.messages.find((m) => m.id === lastMsg.id);
      if (cur && Array.isArray(cur.swipes)) {
        const swipes = [...cur.swipes];
        const swipeInfo = Array.isArray(cur.swipeInfo) ? [...cur.swipeInfo] : [];
        results.forEach((r, idx) => {
          const id = swipeIds[idx];
          const finalContent = r.aborted
            ? (r.content.trim() || "[Aborted]")
            : r.content;
          swipes[id] = finalContent;
          if (swipeInfo[id]) {
            swipeInfo[id] = {
              ...swipeInfo[id],
              gen_finished: finishedAt,
              extra: {
                ...(swipeInfo[id].extra ?? {}),
                api: activeProvider,
                model: activeModel,
              },
            };
          }
        });
        const activeId = swipeIds[0];
        const primaryRes = results[0];
        const cleanedExtra: Record<string, unknown> = {
          ...(cur.extra ?? {}),
          api: activeProvider,
          model: activeModel,
          reasoning: primaryRes?.reasoning || undefined,
          reasoning_duration: primaryRes?.reasoningDuration || undefined,
          time_to_first_token: primaryRes?.timeToFirstToken || undefined,
          token_count: primaryRes?.tokenCount || undefined,
          finish_reason: primaryRes?.finishReason || undefined,
        };
        await updateMessage(currentChat.id, lastMsg.id, {
          content: swipes[activeId],
          swipes,
          swipeId: activeId,
          swipeInfo,
          genStarted: startedAt,
          genFinished: finishedAt,
          extra: cleanedExtra,
        });
      }
    } finally {
      setIsGenerating(false);
      abortControllerRef.current = null;
    }
  };

  /** 单个 swipe 重生成。Shift+Click 会在外层路由到 handleRegenerateMany(N)。 */
  const handleRegenerate = () => handleRegenerateMany(1);

  /**
   * Continue 续写：不创建新 swipe，在最后一条 assistant 消息的 content 后面追加生成。
   */
  const handleContinue = async () => {
    if (isGenerating || messages.length === 0) return;
    const lastMsg = messages[messages.length - 1];
    if (lastMsg?.role !== "assistant" || !lastMsg.content.trim()) return;
    if (!currentChat?.id) return;

    // 【群聊分支】续写最后一个角色的发言
    if (isGroupChat) {
      setIsGenerating(true);
      const abortController = new AbortController();
      abortControllerRef.current = abortController;
      try {
        await groupGen.runGroupGeneration({
          type: "continue",
          signal: abortController.signal,
          onError: (m) => alert(`群聊续写失败: ${m}`),
        });
      } finally {
        setIsGenerating(false);
        abortControllerRef.current = null;
      }
      return;
    }

    const baseContent = lastMsg.content;
    setIsGenerating(true);

    try {
      const abortController = new AbortController();
      abortControllerRef.current = abortController;

      const useTextgen = config.activeCategory === "text_completion";
      const chatMessages = messages.map((m) => ({
        id: m.id,
        role: m.role,
        name: m.name,
        content: m.content,
        isUser: m.isUser,
        isSystem: m.isSystem,
      }));

      const onChunk = (s: string) => {
        const cur = useChatStore
          .getState()
          .currentChat?.messages.find((m) => m.id === lastMsg.id);
        if (!cur) return;
        const newContent = baseContent + s;
        const swipes = Array.isArray(cur.swipes) ? [...cur.swipes] : [newContent];
        const swipeId = cur.swipeId ?? 0;
        if (swipes.length > swipeId) swipes[swipeId] = newContent;
        useChatStore
          .getState()
          .patchMessage(lastMsg.id, { content: newContent, swipes });
      };

      const response = useTextgen
        ? await callTextgen(
            chatMessages.filter((m) => !m.isSystem).map((m) => ({ role: m.role, content: m.content })),
            currentCharacter?.systemPrompt || currentCharacter?.description || undefined,
            abortController.signal,
          )
        : await fetch("/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(buildChatRequestBody(chatMessages, { generationType: "continue", streamFormat: "ndjson" })),
            signal: abortController.signal,
          });

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error?.error || "Continue failed");
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Error("No response body");

      let continued = "";
      let nextFinishReason: string | undefined;
      if (useTextgen) {
        continued = await consumeTextgenStream(reader, { onChunk });
      } else {
        const ndRes = await consumeChatNdjsonStream(reader, {
          onChunk,
          onMeta: (m) => syncReturnedVariables(m.updatedVariables),
        });
        continued = ndRes.content;
        nextFinishReason = ndRes.finishReason;
      }

      const finalContent = baseContent + continued;
      const cur = useChatStore
        .getState()
        .currentChat?.messages.find((m) => m.id === lastMsg.id);
      if (cur) {
        const swipes = Array.isArray(cur.swipes) ? [...cur.swipes] : [finalContent];
        const swipeId = cur.swipeId ?? 0;
        if (swipes.length > swipeId) swipes[swipeId] = finalContent;
        const mergedExtra = {
          ...(cur.extra ?? {}),
          ...(nextFinishReason ? { finish_reason: nextFinishReason } : { finish_reason: "stop" }),
        };
        await updateMessage(currentChat.id, lastMsg.id, {
          content: finalContent,
          swipes,
          extra: mergedExtra,
          genFinished: new Date().toISOString(),
        });
      }
    } catch (e) {
      if (!(e instanceof Error && e.name === "AbortError")) {
        const errMsg = e instanceof Error ? e.message : "Unknown error";
        alert(`续写失败: ${errMsg}`);
      }
    } finally {
      setIsGenerating(false);
      abortControllerRef.current = null;
    }
  };

  /**
   * Impersonate 代笔：让 AI 用用户的口吻写下一条消息，结果实时写入 input textarea，不会创建任何消息。
   */
  const handleImpersonate = async () => {
    if (isGenerating || !activeModel) return;

    // 【群聊分支】从随机一个启用成员视角代笔
    if (isGroupChat) {
      setIsGenerating(true);
      setInput("");
      const abortController = new AbortController();
      abortControllerRef.current = abortController;
      try {
        await groupGen.runGroupGeneration({
          type: "impersonate",
          signal: abortController.signal,
          onImpersonateChunk: (s) => setInput(s),
          onError: (m) => alert(`群聊代笔失败: ${m}`),
        });
      } finally {
        setIsGenerating(false);
        abortControllerRef.current = null;
      }
      return;
    }

    setIsGenerating(true);
    setInput("");

    try {
      const abortController = new AbortController();
      abortControllerRef.current = abortController;

      const useTextgen = config.activeCategory === "text_completion";
      const chatMessages = messages.map((m) => ({
        id: m.id,
        role: m.role,
        name: m.name,
        content: m.content,
        isUser: m.isUser,
        isSystem: m.isSystem,
      }));

      const onChunk = (s: string) => setInput(s);

      const response = useTextgen
        ? await callTextgen(
            chatMessages.filter((m) => !m.isSystem).map((m) => ({ role: m.role, content: m.content })),
            currentCharacter?.systemPrompt || currentCharacter?.description || undefined,
            abortController.signal,
          )
        : await fetch("/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(buildChatRequestBody(chatMessages, { generationType: "impersonate", streamFormat: "text" })),
            signal: abortController.signal,
          });

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error?.error || "Impersonate failed");
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Error("No response body");

      await (useTextgen
        ? consumeTextgenStream(reader, { onChunk })
        : consumePlainTextStream(reader, { onChunk }));
    } catch (e) {
      if (!(e instanceof Error && e.name === "AbortError")) {
        const errMsg = e instanceof Error ? e.message : "Unknown error";
        alert(`代笔失败: ${errMsg}`);
      }
    } finally {
      setIsGenerating(false);
      abortControllerRef.current = null;
    }
  };

  // 同步最新动作引用到 slashHandlersRef 与全局 TavernHelper 上下文
  useEffect(() => {
    slashHandlersRef.current = {
      sendMessageContent,
      triggerAssistantReply,
      handleContinue,
      handleImpersonate,
      handleRegenerate,
    };
    bindTavernHelperSlashContext(buildSlashContext);
    return () => bindTavernHelperSlashContext(null);
  });

  // 拖拽上传处理
  const handleDragFiles = async (fileList: FileList) => {
    const files = Array.from(fileList);
    if (!files.length) return;
    const next: Array<{ name: string; size: number; mimeType: string; text?: string; url: string }> = [];
    for (const f of files) {
      const buf = await f.arrayBuffer();
      const blob = new Blob([buf], { type: f.type });
      const url = await new Promise<string>((resolve) => {
        const r = new FileReader();
        r.onloadend = () => resolve(typeof r.result === "string" ? r.result : "");
        r.readAsDataURL(blob);
      });
      let text: string | undefined = undefined;
      if (f.type.startsWith("text/") || /\.(md|json|csv|txt)$/i.test(f.name)) {
        text = new TextDecoder().decode(buf);
      }
      next.push({ name: f.name, size: f.size, mimeType: f.type || "application/octet-stream", text, url });
    }
    setAttachments((prev) => [...prev, ...next]);
  };

  const ambientAvatarUrl =
    ambientBackdrop && currentCharacter?.avatar && currentCharacter.avatar !== "none"
      ? currentCharacter.avatar.startsWith("data:") ||
        currentCharacter.avatar.startsWith("http") ||
        currentCharacter.avatar.startsWith("/")
        ? currentCharacter.avatar
        : `/api/characters/avatar/${currentCharacter.avatar}`
      : null;

  return (
    <div
      className="relative flex flex-col h-full overflow-hidden"
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={(e) => { e.preventDefault(); if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false); }}
      onDrop={(e) => { e.preventDefault(); setDragOver(false); if (e.dataTransfer.files.length) handleDragFiles(e.dataTransfer.files); }}
    >
      {/* 角色立绘微光氛围背景（极低透明度模糊光晕，提升剧场代入感同时不干扰正文对比度） */}
      {ambientAvatarUrl && (
        <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden select-none">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={ambientAvatarUrl}
            alt=""
            aria-hidden="true"
            className="w-full h-full object-cover object-center opacity-[0.12] blur-3xl scale-110 saturate-125"
          />
          <div className="absolute inset-0 bg-gradient-to-b from-background/70 via-background/82 to-background/95" />
        </div>
      )}

      <DragOverlay visible={dragOver} />
      {/* 消息搜索栏 */}
      <ChatSearchBar
        open={searchOpen}
        onClose={() => { setSearchOpen(false); setSearchQuery(""); setSearchMatchIds([]); }}
        onSearch={handleSearch}
        matchIds={searchMatchIds}
        activeIndex={searchActiveIndex}
        onNavigate={handleSearchNavigate}
      />

      {/* Connection Warning */}
      {!isConnected && activeProvider && (
        <div className="relative z-10 bg-amber-950/50 border-b border-amber-500/30 px-4 py-2 text-xs text-amber-300 flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-amber-400" />
          尚未连接模型接口，请前往 <a href="/settings" className="underline font-medium">API 连接配置</a> 连接后再试。
        </div>
      )}
      {currentChat?.groupId && null}

      {/* Author's Note 快捷编辑（沉浸模式下隐藏以保留最大阅读视野） */}
      {!focusMode && currentChat?.id && (
        <div className="relative z-10 border-b border-border/50 bg-background/55 backdrop-blur-xs px-4 py-1 text-[11px] text-muted-foreground flex items-center gap-2">
          <span className="shrink-0">作者注释:</span>
          <input
            value={currentChat.metadata?.note_prompt ?? ""}
            onChange={(e) => {
              const note = e.target.value;
              const meta = { ...(currentChat.metadata ?? {}), note_prompt: note };
              // 本地 patch
              useChatStore.setState((state) =>
                state.currentChat
                  ? {
                      currentChat: {
                        ...state.currentChat,
                        metadata: meta,
                      },
                    }
                  : state,
              );
            }}
            onBlur={(e) => {
              const note = e.target.value;
              const meta = { ...(currentChat.metadata ?? {}), note_prompt: note };
              fetch(`/api/chats/${currentChat.id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ metadata: meta }),
              }).catch(() => { /* metadata patch 失败不影响功能 */ });
            }}
            placeholder="这里填入会被插入到 Prompt 里的提示词（可选）"
            className="flex-1 bg-transparent border-0 outline-none text-foreground placeholder:text-muted-foreground/60"
          />
        </div>
      )}

      {/* World Info indicator */}
      {!focusMode && (() => {
        const globalIds = wiSettings.globalSelect ?? [];
        const characterBookId = currentCharacter?.worldInfoBookId ?? null;
        const chatBookIds = currentChat?.metadata?.world_info_book_ids ?? [];
        const total = globalIds.length + (characterBookId ? 1 : 0) + chatBookIds.length;
        if (!total) return null;

        const nameOf = (id: string) => wiBooks.find((b) => b.id === id)?.name ?? id.slice(0, 8);
        const globalNames = globalIds.map(nameOf).filter(Boolean);
        const characterName = characterBookId ? nameOf(characterBookId) : null;
        const chatNames = chatBookIds.map(nameOf).filter(Boolean);

        return (
          <div className="relative z-10 border-b border-border/50 bg-background/50 backdrop-blur-xs px-4 py-1.5 text-xs text-muted-foreground flex items-center gap-2 flex-wrap">
            <BookOpen size={12} />
            <span>世界书已激活：</span>
            {globalNames.length > 0 && (
              <span title={globalNames.join(", ")}>全局 [{globalNames.join(" · ")}]</span>
            )}
            {characterName && (
              <span
                className="text-amber-600 dark:text-amber-400"
                title={`角色卡自带绑定。若不想让它生效，请到角色详情页把“世界书”下拉选成“无”后保存。`}
              >
                · 角色绑定 [{characterName}]
              </span>
            )}
            {chatNames.length > 0 && (
              <span title={chatNames.join(", ")}>· 聊天 [{chatNames.join(" · ")}]</span>
            )}
            {currentCharacter?.id && characterName && (
              <a
                href={`/characters/${currentCharacter.id}`}
                className="text-primary hover:underline"
                title="去角色详情页解绑世界书"
              >
                解绑角色书
              </a>
            )}
            <a href="/world-info" className="ml-auto text-primary hover:underline">管理</a>
          </div>
        );
      })()}

      {/* Messages Area */}
      <div
        ref={messagesContainerRef}
        onScroll={handleScroll}
        className="relative z-10 flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 lg:px-8 py-6 space-y-5"
      >
        {messages.length === 0 && (
          <div className="flex flex-col items-center justify-center h-full text-center max-w-md mx-auto py-12 space-y-4">
            {ambientAvatarUrl && (
              <button
                type="button"
                onClick={() => openPortraitLightbox(ambientAvatarUrl, currentCharacter?.name)}
                className="w-28 h-36 rounded-2xl overflow-hidden border border-primary/30 shadow-2xl cursor-zoom-in hover:scale-[1.02] transition-transform"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={ambientAvatarUrl}
                  alt={currentCharacter?.name ?? ""}
                  className="w-full h-full object-cover object-top"
                />
              </button>
            )}
            <div className="space-y-1.5">
              <h2 className="text-lg font-semibold text-foreground">
                {currentCharacter ? currentCharacter.name : "欢迎来到酒馆剧场"}
              </h2>
              <p className="text-sm text-muted-foreground leading-relaxed">
                {currentCharacter
                  ? "在下方输入你的行动或台词，或者点击快捷推进开启这段故事。"
                  : "从左侧选择一张角色卡，或导入你的 PNG / CHARX 角色卡开始互动小说。"}
              </p>
            </div>
          </div>
        )}
        {messages.map((message, idx) => {
          const isLast = idx === messages.length - 1;
          const streaming =
            isGenerating && isLast && message.role === "assistant";
          // 【群聊】按 originalAvatar 反查该消息对应的角色，使头像/名字 fallback 可以拿到 character.systemPrompt 等完整信息
          const msgChar =
            isGroupChat && message.originalAvatar
              ? groupMembers.find((c) => c.id === message.originalAvatar) ?? currentCharacter
              : currentCharacter;
          return (
            <div key={message.id} id={`msg-${message.id}`}>
            <MessageBubble
              message={message}
              character={msgChar}
              depth={messages.length - 1 - idx}
              slashContext={buildSlashContext()}
              isLast={isLast}
              streaming={streaming}
              generating={isGenerating}
              onContinue={
                isLast && message.role === "assistant"
                  ? () => void handleContinue()
                  : undefined
              }
              highlightText={searchQuery}
              selectable={multiSelectMode}
              selected={selectedIds.has(message.id)}
              onToggleSelect={() => {
                setSelectedIds(prev => {
                  const next = new Set(prev);
                  if (next.has(message.id)) next.delete(message.id);
                  else next.add(message.id);
                  return next;
                });
              }}
              onCopy={() => {
                if (typeof navigator !== "undefined" && navigator.clipboard) {
                  void navigator.clipboard.writeText(message.content);
                }
              }}
              onNarrate={
                message.role === "assistant"
                  ? () => speakText(message.content)
                  : undefined
              }
              onEdit={
                currentChat?.id
                  ? async (next) => {
                      await updateMessage(currentChat.id, message.id, {
                        content: next,
                      });
                    }
                  : undefined
              }
              onDelete={
                currentChat?.id
                  ? () => {
                      if (confirm("确定要删除这条消息吗？")) {
                        void deleteMessage(currentChat.id, message.id);
                      }
                    }
                  : undefined
              }
              onToggleHide={
                currentChat?.id
                  ? () =>
                      void setMessageHidden(
                        currentChat.id,
                        message.id,
                        !message.isSystem,
                      )
                  : undefined
              }
              onRegenerate={
                isLast && message.role === "assistant"
                  ? (e?: React.MouseEvent) => {
                      if (e?.shiftKey) {
                        void handleRegenerateMany(4);
                      } else {
                        void handleRegenerate();
                      }
                    }
                  : undefined
              }
              onSwipePrev={
                isLast &&
                message.role === "assistant" &&
                currentChat?.id &&
                (message.swipes?.length ?? 0) > 1 &&
                (message.swipeId ?? 0) > 0
                  ? () =>
                      void setActiveSwipe(
                        currentChat.id,
                        message.id,
                        (message.swipeId ?? 0) - 1,
                      )
                  : undefined
              }
              onSwipeNext={
                isLast &&
                message.role === "assistant" &&
                currentChat?.id &&
                (message.swipeId ?? 0) <
                  (message.swipes?.length ?? 1) - 1
                  ? () =>
                      void setActiveSwipe(
                        currentChat.id,
                        message.id,
                        (message.swipeId ?? 0) + 1,
                      )
                  : undefined
              }
              onSwipeOverflow={
                isLast && message.role === "assistant"
                  ? handleRegenerate
                  : undefined
              }
              onSwipeSelect={
                currentChat?.id
                  ? (i) =>
                      void setActiveSwipe(currentChat.id, message.id, i)
                  : undefined
              }
              onSwipeDelete={
                currentChat?.id
                  ? (i) =>
                      void deleteSwipe(currentChat.id, message.id, i)
                  : undefined
              }
              onMoveUp={
                currentChat?.id && idx > 0
                  ? () => void moveMessage(currentChat.id, message.id, "up")
                  : undefined
              }
              onMoveDown={
                currentChat?.id && idx < messages.length - 1
                  ? () => void moveMessage(currentChat.id, message.id, "down")
                  : undefined
              }
              onAddReasoning={
                currentChat?.id && message.role === "assistant" && !message.extra?.reasoning
                  ? () => void addEmptyReasoning(currentChat.id, message.id)
                  : undefined
              }
              onCreateBranch={
                currentChat?.id
                  ? async () => {
                      const newId = await createBranch(currentChat.id, message.id);
                      if (newId) {
                        if (
                          confirm("分支创建成功，是否切换到新分支？")
                        ) {
                          await useChatStore.getState().loadChat(newId);
                        }
                      } else {
                        alert("分支创建失败");
                      }
                    }
                  : undefined
              }
              onCreateBookmark={
                currentChat?.id
                  ? async () => {
                      const newId = await createBookmark(currentChat.id, message.id);
                      if (newId) {
                        alert("检查点已创建");
                      } else {
                        alert("创建检查点失败");
                      }
                    }
                  : undefined
              }
              onRemoveBookmark={
                currentChat?.id && message.bookmarkLink
                  ? async () => {
                      if (!confirm("移除检查点标记？\n（对应的分支聊天不会被删除，仅清除标记）")) return;
                      await updateMessage(currentChat.id, message.id, { bookmarkLink: null });
                    }
                  : undefined
              }
            />
            </div>
          );
        })}
        <div ref={messagesEndRef} />
      </div>

      {/* 多选操作栏 */}
      {multiSelectMode && selectedIds.size > 0 && (
        <ChatMultiSelectBar
          selectedIds={selectedIds}
          messages={messages}
          onDelete={async () => {
            if (!currentChat?.id || selectedIds.size === 0) return;
            if (!confirm(`确定删除选中的 ${selectedIds.size} 条消息吗？`)) return;
            for (const id of selectedIds) { await deleteMessage(currentChat.id, id); }
            setSelectedIds(new Set()); setMultiSelectMode(false);
          }}
          onExport={() => {
            const md = exportMessagesAsMarkdown(messages, selectedIds);
            const blob = new Blob([md], { type: "text/markdown" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a"); a.href = url;
            a.download = `chat-export-${new Date().toISOString().slice(0,10)}.md`;
            a.click(); URL.revokeObjectURL(url);
          }}
          onCopy={() => { void navigator.clipboard.writeText(selectedMessagesToText(messages, selectedIds)); }}
          onCancel={() => { setMultiSelectMode(false); setSelectedIds(new Set()); }}
        />
      )}

      {/* 跳转到底部浮动按钮 */}
      {!isAtBottom && messages.length > 0 && (
        <button
          type="button"
          onClick={() => {
            setIsAtBottom(true);
            scrollToBottom("smooth");
          }}
          title="跳到底部"
          className="absolute right-6 bottom-28 z-10 w-9 h-9 rounded-full bg-primary text-primary-foreground shadow-lg grid place-items-center hover:scale-105 transition-transform"
        >
          <ArrowDown size={16} />
        </button>
      )}

      {/* Input Area */}
      <div className="relative z-10 border-t border-border/70 bg-background/88 backdrop-blur-md px-4 sm:px-6 lg:px-8 py-3">
        <form
          onSubmit={handleSubmit}
          style={{ maxWidth: "var(--rp-max-width, 920px)" }}
          className="mx-auto"
        >
          {/* Quick Replies 快捷回复栏 */}
          <QuickReplyBar
            characterId={currentCharacter?.id}
            disabled={isGenerating}
            onExecute={(entry) => void handleExecuteQuickReply(entry)}
          />
          {/* 隐藏的文件选择器 */}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            onChange={async (e) => {
              const files = Array.from(e.target.files ?? []);
              if (!files.length) return;
              const next: typeof attachments = [];
              for (const f of files) {
                const buf = await f.arrayBuffer();
                const blob = new Blob([buf], { type: f.type });
                const url = await new Promise<string>((resolve) => {
                  const r = new FileReader();
                  r.onloadend = () =>
                    resolve(typeof r.result === "string" ? r.result : "");
                  r.readAsDataURL(blob);
                });
                let text: string | undefined = undefined;
                if (
                  f.type.startsWith("text/") ||
                  /\.(md|json|csv|txt)$/i.test(f.name)
                ) {
                  text = new TextDecoder().decode(buf);
                }
                next.push({
                  name: f.name,
                  size: f.size,
                  mimeType: f.type || "application/octet-stream",
                  text,
                  url,
                });
              }
              setAttachments((prev) => [...prev, ...next]);
              if (fileInputRef.current) fileInputRef.current.value = "";
            }}
          />

          {/* Composer 卡片 */}
          <div
            className={cn(
              "relative rounded-2xl border border-border bg-card shadow-sm transition-all",
              "focus-within:ring-2 focus-within:ring-primary/30 focus-within:border-primary/60",
              !isConnected && "opacity-80",
            )}
          >
            {/* @ 提及选择器（仅群聊模式） */}
            {isGroupChat && (
              <MentionPicker
                members={groupMembers}
                query={mentionQuery ?? ""}
                visible={mentionQuery !== null}
                selectedIndex={mentionSelectedIndex}
                onSelect={(member) => {
                  // 替换 @搜索文本 为 @角色名 + 空格
                  const before = input.slice(0, mentionAtIndex);
                  const after = input.slice(mentionAtIndex + 1 + (mentionQuery?.length ?? 0));
                  const newInput = `${before}@${member.name} ${after}`;
                  const cursorPos = mentionAtIndex + 1 + member.name.length + 1; // @名字+空格
                  setInput(newInput);
                  setMentionQuery(null);
                  setMentionSelectedIndex(0);
                  // 下一帧设置光标位置到插入文本末尾
                  setTimeout(() => {
                    const el = textareaRef.current;
                    if (el) { el.focus(); el.selectionStart = el.selectionEnd = cursorPos; }
                  }, 0);
                }}
              />
            )}
            {/* 斜杠命令提示 */}
            <SlashCommandHints
              input={input}
              visible={input.startsWith("/") && !input.includes("\n")}
              selectedIndex={0}
              onSelect={(cmd: SlashCommand) => setInput(`/${cmd.cmd} `)}
            />
            {/* 附件预贴（嵌入在卡片顶部） */}
            {attachments.length > 0 && (
              <div className="flex flex-wrap gap-1.5 px-3 pt-2.5 pb-0">
                {attachments.map((a, i) => (
                  <div
                    key={`${a.name}-${i}`}
                    className="flex items-center gap-1.5 rounded-md border border-border bg-muted/60 px-2 py-1 text-xs"
                    title={`${a.name} · ${(a.size / 1024).toFixed(1)} KB`}
                  >
                    <Paperclip size={12} className="text-muted-foreground shrink-0" />
                    <span className="max-w-[160px] truncate">{a.name}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setAttachments((prev) => prev.filter((_, idx) => idx !== i))
                      }
                      className="text-muted-foreground hover:text-destructive transition-colors"
                      title="移除附件"
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* textarea：对齐原版 #send_textarea，兼容前端卡片「填入/追加输入框」 */}
            <textarea
              id="send_textarea"
              ref={textareaRef}
              value={input}
              onInput={(e) => {
                const val = (e.currentTarget as HTMLTextAreaElement).value;
                if (val !== input) setInput(val);
              }}
              onChange={(e) => {
                const val = e.target.value;
                setInput(val);
                // 自适应高度（最大20行左右）
                const el = e.currentTarget;
                el.style.height = "auto";
                el.style.height = `${Math.min(300, el.scrollHeight)}px`;
                // @ 提及检测（仅群聊模式）
                if (isGroupChat) {
                  const cursor = el.selectionStart ?? val.length;
                  const mention = extractMentionQuery(val, cursor);
                  if (mention) {
                    setMentionQuery(mention.query);
                    setMentionAtIndex(mention.atIndex);
                    setMentionSelectedIndex(0);
                  } else {
                    setMentionQuery(null);
                  }
                }
              }}
              onKeyDown={(e) => {
                // @ 提及浮层键盘导航
                if (mentionQuery !== null && isGroupChat && groupMembers.length > 0) {
                  const q = (mentionQuery ?? "").toLowerCase();
                  const filtered = q ? groupMembers.filter((m) => m.name.toLowerCase().includes(q)) : groupMembers;
                  if (filtered.length > 0) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setMentionSelectedIndex((prev) => (prev + 1) % filtered.length);
                      return;
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setMentionSelectedIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
                      return;
                    }
                    if (e.key === "Enter" || e.key === "Tab") {
                      e.preventDefault();
                      const picked = filtered[mentionSelectedIndex];
                      if (picked) {
                        const before = input.slice(0, mentionAtIndex);
                        const after = input.slice(mentionAtIndex + 1 + (mentionQuery?.length ?? 0));
                        const newVal = `${before}@${picked.name} ${after}`;
                        const cursorPos = mentionAtIndex + 1 + picked.name.length + 1;
                        setInput(newVal);
                        setTimeout(() => {
                          const el = textareaRef.current;
                          if (el) { el.selectionStart = el.selectionEnd = cursorPos; }
                        }, 0);
                      }
                      setMentionQuery(null);
                      setMentionSelectedIndex(0);
                      return;
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setMentionQuery(null);
                      return;
                    }
                  }
                }
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSubmit(e);
                } else if (
                  e.key === "ArrowUp" &&
                  !e.shiftKey &&
                  !e.ctrlKey &&
                  !e.metaKey &&
                  input === ""
                ) {
                  const lastUser = [...messages].reverse().find((m) => m.isUser);
                  if (lastUser) {
                    e.preventDefault();
                    setInput(lastUser.content);
                  }
                }
              }}
              placeholder={
                isConnected
                  ? isGroupChat
                    ? "输入你的行动或对话 · @ 提及角色 · / 斜杠命令…"
                    : "输入你的行动、对话或心理描写…（或直接点右下角「推进剧情」）"
                  : "未连接 API。请先到「API 连接配置」完成连接。"
              }
              rows={1}
              className="block w-full resize-none bg-transparent px-4 pt-3.5 pb-2.5 text-[15px] leading-relaxed focus:outline-none placeholder:text-muted-foreground/55 min-h-[68px] max-h-[300px]"
            />

            {/* 底部 toolbar */}
            <div className="flex items-center justify-between gap-2 px-1.5 py-1.5 border-t border-border/50">
              {/* 左侧次要操作 */}
              <div className="flex items-center gap-0.5 overflow-x-auto scrollbar-thin">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:text-foreground gap-1 px-2"
                  onClick={() => setSearchOpen(!searchOpen)}
                  title="搜索消息 (Ctrl+F)"
                >
                  <SearchIcon size={14} />
                  <span className="hidden sm:inline">搜索</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:text-foreground gap-1 px-2"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isGenerating}
                  title="附加文件"
                >
                  <Paperclip size={14} />
                  <span className="hidden sm:inline">附件</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:text-foreground gap-1 px-2"
                  onClick={() => void handleImpersonate()}
                  disabled={isGenerating}
                  title="代笔（让 AI 帮你写下一条）"
                >
                  <Wand2 size={14} />
                  <span className="hidden sm:inline">代笔</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:text-foreground gap-1 px-2"
                  onClick={() => void handleContinue()}
                  disabled={
                    isGenerating ||
                    messages.length === 0 ||
                    messages[messages.length - 1]?.role !== "assistant"
                  }
                  title="续写最后一条"
                >
                  <ArrowRight size={14} />
                  <span className="hidden sm:inline">续写</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:text-foreground gap-1 px-2"
                  onClick={handleRegenerate}
                  disabled={isGenerating || messages.length === 0}
                  title="重新生成最后一条（Shift+点击 生成 4 个版本）"
                >
                  <RotateCcw size={14} />
                  <span className="hidden sm:inline">重生</span>
                </Button>
                <Button
                  type="button"
                  variant={multiSelectMode ? "secondary" : "ghost"}
                  size="sm"
                  className="text-muted-foreground hover:text-foreground gap-1 px-2"
                  onClick={() => { setMultiSelectMode(!multiSelectMode); setSelectedIds(new Set()); }}
                  title="多选消息"
                >
                  <CheckSquare size={14} />
                  <span className="hidden sm:inline">多选</span>
                </Button>
              </div>

              {/* 统计按钮（脱离 overflow 容器以允许弹出浮层） */}
              <ChatStats messages={messages} />

              {/* 右侧主操作 */}
              <div className="flex items-center gap-2 shrink-0">
                <span className="hidden md:inline text-[10px] text-muted-foreground/70 select-none">
                  Enter 发送 · Shift+Enter 换行
                </span>
                {isGenerating ? (
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    onClick={handleStop}
                    className="gap-1.5 px-3.5"
                    title="中止生成"
                  >
                    <Square size={14} />
                    <span>停止</span>
                  </Button>
                ) : !input.trim() && attachments.length === 0 && messages.length > 0 ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void sendMessageContent("继续推进当前剧情，保持细腻的氛围、动作与对话描写。")}
                    disabled={!isConnected}
                    className="gap-1.5 px-3.5"
                    title="无需手动输入「继续」，一键推进下一段剧情"
                  >
                    <Play size={13} />
                    <span>推进剧情</span>
                  </Button>
                ) : (
                  <Button
                    id="send_but"
                    type="submit"
                    size="sm"
                    disabled={!input.trim() && attachments.length === 0}
                    className="gap-1.5 px-3.5"
                    title="发送 (Enter)"
                  >
                    <Send size={14} />
                    <span>发送</span>
                  </Button>
                )}
              </div>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
