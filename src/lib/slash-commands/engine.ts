/**
 * 可扩展 STscript / 斜杠命令引擎 (SlashCommandParser)
 *
 * 支持：
 * - 命令注册表：内置命令 + 第三方插件动态通过 SlashCommandParser.addCommandObject() 注册
 * - 管道串联：`/roll 1d20 | /setvar key=dice {{pipe}} | /echo 掷骰结果: {{getvar::dice}}`
 * - 命名参数（`key=value` / `key="quoted value"`）与位置参数
 * - 条件分支：`/if left=... rule=gt|lt|eq|neq|in right=... {: /echo ... :}`
 * - 聊天变量 & 全局变量（含嵌套路径 MVU `stat_data.hp`）
 * - 完整异步执行返回值（供 Quick Replies、Tavern Helper `triggerSlash()`、聊天输入框共用）
 */

import {
  replaceMacros,
  getNestedVar,
  setNestedVar,
  type MacroContext,
} from "@/lib/macros/engine";

export interface SlashCommandContext {
  /** 获取/更新聊天变量 */
  getChatVars: () => Record<string, unknown>;
  setChatVars: (vars: Record<string, unknown>) => void | Promise<void>;
  getGlobalVars: () => Record<string, unknown>;
  setGlobalVars: (vars: Record<string, unknown>) => void | Promise<void>;
  /** 通知 / 弹窗 */
  notify: (msg: string, level?: "info" | "success" | "warning" | "error") => void;
  /** 宿主动作钩子（由 ChatArea 绑定） */
  actions: {
    sendUserMessage?: (text: string) => Promise<void> | void;
    sendAs?: (name: string, text: string) => Promise<void> | void;
    addSystemMessage?: (text: string) => Promise<void> | void;
    renameLastMessage?: (name: string) => Promise<void> | void;
    clearChat?: () => Promise<void> | void;
    hideMessages?: (count: number) => Promise<void> | void;
    unhideMessages?: (count: number) => Promise<void> | void;
    deleteMessages?: (count: number) => Promise<void> | void;
    continueGen?: () => Promise<void> | void;
    impersonate?: (prompt?: string) => Promise<void> | void;
    triggerGen?: (charName?: string) => Promise<void> | void;
    createBranch?: () => Promise<void> | void;
    goToMessage?: (index: number) => void;
    setAuthorsNote?: (text: string, depth?: number) => Promise<void> | void;
    speakLast?: (text?: string) => void;
    exportChat?: (format?: string) => void;
    showModelInfo?: () => string;
    estimateTokens?: (text?: string) => string;
    summarizeChat?: () => Promise<string> | string;
    getMacroContext?: () => MacroContext;
  };
}

export type SlashCommandCallback = (
  namedArgs: Record<string, string>,
  unnamedArgs: string,
  ctx: SlashCommandContext,
) => string | void | Promise<string | void>;

export interface RegisteredSlashCommand {
  name: string;
  aliases?: string[];
  helpString?: string;
  usage?: string;
  source?: string;
  callback: SlashCommandCallback;
}

class SlashCommandRegistry {
  private commands = new Map<string, RegisteredSlashCommand>();
  private aliasMap = new Map<string, string>();

