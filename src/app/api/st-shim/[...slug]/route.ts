import { NextRequest } from "next/server";

/**
 * GET /api/st-shim/[...slug]
 *
 * 虚拟 ES Module 兼容桥：
 * 当第三方 SillyTavern 插件在浏览器执行：
 *   import { eventSource, event_types, chat, saveSettingsDebounced } from "/api/st-shim/script.js";
 *   import { extension_settings, getContext } from "/api/st-shim/extensions.js";
 *   import { SlashCommandParser, SlashCommand, SlashCommandArgument, ARGUMENT_TYPE } from "/api/st-shim/slash-commands.js";
 * 时，统一代理到宿主窗口上的 `window.__ST_COMPAT__` 实时上下文对象。
 */

const SCRIPT_SHIM = `
const C = () => (globalThis.__ST_COMPAT__ || {});
export const eventSource = new Proxy({}, {
  get: (_, k) => {
    const t = C().eventSource;
    const v = t?.[k];
    return typeof v === "function" ? v.bind(t) : v;
  },
});
export const event_types = new Proxy({}, { get: (_, k) => C().eventTypes?.[k] ?? String(k) });
export const chat = new Proxy([], {
  get: (_, k) => {
    const arr = C().getContext?.()?.chat ?? [];
    const v = Reflect.get(arr, k);
    return typeof v === "function" ? v.bind(arr) : v;
  },
  ownKeys: () => Reflect.ownKeys(C().getContext?.()?.chat ?? []),
  getOwnPropertyDescriptor: (_, k) => Reflect.getOwnPropertyDescriptor(C().getContext?.()?.chat ?? [], k),
});
export const characters = new Proxy([], {
  get: (_, k) => {
    const arr = C().getContext?.()?.characters ?? [];
    const v = Reflect.get(arr, k);
    return typeof v === "function" ? v.bind(arr) : v;
  },
  ownKeys: () => Reflect.ownKeys(C().getContext?.()?.characters ?? []),
  getOwnPropertyDescriptor: (_, k) => Reflect.getOwnPropertyDescriptor(C().getContext?.()?.characters ?? [], k),
});
export const chat_metadata = new Proxy({}, {
  get: (_, k) => C().getContext?.()?.chatMetadata?.[k],
  set: (_, k, v) => { const m = C().getContext?.()?.chatMetadata; if (m) m[k] = v; return true; },
  ownKeys: () => Object.keys(C().getContext?.()?.chatMetadata ?? {}),
  getOwnPropertyDescriptor: (_, k) => ({ configurable: true, enumerable: true, value: C().getContext?.()?.chatMetadata?.[k] }),
});
export let this_chid = undefined;
export let name1 = "User";
export let name2 = "Assistant";
const syncLocals = () => {
  const ctx = C().getContext?.();
  if (!ctx) return;
  this_chid = ctx.characterId;
  name1 = ctx.name1 ?? "User";
  name2 = ctx.name2 ?? "Assistant";
};
syncLocals();
try { C().eventSource?.on?.("chat_id_changed", syncLocals); C().eventSource?.on?.("app_ready", syncLocals); } catch {}
export const saveSettingsDebounced = (...args) => C().saveSettingsDebounced?.(...args);
export const saveChatConditional = (...args) => C().saveChat?.(...args);
export const saveChat = (...args) => C().saveChat?.(...args);
export const saveMetadata = (...args) => C().saveMetadata?.(...args);
export const substituteParams = (...args) => C().substituteParams?.(...args) ?? args[0];
export const generateQuietPrompt = (...args) => C().generateQuietPrompt?.(...args);
export const generateRaw = (...args) => C().generateRaw?.(...args);
export const getRequestHeaders = () => ({ "Content-Type": "application/json" });
export default { eventSource, event_types, chat, characters, chat_metadata, saveSettingsDebounced, substituteParams };
`;

