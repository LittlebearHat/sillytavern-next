/**
 * SillyTavern Regex 正则脚本引擎
 *
 * 1:1 对齐原版 SillyTavern `public/scripts/extensions/regex/engine.js`：
 * - placement 作用域：USER_INPUT(1) / AI_OUTPUT(2) / SLASH_COMMAND(3) / WORLD_INFO(5) / REASONING(6)
 * - markdownOnly（仅影响前端展示）与 promptOnly（仅影响发送给 LLM 的提示词）
 * - minDepth / maxDepth 深度过滤（0 = 最新消息，1 = 倒数第2条...）
 * - trimStrings（在替换前从匹配片段中裁剪指定子串）
 * - substituteRegex（0=不替换宏，1=原始替换宏，2=转义正则后替换宏）
 * - 替换模板支持 {{match}}（等同 $&）、$1/$2 捕获组、以及上下文宏替换
 * - 支持全局正则 + 角色卡 extensions.regex_scripts 局部正则合并执行
 * - 支持导入/导出 SillyTavern 单条或批量正则 JSON
 */

import { replaceMacros, type MacroContext } from "@/lib/macros/engine";

export const REGEX_PLACEMENT = {
  MD_DISPLAY: 0,
  USER_INPUT: 1,
  AI_OUTPUT: 2,
  SLASH_COMMAND: 3,
  WORLD_INFO: 5,
  REASONING: 6,
} as const;

export type RegexPlacement = (typeof REGEX_PLACEMENT)[keyof typeof REGEX_PLACEMENT];

export const SUBSTITUTE_FIND_REGEX = {
  NONE: 0,
  RAW: 1,
  ESCAPED: 2,
} as const;

export interface RegexScript {
  id: string;
  scriptName: string;
  findRegex: string;
  replaceString: string;
  trimStrings: string[];
  placement: number[];
  disabled: boolean;
  markdownOnly: boolean;
  promptOnly: boolean;
  runOnEdit: boolean;
  substituteRegex: number;
  minDepth: number | null;
  maxDepth: number | null;
  /** 仅本项目扩展元数据 */
  characterId?: string | null;
  sortOrder?: number;
  /** 来源标记（global / character） */
  scope?: "global" | "character";
}

export interface RunRegexOptions {
  /** 要执行的正则脚本列表（全局 + 角色） */
  scripts: RegexScript[];
  /** 当前文本位置 */
  placement: RegexPlacement;
  /** 是否处于展示阶段（markdownOnly 生效，promptOnly 跳过） */
  isMarkdown?: boolean;
  /** 是否处于提示词组装阶段（promptOnly 生效，markdownOnly 跳过） */
  isPrompt?: boolean;
  /** 是否处于编辑触发阶段 */
  isEdit?: boolean;
  /** 当前消息深度（0 = 最新消息） */
  depth?: number;
  /** 宏上下文（用于 substituteRegex 和 replaceString 中的宏替换） */
  macros?: MacroContext;
}

export interface RegexApplyTrace {
  scriptId: string;
  scriptName: string;
  matched: boolean;
}

const REGEX_LITERAL = /^\/([\s\S]+)\/([dgimsuvy]*)$/;

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 将 SillyTavern 正则字符串解析为 JS RegExp */
export function parseRegexString(raw: string): RegExp | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const m = trimmed.match(REGEX_LITERAL);
  if (m) {
    try {
      // 避免非法 flag 报错
      const flags = Array.from(new Set(m[2].split(""))).join("");
      return new RegExp(m[1], flags);
    } catch {
      return null;
    }
  }

  try {
    return new RegExp(trimmed, "g");
  } catch {
    return null;
  }
}

