"use client";

/**
 * SillyTavern 浏览器端扩展运行时与 Compat Shim
 *
 * 在 `window` 上暴露完整的 SillyTavern 标准 API：
 * - `window.SillyTavern.getContext()`
 * - `window.__ST_COMPAT__`（供 `/api/st-shim/*.js` 虚拟 ES Module 桥接调用）
 * - `window.toastr`（桥接到现代 React Toast 系统）
 * - `window.$` / `window.jQuery` 轻量兼容实现（让只做 DOM 挂载与事件监听的 ST 扩展免崩溃运行）
 * - `loadEnabledThirdPartyExtensions()` 动态注入已启用的第三方扩展 CSS + ES Module
 */

import { eventSource, event_types } from "@/lib/extensions/event-bus";
import { SlashCommandParser, ensureBuiltinSlashCommands } from "@/lib/slash-commands/engine";
import { replaceMacros, registerCustomMacro } from "@/lib/macros/engine";
import { useChatStore } from "@/stores/chat-store";
import { usePersonaStore } from "@/stores/persona-store";
import { useConnectionStore } from "@/lib/stores/connection-store";
import { toast, useUiStore } from "@/stores/ui-store";
import { initHostTavernHelper } from "@/lib/extensions/tavern-helper-runtime";
import type { ExtensionRecord } from "@/types/extensions";

export interface LoadedExtensionState {
  name: string;
  displayName: string;
  status: "loaded" | "error" | "skipped";
  error?: string;
}

const loadedSlugs = new Set<string>();
const loadedStates = new Map<string, LoadedExtensionState>();
const extensionSettingsCache: Record<string, Record<string, unknown>> = {};
const extensionIdByName = new Map<string, string>();
let compatInstalled = false;