  addCommandObject(cmd: {
    name: string;
    callback: SlashCommandCallback;
    aliases?: string[];
    helpString?: string;
    usage?: string;
    source?: string;
  }): void {
    const key = cmd.name.trim().toLowerCase().replace(/^\//, "");
    if (!key) return;
    const entry: RegisteredSlashCommand = {
      name: key,
      aliases: (cmd.aliases ?? []).map((a) => a.trim().toLowerCase().replace(/^\//, "")).filter(Boolean),
      helpString: cmd.helpString ?? "",
      usage: cmd.usage ?? `/${key}`,
      source: cmd.source ?? "plugin",
      callback: cmd.callback,
    };
    this.commands.set(key, entry);
    for (const a of entry.aliases ?? []) {
      this.aliasMap.set(a, key);
    }
  }

  get(name: string): RegisteredSlashCommand | undefined {
    const key = name.trim().toLowerCase().replace(/^\//, "");
    const resolved = this.aliasMap.get(key) ?? key;
    return this.commands.get(resolved);
  }

  list(): RegisteredSlashCommand[] {
    return Array.from(this.commands.values()).sort((a, b) => a.name.localeCompare(b.name));
  }
}

export const SlashCommandParser = new SlashCommandRegistry();

/** 拆分 STscript 管道（忽略引号内和 {: ... :} 闭包内的 | ） */
export function splitPipeline(script: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let inQuote: "'" | '"' | null = null;
  let closureDepth = 0;
  let escaped = false;

  for (let i = 0; i < script.length; i++) {
    const ch = script[i];
    const next = script[i + 1];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      cur += ch;
      escaped = true;
      continue;
    }
    if (!inQuote && ch === "{" && next === ":") {
      closureDepth++;
      cur += "{:";
      i++;
      continue;
    }
    if (!inQuote && ch === ":" && next === "}" && closureDepth > 0) {
      closureDepth--;
      cur += ":}";
      i++;
      continue;
    }
    if (closureDepth === 0 && (ch === '"' || ch === "'")) {
      if (inQuote === ch) inQuote = null;
      else if (!inQuote) inQuote = ch;
      cur += ch;
      continue;
    }
    if (!inQuote && closureDepth === 0 && ch === "|") {
      if (cur.trim()) parts.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

/** 解析单条斜杠命令的命名参数与位置参数 */
export function parseCommandArgs(rawArgStr: string): {
  named: Record<string, string>;
  unnamed: string;
  closure?: string;
} {
  let str = rawArgStr.trim();
  let closure: string | undefined;

  // 提取末尾 {: ... :} 闭包（常用于 /if）
  const closureIdx = str.indexOf("{:");
  const closureEnd = str.lastIndexOf(":}");
  if (closureIdx !== -1 && closureEnd > closureIdx) {
    closure = str.slice(closureIdx + 2, closureEnd).trim();
    str = (str.slice(0, closureIdx) + " " + str.slice(closureEnd + 2)).trim();
  }

  const named: Record<string, string> = {};
  const unnamedTokens: string[] = [];

  // 逐 token 解析 key="val" / key=val
  const tokenRe = /([a-zA-Z0-9_-]+)=(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|(\S+))|(\S+)/g;
  let match: RegExpExecArray | null;
  let lastMatchedEnd = 0;
  let sawUnnamed = false;

  while ((match = tokenRe.exec(str)) !== null) {
    const [, key, dq, sq, bare, rest] = match;
    if (key && !sawUnnamed) {
      named[key] = (dq ?? sq ?? bare ?? "").replace(/\\(["'])/g, "$1");
      lastMatchedEnd = tokenRe.lastIndex;
    } else if (rest !== undefined) {
      // 遇到第一个非 key=val 后，剩余整串作为 unnamed（保留原空格与换行）
      sawUnnamed = true;
      unnamedTokens.push(str.slice(match.index));
      break;
    }
  }

  const unnamed =
    unnamedTokens.length > 0
      ? unnamedTokens.join(" ").trim()
      : lastMatchedEnd < str.length
        ? str.slice(lastMatchedEnd).trim()
        : "";

  return { named, unnamed, closure };
}

function evalCondition(left: string, rule: string, right: string): boolean {
  const r = rule.toLowerCase();
  const lNum = Number(left);
  const rNum = Number(right);
  const bothNum = !Number.isNaN(lNum) && !Number.isNaN(rNum) && left.trim() !== "" && right.trim() !== "";

  switch (r) {
    case "eq":
    case "==":
    case "=":
      return bothNum ? lNum === rNum : left === right;
    case "neq":
    case "!=":
      return bothNum ? lNum !== rNum : left !== right;
    case "gt":
    case ">":
      return bothNum ? lNum > rNum : left > right;
    case "gte":
    case ">=":
      return bothNum ? lNum >= rNum : left >= right;
    case "lt":
    case "<":
      return bothNum ? lNum < rNum : left < right;
    case "lte":
    case "<=":
      return bothNum ? lNum <= rNum : left <= right;
    case "in":
      return right.includes(left);
    case "nin":
      return !right.includes(left);
    default:
      return Boolean(left);
  }
}

/** 执行完整 STscript（支持单条命令与多段管道） */
export async function executeSlashScript(
  rawScript: string,
  ctx: SlashCommandContext,
  initialPipe = "",
): Promise<{ pipe: string; handled: boolean; error?: string }> {
  const trimmed = rawScript.trim();
  if (!trimmed) return { pipe: initialPipe, handled: false };

  const segments = splitPipeline(trimmed);
  let pipe = initialPipe;

  for (const seg of segments) {
    if (!seg.startsWith("/")) {
      // 非斜杠文本段：如果是单段，则不视为斜杠命令；如果在管道中，则直接作为 pipe 传递
      if (segments.length === 1) return { pipe: seg, handled: false };
      pipe = seg;
      continue;
    }

    const spaceIdx = seg.search(/\s/);
    const cmdName = (spaceIdx === -1 ? seg.slice(1) : seg.slice(1, spaceIdx)).toLowerCase();
    const rawArgPart = spaceIdx === -1 ? "" : seg.slice(spaceIdx + 1);

    const macroBase = ctx.actions.getMacroContext?.() ?? {};
    const macroCtx: MacroContext = {
      ...macroBase,
      chatVariables: ctx.getChatVars(),
      globalVariables: ctx.getGlobalVars(),
      pipe,
    };

    // 对参数先执行宏替换（保留 {: ... :} 闭包内部延迟求值）
    const { named, unnamed, closure } = parseCommandArgs(rawArgPart);
    const resolvedNamed: Record<string, string> = {};
    for (const [k, v] of Object.entries(named)) {
      resolvedNamed[k] = replaceMacros(v, macroCtx);
    }
    const resolvedUnnamed = replaceMacros(unnamed, macroCtx);

    // 特殊处理 /if 闭包执行
    if (cmdName === "if") {
      const left = resolvedNamed.left ?? "";
      const rule = resolvedNamed.rule ?? "eq";
      const right = resolvedNamed.right ?? "";
      const ok = evalCondition(left, rule, right);
      if (ok && closure) {
        const sub = await executeSlashScript(closure, ctx, pipe);
        pipe = sub.pipe;
      } else if (!ok && resolvedNamed.else) {
        const sub = await executeSlashScript(resolvedNamed.else, ctx, pipe);
        pipe = sub.pipe;
      }
      continue;
    }

    const cmd = SlashCommandParser.get(cmdName);
    if (!cmd) {
      const msg = `未知命令: /${cmdName}（输入 /help 查看所有可用命令）`;
      ctx.notify(msg, "warning");
      return { pipe, handled: true, error: msg };
    }

    try {
      const res = await cmd.callback(resolvedNamed, resolvedUnnamed, ctx);
      if (typeof res === "string") {
        pipe = res;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ctx.notify(`/${cmdName} 执行失败: ${msg}`, "error");
      return { pipe, handled: true, error: msg };
    }
  }

  return { pipe, handled: true };
}

// ============================================================
// 注册所有内置 SillyTavern 核心斜杠命令
// ============================================================
let builtinsRegistered = false;
export function ensureBuiltinSlashCommands(): void {
  if (builtinsRegistered) return;
  builtinsRegistered = true;

  SlashCommandParser.addCommandObject({
    name: "help",
    aliases: ["?"],
    helpString: "列出所有可用斜杠命令（包含插件注册命令）",
    usage: "/help",
    source: "builtin",
    callback: (_n, _u, ctx) => {
      const lines = SlashCommandParser.list().map(
        (c) => `/${c.name}${c.aliases?.length ? ` (/${c.aliases.join(", /")})` : ""} — ${c.helpString || c.usage}`,
      );
      ctx.notify(`共 ${lines.length} 条可用命令（支持 | 管道串联）`, "info");
      return lines.join("\n");
    },
  });

  SlashCommandParser.addCommandObject({
    name: "echo",
    helpString: "显示提示气泡并输出文本到管道",
    usage: "/echo [severity=info|success|warning|error] <文本>",
    source: "builtin",
    callback: (named, unnamed, ctx) => {
      const sev = (named.severity as "info" | "success" | "warning" | "error") || "info";
      if (unnamed) ctx.notify(unnamed, sev);
      return unnamed;
    },
  });

  SlashCommandParser.addCommandObject({
    name: "pass",
    helpString: "将参数直接传递给下一段管道 {{pipe}}",
    usage: "/pass <文本>",
    source: "builtin",
    callback: (_n, unnamed) => unnamed,
  });

  SlashCommandParser.addCommandObject({
    name: "send",
    helpString: "作为用户发送一条消息并触发 AI 回复",
    usage: "/send <文本>",
    source: "builtin",
    callback: async (_n, unnamed, ctx) => {
      if (unnamed) await ctx.actions.sendUserMessage?.(unnamed);
      return unnamed;
    },
  });

  SlashCommandParser.addCommandObject({
    name: "sendas",
    helpString: "以指定角色名插入一条消息",
    usage: '/sendas name="角色名" <文本>',
    source: "builtin",
    callback: async (named, unnamed, ctx) => {
      const name = named.name || "Narrator";
      if (unnamed) await ctx.actions.sendAs?.(name, unnamed);
      return unnamed;
    },
  });

  SlashCommandParser.addCommandObject({
    name: "sys",
    aliases: ["system", "comment"],
    helpString: "添加一条系统隐藏消息（不发给模型）",
    usage: "/sys <文本>",
    source: "builtin",
    callback: async (_n, unnamed, ctx) => {
      if (!unnamed) {
        ctx.notify("用法：/sys <文本>", "warning");
        return "";
      }
      await ctx.actions.addSystemMessage?.(unnamed);
      return unnamed;
    },
  });

  SlashCommandParser.addCommandObject({
    name: "name",
    helpString: "修改最后一条消息的发言者名称",
    usage: "/name <新名称>",
    source: "builtin",
    callback: async (_n, unnamed, ctx) => {
      if (!unnamed) return "";
      await ctx.actions.renameLastMessage?.(unnamed);
      return unnamed;
    },
  });

  SlashCommandParser.addCommandObject({
    name: "clear",
    aliases: ["flush"],
    helpString: "清空当前会话所有消息",
    usage: "/clear",
    source: "builtin",
    callback: async (_n, _u, ctx) => {
      await ctx.actions.clearChat?.();
    },
  });

  SlashCommandParser.addCommandObject({
    name: "hide",
    helpString: "隐藏最后 N 条消息（隐藏消息不再发送给 AI）",
    usage: "/hide [N]",
    source: "builtin",
    callback: async (_n, unnamed, ctx) => {
      const n = Math.max(1, parseInt(unnamed, 10) || 1);
      await ctx.actions.hideMessages?.(n);
      return String(n);
    },
  });

  SlashCommandParser.addCommandObject({
    name: "unhide",
    helpString: "取消隐藏最后 N 条消息",
    usage: "/unhide [N]",
    source: "builtin",
    callback: async (_n, unnamed, ctx) => {
      const n = Math.max(1, parseInt(unnamed, 10) || 1);
      await ctx.actions.unhideMessages?.(n);
      return String(n);
    },
  });

  SlashCommandParser.addCommandObject({
    name: "del",
    helpString: "删除最后 N 条消息",
    usage: "/del [N]",
    source: "builtin",
    callback: async (_n, unnamed, ctx) => {
      const n = Math.max(1, parseInt(unnamed, 10) || 1);
      await ctx.actions.deleteMessages?.(n);
      return String(n);
    },
  });

  SlashCommandParser.addCommandObject({
    name: "continue",
    aliases: ["cont"],
    helpString: "续写最后一条 AI 回复",
    usage: "/continue",
    source: "builtin",
    callback: async (_n, _u, ctx) => {
      await ctx.actions.continueGen?.();
    },
  });

  SlashCommandParser.addCommandObject({
    name: "impersonate",
    aliases: ["imp"],
    helpString: "让 AI 代笔写下一条用户消息",
    usage: "/impersonate",
    source: "builtin",
    callback: async (_n, unnamed, ctx) => {
      await ctx.actions.impersonate?.(unnamed || undefined);
    },
  });

  SlashCommandParser.addCommandObject({
    name: "trigger",
    helpString: "触发角色生成回复（群聊可指定角色名）",
    usage: "/trigger [角色名]",
    source: "builtin",
    callback: async (_n, unnamed, ctx) => {
      await ctx.actions.triggerGen?.(unnamed || undefined);
    },
  });

  SlashCommandParser.addCommandObject({
    name: "branch",
    helpString: "从最后一条消息创建对话分支",
    usage: "/branch",
    source: "builtin",
    callback: async (_n, _u, ctx) => {
      await ctx.actions.createBranch?.();
    },
  });

  SlashCommandParser.addCommandObject({
    name: "go",
    helpString: "跳转到第 N 条消息",
    usage: "/go <序号>",
    source: "builtin",
    callback: (_n, unnamed, ctx) => {
      const idx = parseInt(unnamed, 10);
      if (Number.isFinite(idx)) ctx.actions.goToMessage?.(idx);
    },
  });

  SlashCommandParser.addCommandObject({
    name: "roll",
    helpString: "掷骰子（支持 NdM / NdM+K，结果传递到管道）",
    usage: "/roll 2d6+3",
    source: "builtin",
    callback: async (_n, unnamed, ctx) => {
      const expr = (unnamed || "1d20").trim();
      const m = expr.match(/^(\d*)d(\d+)([+-]\d+)?$/i);
      if (!m) {
        ctx.notify("用法：/roll NdM（例如 /roll 2d6 或 /roll 1d20+3）", "warning");
        return "0";
      }
      const count = Math.min(200, Math.max(1, m[1] ? parseInt(m[1], 10) : 1));
      const sides = Math.max(1, parseInt(m[2], 10));
      const mod = m[3] ? parseInt(m[3], 10) : 0;
      const rolls: number[] = [];
      for (let i = 0; i < count; i++) rolls.push(Math.floor(Math.random() * sides) + 1);
      const total = rolls.reduce((a, b) => a + b, 0) + mod;
      await ctx.actions.addSystemMessage?.(
        `🎲 掷骰 ${expr}: [${rolls.join(", ")}]${mod ? (mod > 0 ? ` + ${mod}` : ` - ${Math.abs(mod)}`) : ""} = **${total}**`,
      );
      return String(total);
    },
  });

  // 变量命令族（兼容 ST `/setvar key=hp 100`、`/setvar hp=100`、`stat_data.hp` 嵌套路径）
  SlashCommandParser.addCommandObject({
    name: "setvar",
    aliases: ["let"],
    helpString: "设置聊天变量（支持 key=val 或 key=k val）",
    usage: "/setvar key=hp 100 或 /setvar hp=100",
    source: "builtin",
    callback: async (named, unnamed, ctx) => {
      let key = named.key;
      let val = unnamed;
      if (!key) {
        const entries = Object.entries(named);
        if (entries.length > 0) {
          [key, val] = entries[0];
        } else {
          const sp = unnamed.indexOf(" ");
          if (sp > 0) {
            key = unnamed.slice(0, sp).trim();
            val = unnamed.slice(sp + 1).trim();
          }
        }
      }
      if (!key) {
        ctx.notify("用法：/setvar key=变量名 值 或 /setvar 变量名=值", "warning");
        return "";
      }
      const next = { ...ctx.getChatVars() };
      setNestedVar(next, key, val);
      await ctx.setChatVars(next);
      return val;
    },
  });

  SlashCommandParser.addCommandObject({
    name: "getvar",
    helpString: "读取聊天变量值并传入管道",
    usage: "/getvar <变量名>",
    source: "builtin",
    callback: (named, unnamed, ctx) => {
      const key = (named.key || unnamed).trim();
      if (!key) return "";
      const val = getNestedVar(ctx.getChatVars(), key);
      return val === undefined || val === null ? "" : typeof val === "object" ? JSON.stringify(val) : String(val);
    },
  });

  SlashCommandParser.addCommandObject({
    name: "addvar",
    helpString: "聊天变量累加（数值相加或字符串拼接）",
    usage: "/addvar key=hp -10",
    source: "builtin",
    callback: async (named, unnamed, ctx) => {
      const key = named.key || Object.keys(named)[0] || "";
      const delta = named.key ? unnamed : Object.values(named)[0] ?? unnamed;
      if (!key) return "";
      const next = { ...ctx.getChatVars() };
      const cur = getNestedVar(next, key);
      const curNum = Number(cur ?? 0);
      const deltaNum = Number(delta);
      const val =
        !Number.isNaN(curNum) && !Number.isNaN(deltaNum) && delta.trim() !== ""
          ? curNum + deltaNum
          : `${cur ?? ""}${delta}`;
      setNestedVar(next, key, val);
      await ctx.setChatVars(next);
      return String(val);
    },
  });

  SlashCommandParser.addCommandObject({
    name: "setglobalvar",
    helpString: "设置跨会话全局变量",
    usage: "/setglobalvar key=变量名 值",
    source: "builtin",
    callback: async (named, unnamed, ctx) => {
      let key = named.key;
      let val = unnamed;
      if (!key && Object.keys(named).length > 0) {
        [key, val] = Object.entries(named)[0];
      }
      if (!key) return "";
      const next = { ...ctx.getGlobalVars() };
      setNestedVar(next, key, val);
      await ctx.setGlobalVars(next);
      return val;
    },
  });

  SlashCommandParser.addCommandObject({
    name: "getglobalvar",
    helpString: "读取跨会话全局变量",
    usage: "/getglobalvar <变量名>",
    source: "builtin",
    callback: (named, unnamed, ctx) => {
      const key = (named.key || unnamed).trim();
      if (!key) return "";
      const val = getNestedVar(ctx.getGlobalVars(), key);
      return val === undefined || val === null ? "" : typeof val === "object" ? JSON.stringify(val) : String(val);
    },
  });

  SlashCommandParser.addCommandObject({
    name: "note",
    helpString: "设置当前聊天的 Author's Note（支持 depth=N）",
    usage: "/note [depth=4] <内容>",
    source: "builtin",
    callback: async (named, unnamed, ctx) => {
      const depth = named.depth ? parseInt(named.depth, 10) : undefined;
      await ctx.actions.setAuthorsNote?.(unnamed, Number.isFinite(depth) ? depth : undefined);
      ctx.notify(unnamed ? "作者注释已更新" : "作者注释已清空", "success");
      return unnamed;
    },
  });

  SlashCommandParser.addCommandObject({
    name: "tts",
    aliases: ["narrate"],
    helpString: "朗读文本或最后一条 AI 回复",
    usage: "/tts [文本]",
    source: "builtin",
    callback: (_n, unnamed, ctx) => {
      ctx.actions.speakLast?.(unnamed || undefined);
    },
  });

  SlashCommandParser.addCommandObject({
    name: "model",
    helpString: "显示当前模型与连接信息",
    usage: "/model",
    source: "builtin",
    callback: (_n, _u, ctx) => {
      const info = ctx.actions.showModelInfo?.() ?? "";
      if (info) ctx.notify(info, "info");
      return info;
    },
  });

  SlashCommandParser.addCommandObject({
    name: "token",
    helpString: "估算文本或当前会话 Token 数量",
    usage: "/token [文本]",
    source: "builtin",
    callback: (_n, unnamed, ctx) => {
      const info = ctx.actions.estimateTokens?.(unnamed || undefined) ?? "";
      if (info) ctx.notify(info, "info");
      return info;
    },
  });

  SlashCommandParser.addCommandObject({
    name: "export",
    helpString: "导出当前对话（支持 format=jsonl 或 format=md）",
    usage: "/export [jsonl|md]",
    source: "builtin",
    callback: (named, unnamed, ctx) => {
      const fmt = (named.format || unnamed || "jsonl").toLowerCase();
      ctx.actions.exportChat?.(fmt);
    },
  });

  SlashCommandParser.addCommandObject({
    name: "summary",
    aliases: ["summarize"],
    helpString: "触发 AI 生成剧情摘要并注入上下文",
    usage: "/summary",
    source: "builtin",
    callback: async (_n, _u, ctx) => {
      const res = await ctx.actions.summarizeChat?.();
      return res ?? "";
    },
  });
}

// 默认自动注册内置命令
ensureBuiltinSlashCommands();
