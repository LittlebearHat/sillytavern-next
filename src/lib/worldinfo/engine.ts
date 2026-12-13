/**
 * World Info / Lorebook 完整运行时引擎
 *
 * 完整对齐原版 SillyTavern World Info 引擎能力：
 * - 三级来源联动：global + character + chat（支持 character_first / global_first / evenly 优先级）
 * - 支持 constant / selectiveLogic (AND_ANY / NOT_ALL / NOT_ANY / AND_ALL) / probability
 * - 支持每条词条独立 scanDepth、delay（最小消息数）、sticky（持续轮次）、cooldown（冷却轮次）
 * - 支持 matchCharacterDescription / matchCharacterPersonality / matchScenario / matchCreatorNotes / matchPersonaDescription / matchCharacterDepthPrompt
 * - 支持 characterFilterNames / characterFilterTags / characterFilterExclude
 * - 支持递归扫描（preventRecursion / excludeRecursion / delayUntilRecursion / max_recursion_steps）
 * - 支持 min_activations 与 min_activations_depth_max 自动回溯扩深扫描
 * - 支持 Group Scoring 同组互斥加权抽签 + groupOverride
 * - 支持按 maxContext 百分比 + budget_cap 精确 Token 预算控制
 * - 支持命中词条内宏替换 + WORLD_INFO 作用域正则脚本执行
 * - 支持 position 0-7 分桶（before / after / ANTop / ANBottom / atDepth / EMTop / EMBottom / outlet）
 */
import {
  WorldInfoEntry,
  WorldInfoSettings,
  WorldInfoLogic,
  WORLD_INFO_LOGIC,
  WORLD_INFO_POSITION,
  WORLD_INFO_INSERTION_STRATEGY,
  DEFAULT_WORLD_INFO_SETTINGS,
} from "@/types";
import { replaceMacros, type MacroContext } from "@/lib/macros/engine";
import { applyRegexScripts, REGEX_PLACEMENT, type RegexScript } from "@/lib/regex/engine";

export interface WorldInfoSources {
  global?: WorldInfoEntry[];
  character?: WorldInfoEntry[];
  chat?: WorldInfoEntry[];
}

export interface WorldInfoMatchContext {
  characterName?: string;
  characterTags?: string[];
  characterDescription?: string;
  characterPersonality?: string;
  characterDepthPrompt?: string;
  scenario?: string;
  creatorNotes?: string;
  personaDescription?: string;
}

export interface WorldInfoPromptResult {
  worldInfoString: string;
  worldInfoBefore: string; // position 0
  worldInfoAfter: string; // position 1
  anBefore: string[]; // position 2
  anAfter: string[]; // position 3
  worldInfoDepth: Array<{ depth: number; role: number; content: string; order?: number }>; // position 4
  emTop: string[]; // position 5
  emBottom: string[]; // position 6
  outletEntries: Record<string, string[]>; // position 7 by outletName
  activatedEntries: WorldInfoEntry[];
  /** 更新后的 sticky/cooldown 状态（调用方可持久化到 chat.metadata.world_info_buffer） */
  buffer: WorldInfoEngineBuffer;
}

const REGEX_LIKE = /^\/(.+)\/([gimsuy]*)$/;

function toRegex(
  keyword: string,
  caseSensitive: boolean,
  wholeWord: boolean,
): RegExp | null {
  if (!keyword) return null;
  const m = keyword.match(REGEX_LIKE);
  if (m) {
    try {
      return new RegExp(m[1], m[2]);
    } catch {
      return null;
    }
  }
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // 中日韩字符不含 \b 词边界，仅在纯 ASCII 单词两端加 \b
  const useWordBoundary = wholeWord && /^[A-Za-z0-9_]+$/.test(keyword);
  const pattern = useWordBoundary ? `\\b${escaped}\\b` : escaped;
  return new RegExp(pattern, caseSensitive ? "" : "i");
}

function anyMatch(text: string, keys: string[], caseSensitive: boolean, wholeWord: boolean): boolean {
  for (const k of keys) {
    const re = toRegex(k, caseSensitive, wholeWord);
    if (re && re.test(text)) return true;
  }
  return false;
}

function allMatch(text: string, keys: string[], caseSensitive: boolean, wholeWord: boolean): boolean {
  if (keys.length === 0) return false;
  for (const k of keys) {
    const re = toRegex(k, caseSensitive, wholeWord);
    if (!re || !re.test(text)) return false;
  }
  return true;
}