/** 轻量级 jQuery-lite 兼容封装（仅覆盖第三方 ST 扩展设置面板常用 API，不干扰 React 树） */
function createJQueryLite() {
  class JQLite {
    elements: HTMLElement[];
    constructor(selector: unknown) {
      if (typeof selector === "function") {
        if (document.readyState === "loading") {
          document.addEventListener("DOMContentLoaded", () => (selector as () => void)());
        } else {
          queueMicrotask(() => (selector as () => void)());
        }
        this.elements = [];
        return;
      }
      if (!selector) {
        this.elements = [];
      } else if (selector instanceof JQLite) {
        this.elements = selector.elements;
      } else if (selector instanceof HTMLElement) {
        this.elements = [selector];
      } else if (typeof selector === "string") {
        const trimmed = selector.trim();
        if (trimmed.startsWith("<")) {
          const tpl = document.createElement("template");
          tpl.innerHTML = trimmed;
          this.elements = Array.from(tpl.content.children) as HTMLElement[];
        } else {
          try {
            this.elements = Array.from(document.querySelectorAll(trimmed)) as HTMLElement[];
          } catch {
            this.elements = [];
          }
        }
      } else {
        this.elements = [];
      }
    }
    get length() {
      return this.elements.length;
    }
    append(content: unknown) {
      for (const el of this.elements) {
        if (typeof content === "string") el.insertAdjacentHTML("beforeend", content);
        else if (content instanceof HTMLElement) el.appendChild(content);
        else if (content instanceof JQLite) content.elements.forEach((c) => el.appendChild(c));
      }
      return this;
    }
    prepend(content: unknown) {
      for (const el of this.elements) {
        if (typeof content === "string") el.insertAdjacentHTML("afterbegin", content);
        else if (content instanceof HTMLElement) el.prepend(content);
        else if (content instanceof JQLite) content.elements.forEach((c) => el.prepend(c));
      }
      return this;
    }
    empty() {
      this.elements.forEach((el) => { el.innerHTML = ""; });
      return this;
    }
    remove() {
      this.elements.forEach((el) => el.remove());
      return this;
    }
    html(val?: string) {
      if (val === undefined) return this.elements[0]?.innerHTML ?? "";
      this.elements.forEach((el) => { el.innerHTML = val; });
      return this;
    }
    text(val?: string) {
      if (val === undefined) return this.elements[0]?.textContent ?? "";
      this.elements.forEach((el) => { el.textContent = val; });
      return this;
    }
    val(v?: unknown) {
      const first = this.elements[0] as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | undefined;
      if (v === undefined) return first?.value ?? "";
      this.elements.forEach((el) => {
        (el as HTMLInputElement).value = String(v);
      });
      return this;
    }
    prop(name: string, v?: unknown) {
      const first = this.elements[0] as unknown as Record<string, unknown> | undefined;
      if (v === undefined) return first?.[name];
      this.elements.forEach((el) => {
        (el as unknown as Record<string, unknown>)[name] = v;
      });
      return this;
    }
    attr(name: string, v?: string) {
      if (v === undefined) return this.elements[0]?.getAttribute(name);
      this.elements.forEach((el) => el.setAttribute(name, v));
      return this;
    }
    on(event: string, handler: EventListener) {
      this.elements.forEach((el) => el.addEventListener(event, handler));
      return this;
    }
    off(event: string, handler?: EventListener) {
      if (handler) this.elements.forEach((el) => el.removeEventListener(event, handler));
      return this;
    }
    trigger(event: string) {
      this.elements.forEach((el) => el.dispatchEvent(new Event(event, { bubbles: true })));
      return this;
    }
    find(sel: string) {
      const found: HTMLElement[] = [];
      this.elements.forEach((el) => {
        found.push(...(Array.from(el.querySelectorAll(sel)) as HTMLElement[]));
      });
      const res = new JQLite(null);
      res.elements = found;
      return res;
    }
    addClass(cls: string) {
      this.elements.forEach((el) => el.classList.add(...cls.split(/\s+/).filter(Boolean)));
      return this;
    }
    removeClass(cls: string) {
      this.elements.forEach((el) => el.classList.remove(...cls.split(/\s+/).filter(Boolean)));
      return this;
    }
    toggleClass(cls: string, force?: boolean) {
      this.elements.forEach((el) => el.classList.toggle(cls, force));
      return this;
    }
    show() {
      this.elements.forEach((el) => { el.style.display = ""; });
      return this;
    }
    hide() {
      this.elements.forEach((el) => { el.style.display = "none"; });
      return this;
    }
    css(prop: string | Record<string, string>, val?: string) {
      this.elements.forEach((el) => {
        if (typeof prop === "string" && val !== undefined) {
          el.style.setProperty(prop, val);
        } else if (typeof prop === "object") {
          Object.entries(prop).forEach(([k, v]) => el.style.setProperty(k, v));
        }
      });
      return this;
    }
  }

  const jq = (sel: unknown) => new JQLite(sel);
  return jq;
}

