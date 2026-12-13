/**
 * SillyTavern 完整宏引擎 (Macro Substitution Engine)
 *
 * 对齐原版 SillyTavern `substituteParams` / `MacrosParser`：
 * - 基础上下文宏：{{user}} / {{char}} / {{persona}} / {{description}} / {{personality}} / {{scenario}} / {{mesExamples}} / {{system}} / {{wiBefore}} / {{wiAfter}} / {{authorsNote}} / {{charPrompt}} / {{charInstruction}} / {{group}} / {{groupNotMuted}} / {{model}}
 * - 消息上下文宏：{{lastMessage}} / {{lastUserMessage}} / {{lastCharMessage}} / {{lastMessageId}} / {{input}} / {{idle_duration}}
 * - 时间宏：{{time}} / {{date}} / {{weekday}} / {{isotime}} / {{isodate}} / {{datetime}} / {{time_UTC±N}}
 * - 随机与掷骰：{{random::a,b,c}} / {{random::a::b}} / {{random}} / {{pick::a,b,c}} / {{roll:NdM}} / {{roll NdM}}
 * - 变量宏（支持嵌套路径 & MVU）：{{getvar::k}} / {{setvar::k::v}} / {{addvar::k::v}} / {{incvar::k}} / {{decvar::k}} / {{getglobalvar::k}} / {{setglobalvar::k::v}} / {{addglobalvar::k::v}} / {{incglobalvar::k}} / {{decglobalvar::k}}
 * - 世界书 Outlet 宏：{{outlet::name}}
 * - 特殊控制宏：{{// 注释}} / {{trim}} / {{newline}} / {{noop}} / {{original}}
 * - 支持插件通过 registerCustomMacro() 动态注册新宏
 */

export interface MacroContext {
  user?: string;
  char?: string;
  persona?: string;
  description?: string;
  personality?: string;
  scenario?: string;
  wiBefore?: string;
  wiAfter?: string;
  system?: string;
  charPrompt?: string;
  charInstruction?: string;
  authorsNote?: string;
  exampleSeparator?: string;
  chatStart?: string;
  mesExamples?: string;
  mesExamplesRaw?: string;
  model?: string;
  group?: string;
  groupNotMuted?: string;
  lastMessage?: string;
  lastUserMessage?: string;
  lastCharMessage?: string;
  lastMessageId?: number | string;
  input?: string;
  idleDuration?: string;
  /** Chat Completion 覆盖系统提示时注入原内容 */
  original?: string;
  /** 世界书 position=7 outlet 桶内容 */
  outlets?: Record<string, string[]>;
  /** 聊天变量（会被 {{setvar}} 等原地写入） */
  chatVariables?: Record<string, unknown>;
  /** 全局变量（会被 {{setglobalvar}} 等原地写入） */
  globalVariables?: Record<string, unknown>;
  /** STscript 管道值 {{pipe}} */
  pipe?: string;
  /** 稳定种子（用于 {{pick::...}}） */
  seed?: string;
}

export type CustomMacroHandler = (ctx: MacroContext, args?: string) => string;

const customMacros = new Map<string, CustomMacroHandler>();

/** 插件或业务代码可动态注册自定义宏 */
export function registerCustomMacro(name: string, handler: CustomMacroHandler): void {
  if (!name) return;
  customMacros.set(name.trim().toLowerCase(), handler);
}

export function unregisterCustomMacro(name: string): void {
  customMacros.delete(name.trim().toLowerCase());
}

export function listCustomMacros(): string[] {
  return Array.from(customMacros.keys());
}

/** 支持 lodash-style 嵌套路径读取（兼容类脑 MVU stat_data.hp） */
export function getNestedVar(store: Record<string, unknown> | undefined, key: string): unknown {
  if (!store || !key) return undefined;
  if (Object.prototype.hasOwnProperty.call(store, key)) {
    return store[key];
  }
  if (!key.includes(".")) return undefined;
  const parts = key.split(".");
  let cur: unknown = store;
  for (const p of parts) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur;
}