function passesCharacterFilter(entry: WorldInfoEntry, ctx?: WorldInfoMatchContext): boolean {
  const names = entry.characterFilterNames ?? [];
  const tags = entry.characterFilterTags ?? [];
  if (names.length === 0 && tags.length === 0) return true;
  if (!ctx) return true;

  const charName = (ctx.characterName ?? "").toLowerCase();
  const charTags = new Set((ctx.characterTags ?? []).map((t) => t.toLowerCase()));

  const nameMatch = names.some((n) => n.toLowerCase() === charName);
  const tagMatch = tags.some((t) => charTags.has(t.toLowerCase()));
  const matched = nameMatch || tagMatch;

  return entry.characterFilterExclude ? !matched : matched;
}

function buildEntryScanText(
  entry: WorldInfoEntry,
  chat: string[],
  defaultDepth: number,
  recursiveBuffer: string,
  matchCtx?: WorldInfoMatchContext,
): string {
  const depth =
    typeof entry.scanDepth === "number" && entry.scanDepth > 0
      ? entry.scanDepth
      : defaultDepth;
  const parts: string[] = [chat.slice(-depth).join("\n")];

  if (matchCtx) {
    if (entry.matchCharacterDescription && matchCtx.characterDescription) {
      parts.push(matchCtx.characterDescription);
    }
    if (entry.matchCharacterPersonality && matchCtx.characterPersonality) {
      parts.push(matchCtx.characterPersonality);
    }
    if (entry.matchCharacterDepthPrompt && matchCtx.characterDepthPrompt) {
      parts.push(matchCtx.characterDepthPrompt);
    }
    if (entry.matchScenario && matchCtx.scenario) {
      parts.push(matchCtx.scenario);
    }
    if (entry.matchCreatorNotes && matchCtx.creatorNotes) {
      parts.push(matchCtx.creatorNotes);
    }
    if (entry.matchPersonaDescription && matchCtx.personaDescription) {
      parts.push(matchCtx.personaDescription);
    }
  }

  if (recursiveBuffer) {
    parts.push(recursiveBuffer);
  }

  return parts.filter(Boolean).join("\n");
}

function evaluateEntry(
  entry: WorldInfoEntry,
  scanText: string,
  settings: WorldInfoSettings,
  macros?: MacroContext,
): boolean {
  if (entry.disable) return false;
  if (entry.constant) return rollProbability(entry);

  const cs = entry.caseSensitive ?? settings.world_info_case_sensitive;
  const ww = entry.matchWholeWords ?? settings.world_info_match_whole_words;

  const resolveKeys = (keys: string[]) =>
    macros ? keys.map((k) => replaceMacros(k, macros)).filter(Boolean) : keys.filter(Boolean);

  const primaryKeys = resolveKeys(entry.key ?? []);
  const primaryHit = primaryKeys.length > 0 && anyMatch(scanText, primaryKeys, cs, ww);
  if (!primaryHit) return false;

  const secondaryKeys = resolveKeys(entry.keysecondary ?? []);
  if (entry.selective && secondaryKeys.length > 0) {
    const logic = entry.selectiveLogic as WorldInfoLogic;
    const anyKey = anyMatch(scanText, secondaryKeys, cs, ww);
    const allKey = allMatch(scanText, secondaryKeys, cs, ww);
    let pass = true;
    switch (logic) {
      case WORLD_INFO_LOGIC.AND_ANY:
        pass = anyKey;
        break;
      case WORLD_INFO_LOGIC.NOT_ALL:
        pass = !allKey;
        break;
      case WORLD_INFO_LOGIC.NOT_ANY:
        pass = !anyKey;
        break;
      case WORLD_INFO_LOGIC.AND_ALL:
        pass = allKey;
        break;
    }
    if (!pass) return false;
  }

  return rollProbability(entry);
}

function rollProbability(entry: WorldInfoEntry): boolean {
  if (!entry.useProbability) return true;
  const p = Math.max(0, Math.min(100, entry.probability ?? 100));
  if (p >= 100) return true;
  if (p <= 0) return false;
  return Math.random() * 100 < p;
}

