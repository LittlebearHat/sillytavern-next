/**
 * SillyTavern Chat Completion Prompt 完整组装引擎
 *
 * 将以下所有酒馆生态元素按标准优先级精准拼装成发送给 LLM 的 messages[]：
 * 1. Chat Completion Preset (`prompts[]` + `prompt_order[]`)
 * 2. 角色卡全字段（description / personality / scenario / mes_example / system_prompt / post_history_instructions / extensions.depth_prompt）
 * 3. 用户 Persona（支持 0=IN_PROMPT, 1=AFTER_CHAR, 2=TOP_AN, 3=BOTTOM_AN, 4=AT_DEPTH, 9=NONE）
 * 4. 世界书 World Info（position 0..7：before / after / ANTop / ANBottom / atDepth / EMTop / EMBottom / outlet）
 * 5. Author's Note（支持 position + depth + role 精准插入）
 * 6. 聊天历史（自动剔除 isSystem 隐藏消息、应用 prompt-only Regex、携带多模态图片/文本附件）
 * 7. 扩展/插件注入（如自动摘要 Summary 或任意 in-chat depth 注入）
 * 8. 上下文 Token 预算裁剪（遵循 openai_max_context - openai_max_tokens）
 * 9. 连续同角色后处理（merge / semi / strict / squash_system_messages / assistant_prefill）
 * 10. 完整组装追踪报告（供 Prompt Inspector 实时透视）
 */

import { replaceDisplayMacros, replaceMacros, type MacroContext } from "@/lib/macros/engine";
import {
  applyRegexScripts,
  REGEX_PLACEMENT,
  type RegexScript,
  type RegexApplyTrace,
} from "@/lib/regex/engine";
import {
  createDefaultChatCompletionPreset,
  getEffectivePromptOrder,
  normalizeChatCompletionPreset,
  type ChatCompletionPresetSettings,
  type ChatCompletionPromptItem,
} from "@/lib/chat-completion/preset";
import type { WorldInfoPromptResult } from "@/lib/worldinfo/engine";

export type PromptRole = "system" | "user" | "assistant";

export interface MultimodalAttachment {
  name?: string;
  mimeType?: string;
  url?: string;
  text?: string;
}

export interface AssembledMessage {
  role: PromptRole;
  content: string;
  name?: string;
  /** 透视来源标签（如 main, charDescription, worldInfoBefore, chatHistory, depth@2） */
  source?: string;
  /** 可选多模态附件（图片 data URL / 文本文件） */
  attachments?: MultimodalAttachment[];
}

export interface AssembleCharacterInput {
  name: string;
  description?: string;
  personality?: string;
  scenario?: string;
  systemPrompt?: string;
  postHistoryInstructions?: string;
  exampleDialogue?: string;
  creatorNotes?: string;
  extensions?: Record<string, unknown>;
}

export interface AssemblePersonaInput {
  name: string;
  description?: string;
  /** 0=IN_PROMPT, 1=AFTER_CHAR, 2=TOP_AN, 3=BOTTOM_AN, 4=AT_DEPTH, 9=NONE */
  descriptionPosition?: number;
  depth?: number;
  /** 0=system, 1=user, 2=assistant */
  depthRole?: number;
}

export interface AssembleChatMessageInput {
  id?: string;
  role: PromptRole;
  name?: string;
  content: string;
  isUser?: boolean;
  /** 隐藏消息：true 时不发送给 LLM */
  isSystem?: boolean;
  attachments?: MultimodalAttachment[];
}

export interface AssembleAuthorsNoteInput {
  prompt?: string;
  /** 0/2 = IN_PROMPT/BEFORE_SCENARIO, 1 = IN_CHAT (at depth) */
  position?: number;
  depth?: number;
  /** 0=system, 1=user, 2=assistant */
  role?: number;
}

export interface ExtraInjection {
  content: string;
  role: PromptRole;
  depth: number;
  order?: number;
  source?: string;
}