/** 支持 lodash-style 嵌套路径写入 */
export function setNestedVar(store: Record<string, unknown>, key: string, value: unknown): void {
  if (!key) return;
  if (!key.includes(".")) {
    store[key] = value;
    return;
  }
  const parts = key.split(".");
  let cur: Record<string, unknown> = store;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (p === "__proto__" || p === "constructor" || p === "prototype") return;
    const next = cur[p];
    if (!next || typeof next !== "object" || Array.isArray(next)) {
      cur[p] = {};
    }
    cur = cur[p] as Record<string, unknown>;
  }
  const last = parts[parts.length - 1];
  if (last === "__proto__" || last === "constructor" || last === "prototype") return;
  cur[last] = value;
}

function stringifyVar(val: unknown): string {
  if (val === undefined || val === null) return "";
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

function addVarValue(current: unknown, deltaRaw: string): string | number {
  const curNum = Number(current ?? 0);
  const addNum = Number(deltaRaw);
  if (!Number.isNaN(curNum) && !Number.isNaN(addNum) && deltaRaw.trim() !== "") {
    return curNum + addNum;
  }
  return `${stringifyVar(current)}${deltaRaw}`;
}

function stableHash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function rollDice(expr: string): string {
  // 支持 NdM, dM, NdM+K, NdM-K
  const m = expr.trim().match(/^(\d*)d(\d+)([+-]\d+)?$/i);
  if (!m) return "0";
  const count = Math.min(1000, Math.max(1, m[1] ? parseInt(m[1], 10) : 1));
  const sides = Math.max(1, parseInt(m[2], 10));
  const modifier = m[3] ? parseInt(m[3], 10) : 0;
  let total = 0;
  for (let i = 0; i < count; i++) {
    total += Math.floor(Math.random() * sides) + 1;
  }
  return String(total + modifier);
}

function splitChoices(raw: string): string[] {
  // 支持 :: 分隔或逗号分隔（支持 \, 转义）
  if (raw.includes("::")) {
    return raw.split("::").map((s) => s.trim());
  }
  const items: string[] = [];
  let cur = "";
  let escaped = false;
  for (const ch of raw) {
    if (escaped) {
      cur += ch;
      escaped = false;
    } else if (ch === "\\") {
      escaped = true;
    } else if (ch === ",") {
      items.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  items.push(cur.trim());
  return items;
}

const STATIC_MACRO_MAP: Array<[string, keyof MacroContext]> = [
  ["user", "user"],
  ["char", "char"],
  ["persona", "persona"],
  ["description", "description"],
  ["personality", "personality"],
  ["scenario", "scenario"],
  ["wiBefore", "wiBefore"],
  ["wiAfter", "wiAfter"],
  ["system", "system"],
  ["charPrompt", "charPrompt"],
  ["charInstruction", "charInstruction"],
  ["authorsNote", "authorsNote"],
  ["exampleSeparator", "exampleSeparator"],
  ["chatStart", "chatStart"],
  ["mesExamples", "mesExamples"],
  ["mesExamplesRaw", "mesExamplesRaw"],
  ["model", "model"],
  ["group", "group"],
  ["groupNotMuted", "groupNotMuted"],
  ["lastMessage", "lastMessage"],
  ["lastUserMessage", "lastUserMessage"],
  ["lastCharMessage", "lastCharMessage"],
  ["lastMessageId", "lastMessageId"],
  ["input", "input"],
  ["idle_duration", "idleDuration"],
  ["original", "original"],
  ["pipe", "pipe"],
];

/**
 * 执行完整宏替换（兼容 SillyTavern substituteParams）
 */
export function replaceMacros(text: string, ctx: MacroContext = {}): string {
  if (!text || !text.includes("{{")) return text;
  let out = text;

  // 1. 移除注释宏 {{// ...}} (类脑预设中大量使用，支持多行注释)
  out = out.replace(/\{\{\/\/[\s\S]*?\}\}/g, "");

  // 2. {{noop}} / {{newline}}
  out = out.replace(/\{\{\s*noop\s*\}\}/gi, "");
  out = out.replace(/\{\{\s*newline\s*\}\}/gi, "\n");

  // 3. 变量读写宏（单次左到右顺序扫描，确保 {{getvar::x}} {{addvar::x::1}} {{getvar::x}} 按出现顺序求值）
  const chatVars = ctx.chatVariables;
  const globalVars = ctx.globalVariables;

  out = out.replace(
    /\{\{\s*(getvar|setvar|addvar|incvar|decvar|getglobalvar|setglobalvar|addglobalvar|incglobalvar|decglobalvar)\s*::\s*([^:}]+?)(?:\s*::\s*([\s\S]*?))?\s*\}\}/gi,
    (full, opRaw: string, keyRaw: string, valRaw?: string) => {
      const op = opRaw.toLowerCase();
      const key = keyRaw.trim();
      const isGlobal = op.includes("global");
      const store = isGlobal ? globalVars : chatVars;
      const val = valRaw ?? "";

      switch (op) {
        case "getvar":
        case "getglobalvar":
          return stringifyVar(getNestedVar(store, key));
        case "setvar":
        case "setglobalvar":
          if (store) setNestedVar(store, key, val);
          return "";
        case "addvar":
        case "addglobalvar":
          if (store) {
            setNestedVar(store, key, addVarValue(getNestedVar(store, key), val));
          }
          return "";
        case "incvar":
        case "incglobalvar": {
          if (!store) return "";
          const next = (Number(getNestedVar(store, key)) || 0) + 1;
          setNestedVar(store, key, next);
          return String(next);
        }
        case "decvar":
        case "decglobalvar": {
          if (!store) return "";
          const next = (Number(getNestedVar(store, key)) || 0) - 1;
          setNestedVar(store, key, next);
          return String(next);
        }
        default:
          return full;
      }
    },
  );

  // 4. 世界书 Outlet 宏 {{outlet::name}}
  out = out.replace(/\{\{\s*outlet\s*::\s*([^}]+?)\s*\}\}/gi, (_, name: string) => {
    const entries = ctx.outlets?.[name.trim()];
    return entries && entries.length > 0 ? entries.join("\n") : "";
  });

  // 5. 静态上下文宏
  for (const [macroName, prop] of STATIC_MACRO_MAP) {
    const v = ctx[prop];
    if (v === undefined || v === null) continue;
    const re = new RegExp(`\\{\\{\\s*${macroName}\\s*\\}\\}`, "gi");
    out = out.replace(re, () => String(v));
  }

  // 6. 时间类宏
  const now = new Date();
  out = out.replace(/\{\{\s*time\s*\}\}/gi, () =>
    now.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }),
  );
  out = out.replace(/\{\{\s*date\s*\}\}/gi, () => now.toLocaleDateString("zh-CN"));
  out = out.replace(/\{\{\s*weekday\s*\}\}/gi, () =>
    now.toLocaleDateString("zh-CN", { weekday: "long" }),
  );
  out = out.replace(/\{\{\s*isotime\s*\}\}/gi, () => now.toTimeString().slice(0, 8));
  out = out.replace(/\{\{\s*isodate\s*\}\}/gi, () => now.toISOString().slice(0, 10));
  out = out.replace(/\{\{\s*datetime\s*\}\}/gi, () => now.toLocaleString("zh-CN"));
  out = out.replace(/\{\{\s*time_UTC([+-]\d+)\s*\}\}/gi, (_, offsetStr: string) => {
    const offsetHours = parseInt(offsetStr, 10) || 0;
    const utcMs = now.getTime() + now.getTimezoneOffset() * 60_000 + offsetHours * 3_600_000;
    const d = new Date(utcMs);
    return d.toTimeString().slice(0, 5);
  });

  // 7. {{random}} / {{random::a,b,c}} / {{random::min::max}}
  out = out.replace(/\{\{\s*random\s*\}\}/gi, () => String(Math.floor(Math.random() * 101)));
  out = out.replace(/\{\{\s*random\s*::\s*([\s\S]*?)\s*\}\}/gi, (_, body: string) => {
    const rangeMatch = body.match(/^(-?\d+)\s*::\s*(-?\d+)$/);
    if (rangeMatch) {
      const min = parseInt(rangeMatch[1], 10);
      const max = parseInt(rangeMatch[2], 10);
      const lo = Math.min(min, max);
      const hi = Math.max(min, max);
      return String(Math.floor(Math.random() * (hi - lo + 1)) + lo);
    }
    const choices = splitChoices(body);
    if (choices.length === 0) return "";
    return choices[Math.floor(Math.random() * choices.length)];
  });

  // 8. {{pick::a,b,c}} — 确定性选择
  out = out.replace(/\{\{\s*pick\s*::\s*([\s\S]*?)\s*\}\}/gi, (_, body: string) => {
    const choices = splitChoices(body);
    if (choices.length === 0) return "";
    const hash = stableHash(`${ctx.seed ?? ""}|${ctx.char ?? ""}|${body}`);
    return choices[hash % choices.length];
  });

  // 9. {{roll:NdM}} / {{roll NdM}}
  out = out.replace(/\{\{\s*roll(?::|\s+)\s*([^}]+?)\s*\}\}/gi, (_, expr: string) => rollDice(expr));

  // 10. 插件注册的自定义宏
  if (customMacros.size > 0) {
    out = out.replace(/\{\{\s*([a-zA-Z0-9_\-.]+)(?:\s*::\s*([\s\S]*?))?\s*\}\}/g, (full, name: string, args?: string) => {
      const fn = customMacros.get(name.toLowerCase());
      if (!fn) return full;
      try {
        return fn(ctx, args);
      } catch {
        return full;
      }
    });
  }

  // 11. {{trim}}：去除宏前后的换行与空白（对齐 SillyTavern 语义）
  out = out.replace(/[ \t\r\n]*\{\{\s*trim\s*\}\}[ \t\r\n]*/gi, "");

  return out;
}