function estimateTokens(text: string): number {
  let total = 0;
  for (const ch of text) {
    if (/[\u4e00-\u9fff]/.test(ch)) total += 1;
    else total += 0.25;
  }
  return Math.ceil(total);
}

export interface GetWorldInfoPromptOptions {
  chat: string[];
  settings?: Partial<WorldInfoSettings>;
  sources: WorldInfoSources;
  buffer?: WorldInfoEngineBuffer;
  /** 用于按百分比计算世界书 Token 预算 */
  maxContext?: number;
  /** 角色/Persona 附加扫描字段与过滤上下文 */
  matchContext?: WorldInfoMatchContext;
  /** 宏上下文（用于词条关键词和正文的宏替换） */
  macros?: MacroContext;
  /** 应用于 WORLD_INFO 作用域的正则脚本 */
  regexScripts?: RegexScript[];
}

export interface WorldInfoEngineBuffer {
  sticky: Record<string, number>;
  cooldown: Record<string, number>;
}

export function createBuffer(): WorldInfoEngineBuffer {
  return { sticky: {}, cooldown: {} };
}

export function getWorldInfoPrompt(opts: GetWorldInfoPromptOptions): WorldInfoPromptResult {
  const settings: WorldInfoSettings = {
    ...DEFAULT_WORLD_INFO_SETTINGS,
    ...(opts.settings ?? {}),
  };
  const buffer: WorldInfoEngineBuffer = {
    sticky: { ...(opts.buffer?.sticky ?? {}) },
    cooldown: { ...(opts.buffer?.cooldown ?? {}) },
  };

  const entries: Array<{ entry: WorldInfoEntry; source: "global" | "character" | "chat" }> = [];
  for (const e of opts.sources.global ?? []) entries.push({ entry: e, source: "global" });
  for (const e of opts.sources.character ?? []) entries.push({ entry: e, source: "character" });
  for (const e of opts.sources.chat ?? []) entries.push({ entry: e, source: "chat" });

  let scanDepth = Math.max(1, settings.world_info_depth || 2);
  const minActivations = Math.max(0, settings.world_info_min_activations || 0);
  const minDepthMax = Math.max(scanDepth, settings.world_info_min_activations_depth_max || scanDepth);

  const activated = new Map<string, { entry: WorldInfoEntry; source: string }>();

  const runScanPass = (currentDepth: number) => {
    let recursionStep = 0;
    const maxSteps = Math.max(0, settings.world_info_max_recursion_steps || 0);
    let recursiveBuffer = "";

    while (true) {
      let newlyActivated = 0;
      const roundAddedContent: string[] = [];

      for (const { entry, source } of entries) {
        const key = `${source}:${entry.uid}`;
        if (activated.has(key)) continue;
        if (entry.disable) continue;

        // character filter
        if (!passesCharacterFilter(entry, opts.matchContext)) continue;

        // delay：聊天消息数不足 delay 时不激活
        if (typeof entry.delay === "number" && entry.delay > 0 && opts.chat.length < entry.delay) {
          continue;
        }

        // sticky 强制保留（上一轮命中，本轮持续激活，优先于 cooldown）
        if ((buffer.sticky[key] ?? 0) > 0) {
          activated.set(key, { entry, source });
          newlyActivated++;
          if (!entry.preventRecursion && entry.content) roundAddedContent.push(entry.content);
          continue;
        }

        // cooldown 冷却中不触发
        if ((buffer.cooldown[key] ?? 0) > 0) continue;

        // delayUntilRecursion
        const dur = entry.delayUntilRecursion;
        if (typeof dur === "number" && dur > 0 && recursionStep < dur) continue;
        if (typeof dur === "boolean" && dur && recursionStep < 1) continue;
        if (recursionStep > 0 && entry.excludeRecursion) continue;

        const scanText = buildEntryScanText(
          entry,
          opts.chat,
          currentDepth,
          recursionStep > 0 ? recursiveBuffer : "",
          opts.matchContext,
        );

        if (evaluateEntry(entry, scanText, settings, opts.macros)) {
          activated.set(key, { entry, source });
          newlyActivated++;
          if (!entry.preventRecursion && entry.content) roundAddedContent.push(entry.content);
        }
      }

      if (!settings.world_info_recursive) break;
      if (maxSteps > 0 && recursionStep >= maxSteps) break;
      if (recursionStep >= 10) break; // 防无限递归硬上限
      if (newlyActivated === 0 || roundAddedContent.length === 0) break;

      recursiveBuffer = recursiveBuffer
        ? `${recursiveBuffer}\n${roundAddedContent.join("\n")}`
        : roundAddedContent.join("\n");
      recursionStep++;
    }
  };

  runScanPass(scanDepth);

  // min_activations 回溯扩深扫描
  while (
    minActivations > 0 &&
    activated.size < minActivations &&
    scanDepth < minDepthMax &&
    scanDepth < opts.chat.length
  ) {
    scanDepth++;
    runScanPass(scanDepth);
  }

  // Group Scoring：同 group 互斥按权重选择
  const hasGroupEntries = Array.from(activated.values()).some((v) => (v.entry.group || "").trim().length > 0);
  if (hasGroupEntries) {
    const groups = new Map<string, Array<{ key: string; entry: WorldInfoEntry }>>();
    for (const [k, v] of activated) {
      const g = (v.entry.group || "").trim();
      if (!g) continue;
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g)!.push({ key: k, entry: v.entry });
    }
    for (const [, list] of groups) {
      if (list.length <= 1) continue;
      const overrides = list.filter((x) => x.entry.groupOverride);
      const winners = overrides.length > 0 ? overrides : list;
      const useScoring =
        settings.world_info_use_group_scoring ||
        winners.some((x) => x.entry.useGroupScoring === true);

      let chosen = winners[0];
      if (useScoring) {
        // 按 order 降序，最高分胜出
        const sorted = [...winners].sort((a, b) => (b.entry.order ?? 0) - (a.entry.order ?? 0));
        chosen = sorted[0];
      } else {
        const totalWeight = winners.reduce((s, x) => s + Math.max(0, x.entry.groupWeight || 0), 0) || 1;
        let r = Math.random() * totalWeight;
        for (const x of winners) {
          r -= Math.max(0, x.entry.groupWeight || 0);
          if (r <= 0) {
            chosen = x;
            break;
          }
        }
      }
      for (const x of list) {
        if (x.key !== chosen.key) activated.delete(x.key);
      }
    }
  }

  // Token 预算控制（支持 budget% * maxContext 与 budget_cap 取较小值）
  applyTokenBudget(activated, settings, opts.maxContext);

  // sticky / cooldown 衰减与刷新
  const nextBuffer: WorldInfoEngineBuffer = {
    sticky: {},
    cooldown: {},
  };
  for (const [k, v] of Object.entries(buffer.sticky)) {
    if (v > 1) nextBuffer.sticky[k] = v - 1;
  }
  for (const [k, v] of Object.entries(buffer.cooldown)) {
    if (v > 1) nextBuffer.cooldown[k] = v - 1;
  }
  for (const [k, v] of activated) {
    // 仅新激活（非处于 sticky 中）时设置 sticky，sticky 结束后触发 cooldown
    if (v.entry.sticky && v.entry.sticky > 0 && !(k in buffer.sticky)) {
      nextBuffer.sticky[k] = v.entry.sticky;
    }
    if (v.entry.cooldown && v.entry.cooldown > 0 && !(k in nextBuffer.sticky)) {
      nextBuffer.cooldown[k] = v.entry.cooldown;
    }
  }

  // 宏替换 + WORLD_INFO 正则脚本处理
  const processedActivated = new Map<string, { entry: WorldInfoEntry; source: string }>();
  for (const [k, v] of activated) {
    let content = v.entry.content ?? "";
    if (opts.macros) {
      content = replaceMacros(content, opts.macros);
    }
    if (opts.regexScripts?.length && content) {
      content = applyRegexScripts(content, {
        scripts: opts.regexScripts,
        placement: REGEX_PLACEMENT.WORLD_INFO,
        isPrompt: true,
        macros: opts.macros,
      }).output;
    }
    processedActivated.set(k, {
      source: v.source,
      entry: { ...v.entry, content },
    });
  }

  return bucketize(processedActivated, nextBuffer);
}