export interface AssemblePromptOptions {
  preset?: Partial<ChatCompletionPresetSettings> | Record<string, unknown> | null;
  character?: AssembleCharacterInput | null;
  persona?: AssemblePersonaInput | null;
  history: AssembleChatMessageInput[];
  worldInfo?: WorldInfoPromptResult | null;
  authorsNote?: AssembleAuthorsNoteInput | null;
  regexScripts?: RegexScript[];
  chatVariables?: Record<string, unknown>;
  globalVariables?: Record<string, unknown>;
  model?: string;
  provider?: string;
  groupName?: string;
  groupMembers?: string[];
  /** 生成模式：normal | continue | impersonate | quiet */
  generationType?: "normal" | "continue" | "impersonate" | "quiet";
  /** 插件 / 摘要等额外深度注入 */
  extraInjections?: ExtraInjection[];
  /** 静默提示词（quiet prompt） */
  quietPrompt?: string;
}

export interface PromptInspectionSegment {
  identifier: string;
  name: string;
  role: PromptRole;
  tokens: number;
  chars: number;
  preview: string;
}

export interface AssemblePromptResult {
  messages: AssembledMessage[];
  /** 汇总后的采样与生成参数（从预设推导） */
  sampling: {
    temperature: number;
    maxTokens: number;
    topP: number;
    topK?: number;
    frequencyPenalty: number;
    presencePenalty: number;
    seed?: number;
    stopSequences: string[];
  };
  /** 透视报告 */
  inspection: {
    totalTokens: number;
    maxContext: number;
    trimmedMessages: number;
    segments: PromptInspectionSegment[];
    regexTraces: RegexApplyTrace[];
    activatedWorldInfoCount: number;
    updatedChatVariables: Record<string, unknown>;
    updatedGlobalVariables: Record<string, unknown>;
  };
}

/** 轻量级中英混合 token 估算器 */
export function estimatePromptTokens(text: string): number {
  if (!text) return 0;
  let total = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) total += 1.0;
    else if (code > 0x7f) total += 0.6;
    else total += 0.25;
  }
  return Math.ceil(total) + 4; // 每条消息约 4 token 角色开销
}

function roleFromNum(n?: number | null): PromptRole {
  if (n === 1) return "user";
  if (n === 2) return "assistant";
  return "system";
}

function formatWithTemplate(tpl: string | undefined, value: string, macros: MacroContext): string {
  if (!value.trim()) return "";
  if (!tpl || !tpl.trim()) return value;
  const resolved = replaceMacros(tpl, macros);
  if (resolved.includes("{0}")) {
    return resolved.replace(/\{0\}/g, () => value);
  }
  return resolved;
}

/** 将角色卡 mes_example (<START> ...) 拆成多条示例消息 */
function parseDialogueExamples(
  mesExample: string | undefined,
  charName: string,
  userName: string,
  newExamplePrompt: string,
  macros: MacroContext,
): AssembledMessage[] {
  if (!mesExample || !mesExample.trim()) return [];
  const replaced = replaceMacros(mesExample, macros);
  const blocks = replaced
    .split(/<START>/i)
    .map((b) => b.trim())
    .filter(Boolean);
  if (blocks.length === 0) return [];

  const result: AssembledMessage[] = [];
  for (const block of blocks) {
    if (newExamplePrompt) {
      result.push({
        role: "system",
        content: replaceMacros(newExamplePrompt, macros),
        source: "dialogueExamples",
      });
    }
    const lines = block.split("\n");
    let currentMsg: AssembledMessage | null = null;
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      const userPrefix = new RegExp(`^${userName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[:：]\\s*(.*)$`, "i");
      const charPrefix = new RegExp(`^${charName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[:：]\\s*(.*)$`, "i");
      const uMatch = line.match(userPrefix);
      const cMatch = line.match(charPrefix);
      if (uMatch) {
        if (currentMsg) result.push(currentMsg);
        currentMsg = { role: "user", name: userName, content: uMatch[1], source: "dialogueExamples" };
      } else if (cMatch) {
        if (currentMsg) result.push(currentMsg);
        currentMsg = { role: "assistant", name: charName, content: cMatch[1], source: "dialogueExamples" };
      } else if (currentMsg) {
        currentMsg.content += "\n" + line;
      } else {
        currentMsg = { role: "system", content: line, source: "dialogueExamples" };
      }
    }
    if (currentMsg) result.push(currentMsg);
  }
  return result;
}

/**
 * 组装完整 Chat Completion Prompt
 */