/** 过滤某条正则脚本在当前上下文是否应该执行 */
function shouldApplyScript(script: RegexScript, opts: RunRegexOptions): boolean {
  if (script.disabled) return false;
  if (!script.findRegex) return false;

  // placement 过滤（兼容老版本 MD_DISPLAY = 0）
  const placements = Array.isArray(script.placement) ? script.placement : [];
  const matchesPlacement =
    placements.includes(opts.placement) ||
    (opts.isMarkdown && placements.includes(REGEX_PLACEMENT.MD_DISPLAY));
  if (!matchesPlacement) return false;

  // markdownOnly / promptOnly 过滤
  if (opts.isPrompt) {
    // 提示词阶段：跳过仅展示的正则
    if (script.markdownOnly && !script.promptOnly) return false;
  } else if (opts.isMarkdown) {
    // 展示阶段：跳过仅提示词的正则
    if (script.promptOnly && !script.markdownOnly) return false;
  } else {
    // 持久化原地修改阶段：跳过 markdownOnly 和 promptOnly
    if (script.markdownOnly || script.promptOnly) return false;
  }

  if (opts.isEdit && !script.runOnEdit) {
    return false;
  }

  // minDepth / maxDepth 过滤（0 = 最新消息）
  if (typeof opts.depth === "number") {
    if (typeof script.minDepth === "number" && !Number.isNaN(script.minDepth) && opts.depth < script.minDepth) {
      return false;
    }
    if (typeof script.maxDepth === "number" && !Number.isNaN(script.maxDepth) && opts.depth > script.maxDepth) {
      return false;
    }
  }

  return true;
}

/** 执行单条正则脚本 */
export function runSingleRegexScript(
  input: string,
  script: RegexScript,
  macros?: MacroContext,
): { output: string; matched: boolean } {
  if (!input || !script.findRegex) return { output: input, matched: false };

  let patternSource = script.findRegex;
  if (macros) {
    if (script.substituteRegex === SUBSTITUTE_FIND_REGEX.RAW) {
      patternSource = replaceMacros(patternSource, macros);
    } else if (script.substituteRegex === SUBSTITUTE_FIND_REGEX.ESCAPED) {
      // 只转义替换出的宏值，保留原有正则结构
      const m = patternSource.match(REGEX_LITERAL);
      if (m) {
        const replacedBody = m[1].replace(/\{\{[^}]+\}\}/g, (token) =>
          escapeRegExp(replaceMacros(token, macros)),
        );
        patternSource = `/${replacedBody}/${m[2]}`;
      } else {
        patternSource = patternSource.replace(/\{\{[^}]+\}\}/g, (token) =>
          escapeRegExp(replaceMacros(token, macros)),
        );
      }
    }
  }

  const regex = parseRegexString(patternSource);
  if (!regex) return { output: input, matched: false };

  const trimStrings = Array.isArray(script.trimStrings)
    ? script.trimStrings.filter((t) => typeof t === "string" && t.length > 0)
    : [];

  let matched = false;
  const replaceTemplate = script.replaceString ?? "";

  try {
    const output = input.replace(regex, (...args) => {
      matched = true;
      const fullMatch = String(args[0] ?? "");
      // 从 args 中提取捕获组：args 为 [match, g1, g2, ..., offset, string, groups?]
      const lastArg = args[args.length - 1];
      const hasGroupsObj = typeof lastArg === "object" && lastArg !== null;
      const groupsCount = args.length - (hasGroupsObj ? 4 : 3);
      const captureGroups = args.slice(1, 1 + Math.max(0, groupsCount)).map((g) => (g === undefined ? "" : String(g)));
      const namedGroups = hasGroupsObj ? (lastArg as Record<string, string | undefined>) : undefined;

      // trimStrings 处理
      let trimmedMatch = fullMatch;
      for (const ts of trimStrings) {
        const tsResolved = macros ? replaceMacros(ts, macros) : ts;
        if (tsResolved) {
          trimmedMatch = trimmedMatch.split(tsResolved).join("");
        }
      }

      // 将 {{match}} 替换为裁剪后的匹配文本
      let replaced = replaceTemplate.replace(/\{\{\s*match\s*\}\}/gi, () => trimmedMatch);

      // 支持 $&, $1..$99, $<name>, $$
      replaced = replaced.replace(/\$(\$|&|\d{1,2}|<([^>]+)>)/g, (tok, code: string, groupName?: string) => {
        if (code === "$") return "$";
        if (code === "&") return trimmedMatch;
        if (groupName && namedGroups) {
          return namedGroups[groupName] ?? "";
        }
        const idx = parseInt(code, 10);
        if (!Number.isNaN(idx) && idx >= 1 && idx <= captureGroups.length) {
          let gVal = captureGroups[idx - 1];
          for (const ts of trimStrings) {
            const tsResolved = macros ? replaceMacros(ts, macros) : ts;
            if (tsResolved) gVal = gVal.split(tsResolved).join("");
          }
          return gVal;
        }
        return tok;
      });

      // 最后执行 replaceString 中的常规宏（{{user}}, {{char}}, {{getvar::...}} 等）
      if (macros) {
        replaced = replaceMacros(replaced, macros);
      }

      return replaced;
    });
    return { output, matched };
  } catch {
    return { output: input, matched: false };
  }
}