function applyTokenBudget(
  activated: Map<string, { entry: WorldInfoEntry; source: string }>,
  settings: WorldInfoSettings,
  maxContext?: number,
) {
  const list = Array.from(activated.entries()).map(([k, v]) => ({
    key: k,
    entry: v.entry,
    source: v.source,
    tokens: estimateTokens(v.entry.content || ""),
  }));

  const strat = settings.world_info_character_strategy;
  const order = (s: string) => {
    if (strat === WORLD_INFO_INSERTION_STRATEGY.character_first) {
      return s === "character" ? 0 : s === "chat" ? 1 : 2;
    }
    if (strat === WORLD_INFO_INSERTION_STRATEGY.global_first) {
      return s === "global" ? 0 : s === "chat" ? 1 : 2;
    }
    return 1;
  };
  list.sort((a, b) => {
    const o = order(a.source) - order(b.source);
    if (o !== 0) return o;
    return (b.entry.order ?? 0) - (a.entry.order ?? 0);
  });

  const cap = settings.world_info_budget_cap > 0 ? settings.world_info_budget_cap : Infinity;
  const pct = settings.world_info_budget > 0 ? settings.world_info_budget : 100;
  const pctLimit = maxContext && maxContext > 0 ? Math.floor((maxContext * pct) / 100) : Infinity;
  const limit = Math.min(cap, pctLimit);

  let used = 0;
  const keep = new Set<string>();
  for (const item of list) {
    if (item.entry.ignoreBudget) {
      keep.add(item.key);
      continue;
    }
    if (used + item.tokens > limit) continue;
    keep.add(item.key);
    used += item.tokens;
  }
  for (const k of Array.from(activated.keys())) {
    if (!keep.has(k)) activated.delete(k);
  }
}