/**
 * 纯展示/历史消息宏替换（无副作用，不重复执行 setvar / random / roll）：
 * 用于前端消息渲染（MessageBody）与 chatHistory 发送给 LLM 前的兜底清洗，
 * 避免开场白或旧消息里的 `{{user}}` / `{{char}}` / `<USER>` / `<BOT>` / `{{persona}}` 原样泄露。
 */
export function replaceDisplayMacros(text: string, ctx: MacroContext): string {
  if (!text || (!text.includes("{{") && !text.includes("<"))) return text;
  const user = ctx.user || "User";
  const char = ctx.char || "Assistant";
  const persona = ctx.persona ?? "";

  let out = text
    .replace(/\{\{\s*user\s*\}\}/gi, user)
    .replace(/<USER>/g, user)
    .replace(/\{\{\s*char\s*\}\}/gi, char)
    .replace(/<BOT>/g, char)
    .replace(/\{\{\s*persona\s*\}\}/gi, persona);

  if (out.includes("{{")) {
    out = out.replace(/\{\{\s*getvar\s*::\s*([^}]+?)\s*\}\}/gi, (_, key: string) => {
      const val = getNestedVar(ctx.chatVariables, key.trim());
      return val === undefined || val === null ? "" : String(val);
    });
    out = out.replace(/\{\{\s*getglobalvar\s*::\s*([^}]+?)\s*\}\}/gi, (_, key: string) => {
      const val = getNestedVar(ctx.globalVariables, key.trim());
      return val === undefined || val === null ? "" : String(val);
    });
  }

  return out;
}

/** SillyTavern 命名别名 */
export const substituteParams = replaceMacros;