const EXTENSIONS_SHIM = `
const C = () => (globalThis.__ST_COMPAT__ || {});
export const extension_settings = new Proxy({}, {
  get: (_, k) => C().getExtensionSettings?.()?.[k],
  set: (_, k, v) => { const s = C().getExtensionSettings?.(); if (s) s[k] = v; return true; },
  has: (_, k) => k in (C().getExtensionSettings?.() || {}),
  ownKeys: () => Object.keys(C().getExtensionSettings?.() || {}),
  getOwnPropertyDescriptor: (_, k) => ({ configurable: true, enumerable: true, value: C().getExtensionSettings?.()?.[k] }),
});
export const getContext = () => C().getContext?.() ?? {};
export const renderExtensionTemplateAsync = async (extPath, tplName) => {
  const slug = String(extPath || "").split("/").pop();
  const file = tplName.endsWith(".html") ? tplName : tplName + ".html";
  const res = await fetch(\`/api/extensions/files/\${slug}/\${file}\`);
  return res.ok ? await res.text() : "";
};
export const saveMetadataDebounced = (...args) => C().saveMetadata?.(...args);
export default { extension_settings, getContext, renderExtensionTemplateAsync };
`;

const SLASH_SHIM = `
const C = () => (globalThis.__ST_COMPAT__ || {});
export const ARGUMENT_TYPE = {
  STRING: "string",
  NUMBER: "number",
  BOOLEAN: "boolean",
  LIST: "list",
  DICTIONARY: "dictionary",
  CLOSURE: "closure",
  SUBCOMMAND: "subcommand",
  VARIABLE_NAME: "variable_name",
};
export class SlashCommandArgument {
  constructor(props = {}) { Object.assign(this, props); }
  static fromProps(props = {}) { return new SlashCommandArgument(props); }
}
export class SlashCommandNamedArgument extends SlashCommandArgument {
  static fromProps(props = {}) { return new SlashCommandNamedArgument(props); }
}
export class SlashCommand {
  constructor(props = {}) { Object.assign(this, props); }
  static fromProps(props = {}) { return new SlashCommand(props); }
}
export const SlashCommandParser = {
  addCommandObject: (cmd) => C().SlashCommandParser?.addCommandObject?.(cmd),
  commands: new Proxy({}, { get: (_, k) => C().SlashCommandParser?.get?.(String(k)) }),
};
export const registerSlashCommand = (name, callback, aliases = [], helpString = "") =>
  C().SlashCommandParser?.addCommandObject?.({ name, callback, aliases, helpString });
export default { SlashCommandParser, SlashCommand, SlashCommandArgument, SlashCommandNamedArgument, ARGUMENT_TYPE, registerSlashCommand };
`;

const POPUP_SHIM = `
const C = () => (globalThis.__ST_COMPAT__ || {});
export const POPUP_TYPE = { TEXT: 1, CONFIRM: 2, INPUT: 3, DISPLAY: 4 };
export const POPUP_RESULT = { AFFIRMATIVE: 1, NEGATIVE: 0, CANCELLED: null };
export const callGenericPopup = (...args) => C().callGenericPopup?.(...args);
export class Popup {
  constructor(content, type = 1, inputValue = "", options = {}) {
    this.content = content; this.type = type; this.inputValue = inputValue; this.options = options;
  }
  async show() { return callGenericPopup(this.content, this.type, this.inputValue, this.options); }
}
export default { Popup, POPUP_TYPE, POPUP_RESULT, callGenericPopup };
`;

const UTILS_SHIM = `
const C = () => (globalThis.__ST_COMPAT__ || {});
export const debounce = (fn, ms = 300) => {
  let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
};
export const delay = (ms) => new Promise((r) => setTimeout(r, ms));
export const uuidv4 = () => crypto.randomUUID();
export const power_user = new Proxy({}, { get: (_, k) => C().getContext?.()?.powerUserSettings?.[k] });
export const getContext = () => C().getContext?.() ?? {};
export const saveSettingsDebounced = (...args) => C().saveSettingsDebounced?.(...args);
export default { debounce, delay, uuidv4, power_user, getContext, saveSettingsDebounced };
`;

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ slug: string[] }> },
) {
  const { slug } = await ctx.params;
  const name = (slug.join("/") || "").toLowerCase();

  let code = UTILS_SHIM;
  if (name.includes("script")) code = SCRIPT_SHIM;
  else if (name.includes("extension")) code = EXTENSIONS_SHIM;
  else if (name.includes("slash")) code = SLASH_SHIM;
  else if (name.includes("popup")) code = POPUP_SHIM;

  return new Response(code, {
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