export function assembleChatCompletionPrompt(opts: AssemblePromptOptions): AssemblePromptResult {
  const preset = opts.preset
    ? normalizeChatCompletionPreset(opts.preset as Record<string, unknown>)
    : createDefaultChatCompletionPreset();

  const char = opts.character ?? null;
  const persona = opts.persona ?? null;
  const wi = opts.worldInfo ?? null;
  const charName = char?.name || "Assistant";
  const userName = persona?.name || "User";
  const regexScripts = opts.regexScripts ?? [];
  const regexTraces: RegexApplyTrace[] = [];

  // 拷贝变量对象，保证执行期间的 setvar 副作用可被写回
  const chatVariables: Record<string, unknown> = { ...(opts.chatVariables ?? {}) };
  const globalVariables: Record<string, unknown> = { ...(opts.globalVariables ?? {}) };

  // 过滤掉隐藏消息（isSystem === true 的消息不参与对话历史发送）
  const visibleHistory = opts.history.filter((m) => !m.isSystem);

  const lastMessage = visibleHistory[visibleHistory.length - 1]?.content ?? "";
  const lastUserMessage = [...visibleHistory].reverse().find((m) => m.role === "user")?.content ?? "";
  const lastCharMessage = [...visibleHistory].reverse().find((m) => m.role === "assistant")?.content ?? "";

  const personaPos = persona?.descriptionPosition ?? 0;
  const personaDescRaw = persona && personaPos !== 9 ? (persona.description ?? "") : "";

  const macros: MacroContext = {
    user: userName,
    char: charName,
    persona: personaDescRaw,
    description: char?.description ?? "",
    personality: char?.personality ?? "",
    scenario: char?.scenario ?? "",
    mesExamples: char?.exampleDialogue ?? "",
    mesExamplesRaw: char?.exampleDialogue ?? "",
    charPrompt: char?.systemPrompt ?? "",
    charInstruction: char?.postHistoryInstructions ?? "",
    authorsNote: opts.authorsNote?.prompt ?? "",
    wiBefore: wi?.worldInfoBefore ?? "",
    wiAfter: wi?.worldInfoAfter ?? "",
    model: opts.model ?? "",
    group: opts.groupMembers?.join(", ") ?? opts.groupName ?? "",
    groupNotMuted: opts.groupMembers?.join(", ") ?? "",
    lastMessage,
    lastUserMessage,
    lastCharMessage,
    lastMessageId: visibleHistory.length > 0 ? visibleHistory.length - 1 : 0,
    outlets: wi?.outletEntries ?? {},
    chatVariables,
    globalVariables,
  };

  // 将宏先渲染到字段副本
  const charDesc = replaceMacros(char?.description ?? "", macros);
  const charPersonality = char?.personality?.trim()
    ? formatWithTemplate(preset.personality_format, replaceMacros(char.personality, macros), macros)
    : "";
  const charScenario = char?.scenario?.trim()
    ? formatWithTemplate(preset.scenario_format, replaceMacros(char.scenario, macros), macros)
    : "";
  const personaDesc = replaceMacros(personaDescRaw, macros);

  // 构造 World Info 字符串（含 wi_format 包裹）
  const wiBeforeStr = wi?.worldInfoBefore?.trim()
    ? formatWithTemplate(preset.wi_format, replaceMacros(wi.worldInfoBefore, macros), macros)
    : "";
  const wiAfterStr = wi?.worldInfoAfter?.trim()
    ? formatWithTemplate(preset.wi_format, replaceMacros(wi.worldInfoAfter, macros), macros)
    : "";

  // 构造 Author's Note（含 ANTop / ANBottom 世界书 + Persona position=2/3）
  const anParts: string[] = [];
  if (wi?.anBefore?.length) anParts.push(...wi.anBefore.map((s) => replaceMacros(s, macros)));
  if (personaPos === 2 && personaDesc) anParts.push(personaDesc);
  if (opts.authorsNote?.prompt?.trim()) anParts.push(replaceMacros(opts.authorsNote.prompt, macros));
  if (personaPos === 3 && personaDesc) anParts.push(personaDesc);
  if (wi?.anAfter?.length) anParts.push(...wi.anAfter.map((s) => replaceMacros(s, macros)));
  const combinedAuthorsNote = anParts.filter(Boolean).join("\n");

  // 收集所有要按深度插入 chatHistory 的条目（in-chat injections）
  interface DepthItem {
    depth: number;
    order: number;
    role: PromptRole;
    content: string;
    source: string;
  }
  const depthItems: DepthItem[] = [];

  // 1) World Info atDepth (position === 4)
  if (wi?.worldInfoDepth?.length) {
    wi.worldInfoDepth.forEach((item, i) => {
      const content = replaceMacros(item.content, macros);
      if (content.trim()) {
        depthItems.push({
          depth: Math.max(0, item.depth ?? 4),
          order: 100 + i,
          role: roleFromNum(item.role),
          content,
          source: `worldInfo@d${item.depth ?? 4}`,
        });
      }
    });
  }

  // 2) Author's Note (默认按深度注入，对齐原版 ST note_position === 1 或有 depth 时)
  const anPosition = opts.authorsNote?.position ?? 1;
  if (combinedAuthorsNote && anPosition === 1) {
    depthItems.push({
      depth: Math.max(0, opts.authorsNote?.depth ?? 4),
      order: 50,
      role: roleFromNum(opts.authorsNote?.role ?? 0),
      content: combinedAuthorsNote,
      source: `authorsNote@d${opts.authorsNote?.depth ?? 4}`,
    });
  }

  // 3) Character extensions.depth_prompt (角色卡自带深度提示词，类脑卡极常用！)
  const charDepthPrompt = char?.extensions?.depth_prompt as
    | { prompt?: string; depth?: number; role?: string | number }
    | undefined;
  if (charDepthPrompt?.prompt && charDepthPrompt.prompt.trim()) {
    const dpRole: PromptRole =
      charDepthPrompt.role === "user" || charDepthPrompt.role === 1
        ? "user"
        : charDepthPrompt.role === "assistant" || charDepthPrompt.role === 2
          ? "assistant"
          : "system";
    const resolved = replaceMacros(charDepthPrompt.prompt, macros);
    if (resolved.trim()) {
      depthItems.push({
        depth: Math.max(0, typeof charDepthPrompt.depth === "number" ? charDepthPrompt.depth : 4),
        order: 60,
        role: dpRole,
        content: resolved,
        source: `charDepthPrompt@d${charDepthPrompt.depth ?? 4}`,
      });
    }
  }

  // 4) Persona atDepth (position === 4)
  if (personaPos === 4 && personaDesc.trim()) {
    depthItems.push({
      depth: Math.max(0, persona?.depth ?? 2),
      order: 40,
      role: roleFromNum(persona?.depthRole ?? 0),
      content: personaDesc,
      source: `persona@d${persona?.depth ?? 2}`,
    });
  }

  // 5) 插件 / 摘要等额外深度注入
  for (const extra of opts.extraInjections ?? []) {
    const resolved = replaceMacros(extra.content, macros);
    if (resolved.trim()) {
      depthItems.push({
        depth: Math.max(0, extra.depth),
        order: extra.order ?? 80,
        role: extra.role,
        content: resolved,
        source: extra.source ?? `extension@d${extra.depth}`,
      });
    }
  }

  // 建立 prompt 索引表
  const promptMap = new Map<string, ChatCompletionPromptItem>();
  for (const p of preset.prompts) {
    promptMap.set(p.identifier, p);
  }
  const orderList = getEffectivePromptOrder(preset);

  // 先提取预设中 injection_position === 1（深度注入）的启用条目
  for (const entry of orderList) {
    if (!entry.enabled) continue;
    const item = promptMap.get(entry.identifier);
    if (!item || item.marker) continue;
    if (item.injection_position === 1 && item.content?.trim()) {
      const resolved = replaceMacros(item.content, macros);
      if (resolved.trim()) {
        depthItems.push({
          depth: Math.max(0, item.injection_depth ?? 4),
          order: item.injection_order ?? 100,
          role: item.role ?? "system",
          content: resolved,
          source: `preset:${item.name}@d${item.injection_depth ?? 4}`,
        });
      }
    }
  }

  // 准备处理后的聊天历史（先替换开场白/历史消息中残留的 {{user}}/{{char}}，再应用 prompt-only Regex 脚本）
  const totalHist = visibleHistory.length;
  const processedHistory: AssembledMessage[] = visibleHistory.map((m, idx) => {
    const depth = totalHist - 1 - idx; // 0 = 最新一条
    const placement = m.role === "user" ? REGEX_PLACEMENT.USER_INPUT : REGEX_PLACEMENT.AI_OUTPUT;
    let content = replaceDisplayMacros(m.content, macros);
    if (regexScripts.length > 0 && (m.role === "user" || m.role === "assistant")) {
      const r = applyRegexScripts(content, {
        scripts: regexScripts,
        placement,
        isPrompt: true,
        depth,
        macros,
      });
      content = r.output;
      regexTraces.push(...r.traces);
    }
    // 文本附件内容追加
    if (m.attachments?.length) {
      const textAttach = m.attachments
        .filter((a) => a.text && a.text.trim())
        .map((a) => `\n\n[Attached File: ${a.name ?? "file"}]\n${a.text}`)
        .join("");
      if (textAttach) content += textAttach;
    }
    return {
      role: m.role,
      name: m.name,
      content,
      source: "chatHistory",
      attachments: m.attachments?.filter((a) => a.mimeType?.startsWith("image/") && a.url),
    };
  });

  // 按 orderList 顺序组装「聊天前（beforeChat）」和「聊天后（afterChat）」两段系统提示
  const beforeChat: AssembledMessage[] = [];
  const afterChat: AssembledMessage[] = [];
  let passedChatHistory = false;

  const pushRelative = (msg: AssembledMessage) => {
    if (!msg.content.trim()) return;
    if (passedChatHistory) afterChat.push(msg);
    else beforeChat.push(msg);
  };

  for (const entry of orderList) {
    if (!entry.enabled) continue;
    const item = promptMap.get(entry.identifier);
    if (!item) continue;

    // 深度注入条目已放入 depthItems，不在相对流重复输出
    if (!item.marker && item.injection_position === 1) continue;

    switch (item.identifier) {
      case "chatHistory": {
        passedChatHistory = true;
        break;
      }
      case "main": {
        // 角色卡 system_prompt 若存在且未禁止覆盖，可用 {{original}} 替换 main prompt
        let content = item.content ?? "";
        if (char?.systemPrompt?.trim() && !item.forbid_overrides) {
          content = replaceMacros(char.systemPrompt, { ...macros, original: replaceMacros(content, macros) });
        } else {
          content = replaceMacros(content, macros);
        }
        pushRelative({ role: item.role ?? "system", content, source: "main" });
        break;
      }
      case "jailbreak": {
        let content = item.content ?? "";
        if (char?.postHistoryInstructions?.trim() && !item.forbid_overrides) {
          content = replaceMacros(char.postHistoryInstructions, {
            ...macros,
            original: replaceMacros(content, macros),
          });
        } else {
          content = replaceMacros(content, macros);
        }
        pushRelative({ role: item.role ?? "system", content, source: "jailbreak" });
        break;
      }
      case "worldInfoBefore": {
        if (wiBeforeStr) {
          pushRelative({ role: "system", content: wiBeforeStr, source: "worldInfoBefore" });
        }
        break;
      }
      case "worldInfoAfter": {
        if (wiAfterStr) {
          pushRelative({ role: "system", content: wiAfterStr, source: "worldInfoAfter" });
        }
        // Persona position=1 (AFTER_CHAR) 如果没插在 char 后，兜底放在 wiAfter 前后
        break;
      }
      case "personaDescription": {
        if (personaPos === 0 && personaDesc) {
          pushRelative({ role: "system", content: personaDesc, source: "personaDescription" });
        }
        break;
      }
      case "charDescription": {
        if (charDesc) {
          pushRelative({ role: "system", content: charDesc, source: "charDescription" });
        }
        if (personaPos === 1 && personaDesc) {
          pushRelative({ role: "system", content: personaDesc, source: "personaDescription(afterChar)" });
        }
        break;
      }
      case "charPersonality": {
        if (charPersonality) {
          pushRelative({ role: "system", content: charPersonality, source: "charPersonality" });
        }
        break;
      }
      case "scenario": {
        if (combinedAuthorsNote && anPosition !== 1) {
          pushRelative({ role: "system", content: combinedAuthorsNote, source: "authorsNote" });
        }
        if (charScenario) {
          pushRelative({ role: "system", content: charScenario, source: "scenario" });
        }
        break;
      }
      case "dialogueExamples": {
        if (wi?.emTop?.length) {
          pushRelative({
            role: "system",
            content: wi.emTop.map((s) => replaceMacros(s, macros)).join("\n"),
            source: "worldInfo(EMTop)",
          });
        }
        const exMsgs = parseDialogueExamples(
          char?.exampleDialogue,
          charName,
          userName,
          preset.new_example_chat_prompt,
          macros,
        );
        for (const em of exMsgs) pushRelative(em);
        if (wi?.emBottom?.length) {
          pushRelative({
            role: "system",
            content: wi.emBottom.map((s) => replaceMacros(s, macros)).join("\n"),
            source: "worldInfo(EMBottom)",
          });
        }
        break;
      }
      default: {
        // 自定义提示词条目（类脑预设大量使用自定义 system/user/assistant 破限、文风、规则条目）
        const resolved = replaceMacros(item.content ?? "", macros);
        if (resolved.trim()) {
          pushRelative({
            role: item.role ?? "system",
            content: resolved,
            source: `preset:${item.name}`,
          });
        }
        break;
      }
    }
  }

  // 如果角色卡自带 postHistoryInstructions 但预设没开 jailbreak 条目，也确保在末尾生效（除非显式 forbid）
  const jbItem = promptMap.get("jailbreak");
  const jbOrder = orderList.find((o) => o.identifier === "jailbreak");
  if (char?.postHistoryInstructions?.trim() && (!jbOrder || !jbOrder.enabled) && !jbItem?.forbid_overrides) {
    const resolved = replaceMacros(char.postHistoryInstructions, macros);
    if (resolved.trim()) {
      afterChat.push({ role: "system", content: resolved, source: "charPostHistory" });
    }
  }

  // 特殊生成模式附加指令（continue / impersonate / quiet）
  if (opts.generationType === "continue") {
    const nudge = replaceMacros(
      preset.continue_nudge_prompt || "[Continue your last message without repeating its original content.]",
      macros,
    );
    if (nudge.trim()) afterChat.push({ role: "system", content: nudge, source: "continueNudge" });
  } else if (opts.generationType === "impersonate") {
    const imp = replaceMacros(
      preset.impersonation_prompt ||
        `[Write the next reply from the point of view of ${userName}. Stay in context and speak as ${userName}.]`,
      macros,
    );
    if (imp.trim()) afterChat.push({ role: "system", content: imp, source: "impersonationPrompt" });
  } else if (opts.generationType === "quiet" && opts.quietPrompt?.trim()) {
    afterChat.push({
      role: "system",
      content: replaceMacros(opts.quietPrompt, macros),
      source: "quietPrompt",
    });
  }

  // 预留 Token 预算，对历史消息做上下文窗口裁剪（从最早的消息开始裁）
  const maxContext = Math.max(2048, preset.openai_max_context || 65536);
  const maxResponse = Math.max(128, preset.openai_max_tokens || 4096);
  const availableTokens = Math.max(1024, maxContext - maxResponse);

  const fixedTokens =
    beforeChat.reduce((s, m) => s + estimatePromptTokens(m.content), 0) +
    afterChat.reduce((s, m) => s + estimatePromptTokens(m.content), 0) +
    depthItems.reduce((s, m) => s + estimatePromptTokens(m.content), 0);

  const historyBudget = Math.max(512, availableTokens - fixedTokens);
  const keptHistory: AssembledMessage[] = [];
  let usedHistTokens = 0;
  for (let i = processedHistory.length - 1; i >= 0; i--) {
    const msg = processedHistory[i];
    const t = estimatePromptTokens(msg.content);
    if (keptHistory.length > 0 && usedHistTokens + t > historyBudget) {
      break;
    }
    keptHistory.unshift(msg);
    usedHistTokens += t;
  }
  const trimmedMessages = processedHistory.length - keptHistory.length;

  // 将 depthItems 按 depth 精准插入 keptHistory（depth=0 在末尾，depth=N 在倒数第 N 条之前）
  const chatSection: AssembledMessage[] = [...keptHistory];
  // 升序按 depth，同 depth 按 order 升序
  const sortedDepth = [...depthItems].sort((a, b) => {
    if (a.depth !== b.depth) return a.depth - b.depth;
    return a.order - b.order;
  });
  for (const d of sortedDepth) {
    const insertIdx = Math.max(0, chatSection.length - d.depth);
    chatSection.splice(insertIdx, 0, {
      role: d.role,
      content: d.content,
      source: d.source,
    });
  }

  // 合并全量消息
  let assembled: AssembledMessage[] = [...beforeChat, ...chatSection, ...afterChat];

  // Assistant Prefill（类脑 Claude/DeepSeek 破限预设高频使用）
  if (
    opts.generationType !== "impersonate" &&
    opts.generationType !== "quiet" &&
    preset.assistant_prefill?.trim()
  ) {
    assembled.push({
      role: "assistant",
      content: replaceMacros(preset.assistant_prefill, macros),
      source: "assistantPrefill",
    });
  }

  // Names behavior === 2 (Content): 给非 system 消息加 "Name: " 前缀
  if (preset.names_behavior === 2) {
    assembled = assembled.map((m) => {
      if (m.role !== "system" && m.name && !m.content.startsWith(`${m.name}:`)) {
        return { ...m, content: `${m.name}: ${m.content}` };
      }
      return m;
    });
  }

  // Squash system messages（合并相邻 system 消息）
  if (preset.squash_system_messages) {
    assembled = squashConsecutiveByRole(assembled, ["system"]);
  }

  // Prompt Post-Processing（Claude/Gemini/DeepSeek 严格角色交替后处理）
  assembled = applyPromptPostProcessing(assembled, preset.prompt_post_processing ?? "");

  // 构造透视报告
  const segments: PromptInspectionSegment[] = assembled.map((m, idx) => ({
    identifier: `${m.source ?? m.role}#${idx}`,
    name: m.source ?? m.role,
    role: m.role,
    tokens: estimatePromptTokens(m.content),
    chars: m.content.length,
    preview: m.content.slice(0, 400),
  }));
  const totalTokens = segments.reduce((s, seg) => s + seg.tokens, 0);

  return {
    messages: assembled,
    sampling: {
      temperature: preset.temperature,
      maxTokens: preset.openai_max_tokens,
      topP: preset.top_p,
      topK: preset.top_k > 0 ? preset.top_k : undefined,
      frequencyPenalty: preset.frequency_penalty,
      presencePenalty: preset.presence_penalty,
      seed: preset.seed >= 0 ? preset.seed : undefined,
      stopSequences: Array.isArray(preset.custom_stopping_strings)
        ? preset.custom_stopping_strings.filter((s) => typeof s === "string" && s.length > 0)
        : [],
    },
    inspection: {
      totalTokens,
      maxContext,
      trimmedMessages,
      segments,
      regexTraces,
      activatedWorldInfoCount: wi?.activatedEntries?.length ?? 0,
      updatedChatVariables: chatVariables,
      updatedGlobalVariables: globalVariables,
    },
  };
}

