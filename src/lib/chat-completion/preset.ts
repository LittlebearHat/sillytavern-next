/**
 * SillyTavern Chat Completion 预设模型与解析器
 *
 * 1:1 兼容原版 SillyTavern OpenAI / Claude / Gemini / DeepSeek / OpenRouter 预设 JSON
 * （包括类脑社区常见的破限预设、文风预设、多段深度注入预设）
 */

export interface ChatCompletionPromptItem {
  identifier: string;
  name: string;
  role?: "system" | "user" | "assistant";
  content?: string;
  system_prompt?: boolean;
  marker?: boolean;
  /** 0 = 相对位置（按 prompt_order 排列），1 = 聊天内深度注入 (in-chat @ depth) */
  injection_position?: number;
  injection_depth?: number;
  injection_order?: number;
  injection_trigger?: string[];
  forbid_overrides?: boolean;
  enabled?: boolean;
}

export interface PromptOrderEntry {
  identifier: string;
  enabled: boolean;
}

export interface PromptOrderGroup {
  character_id: number;
  order: PromptOrderEntry[];
}

export type PromptPostProcessingMode =
  | ""
  | "merge"
  | "merge_tools"
  | "semi"
  | "semi_tools"
  | "strict"
  | "strict_tools"
  | "single";

export interface ChatCompletionPresetSettings {
  // === 采样参数 ===
  temperature: number;
  frequency_penalty: number;
  presence_penalty: number;
  top_p: number;
  top_k: number;
  min_p: number;
  repetition_penalty: number;
  openai_max_context: number;
  openai_max_tokens: number;
  seed: number;
  stream_openai: boolean;

  // === 角色与历史格式 ===
  names_behavior: number; // -1=None, 0=Default, 1=Completion, 2=Content
  squash_system_messages: boolean;
  claude_use_sysprompt: boolean;
  use_makersuite_sysprompt: boolean;
  continue_prefill: boolean;
  continue_postfix: string;
  assistant_prefill: string;
  assistant_impersonation: string;
  impersonation_prompt: string;
  new_chat_prompt: string;
  new_group_chat_prompt: string;
  new_example_chat_prompt: string;
  continue_nudge_prompt: string;
  group_nudge_prompt: string;
  wi_format: string;
  scenario_format: string;
  personality_format: string;
  bias_preset_selected?: string;
  custom_stopping_strings?: string[];
  prompt_post_processing?: PromptPostProcessingMode;

  // === 思维链设置 ===
  show_thoughts?: boolean;
  reasoning_effort?: string;

  // === Prompt Manager 核心数组 ===
  prompts: ChatCompletionPromptItem[];
  prompt_order: PromptOrderGroup[];

  // 透传任何额外扩展字段（如插件写入的 preset 字段）
  [key: string]: unknown;
}

/** 原版 SillyTavern 内置 marker 标识列表 */
export const BUILTIN_PROMPT_MARKERS = new Set([
  "worldInfoBefore",
  "personaDescription",
  "charDescription",
  "charPersonality",
  "scenario",
  "worldInfoAfter",
  "dialogueExamples",
  "chatHistory",
]);

