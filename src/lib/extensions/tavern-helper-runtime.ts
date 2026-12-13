"use client";

/**
 * 酒馆助手 (Tavern Helper / JS-Slash-Runner) 宿主运行时
 *
 * 让角色卡内嵌脚本（`character.extensions.tavern_helper.scripts`，如《海洋自由号》的 `tide_director.js`）
 * 以及前端卡片（`window.parent.TavernHelper`）无需安装任何外部插件即可原生运行：
 * - 暴露 `window.TavernHelper` 与全局函数：`tavern_events`、`eventOn`、`eventMakeFirst`、`eventOnce`、`eventEmit`
 * - 暴露 `getChatMessages`、`createChatMessages`、`getVariables`、`insertOrAssignVariables`、`replaceVariables`
 * - 暴露 `injectPrompts` / `uninjectPrompts`（由 chat-area 在生成前收集为 `extraInjections` 发送给 `/api/chat`）
 * - 暴露 `triggerSlash`（绑定到当前聊天页的 STscript 执行上下文）
 * - 自动挂载/卸载当前角色的 `extensions.tavern_helper.scripts`
 */

import { eventSource, event_types, type STEventListener } from "@/lib/extensions/event-bus";
import { useChatStore } from "@/stores/chat-store";
import { usePersonaStore } from "@/stores/persona-store";
import { toast } from "@/stores/ui-store";
import { replaceMacros } from "@/lib/macros/engine";
import { executeSlashScript, type SlashCommandContext } from "@/lib/slash-commands/engine";

export interface InjectedPromptEntry {
  id: string;
  position: "in_chat" | "none" | string;
  depth: number;
  role: "system" | "user" | "assistant";
  content: string;
  order?: number;
  once?: boolean;
}

const injectedPrompts = new Map<string, InjectedPromptEntry>();
let activeSlashContextGetter: (() => SlashCommandContext) | null = null;
let loadedCharScriptKey = "";
const activeScriptDisposers: Array<() => void> = [];
let runtimeBound = false;