let saveSettingsTimer: number | null = null;
function saveSettingsDebounced() {
  if (typeof window === "undefined") return;
  if (saveSettingsTimer) window.clearTimeout(saveSettingsTimer);
  saveSettingsTimer = window.setTimeout(() => {
    for (const [slug, settings] of Object.entries(extensionSettingsCache)) {
      const id = extensionIdByName.get(slug);
      if (!id) continue;
      fetch(`/api/extensions/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings }),
      }).catch(() => {});
    }
    void eventSource.emit(event_types.SETTINGS_UPDATED);
  }, 400);
}

/** 构造 SillyTavern.getContext() 返回值 */
export function getSillyTavernContext() {
  const chatState = useChatStore.getState();
  const personaState = usePersonaStore.getState();
  const connState = useConnectionStore.getState();

  const currentChat = chatState.currentChat;
  const currentChar = chatState.currentCharacter;
  const persona = personaState.activePersona;
  const activeProvider = connState.config.activeProviders[connState.config.activeCategory] ?? "openai";
  const activeModel = connState.config.selectedModels[activeProvider] ?? "";

  // 将当前消息映射为兼容 ST `chat` 数组格式
  const stChat = (currentChat?.messages ?? []).map((m) => ({
    id: m.id,
    name: m.name,
    is_user: m.isUser,
    is_system: Boolean(m.isSystem),
    mes: m.content,
    send_date: m.sendDate,
    swipes: m.swipes ?? [m.content],
    swipe_id: m.swipeId ?? 0,
    extra: m.extra ?? {},
  }));

  return {
    chat: stChat,
    characters: currentChar ? [currentChar] : [],
    characterId: currentChar ? 0 : undefined,
    characterUuid: currentChar?.id ?? null,
    groupId: currentChat?.groupId ?? null,
    chatId: currentChat?.id ?? null,
    name1: persona?.name || "User",
    name2: currentChar?.name || "Assistant",
    chatMetadata: currentChat?.metadata ?? {},
    extensionSettings: extensionSettingsCache,
    powerUserSettings: connState.config.formatting ?? {},
    eventSource,
    eventTypes: event_types,
    SlashCommandParser,
    registerMacro: registerCustomMacro,
    substituteParams: (text: string) =>
      replaceMacros(text, {
        user: persona?.name || "User",
        char: currentChar?.name || "Assistant",
        persona: persona?.description ?? "",
        description: currentChar?.description ?? "",
        personality: currentChar?.personality ?? "",
        scenario: currentChar?.scenario ?? "",
        model: activeModel,
        chatVariables: (currentChat?.metadata?.variables as Record<string, unknown> | undefined) ?? {},
      }),
    saveSettingsDebounced,
    saveMetadata: async () => {
      if (!currentChat?.id) return;
      await fetch(`/api/chats/${currentChat.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ metadata: currentChat.metadata ?? {} }),
      }).catch(() => {});
    },
    saveChat: async () => {
      if (!currentChat?.id) return;
      await chatState.loadChat(currentChat.id);
    },
    generateQuietPrompt: async (opts: string | { quietPrompt: string }) => {
      const quietPrompt = typeof opts === "string" ? opts : opts.quietPrompt;
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: currentChat?.id,
          characterId: currentChar?.id,
          messages: (currentChat?.messages ?? []).map((m) => ({
            role: m.role,
            content: m.content,
            isSystem: m.isSystem,
          })),
          provider: activeProvider,
          model: activeModel,
          generationType: "quiet",
          quietPrompt,
          streamFormat: "text",
        }),
      });
      return res.ok ? await res.text() : "";
    },
    generateRaw: async (opts: string | { prompt: string; systemPrompt?: string }) => {
      const prompt = typeof opts === "string" ? opts : opts.prompt;
      const sys = typeof opts === "string" ? undefined : opts.systemPrompt;
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [{ role: "user", content: prompt }],
          systemPrompt: sys,
          provider: activeProvider,
          model: activeModel,
          streamFormat: "text",
        }),
      });
      return res.ok ? await res.text() : "";
    },
    callGenericPopup: async (content: string, type = 1, defaultValue = "") => {
      const mode = type === 2 ? "confirm" : type === 3 ? "prompt" : "alert";
      return useUiStore.getState().openDialog({
        type: mode,
        message: content,
        defaultValue,
      });
    },
    toastr: {
      info: (m: string, t?: string) => toast.info(m, t),
      success: (m: string, t?: string) => toast.success(m, t),
      warning: (m: string, t?: string) => toast.warning(m, t),
      error: (m: string, t?: string) => toast.error(m, t),
    },
  };
}