/** 创建一份开箱即用的标准 SillyTavern Chat Completion 预设 */
export function createDefaultChatCompletionPreset(): ChatCompletionPresetSettings {
  const prompts: ChatCompletionPromptItem[] = [
    {
      identifier: "main",
      name: "Main Prompt",
      role: "system",
      system_prompt: true,
      marker: false,
      content:
        "Write {{char}}'s next reply in a fictional chat between {{char}} and {{user}}. Stay faithfully in character, keep vivid sensory details, and advance the story naturally.",
      injection_position: 0,
      injection_depth: 4,
      injection_order: 100,
    },
    {
      identifier: "worldInfoBefore",
      name: "World Info (before)",
      role: "system",
      system_prompt: true,
      marker: true,
    },
    {
      identifier: "personaDescription",
      name: "Persona Description",
      role: "system",
      system_prompt: true,
      marker: true,
    },
    {
      identifier: "charDescription",
      name: "Char Description",
      role: "system",
      system_prompt: true,
      marker: true,
    },
    {
      identifier: "charPersonality",
      name: "Char Personality",
      role: "system",
      system_prompt: true,
      marker: true,
    },
    {
      identifier: "scenario",
      name: "Scenario",
      role: "system",
      system_prompt: true,
      marker: true,
    },
    {
      identifier: "enhanceDefinitions",
      name: "Enhance Definitions",
      role: "system",
      system_prompt: true,
      marker: false,
      content:
        "If you have more knowledge of {{char}}, add to the character's lore and personality to enhance them but keep the Character Sheet's definitions absolute.",
      injection_position: 0,
      injection_depth: 4,
      injection_order: 100,
    },
    {
      identifier: "nsfw",
      name: "Auxiliary Prompt",
      role: "system",
      system_prompt: true,
      marker: false,
      content: "",
      injection_position: 0,
      injection_depth: 4,
      injection_order: 100,
    },
    {
      identifier: "worldInfoAfter",
      name: "World Info (after)",
      role: "system",
      system_prompt: true,
      marker: true,
    },
    {
      identifier: "dialogueExamples",
      name: "Chat Examples",
      role: "system",
      system_prompt: true,
      marker: true,
    },
    {
      identifier: "chatHistory",
      name: "Chat History",
      role: "system",
      system_prompt: true,
      marker: true,
    },
    {
      identifier: "jailbreak",
      name: "Post-History Instructions",
      role: "system",
      system_prompt: true,
      marker: false,
      content: "",
      injection_position: 0,
      injection_depth: 4,
      injection_order: 100,
    },
  ];

  const defaultOrder: PromptOrderEntry[] = [
    { identifier: "main", enabled: true },
    { identifier: "worldInfoBefore", enabled: true },
    { identifier: "personaDescription", enabled: true },
    { identifier: "charDescription", enabled: true },
    { identifier: "charPersonality", enabled: true },
    { identifier: "scenario", enabled: true },
    { identifier: "enhanceDefinitions", enabled: false },
    { identifier: "nsfw", enabled: false },
    { identifier: "worldInfoAfter", enabled: true },
    { identifier: "dialogueExamples", enabled: true },
    { identifier: "chatHistory", enabled: true },
    { identifier: "jailbreak", enabled: true },
  ];

  return {
    temperature: 0.8,
    frequency_penalty: 0.2,
    presence_penalty: 0.55,
    top_p: 0.88,
    top_k: 40,
    min_p: 0.05,
    repetition_penalty: 1.07,
    openai_max_context: 65536,
    openai_max_tokens: 8192,
    seed: -1,
    stream_openai: true,
    names_behavior: 0,
    squash_system_messages: true,
    claude_use_sysprompt: true,
    use_makersuite_sysprompt: true,
    continue_prefill: false,
    continue_postfix: " ",
    assistant_prefill: "",
    assistant_impersonation: "",
    impersonation_prompt:
      "[Write your next reply from the point of view of {{user}}, using the chat history so far as a guideline for the writing style of {{user}}. Don't write as {{char}} or system.]",
    new_chat_prompt: "[Start a new Chat]",
    new_group_chat_prompt: "[Start a new group chat. Group members: {{group}}]",
    new_example_chat_prompt: "[Example Chat]",
    continue_nudge_prompt:
      "[Continue your last message without repeating its original content.]",
    group_nudge_prompt: "[Write the next reply only as {{char}}.]",
    wi_format: "{0}",
    scenario_format: "[Circumstances and context of the dialogue: {{scenario}}]",
    personality_format: "[{{char}}'s personality: {{personality}}]",
    prompt_post_processing: "semi",
    show_thoughts: false,
    reasoning_effort: "none",
    prompts,
    prompt_order: [{ character_id: 100001, order: defaultOrder }],
  };
}

/** 判断一个任意 JSON 对象是否为 SillyTavern Chat Completion (OpenAI/Claude/Gemini) 预设 */
export function isChatCompletionPreset(data: Record<string, unknown>): boolean {
  if (Array.isArray(data.prompts) && Array.isArray(data.prompt_order)) {
    return true;
  }
  if (
    typeof data.openai_max_context === "number" ||
    typeof data.openai_max_tokens === "number" ||
    "impersonation_prompt" in data ||
    "new_chat_prompt" in data ||
    "chat_completion_source" in data
  ) {
    return true;
  }
  return false;
}

/**
 * 归一化导入或读取的 Chat Completion 预设：
 * - 补齐缺失的默认值与内置 marker
 * - 兼容 character_id === 100001（ST 全局默认顺序）或 100000 / 首个 order 组
 * - 保留所有社区自定义字段不丢失
 */