/** 按顺序对文本执行一批正则脚本 */
export function applyRegexScripts(
  text: string,
  opts: RunRegexOptions,
): { output: string; traces: RegexApplyTrace[] } {
  if (!text || !opts.scripts || opts.scripts.length === 0) {
    return { output: text, traces: [] };
  }

  let current = text;
  const traces: RegexApplyTrace[] = [];

  for (const script of opts.scripts) {
    if (!shouldApplyScript(script, opts)) continue;
    const { output, matched } = runSingleRegexScript(current, script, opts.macros);
    current = output;
    if (matched) {
      traces.push({
        scriptId: script.id,
        scriptName: script.scriptName,
        matched: true,
      });
    }
  }

  return { output: current, traces };
}

/**
 * 从角色卡 extensions.regex_scripts 提取标准化正则脚本列表
 * （兼容类脑 / SillyTavern 角色卡内嵌局部正则）
 */
export function extractCharacterRegexScripts(
  extensions: Record<string, unknown> | null | undefined,
  characterId?: string,
): RegexScript[] {
  if (!extensions || typeof extensions !== "object") return [];
  const raw = extensions.regex_scripts;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item, idx) => normalizeRegexScriptInput(item, idx, characterId ?? null, "character"))
    .filter((s): s is RegexScript => s !== null);
}

/** 标准化来自 SillyTavern JSON 或 DB 的单条正则脚本 */
export function normalizeRegexScriptInput(
  raw: unknown,
  fallbackOrder = 0,
  characterId: string | null = null,
  scope: "global" | "character" = "global",
): RegexScript | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const findRegex = typeof r.findRegex === "string" ? r.findRegex : "";
  if (!findRegex && typeof r.scriptName !== "string") return null;

  const placementRaw = Array.isArray(r.placement)
    ? r.placement.map((n) => Number(n)).filter((n) => Number.isFinite(n))
    : [REGEX_PLACEMENT.AI_OUTPUT];

  const trimStringsRaw = Array.isArray(r.trimStrings)
    ? r.trimStrings.filter((s): s is string => typeof s === "string")
    : [];

  const parseNullableInt = (v: unknown): number | null => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : null;
  };

  return {
    id: typeof r.id === "string" && r.id ? r.id : `regex-${fallbackOrder}-${Math.random().toString(36).slice(2, 8)}`,
    scriptName: typeof r.scriptName === "string" && r.scriptName.trim() ? r.scriptName.trim() : `正则脚本 #${fallbackOrder + 1}`,
    findRegex,
    replaceString: typeof r.replaceString === "string" ? r.replaceString : "",
    trimStrings: trimStringsRaw,
    placement: placementRaw.length > 0 ? placementRaw : [REGEX_PLACEMENT.AI_OUTPUT],
    disabled: Boolean(r.disabled),
    markdownOnly: Boolean(r.markdownOnly),
    promptOnly: Boolean(r.promptOnly),
    runOnEdit: Boolean(r.runOnEdit),
    substituteRegex: typeof r.substituteRegex === "number" ? r.substituteRegex : 0,
    minDepth: parseNullableInt(r.minDepth),
    maxDepth: parseNullableInt(r.maxDepth),
    characterId,
    sortOrder: typeof r.sortOrder === "number" ? r.sortOrder : fallbackOrder,
    scope,
  };
}

/** 导出为 1:1 SillyTavern 正则脚本 JSON */
export function exportRegexScriptToSTJson(script: RegexScript): Record<string, unknown> {
  return {
    id: script.id,
    scriptName: script.scriptName,
    findRegex: script.findRegex,
    replaceString: script.replaceString,
    trimStrings: script.trimStrings,
    placement: script.placement,
    disabled: script.disabled,
    markdownOnly: script.markdownOnly,
    promptOnly: script.promptOnly,
    runOnEdit: script.runOnEdit,
    substituteRegex: script.substituteRegex,
    minDepth: script.minDepth,
    maxDepth: script.maxDepth,
  };
}
