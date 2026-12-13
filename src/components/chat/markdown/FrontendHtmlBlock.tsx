"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Code2, Eye, RefreshCw, Sparkles } from "lucide-react";
import { useChatStore } from "@/stores/chat-store";
import { usePersonaStore } from "@/stores/persona-store";
import { toast } from "@/stores/ui-store";
import { eventSource } from "@/lib/extensions/event-bus";
import { replaceMacros, setNestedVar } from "@/lib/macros/engine";
import { executeSlashScript, type SlashCommandContext } from "@/lib/slash-commands/engine";

export interface FrontendHtmlBlockProps {
  html: string;
  messageId?: string;
  /** 可选由 ChatArea 传入的实时斜杠命令上下文（让卡片按钮直接调用 /send /roll /setvar 等） */
  slashContext?: SlashCommandContext;
}

/** 递归合并对象（支持类脑 MVU insertOrAssignVariables） */
function deepMerge(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...target };
  for (const [k, v] of Object.entries(source)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    if (v && typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object" && !Array.isArray(out[k])) {
      out[k] = deepMerge(out[k] as Record<string, unknown>, v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * 注入到沙箱 iframe 的酒馆助手 (Tavern Helper / JS-Slash-Runner) 桥接 SDK 脚本
 * - 注入 SillyTavern 主题 CSS 变量（--SmartThemeBodyColor 等，保证类脑状态栏配色自然）
 * - 注入 TavernHelper / triggerSlash / getVariables / replaceVariables / insertOrAssignVariables / getChatMessages / eventOn / toastr
 * - 自动同步内容高度到父容器
 */
function buildIframeSrcDoc(rawHtml: string, frameId: string): string {
  const preamble = `
<style id="st-next-theme-vars">
  :root {
    --SmartThemeBodyColor: #e5e7eb;
    --SmartThemeEmColor: #93c5fd;
    --SmartThemeUnderlineColor: #60a5fa;
    --SmartThemeQuoteColor: #fbbf24;
    --SmartThemeBorderColor: rgba(255, 255, 255, 0.14);
    --SmartThemeBlurTintColor: rgba(24, 24, 27, 0.85);
    --SmartThemeChatTintColor: rgba(24, 24, 27, 0.72);
    --SmartThemeShadowColor: rgba(0, 0, 0, 0.45);
    color-scheme: dark;
  }
  html, body {
    margin: 0;
    padding: 4px;
    background: transparent;
    color: var(--SmartThemeBodyColor);
    font-family: Inter, system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
    font-size: 14px;
    line-height: 1.5;
    overflow-x: auto;
    overflow-y: hidden;
  }
</style>
<script>
(function() {
  const FRAME_ID = ${JSON.stringify(frameId)};
  const pending = new Map();
  const eventListeners = new Map();
  let seq = 1;

  function rpc(method, params) {
    return new Promise((resolve, reject) => {
      const callId = FRAME_ID + ":" + (seq++);
      pending.set(callId, { resolve, reject });
      window.parent.postMessage({ type: "st-helper-rpc", frameId: FRAME_ID, callId, method, params }, "*");
      setTimeout(() => {
        if (pending.has(callId)) {
          pending.delete(callId);
          reject(new Error("TavernHelper RPC timeout: " + method));
        }
      }, 15000);
    });
  }

  window.addEventListener("message", function(ev) {
    const d = ev.data;
    if (!d || d.frameId !== FRAME_ID) return;
    if (d.type === "st-helper-rpc-res") {
      const p = pending.get(d.callId);
      if (!p) return;
      pending.delete(d.callId);
      if (d.error) p.reject(new Error(d.error));
      else p.resolve(d.result);
    } else if (d.type === "st-helper-event") {
      const set = eventListeners.get(d.event);
      if (set) set.forEach((fn) => { try { fn(...(d.args || [])); } catch (e) { console.error(e); } });
    }
  });

  const TavernHelper = {
    triggerSlash: (cmd) => rpc("triggerSlash", { cmd: String(cmd || "") }),
    getVariables: (opt) => rpc("getVariables", opt || {}),
    replaceVariables: (vars, opt) => rpc("replaceVariables", { vars, opt: opt || {} }),
    insertOrAssignVariables: (vars, opt) => rpc("insertOrAssignVariables", { vars, opt: opt || {} }),
    deleteVariable: (path, opt) => rpc("deleteVariable", { path, opt: opt || {} }),
    getChatMessages: (range, opt) => rpc("getChatMessages", { range, opt: opt || {} }),
    createChatMessages: (messages, opt) => rpc("createChatMessages", { messages, opt: opt || {} }),
    setChatMessage: (patch, id) => rpc("setChatMessage", { patch, id }),
    getLastMessageId: () => rpc("getLastMessageId", {}),
    injectPrompts: (prompts, opt) => rpc("injectPrompts", { prompts, opt: opt || {} }),
    uninjectPrompts: (ids) => rpc("uninjectPrompts", { ids }),
    substitudeMacros: (text) => rpc("substituteParams", { text }),
    substituteParams: (text) => rpc("substituteParams", { text }),
    getWorldbookNames: () => rpc("getWorldbookNames", {}),
    eventOn: (event, fn) => {
      if (!eventListeners.has(event)) eventListeners.set(event, new Set());
      eventListeners.get(event).add(fn);
      rpc("eventSubscribe", { event }).catch(() => {});
    },
    eventOnce: (event, fn) => {
      const wrap = (...args) => { TavernHelper.eventRemoveListener(event, wrap); fn(...args); };
      TavernHelper.eventOn(event, wrap);
    },
    eventRemoveListener: (event, fn) => {
      eventListeners.get(event)?.delete(fn);
    },
    eventEmit: (event, ...args) => rpc("eventEmit", { event, args }),
    toastr: {
      info: (m, t) => rpc("toast", { level: "info", message: m, title: t }),
      success: (m, t) => rpc("toast", { level: "success", message: m, title: t }),
      warning: (m, t) => rpc("toast", { level: "warning", message: m, title: t }),
      error: (m, t) => rpc("toast", { level: "error", message: m, title: t }),
    },
  };

  window.TavernHelper = TavernHelper;
  window.triggerSlash = TavernHelper.triggerSlash;
  window.getVariables = TavernHelper.getVariables;
  window.replaceVariables = TavernHelper.replaceVariables;
  window.insertOrAssignVariables = TavernHelper.insertOrAssignVariables;
  window.deleteVariable = TavernHelper.deleteVariable;
  window.getChatMessages = TavernHelper.getChatMessages;
  window.createChatMessages = TavernHelper.createChatMessages;
  window.setChatMessage = TavernHelper.setChatMessage;
  window.getLastMessageId = TavernHelper.getLastMessageId;
  window.injectPrompts = TavernHelper.injectPrompts;
  window.uninjectPrompts = TavernHelper.uninjectPrompts;
  window.substitudeMacros = TavernHelper.substitudeMacros;
  window.substituteParams = TavernHelper.substituteParams;
  window.eventOn = TavernHelper.eventOn;
  window.eventOnce = TavernHelper.eventOnce;
  window.eventEmit = TavernHelper.eventEmit;
  window.toastr = TavernHelper.toastr;
  window.SillyTavern = { getContext: () => ({ TavernHelper, toastr: TavernHelper.toastr }) };

  // 自动向父页面同步 iframe 高度
  function reportHeight() {
    const h = Math.max(
      document.body ? document.body.scrollHeight : 0,
      document.documentElement ? document.documentElement.scrollHeight : 0,
      40
    );
    window.parent.postMessage({ type: "st-iframe-resize", frameId: FRAME_ID, height: h + 8 }, "*");
  }
  window.addEventListener("load", reportHeight);
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(reportHeight);
    window.addEventListener("DOMContentLoaded", () => {
      if (document.body) ro.observe(document.body);
      reportHeight();
    });
  }
  setTimeout(reportHeight, 120);
  setTimeout(reportHeight, 450);
})();
</script>
`;

  const trimmed = rawHtml.trim();
  if (/<head[\s>]/i.test(trimmed)) {
    return trimmed.replace(/<head([^>]*)>/i, `<head$1>${preamble}`);
  }
  if (/<html[\s>]/i.test(trimmed)) {
    return trimmed.replace(/<html([^>]*)>/i, `<html$1><head>${preamble}</head>`);
  }
  return `<!DOCTYPE html><html><head><meta charset="utf-8" />${preamble}</head><body>${trimmed}</body></html>`;
}

/**
 * 沙箱前端卡片渲染组件（兼容类脑 / 酒馆助手 HTML+CSS+JS 状态栏与互动卡）
 */
export function FrontendHtmlBlock({ html, messageId, slashContext }: FrontendHtmlBlockProps) {
  const reactId = useId();
  const frameId = `st-frame-${messageId ?? "inline"}-${reactId}`;
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(140);
  const [showSource, setShowSource] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const srcDoc = useMemo(() => buildIframeSrcDoc(html, frameId), [html, frameId]);

  useEffect(() => {
    const subscribedEvents = new Map<string, (...args: unknown[]) => void>();

    const persistVars = async (nextVars: Record<string, unknown>) => {
      const chat = useChatStore.getState().currentChat;
      if (!chat?.id) return;
      const meta = { ...(chat.metadata ?? {}), variables: nextVars };
      useChatStore.setState((s) =>
        s.currentChat ? { currentChat: { ...s.currentChat, metadata: meta } } : s,
      );
      await fetch(`/api/chats/${chat.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ metadata: meta }),
      }).catch(() => {});
    };

    const onMessage = async (ev: MessageEvent) => {
      const d = ev.data;
      if (!d || d.frameId !== frameId) return;

      if (d.type === "st-iframe-resize" && typeof d.height === "number") {
        setHeight(Math.max(48, Math.min(1800, Math.ceil(d.height))));
        return;
      }

      if (d.type !== "st-helper-rpc") return;
      const reply = (result?: unknown, error?: string) => {
        iframeRef.current?.contentWindow?.postMessage(
          { type: "st-helper-rpc-res", frameId, callId: d.callId, result, error },
          "*",
        );
      };

      try {
        const chatState = useChatStore.getState();
        const chat = chatState.currentChat;
        const char = chatState.currentCharacter;
        const persona = usePersonaStore.getState().activePersona;
        const currentVars = ((chat?.metadata?.variables as Record<string, unknown> | undefined) ?? {});

        switch (d.method) {
          case "toast": {
            const lvl = (d.params?.level as "info" | "success" | "warning" | "error") || "info";
            toast[lvl](String(d.params?.message ?? ""), d.params?.title ? String(d.params.title) : undefined);
            reply(true);
            break;
          }
          case "getVariables": {
            reply(currentVars);
            break;
          }
          case "replaceVariables": {
            const nextVars = (d.params?.vars && typeof d.params.vars === "object" ? d.params.vars : {}) as Record<string, unknown>;
            await persistVars(nextVars);
            reply(nextVars);
            break;
          }
          case "insertOrAssignVariables": {
            const patch = (d.params?.vars && typeof d.params.vars === "object" ? d.params.vars : {}) as Record<string, unknown>;
            const merged = deepMerge(currentVars, patch);
            await persistVars(merged);
            reply(merged);
            break;
          }
          case "deleteVariable": {
            const p = String(d.params?.path ?? "");
            const clone = { ...currentVars };
            if (p && !p.includes(".")) delete clone[p];
            else if (p) setNestedVar(clone, p, undefined);
            await persistVars(clone);
            reply(clone);
            break;
          }
          case "getChatMessages": {
            const msgs = (chat?.messages ?? []).map((m, idx) => ({
              message_id: idx,
              id: m.id,
              name: m.name,
              role: m.role,
              is_user: m.isUser,
              is_hidden: Boolean(m.isSystem),
              message: m.content,
              data: m.extra ?? {},
            }));
            reply(msgs);
            break;
          }
          case "createChatMessages": {
            const w = window as unknown as {
              TavernHelper?: { createChatMessages?: (m: unknown) => Promise<unknown> };
            };
            const created = await w.TavernHelper?.createChatMessages?.(d.params?.messages ?? []);
            reply(created ?? []);
            break;
          }
          case "injectPrompts": {
            const w = window as unknown as {
              TavernHelper?: { injectPrompts?: (p: unknown, o?: unknown) => void };
            };
            w.TavernHelper?.injectPrompts?.(d.params?.prompts ?? [], d.params?.opt);
            reply(true);
            break;
          }
          case "uninjectPrompts": {
            const w = window as unknown as {
              TavernHelper?: { uninjectPrompts?: (ids: unknown) => void };
            };
            w.TavernHelper?.uninjectPrompts?.(d.params?.ids ?? []);
            reply(true);
            break;
          }
          case "getLastMessageId": {
            reply(Math.max(0, (chat?.messages?.length ?? 1) - 1));
            break;
          }
          case "setChatMessage": {
            const targetId = d.params?.id;
            const msgs = chat?.messages ?? [];
            const target =
              typeof targetId === "number"
                ? msgs[targetId]
                : typeof targetId === "string"
                  ? msgs.find((m) => m.id === targetId)
                  : msgs[msgs.length - 1];
            if (target && chat?.id && typeof d.params?.patch?.message === "string") {
              await chatState.updateMessage(chat.id, target.id, { content: d.params.patch.message });
            }
            reply(true);
            break;
          }
          case "substituteParams": {
            const out = replaceMacros(String(d.params?.text ?? ""), {
              user: persona?.name || "User",
              char: char?.name || "Assistant",
              persona: persona?.description ?? "",
              chatVariables: currentVars,
            });
            reply(out);
            break;
          }
          case "getWorldbookNames": {
            const res = await fetch("/api/worldinfo");
            const books = res.ok ? ((await res.json()) as Array<{ name: string }>) : [];
            reply(books.map((b) => b.name));
            break;
          }
          case "eventSubscribe": {
            const evName = String(d.params?.event ?? "");
            if (evName && !subscribedEvents.has(evName)) {
              const fn = (...args: unknown[]) => {
                iframeRef.current?.contentWindow?.postMessage(
                  { type: "st-helper-event", frameId, event: evName, args },
                  "*",
                );
              };
              subscribedEvents.set(evName, fn);
              eventSource.on(evName, fn);
            }
            reply(true);
            break;
          }
          case "eventEmit": {
            const evName = String(d.params?.event ?? "");
            const args = Array.isArray(d.params?.args) ? d.params.args : [];
            if (evName) await eventSource.emit(evName, ...args);
            reply(true);
            break;
          }
          case "triggerSlash": {
            const cmd = String(d.params?.cmd ?? "");
            if (slashContext) {
              const res = await executeSlashScript(cmd, slashContext);
              reply(res.pipe);
            } else {
              // 兜底执行仅变量/通知类命令
              const fallbackCtx: SlashCommandContext = {
                getChatVars: () => currentVars,
                setChatVars: persistVars,
                getGlobalVars: () => ({}),
                setGlobalVars: () => {},
                notify: (m, lvl) => toast[lvl ?? "info"](m),
                actions: {},
              };
              const res = await executeSlashScript(cmd, fallbackCtx);
              reply(res.pipe);
            }
            break;
          }
          default:
            reply(undefined, `Unsupported TavernHelper method: ${d.method}`);
        }
      } catch (err) {
        reply(undefined, err instanceof Error ? err.message : String(err));
      }
    };

    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      for (const [evName, fn] of subscribedEvents) {
        eventSource.removeListener(evName, fn);
      }
    };
  }, [frameId, slashContext]);

  return (
    <div className="my-2 rounded-lg border border-border/80 bg-card/60 overflow-hidden shadow-xs">
      <div className="flex items-center justify-between px-2.5 py-1 border-b border-border/50 bg-muted/30 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1.5 font-medium">
          <Sparkles size={11} className="text-primary" />
          前端卡片视图 (Tavern Helper)
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setReloadKey((k) => k + 1)}
            className="p-1 rounded hover:bg-accent hover:text-foreground transition-colors"
            title="重新渲染"
          >
            <RefreshCw size={11} />
          </button>
          <button
            type="button"
            onClick={() => setShowSource((s) => !s)}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-accent hover:text-foreground transition-colors"
            title={showSource ? "切换回渲染视图" : "查看 HTML 源码"}
          >
            {showSource ? <Eye size={11} /> : <Code2 size={11} />}
            <span>{showSource ? "视图" : "源码"}</span>
          </button>
        </div>
      </div>

      {showSource ? (
        <pre className="p-3 text-xs font-mono overflow-x-auto max-h-96 bg-muted/20 text-foreground/90 whitespace-pre-wrap break-words">
          {html}
        </pre>
      ) : (
        <iframe
          key={reloadKey}
          ref={iframeRef}
          srcDoc={srcDoc}
          sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups"
          style={{ height: `${height}px` }}
          className="w-full border-0 block bg-transparent transition-[height] duration-150"
          title="Tavern Helper Frontend Card"
        />
      )}
    </div>
  );
}

/** 将包含完整 HTML / <script> / 交互式 ```html 块的消息切分为普通 Markdown 段和前端沙箱 iframe 段 */
export function splitFrontendHtmlSegments(
  content: string,
  enableFrontendRender = true,
): Array<{ type: "markdown" | "html"; content: string }> {
  if (!enableFrontendRender || !content) {
    return [{ type: "markdown", content }];
  }

  // 快速检测是否可能包含前端卡片（无 HTML/script/style/fenced html 则零开销直接返回）
  if (
    !/(<!DOCTYPE\s+html|<html[\s>]|<script[\s>]|<style[\s>]|```html)/i.test(content)
  ) {
    return [{ type: "markdown", content }];
  }

  // 匹配：1) ```html ... ```（内部含 <style> 或 <script> 或 <!DOCTYPE 或 <div>）；2) <!DOCTYPE html>...</html>；3) <html>...</html>；4) 顶层带 <script> 的块
  const combinedRe =
    /```html\s*\n([\s\S]*?)```|(<!DOCTYPE\s+html[\s\S]*?<\/html>|<html[\s>][\s\S]*?<\/html>)/gi;

  const segments: Array<{ type: "markdown" | "html"; content: string }> = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = combinedRe.exec(content)) !== null) {
    const fencedHtml = match[1];
    const fullDocHtml = match[2];

    if (fencedHtml !== undefined) {
      // 仅当 ```html 块像是一个独立前端组件（含 style / script / doctype / 复杂 div）时渲染为沙箱卡片
      const looksInteractive =
        /(<style[\s>]|<script[\s>]|<!DOCTYPE\s+html|<html[\s>]|style\s*=)/i.test(fencedHtml);
      if (!looksInteractive) continue;
    }

    if (match.index > lastIndex) {
      const md = content.slice(lastIndex, match.index);
      if (md.trim()) segments.push({ type: "markdown", content: md });
    }
    segments.push({
      type: "html",
      content: (fencedHtml ?? fullDocHtml ?? "").trim(),
    });
    lastIndex = combinedRe.lastIndex;
  }

  if (segments.length > 0) {
    if (lastIndex < content.length) {
      const tail = content.slice(lastIndex);
      if (tail.trim()) segments.push({ type: "markdown", content: tail });
    }
    return segments;
  }

  // 若消息本身是一个直接含 <script> 或 <style>+HTML 的片段（例如正则直接输出 <div><style>...</style><script>...</script></div>）
  if (/<script[\s>][\s\S]*?<\/script>/i.test(content) || (/<style[\s>][\s\S]*?<\/style>/i.test(content) && /<(div|section|table|main|header|article)[\s>]/i.test(content))) {
    return [{ type: "html", content }];
  }

  return [{ type: "markdown", content }];
}