function squashConsecutiveByRole(messages: AssembledMessage[], roles: PromptRole[]): AssembledMessage[] {
  const out: AssembledMessage[] = [];
  for (const m of messages) {
    const prev = out[out.length - 1];
    if (prev && prev.role === m.role && roles.includes(m.role) && !m.attachments?.length && !prev.attachments?.length) {
      prev.content = `${prev.content}\n\n${m.content}`;
      prev.source = prev.source === m.source ? prev.source : `${prev.source}+${m.source}`;
    } else {
      out.push({ ...m });
    }
  }
  return out;
}

function applyPromptPostProcessing(
  messages: AssembledMessage[],
  mode: string,
): AssembledMessage[] {
  if (!mode || messages.length === 0) return messages;

  if (mode === "single") {
    const combined = messages.map((m) => m.content).join("\n\n");
    return [{ role: "user", content: combined, source: "single" }];
  }

  if (mode === "merge" || mode === "merge_tools") {
    return squashConsecutiveByRole(messages, ["system", "user", "assistant"]);
  }

  if (mode === "semi" || mode === "semi_tools" || mode === "strict" || mode === "strict_tools") {
    // 仅开头连续的 system 保留为 system；其余对话中间的 system 转为 user，再合并相邻同角色
    const converted: AssembledMessage[] = [];
    let seenNonSystem = false;
    for (const m of messages) {
      if (m.role === "system") {
        if (!seenNonSystem) {
          converted.push({ ...m });
        } else {
          converted.push({ ...m, role: "user" });
        }
      } else {
        seenNonSystem = true;
        converted.push({ ...m });
      }
    }
    const merged = squashConsecutiveByRole(converted, ["system", "user", "assistant"]);
    if (mode === "strict" || mode === "strict_tools") {
      // 确保非 system 首条消息是 user
      const firstNonSysIdx = merged.findIndex((m) => m.role !== "system");
      if (firstNonSysIdx === -1) {
        merged.push({ role: "user", content: "[Start]", source: "strictPlaceholder" });
      } else if (merged[firstNonSysIdx].role === "assistant") {
        merged.splice(firstNonSysIdx, 0, {
          role: "user",
          content: "[Start]",
          source: "strictPlaceholder",
        });
      }
    }
    return merged;
  }

  return messages;
}