export function normalizeChatCompletionPreset(
  raw: Record<string, unknown> | null | undefined,
): ChatCompletionPresetSettings {
  const defaults = createDefaultChatCompletionPreset();
  if (!raw || typeof raw !== "object") return defaults;

  const merged: ChatCompletionPresetSettings = {
    ...defaults,
    ...raw,
    temperature: typeof raw.temperature === "number" ? raw.temperature : defaults.temperature,
    frequency_penalty: typeof raw.frequency_penalty === "number" ? raw.frequency_penalty : defaults.frequency_penalty,
    presence_penalty: typeof raw.presence_penalty === "number" ? raw.presence_penalty : defaults.presence_penalty,
    top_p: typeof raw.top_p === "number" ? raw.top_p : defaults.top_p,
    top_k: typeof raw.top_k === "number" ? raw.top_k : defaults.top_k,
    min_p: typeof raw.min_p === "number" ? raw.min_p : defaults.min_p,
    repetition_penalty: typeof raw.repetition_penalty === "number" ? raw.repetition_penalty : defaults.repetition_penalty,
    openai_max_context:
      typeof raw.openai_max_context === "number" && raw.openai_max_context > 0
        ? raw.openai_max_context
        : defaults.openai_max_context,
    openai_max_tokens:
      typeof raw.openai_max_tokens === "number" && raw.openai_max_tokens > 0
        ? raw.openai_max_tokens
        : defaults.openai_max_tokens,
    seed: typeof raw.seed === "number" ? raw.seed : defaults.seed,
    stream_openai: typeof raw.stream_openai === "boolean" ? raw.stream_openai : defaults.stream_openai,
    prompts: Array.isArray(raw.prompts)
      ? (raw.prompts as ChatCompletionPromptItem[]).map((p) => ({
          ...p,
          identifier: String(p.identifier ?? ""),
          name: String(p.name ?? p.identifier ?? "Untitled"),
          role: p.role === "user" || p.role === "assistant" || p.role === "system" ? p.role : "system",
          marker: Boolean(p.marker || BUILTIN_PROMPT_MARKERS.has(String(p.identifier ?? ""))),
          injection_position: typeof p.injection_position === "number" ? p.injection_position : 0,
          injection_depth: typeof p.injection_depth === "number" ? p.injection_depth : 4,
          injection_order: typeof p.injection_order === "number" ? p.injection_order : 100,
        }))
      : defaults.prompts,
    prompt_order: Array.isArray(raw.prompt_order)
      ? (raw.prompt_order as PromptOrderGroup[])
      : defaults.prompt_order,
  };

  // 确保基础内置 markers 存在于 prompts 中（防个别精简预设缺失 chatHistory 等）
  const existingIds = new Set(merged.prompts.map((p) => p.identifier));
  for (const defPrompt of defaults.prompts) {
    if (BUILTIN_PROMPT_MARKERS.has(defPrompt.identifier) && !existingIds.has(defPrompt.identifier)) {
      merged.prompts.push(defPrompt);
      existingIds.add(defPrompt.identifier);
    }
  }

  return merged;
}

/** 获取生效的 prompt_order（优先 character_id=100001，再 100000，再末尾/首个） */
export function getEffectivePromptOrder(
  preset: ChatCompletionPresetSettings,
): PromptOrderEntry[] {
  const groups = preset.prompt_order ?? [];
  const preferred =
    groups.find((g) => g.character_id === 100001) ??
    groups.find((g) => g.character_id === 100000) ??
    groups[groups.length - 1];

  if (preferred && Array.isArray(preferred.order) && preferred.order.length > 0) {
    return preferred.order;
  }
  return preset.prompts.map((p) => ({
    identifier: p.identifier,
    enabled: p.enabled !== false,
  }));
}

/** 更新预设中的有效 prompt_order（同步写回 character_id=100001 组） */
export function setEffectivePromptOrder(
  preset: ChatCompletionPresetSettings,
  order: PromptOrderEntry[],
): ChatCompletionPresetSettings {
  const groups = Array.isArray(preset.prompt_order) ? [...preset.prompt_order] : [];
  const idx = groups.findIndex((g) => g.character_id === 100001);
  if (idx >= 0) {
    groups[idx] = { ...groups[idx], order };
  } else {
    groups.push({ character_id: 100001, order });
  }
  return { ...preset, prompt_order: groups };
}