/** 初始化全局 `window.SillyTavern` 与 `window.__ST_COMPAT__` 运行时 */
export function initSillyTavernCompat(): void {
  if (typeof window === "undefined" || compatInstalled) return;
  compatInstalled = true;
  ensureBuiltinSlashCommands();

  const w = window as unknown as Record<string, unknown>;

  const toastrShim = {
    info: (m: string, t?: string) => toast.info(m, t),
    success: (m: string, t?: string) => toast.success(m, t),
    warning: (m: string, t?: string) => toast.warning(m, t),
    error: (m: string, t?: string) => toast.error(m, t),
  };

  if (!w.toastr) w.toastr = toastrShim;
  if (!w.jQuery && !w.$) {
    const jq = createJQueryLite();
    w.jQuery = jq;
    w.$ = jq;
  }

  // 创建隐藏/常驻的 ST Compat DOM 挂载容器（若当前页未渲染 #extensions_settings，插件依然可安全 append 并在扩展页查看）
  const ensureMountNode = (id: string) => {
    if (document.getElementById(id)) return;
    const div = document.createElement("div");
    div.id = id;
    div.dataset.stCompatHost = "true";
    div.style.display = "none";
    document.body.appendChild(div);
  };
  ensureMountNode("extensions_settings");
  ensureMountNode("extensions_settings2");
  ensureMountNode("extensionsMenu");

  w.__ST_COMPAT__ = {
    eventSource,
    eventTypes: event_types,
    SlashCommandParser,
    getContext: getSillyTavernContext,
    getExtensionSettings: () => extensionSettingsCache,
    saveSettingsDebounced,
    saveMetadata: () => getSillyTavernContext().saveMetadata(),
    saveChat: () => getSillyTavernContext().saveChat(),
    substituteParams: (text: string) => getSillyTavernContext().substituteParams(text),
    generateQuietPrompt: (opts: string | { quietPrompt: string }) => getSillyTavernContext().generateQuietPrompt(opts),
    generateRaw: (opts: string | { prompt: string; systemPrompt?: string }) => getSillyTavernContext().generateRaw(opts),
    callGenericPopup: (c: string, t?: number, d?: string) => getSillyTavernContext().callGenericPopup(c, t, d),
  };

  w.SillyTavern = {
    getContext: getSillyTavernContext,
  };

  // 同步初始化宿主 TavernHelper 运行时（支持角色卡内嵌脚本与 window.parent.TavernHelper）
  initHostTavernHelper();

  void eventSource.emit(event_types.APP_READY);
}

/** 动态加载所有已启用的第三方扩展（CSS + ES Module JS） */
export async function loadEnabledThirdPartyExtensions(
  extList?: ExtensionRecord[],
): Promise<LoadedExtensionState[]> {
  if (typeof window === "undefined") return [];
  initSillyTavernCompat();

  let list = extList;
  if (!list) {
    try {
      const res = await fetch("/api/extensions");
      if (!res.ok) return [];
      list = (await res.json()) as ExtensionRecord[];
    } catch {
      return [];
    }
  }

  for (const ext of list) {
    extensionIdByName.set(ext.name, ext.id);
    if (!extensionSettingsCache[ext.name]) {
      extensionSettingsCache[ext.name] = { ...(ext.settings ?? {}) };
    }
  }

  for (const ext of list) {
    if (ext.type === "builtin" || !ext.enabled || !ext.installPath) continue;
    if (loadedSlugs.has(ext.name)) continue;

    // 注入 CSS
    if (ext.manifest?.css) {
      const cssHref = `/api/extensions/files/${ext.installPath}/${ext.manifest.css}`;
      if (!document.querySelector(`link[data-st-ext="${ext.name}"]`)) {
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = cssHref;
        link.dataset.stExt = ext.name;
        document.head.appendChild(link);
      }
    }

    // 加载 JS 入口模块
    const jsFile = ext.manifest?.js || "index.js";
    const moduleUrl = `/api/extensions/files/${ext.installPath}/${jsFile}?v=${encodeURIComponent(ext.updatedAt ?? "1")}`;
    try {
      // 使用运行时动态 import 绕过 bundler 静态分析
      const dynamicImport = new Function("u", "return import(u)") as (u: string) => Promise<Record<string, unknown>>;
      const mod = await dynamicImport(moduleUrl);
      // 支持原生插件导出 init(ctx) 函数
      if (typeof mod?.init === "function") {
        await (mod.init as (ctx: ReturnType<typeof getSillyTavernContext>) => Promise<void> | void)(
          getSillyTavernContext(),
        );
      }
      loadedSlugs.add(ext.name);
      loadedStates.set(ext.name, {
        name: ext.name,
        displayName: ext.displayName,
        status: "loaded",
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error(`[ST Compat] Failed to load extension "${ext.displayName}":`, err);
      loadedStates.set(ext.name, {
        name: ext.name,
        displayName: ext.displayName,
        status: "error",
        error: errMsg,
      });
    }
  }

  void eventSource.emit(event_types.EXTENSION_SETTINGS_LOADED);
  return Array.from(loadedStates.values());
}

export function getLoadedExtensionStates(): LoadedExtensionState[] {
  return Array.from(loadedStates.values());
}