function bucketize(
  activated: Map<string, { entry: WorldInfoEntry; source: string }>,
  buffer: WorldInfoEngineBuffer,
): WorldInfoPromptResult {
  const buckets = {
    before: [] as WorldInfoEntry[],
    after: [] as WorldInfoEntry[],
    anTop: [] as WorldInfoEntry[],
    anBottom: [] as WorldInfoEntry[],
    atDepth: [] as WorldInfoEntry[],
    emTop: [] as WorldInfoEntry[],
    emBottom: [] as WorldInfoEntry[],
    outlet: [] as WorldInfoEntry[],
  };

  for (const [, v] of activated) {
    const e = v.entry;
    switch (e.position) {
      case WORLD_INFO_POSITION.before:
        buckets.before.push(e);
        break;
      case WORLD_INFO_POSITION.after:
        buckets.after.push(e);
        break;
      case WORLD_INFO_POSITION.ANTop:
        buckets.anTop.push(e);
        break;
      case WORLD_INFO_POSITION.ANBottom:
        buckets.anBottom.push(e);
        break;
      case WORLD_INFO_POSITION.atDepth:
        buckets.atDepth.push(e);
        break;
      case WORLD_INFO_POSITION.EMTop:
        buckets.emTop.push(e);
        break;
      case WORLD_INFO_POSITION.EMBottom:
        buckets.emBottom.push(e);
        break;
      case WORLD_INFO_POSITION.outlet:
        buckets.outlet.push(e);
        break;
    }
  }

  for (const arr of Object.values(buckets)) {
    (arr as WorldInfoEntry[]).sort((a, b) => (b.order ?? 0) - (a.order ?? 0));
  }

  const join = (arr: WorldInfoEntry[]) => arr.map((e) => e.content).filter(Boolean).join("\n");
  const list = (arr: WorldInfoEntry[]) => arr.map((e) => e.content).filter(Boolean);

  const worldInfoBefore = join(buckets.before);
  const worldInfoAfter = join(buckets.after);

  const outletEntries: Record<string, string[]> = {};
  for (const e of buckets.outlet) {
    const k = e.outletName || "default";
    if (!outletEntries[k]) outletEntries[k] = [];
    if (e.content) outletEntries[k].push(e.content);
  }

  return {
    worldInfoString: worldInfoBefore + (worldInfoBefore && worldInfoAfter ? "\n" : "") + worldInfoAfter,
    worldInfoBefore,
    worldInfoAfter,
    anBefore: list(buckets.anTop),
    anAfter: list(buckets.anBottom),
    worldInfoDepth: buckets.atDepth.map((e) => ({
      depth: e.depth ?? 4,
      role: e.role ?? 0,
      content: e.content,
      order: e.order ?? 100,
    })),
    emTop: list(buckets.emTop),
    emBottom: list(buckets.emBottom),
    outletEntries,
    activatedEntries: Array.from(activated.values()).map((v) => v.entry),
    buffer,
  };
}