function deepMerge(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...target };
  for (const [k, v] of Object.entries(source)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    if (
      v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      out[k] &&
      typeof out[k] === "object" &&
      !Array.isArray(out[k])
    ) {
      out[k] = deepMerge(out[k] as Record<string, unknown>, v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

/** 绑定当前聊天界面的实时斜杠命令上下文（由 ChatArea 挂载时调用） */
export function bindTavernHelperSlashContext(getter: (() => SlashCommandContext) | null): void {
  activeSlashContextGetter = getter;
}

/** 获取并可选消费所有通过 `injectPrompts()` 注册的提示词注入（供 `/api/chat` 的 `extraInjections` 使用） */
export function collectInjectedPrompts(consumeOnce = true): Array<{
  content: string;
  role: "system" | "user" | "assistant";
  depth: number;
  order?: number;
  source?: string;
}> {
  const out: Array<{
    content: string;
    role: "system" | "user" | "assistant";
    depth: number;
    order?: number;
    source?: string;
  }> = [];

  for (const [id, entry] of Array.from(injectedPrompts.entries())) {
    if (entry.content?.trim()) {
      out.push({
        content: entry.content,
        role: entry.role,
        depth: entry.depth,
        order: entry.order ?? 75,
        source: `tavern_helper:${id}`,
      });
    }
    if (consumeOnce && entry.once) {
      injectedPrompts.delete(id);
    }
  }
  return out;
}

export function clearInjectedPrompts(): void {
  injectedPrompts.clear();
}

function persistChatVariables(nextVars: Record<string, unknown>): void {
  const chat = useChatStore.getState().currentChat;
  if (!chat?.id) return;
  const meta = { ...(chat.metadata ?? {}), variables: nextVars };
  useChatStore.setState((s) =>
    s.currentChat ? { currentChat: { ...s.currentChat, metadata: meta } } : s,
  );
  void fetch(`/api/chats/${chat.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ metadata: meta }),
  }).catch(() => {});
}

function getGlobalVarsLocal(): Record<string, unknown> {
  if (typeof window === "undefined") return {};
  try {
    return JSON.parse(window.localStorage.getItem("st_global_vars") || "{}") as Record<string, unknown>;
  } catch {
    return {};
  }
}

function setGlobalVarsLocal(vars: Record<string, unknown>): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem("st_global_vars", JSON.stringify(vars));
}

/** 构造同步/异步兼容的 TavernHelper API 对象 */
export function createHostTavernHelper() {
  const makeEventReg = (register: (ev: string, fn: STEventListener) => void) => (ev: string, fn: STEventListener) => {
    register(ev, fn);
    const stop = () => {
      eventSource.removeListener(ev, fn);
    };
    const disposer = Object.assign(() => stop(), { stop });
    return disposer;
  };

  const eventOn = makeEventReg((ev, fn) => { eventSource.on(ev, fn); });
  const eventMakeFirst = makeEventReg((ev, fn) => { eventSource.makeFirst(ev, fn); });
  const eventOnce = makeEventReg((ev, fn) => { eventSource.once(ev, fn); });
  const eventEmit = (ev: string, ...args: unknown[]) => eventSource.emit(ev, ...args);

  const getChatMessages = (
    range?: string | number,
    opts?: { role?: "all" | "user" | "assistant" | "system"; hide_state?: "all" | "hidden" | "unhidden" },
  ) => {
    const msgs = useChatStore.getState().currentChat?.messages ?? [];
    let mapped = msgs.map((m, idx) => ({
      message_id: idx,
      id: m.id,
      name: m.name,
      role: m.role,
      is_user: m.isUser,
      is_system: Boolean(m.isSystem),
      is_hidden: Boolean(m.isSystem),
      message: m.content,
      mes: m.content,
      content: m.content,
      swipes: m.swipes ?? [m.content],
      swipe_id: m.swipeId ?? 0,
      data: m.extra ?? {},
    }));

    if (typeof range === "number") {
      const idx = range < 0 ? mapped.length + range : range;
      mapped = mapped[idx] ? [mapped[idx]] : [];
    } else if (typeof range === "string" && range.includes("-")) {
      const [startStr, endStr] = range.split("-");
      const start = startStr ? Math.max(0, parseInt(startStr, 10) || 0) : 0;
      const end = endStr ? parseInt(endStr, 10) + 1 : mapped.length;
      mapped = mapped.slice(start, end);
    }

    if (opts?.role && opts.role !== "all") {
      mapped = mapped.filter((m) => m.role === opts.role);
    }
    if (opts?.hide_state === "unhidden") {
      mapped = mapped.filter((m) => !m.is_hidden);
    } else if (opts?.hide_state === "hidden") {
      mapped = mapped.filter((m) => m.is_hidden);
    }
    return mapped;
  };

  const createChatMessages = async (
    items: Array<{ role?: "user" | "assistant" | "system"; name?: string; message?: string; content?: string; is_hidden?: boolean }>,
  ) => {
    const chatState = useChatStore.getState();
    const chat = chatState.currentChat;
    const persona = usePersonaStore.getState().activePersona;
    const char = chatState.currentCharacter;
    if (!chat?.id || !Array.isArray(items)) return [];

    const created = [];
    for (const item of items) {
      const role: "user" | "assistant" | "system" =
        item.role === "assistant" || item.role === "system" ? item.role : "user";
      const isUser = role === "user";
      const name = item.name || (isUser ? persona?.name || "User" : role === "system" ? "System" : char?.name || "Assistant");
      const text = item.message ?? item.content ?? "";
      const localId = crypto.randomUUID();
      const localMsg = {
        id: localId,
        name,
        isUser,
        role,
        content: text,
        isSystem: Boolean(item.is_hidden || role === "system"),
        createdAt: new Date(),
      };
      chatState.addMessage(localMsg);
      const saved = await chatState.persistMessage(
        chat.id,
        {
          name,
          isUser,
          role,
          content: text,
          isSystem: Boolean(item.is_hidden || role === "system"),
        },
        localId,
      );
      created.push(saved ?? localMsg);
    }
    return created;
  };

  const getVariables = (opt?: { type?: "chat" | "global" | "character" | "message" }) => {
    if (opt?.type === "global") return getGlobalVarsLocal();
    const chat = useChatStore.getState().currentChat;
    return ((chat?.metadata?.variables as Record<string, unknown> | undefined) ?? {});
  };

  const insertOrAssignVariables = (
    patch: Record<string, unknown>,
    opt?: { type?: "chat" | "global" | "character" | "message" },
  ) => {
    if (!patch || typeof patch !== "object") return getVariables(opt);
    const merged = deepMerge(getVariables(opt), patch);
    if (opt?.type === "global") setGlobalVarsLocal(merged);
    else persistChatVariables(merged);
    return merged;
  };

  const replaceVariables = (
    next: Record<string, unknown>,
    opt?: { type?: "chat" | "global" | "character" | "message" },
  ) => {
    const clean = next && typeof next === "object" ? { ...next } : {};
    if (opt?.type === "global") setGlobalVarsLocal(clean);
    else persistChatVariables(clean);
    return clean;
  };

  const injectPrompts = (
    prompts: Array<{
      id?: string;
      position?: string;
      depth?: number;
      role?: "system" | "user" | "assistant";
      content: string;
      order?: number;
    }>,
    opts?: { once?: boolean },
  ) => {
    if (!Array.isArray(prompts)) return;
    for (const p of prompts) {
      if (!p || typeof p.content !== "string") continue;
      const id = p.id || `inj_${Math.random().toString(36).slice(2, 8)}`;
      injectedPrompts.set(id, {
        id,
        position: p.position ?? "in_chat",
        depth: typeof p.depth === "number" ? Math.max(0, p.depth) : 1,
        role: p.role === "user" || p.role === "assistant" ? p.role : "system",
        content: p.content,
        order: p.order,
        once: Boolean(opts?.once),
      });
    }
  };

  const uninjectPrompts = (ids: string[]) => {
    if (!Array.isArray(ids)) return;
    for (const id of ids) injectedPrompts.delete(id);
  };

  const triggerSlash = async (cmd: string) => {
    const ctx: SlashCommandContext =
      activeSlashContextGetter?.() ?? {
        getChatVars: () => getVariables({ type: "chat" }),
        setChatVars: (v) => { replaceVariables(v, { type: "chat" }); },
        getGlobalVars: () => getVariables({ type: "global" }),
        setGlobalVars: (v) => { replaceVariables(v, { type: "global" }); },
        notify: (m, lvl) => toast[lvl ?? "info"](m),
        actions: {},
      };
    const res = await executeSlashScript(cmd, ctx);
    return res.pipe;
  };

  const substituteParams = (text: string) => {
    const chat = useChatStore.getState().currentChat;
    const char = useChatStore.getState().currentCharacter;
    const persona = usePersonaStore.getState().activePersona;
    return replaceMacros(text, {
      user: persona?.name || "User",
      char: char?.name || "Assistant",
      persona: persona?.description ?? "",
      chatVariables: (chat?.metadata?.variables as Record<string, unknown> | undefined) ?? {},
      globalVariables: getGlobalVarsLocal(),
    });
  };

  return {
    tavern_events: event_types,
    eventOn,
    eventMakeFirst,
    eventOnce,
    eventEmit,
    getChatMessages,
    createChatMessages,
    getVariables,
    insertOrAssignVariables,
    replaceVariables,
    injectPrompts,
    uninjectPrompts,
    triggerSlash,
    substituteParams,
    substitudeMacros: substituteParams,
    toastr: {
      info: (m: string, t?: string) => toast.info(m, t),
      success: (m: string, t?: string) => toast.success(m, t),
      warning: (m: string, t?: string) => toast.warning(m, t),
      error: (m: string, t?: string) => toast.error(m, t),
    },
  };
}

/** 将 TavernHelper API 绑定到宿主 window 全局（供角色内嵌脚本和前端卡片 window.parent.TavernHelper 使用） */
export function initHostTavernHelper(): void {
  if (typeof window === "undefined" || runtimeBound) return;
  runtimeBound = true;

  const api = createHostTavernHelper();
  const w = window as unknown as Record<string, unknown>;
  w.TavernHelper = api;
  w.tavern_events = api.tavern_events;
  w.eventOn = api.eventOn;
  w.eventMakeFirst = api.eventMakeFirst;
  w.eventOnce = api.eventOnce;
  w.eventEmit = api.eventEmit;
  w.getChatMessages = api.getChatMessages;
  w.createChatMessages = api.createChatMessages;
  w.getVariables = api.getVariables;
  w.insertOrAssignVariables = api.insertOrAssignVariables;
  w.replaceVariables = api.replaceVariables;
  w.injectPrompts = api.injectPrompts;
  w.uninjectPrompts = api.uninjectPrompts;
  w.triggerSlash = api.triggerSlash;
}

/** 卸载当前角色已挂载的所有 TavernHelper 角色脚本 */
export function unloadCharacterTavernHelperScripts(): void {
  while (activeScriptDisposers.length > 0) {
    const fn = activeScriptDisposers.pop();
    try {
      fn?.();
    } catch {
      // ignore
    }
  }
  loadedCharScriptKey = "";
  clearInjectedPrompts();
}

/**
 * 挂载角色卡内嵌的 `character.extensions.tavern_helper.scripts`
 * （如《海洋自由号》的 `tide_director.js` 调度器）
 */
export function syncCharacterTavernHelperScripts(
  character: { id: string; name: string; extensions?: Record<string, unknown> } | null | undefined,
  enabled = true,
): number {
  if (typeof window === "undefined") return 0;
  initHostTavernHelper();

  if (!character || !enabled) {
    unloadCharacterTavernHelperScripts();
    return 0;
  }

  const th = character.extensions?.tavern_helper as
    | { scripts?: Array<{ id?: string; name?: string; enabled?: boolean; type?: string; content?: string }> }
    | undefined;
  const scripts = Array.isArray(th?.scripts)
    ? th.scripts.filter((s) => s && s.enabled !== false && typeof s.content === "string" && s.content.trim())
    : [];

  const nextKey = `${character.id}:${scripts.map((s) => s.id || s.name).join(",")}`;
  if (nextKey === loadedCharScriptKey) return scripts.length;

  unloadCharacterTavernHelperScripts();
  loadedCharScriptKey = nextKey;

  let mountedCount = 0;
  for (const script of scripts) {
    try {
      const runner = new Function(script.content!);
      runner();
      mountedCount++;
    } catch (err) {
      console.error(`[TavernHelper] 角色脚本 "${script.name ?? script.id}" 加载失败:`, err);
    }
  }
  return mountedCount;
}
