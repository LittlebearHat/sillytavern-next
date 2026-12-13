import { streamText, type ModelMessage } from "ai";
import { auth } from "@/lib/auth";
import { getLanguageModel } from "@/lib/ai/providers";
import { formatNetworkError } from "@/lib/ai/connection-utils";
import { detectStreamingRepetitionLoop } from "@/lib/ai/repetition-guard";
import { resolveServerProviderConnection } from "@/lib/ai/server-connection";
import { getProviderById } from "@/lib/constants/providers-registry";
import { worldInfoService } from "@/lib/services/worldinfo-service";
import { characterService } from "@/lib/services/character-service";
import { chatService } from "@/lib/services/chat-service";
import { personaService } from "@/lib/services/persona-service";
import { presetService } from "@/lib/services/preset-service";
import { regexService } from "@/lib/services/regex-service";
import { getWorldInfoPrompt, type WorldInfoEngineBuffer } from "@/lib/worldinfo/engine";
import {
  assembleChatCompletionPrompt,
  type AssembledMessage,
  type AssembleCharacterInput,
  type AssemblePersonaInput,
} from "@/lib/chat-completion/prompt-assembler";
import {
  createDefaultChatCompletionPreset,
  normalizeChatCompletionPreset,
} from "@/lib/chat-completion/preset";
import { extractCharacterRegexScripts, type RegexScript } from "@/lib/regex/engine";
import { z } from "zod";
import type { AIProvider, WorldInfoEntry, WorldInfoSettings } from "@/types";

const ALL_PROVIDERS = [
  "openai", "anthropic", "google", "vertexai", "openrouter", "mistral",
  "cohere", "groq", "deepseek", "xai", "perplexity",
  "fireworks", "moonshot", "siliconflow", "minimax", "custom",
  "zai", "azure_openai", "ollama", "koboldcpp", "llamacpp", "vllm",
  "aphrodite", "tabby", "ooba", "generic", "togetherai", "infermaticai",
  "mancer", "dreamgen", "featherless", "nanogpt", "electronhub",
  "chutes", "pollinations", "aimlapi", "cometapi", "ai21", "workers_ai",
] as const;

const attachmentSchema = z.object({
  name: z.string().optional(),
  mimeType: z.string().optional(),
  url: z.string().optional(),
  text: z.string().optional(),
});

const chatRequestSchema = z.object({
  messages: z.array(
    z.object({
      id: z.string().optional(),
      role: z.enum(["user", "assistant", "system"]),
      content: z.string(),
      name: z.string().optional(),
      isUser: z.boolean().optional(),
      isSystem: z.boolean().optional(),
      attachments: z.array(attachmentSchema).optional(),
    }),
  ),
  provider: z.enum(ALL_PROVIDERS).default("openai"),
  model: z.string().default("gpt-4o"),
  // 采样覆盖（可选；缺省时由激活的 Chat Completion Preset 决定）
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().min(1).max(200000).optional(),
  topP: z.number().min(0).max(1).optional(),
  topK: z.number().min(0).optional(),
  frequencyPenalty: z.number().min(-2).max(2).optional(),
  presencePenalty: z.number().min(-2).max(2).optional(),
  stopSequences: z.array(z.string()).optional(),
  seed: z.number().optional(),
  // 兼容旧版直接传 systemPrompt
  systemPrompt: z.string().optional(),
  // 上下文绑定 ID（用于服务端自动读取角色全字段、预设、正则、Persona、Chat metadata）
  chatId: z.string().optional(),
  characterId: z.string().optional(),
  personaId: z.string().optional(),
  presetId: z.string().optional(),
  /** 直接传入的 Chat Completion Preset（覆盖 DB 中 active preset） */
  preset: z.record(z.string(), z.unknown()).optional(),
  /** 直接传入的角色上下文（群聊 APPEND 合并卡等场景） */
  character: z
    .object({
      name: z.string(),
      description: z.string().optional(),
      personality: z.string().optional(),
      scenario: z.string().optional(),
      systemPrompt: z.string().optional(),
      postHistoryInstructions: z.string().optional(),
      exampleDialogue: z.string().optional(),
      creatorNotes: z.string().optional(),
      extensions: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  persona: z
    .object({
      name: z.string(),
      description: z.string().optional(),
      descriptionPosition: z.number().optional(),
      depth: z.number().optional(),
      depthRole: z.number().optional(),
    })
    .optional(),
  authorsNote: z
    .object({
      prompt: z.string().optional(),
      position: z.number().optional(),
      depth: z.number().optional(),
      role: z.number().optional(),
    })
    .optional(),
  groupName: z.string().optional(),
  groupMembers: z.array(z.string()).optional(),
  generationType: z.enum(["normal", "continue", "impersonate", "quiet"]).optional(),
  quietPrompt: z.string().optional(),
  chatVariables: z.record(z.string(), z.unknown()).optional(),
  globalVariables: z.record(z.string(), z.unknown()).optional(),
  extraInjections: z
    .array(
      z.object({
        content: z.string(),
        role: z.enum(["system", "user", "assistant"]),
        depth: z.number(),
        order: z.number().optional(),
        source: z.string().optional(),
      }),
    )
    .optional(),
  // 世界书集成
  worldInfo: z
    .object({
      globalBookIds: z.array(z.string()).optional(),
      characterBookId: z.string().optional(),
      chatBookIds: z.array(z.string()).optional(),
      settings: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  // 自定义 API 配置
  customBaseURL: z.string().optional(),
  customApiKey: z.string().optional(),
  /** 思考模式覆盖：off(关闭思考直出剧情) | auto(跟随服务端默认) | low | medium | high */
  thinkingMode: z.enum(["off", "auto", "low", "medium", "high"]).optional(),
  /** 防复读保护开关（默认开启：自动为本地/自定义模型合并末尾 system 并施加温和重复惩罚 + 流式死循环熔断） */
  antiRepetition: z.boolean().optional(),
  /** 仅返回组装结果与透视信息，不实际请求模型（供 Prompt Inspector 使用） */
  inspectOnly: z.boolean().optional(),
  /** 流格式：text（兼容旧客户端纯文本流）| ndjson（支持 reasoning + text + usage + meta） */
  streamFormat: z.enum(["text", "ndjson"]).default("text"),
});

/** 将 AssembledMessage[] 转为 Vercel AI SDK ModelMessage[]（支持多模态图片） */
function toSDKMessages(messages: AssembledMessage[]): ModelMessage[] {
  const out: ModelMessage[] = [];
  for (const m of messages) {
    if (m.role === "user" && m.attachments && m.attachments.length > 0) {
      const parts: Array<{ type: "text"; text: string } | { type: "image"; image: string }> = [];
      if (m.content) parts.push({ type: "text", text: m.content });
      for (const att of m.attachments) {
        if (att.url && att.mimeType?.startsWith("image/")) {
          parts.push({ type: "image", image: att.url });
        }
      }
      out.push({ role: "user", content: parts });
    } else if (m.role === "system") {
      out.push({ role: "system", content: m.content });
    } else if (m.role === "assistant") {
      out.push({ role: "assistant", content: m.content });
    } else {
      out.push({ role: "user", content: m.content });
    }
  }
  return out;
}

/** 从纯文本流中实时切分 <think>...</think> 思考块（兼容 DeepSeek/Qwen/自定义 XML 推理标签） */
class ThinkTagSplitter {
  private inThink = false;
  private carry = "";
  private readonly openTag = "<think>";
  private readonly closeTag = "</think>";

  push(chunk: string): Array<{ type: "reasoning" | "text"; delta: string }> {
    const out: Array<{ type: "reasoning" | "text"; delta: string }> = [];
    let data = this.carry + chunk;
    this.carry = "";

    while (data.length > 0) {
      if (!this.inThink) {
        const idx = data.indexOf(this.openTag);
        if (idx !== -1) {
          if (idx > 0) out.push({ type: "text", delta: data.slice(0, idx) });
          this.inThink = true;
          data = data.slice(idx + this.openTag.length);
        } else {
          // 保留可能截断的标签前缀
          const hold = this.partialSuffixLen(data, this.openTag);
          if (hold > 0) {
            this.carry = data.slice(data.length - hold);
            const emit = data.slice(0, data.length - hold);
            if (emit) out.push({ type: "text", delta: emit });
          } else {
            out.push({ type: "text", delta: data });
          }
          break;
        }
      } else {
        const idx = data.indexOf(this.closeTag);
        if (idx !== -1) {
          if (idx > 0) out.push({ type: "reasoning", delta: data.slice(0, idx) });
          this.inThink = false;
          data = data.slice(idx + this.closeTag.length);
        } else {
          const hold = this.partialSuffixLen(data, this.closeTag);
          if (hold > 0) {
            this.carry = data.slice(data.length - hold);
            const emit = data.slice(0, data.length - hold);
            if (emit) out.push({ type: "reasoning", delta: emit });
          } else {
            out.push({ type: "reasoning", delta: data });
          }
          break;
        }
      }
    }
    return out;
  }

  flush(): Array<{ type: "reasoning" | "text"; delta: string }> {
    if (!this.carry) return [];
    const leftover = this.carry;
    this.carry = "";
    return [{ type: this.inThink ? "reasoning" : "text", delta: leftover }];
  }

  private partialSuffixLen(text: string, tag: string): number {
    const maxLen = Math.min(text.length, tag.length - 1);
    for (let len = maxLen; len > 0; len--) {
      if (text.endsWith(tag.slice(0, len))) return len;
    }
    return 0;
  }
}

export async function POST(req: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    const userId = session.user.id;

    const body = await req.json();
    const parsed = chatRequestSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: "Invalid request", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    const reqData = parsed.data;

    // 1. 加载关联聊天 / 角色 / Persona / 激活的 Chat Completion 预设 / 正则脚本
    const dbChat = reqData.chatId ? await chatService.getById(reqData.chatId, userId) : null;
    const resolvedCharId = reqData.characterId ?? dbChat?.characterId ?? undefined;
    const dbChar = resolvedCharId ? await characterService.getById(resolvedCharId, userId) : null;

    const characterInput: AssembleCharacterInput | null = reqData.character
      ? reqData.character
      : dbChar
        ? {
            name: dbChar.name,
            description: dbChar.description,
            personality: dbChar.personality,
            scenario: dbChar.scenario,
            systemPrompt: dbChar.systemPrompt,
            postHistoryInstructions: dbChar.postHistoryInstructions,
            exampleDialogue: dbChar.exampleDialogue,
            creatorNotes: dbChar.creatorNotes,
            extensions: dbChar.extensions,
          }
        : null;

    let personaInput: AssemblePersonaInput | null = reqData.persona ?? null;
    if (!personaInput) {
      const activePersona = await personaService.resolveForChat(
        userId,
        reqData.personaId ?? null,
        resolvedCharId ?? null,
        dbChat?.groupId ?? null,
      );
      if (activePersona) {
        personaInput = {
          name: activePersona.name,
          description: activePersona.description ?? "",
          descriptionPosition: activePersona.descriptionPosition ?? 0,
          depth: activePersona.depth ?? 2,
          depthRole: activePersona.depthRole ?? 0,
        };
      }
    }

    // 加载 Chat Completion Preset（优先显式 preset -> presetId -> DB active openai preset -> 默认预设）
    let activePresetRaw: Record<string, unknown> | null = reqData.preset ?? null;
    if (!activePresetRaw && reqData.presetId) {
      const p = await presetService.getById(reqData.presetId, userId);
      if (p) activePresetRaw = p.settings as Record<string, unknown>;
    }
    if (!activePresetRaw) {
      const active = await presetService.getActive(userId, "openai");
      if (active) activePresetRaw = active.settings as Record<string, unknown>;
    }
    const presetSettings = activePresetRaw
      ? normalizeChatCompletionPreset(activePresetRaw)
      : createDefaultChatCompletionPreset();

    // 加载正则脚本（全局 + 角色绑定 DB 正则 + 角色卡 extensions.regex_scripts 兜底去重）
    const dbRegexScripts = await regexService.getEffective(userId, resolvedCharId ?? null);
    const extRegexScripts = extractCharacterRegexScripts(characterInput?.extensions, resolvedCharId);
    const seenRegexKeys = new Set(dbRegexScripts.map((r) => `${r.scriptName}::${r.findRegex}`));
    const mergedRegexScripts: RegexScript[] = [
      ...dbRegexScripts,
      ...extRegexScripts.filter((r) => !seenRegexKeys.has(`${r.scriptName}::${r.findRegex}`)),
    ];

    // 合并聊天变量与 Author's Note
    const chatMeta = (dbChat?.metadata ?? {}) as Record<string, unknown>;
    const chatVariables: Record<string, unknown> = {
      ...((chatMeta.variables as Record<string, unknown> | undefined) ?? {}),
      ...(reqData.chatVariables ?? {}),
    };
    const globalVariables: Record<string, unknown> = {
      ...(reqData.globalVariables ?? {}),
    };
    const authorsNote = reqData.authorsNote ?? {
      prompt: typeof chatMeta.note_prompt === "string" ? chatMeta.note_prompt : undefined,
      position: typeof chatMeta.note_position === "number" ? chatMeta.note_position : 1,
      depth: typeof chatMeta.note_depth === "number" ? chatMeta.note_depth : 4,
      role: typeof chatMeta.note_role === "number" ? chatMeta.note_role : 0,
    };

    // 合并自动摘要等扩展注入
    const extraInjections = [...(reqData.extraInjections ?? [])];
    const summaryExt = (chatMeta.extensions as Record<string, unknown> | undefined)?.summary as
      | { enabled?: boolean; text?: string; depth?: number; role?: number }
      | undefined;
    if (summaryExt?.enabled && summaryExt.text?.trim()) {
      extraInjections.push({
        content: `[Summary of earlier events]\n${summaryExt.text}`,
        role: summaryExt.role === 1 ? "user" : summaryExt.role === 2 ? "assistant" : "system",
        depth: typeof summaryExt.depth === "number" ? summaryExt.depth : 2,
        order: 30,
        source: "extension:summary",
      });
    }

    // 2. World Info 完整集成（三级联动 + sticky/cooldown buffer + 额外字段扫描 + 正则）
    let wiResult = null;
    const wiGlobalIds = reqData.worldInfo?.globalBookIds ?? [];
    const wiCharBookId = reqData.worldInfo?.characterBookId ?? dbChar?.worldInfoBookId ?? undefined;
    const wiChatBookIds =
      reqData.worldInfo?.chatBookIds ??
      ((chatMeta.world_info_book_ids as string[] | undefined) ?? []);

    if (wiGlobalIds.length > 0 || wiCharBookId || wiChatBookIds.length > 0) {
      try {
        const collectEntries = async (id?: string) => {
          if (!id) return [] as WorldInfoEntry[];
          const book = await worldInfoService.getById(id, userId);
          if (!book) return [];
          return Object.values(book.entries) as WorldInfoEntry[];
        };
        const globalEntries: WorldInfoEntry[] = [];
        for (const gid of wiGlobalIds) globalEntries.push(...(await collectEntries(gid)));
        const characterEntries = await collectEntries(wiCharBookId);
        const chatEntries: WorldInfoEntry[] = [];
        for (const cid of wiChatBookIds) chatEntries.push(...(await collectEntries(cid)));

        const visibleChatTexts = reqData.messages
          .filter((m) => !m.isSystem)
          .map((m) => `${m.name || m.role}: ${m.content}`);

        const charDepthPromptObj = characterInput?.extensions?.depth_prompt as { prompt?: string } | undefined;
        const existingBuffer = chatMeta.world_info_buffer as WorldInfoEngineBuffer | undefined;

        wiResult = getWorldInfoPrompt({
          chat: visibleChatTexts,
          settings: reqData.worldInfo?.settings as Partial<WorldInfoSettings> | undefined,
          sources: { global: globalEntries, character: characterEntries, chat: chatEntries },
          buffer: existingBuffer,
          maxContext: presetSettings.openai_max_context,
          matchContext: {
            characterName: characterInput?.name,
            characterTags: dbChar?.tags ?? [],
            characterDescription: characterInput?.description,
            characterPersonality: characterInput?.personality,
            characterDepthPrompt: charDepthPromptObj?.prompt,
            scenario: characterInput?.scenario,
            creatorNotes: characterInput?.creatorNotes,
            personaDescription: personaInput?.description,
          },
          macros: {
            user: personaInput?.name || "User",
            char: characterInput?.name || "Assistant",
            persona: personaInput?.description ?? "",
            chatVariables,
            globalVariables,
          },
          regexScripts: mergedRegexScripts,
        });
      } catch (e) {
        console.error("[Chat API] World Info 集成失败", e);
      }
    }

    // 3. 完整 Prompt 组装（使用 Chat Completion Prompt Manager 或兜底旧版 systemPrompt）
    let assembledMessages: AssembledMessage[];
    let sampling = {
      temperature: reqData.temperature ?? presetSettings.temperature ?? 0.7,
      maxTokens: reqData.maxTokens ?? presetSettings.openai_max_tokens,
      topP: reqData.topP ?? presetSettings.top_p,
      topK: reqData.topK ?? (presetSettings.top_k > 0 ? presetSettings.top_k : undefined),
      frequencyPenalty: reqData.frequencyPenalty ?? presetSettings.frequency_penalty,
      presencePenalty: reqData.presencePenalty ?? presetSettings.presence_penalty,
      seed: reqData.seed ?? (presetSettings.seed >= 0 ? presetSettings.seed : undefined),
      stopSequences: reqData.stopSequences ?? presetSettings.custom_stopping_strings ?? [],
    };
    let inspectionReport: ReturnType<typeof assembleChatCompletionPrompt>["inspection"] | null = null;

    const useFullAssembler =
      Boolean(characterInput || activePresetRaw || reqData.inspectOnly || reqData.chatId);

    const antiRepetitionEnabled = reqData.antiRepetition !== false;
    const isCompatLocalProvider = [
      "custom",
      "vllm",
      "llamacpp",
      "ollama",
      "generic",
      "aphrodite",
      "tabby",
      "ooba",
      "koboldcpp",
    ].includes(reqData.provider);

    // 针对本地/自定义 OpenAI 兼容端点（如 llama.cpp / Qwen / DeepSeek）：
    // 若预设未显式指定 prompt_post_processing，自动启用 semi 合并，
    // 防止对话末尾出现多条独立 role=system 的 depth@0 注入导致 chat template 错乱与复读死循环。
    const effectivePresetSettings =
      antiRepetitionEnabled && isCompatLocalProvider && !presetSettings.prompt_post_processing
        ? {
            ...presetSettings,
            squash_system_messages: true,
            prompt_post_processing: "semi" as const,
          }
        : presetSettings;

    if (useFullAssembler) {
      const assembled = assembleChatCompletionPrompt({
        preset: effectivePresetSettings,
        character: characterInput,
        persona: personaInput,
        history: reqData.messages,
        worldInfo: wiResult,
        authorsNote,
        regexScripts: mergedRegexScripts,
        chatVariables,
        globalVariables,
        model: reqData.model,
        provider: reqData.provider,
        groupName: reqData.groupName,
        groupMembers: reqData.groupMembers,
        generationType: reqData.generationType,
        quietPrompt: reqData.quietPrompt,
        extraInjections,
      });
      assembledMessages = assembled.messages;
      inspectionReport = assembled.inspection;
      sampling = {
        temperature: reqData.temperature ?? assembled.sampling.temperature,
        maxTokens: reqData.maxTokens ?? assembled.sampling.maxTokens,
        topP: reqData.topP ?? assembled.sampling.topP,
        topK: reqData.topK ?? assembled.sampling.topK,
        frequencyPenalty: reqData.frequencyPenalty ?? assembled.sampling.frequencyPenalty,
        presencePenalty: reqData.presencePenalty ?? assembled.sampling.presencePenalty,
        seed: reqData.seed ?? assembled.sampling.seed,
        stopSequences:
          reqData.stopSequences && reqData.stopSequences.length > 0
            ? reqData.stopSequences
            : assembled.sampling.stopSequences,
      };
    } else {
      // 极简直通模式（如无角色、测试消息等）
      assembledMessages = [];
      if (reqData.systemPrompt) {
        assembledMessages.push({ role: "system", content: reqData.systemPrompt, source: "systemPrompt" });
      }
      for (const m of reqData.messages) {
        if (m.isSystem) continue;
        assembledMessages.push({ role: m.role, content: m.content, name: m.name, attachments: m.attachments });
      }
    }

    // 4. Dry-run 透视模式：直接返回组装后的消息与统计，不调用模型
    if (reqData.inspectOnly) {
      return Response.json({
        messages: assembledMessages,
        sampling,
        inspection: inspectionReport,
        activatedWorldInfo: (wiResult?.activatedEntries ?? []).map((e) => ({
          uid: e.uid,
          comment: e.comment,
          key: e.key,
          position: e.position,
          depth: e.depth,
          order: e.order,
        })),
      });
    }

    // 持久化世界书 buffer 与宏副作用变量回写
    if (dbChat && !reqData.inspectOnly && (wiResult?.buffer || inspectionReport)) {
      const nextMeta = {
        ...chatMeta,
        ...(wiResult?.buffer ? { world_info_buffer: wiResult.buffer } : {}),
        ...(inspectionReport ? { variables: inspectionReport.updatedChatVariables } : {}),
      };
      void chatService.update(dbChat.id, userId, { metadata: nextMeta }).catch(() => {});
    }

    // 5. 获取 API 密钥与有效 Base URL（自动兜底 DB 已保存的 baseUrls / 反向代理 / 密钥）
    const providerDef = getProviderById(reqData.provider);
    const resolvedConn = await resolveServerProviderConnection(userId, reqData.provider, {
      apiKey: reqData.customApiKey,
      baseUrl: reqData.customBaseURL,
    });
    const apiKey = resolvedConn.apiKey ?? undefined;

    const optionalKeyProviders = [
      "ollama",
      "koboldcpp",
      "llamacpp",
      "vllm",
      "aphrodite",
      "ooba",
      "tabby",
      "custom",
      "generic",
      "pollinations",
    ];
    const keyRequired =
      Boolean(providerDef?.requiresApiKey) &&
      !providerDef?.optionalApiKey &&
      !optionalKeyProviders.includes(reqData.provider);
    if (!apiKey && keyRequired) {
      return Response.json(
        { error: `No API key configured for provider: ${reqData.provider}` },
        { status: 400 },
      );
    }

    const effectiveThinkingMode =
      reqData.thinkingMode ??
      (presetSettings.reasoning_effort === "none"
        ? "off"
        : presetSettings.reasoning_effort === "low" ||
            presetSettings.reasoning_effort === "medium" ||
            presetSettings.reasoning_effort === "high"
          ? presetSettings.reasoning_effort
          : "auto");

    const languageModel = getLanguageModel(reqData.provider as AIProvider, reqData.model, {
      apiKey: apiKey || "dummy",
      baseURL: resolvedConn.baseUrl,
      thinkingMode: effectiveThinkingMode,
      minP: effectivePresetSettings.min_p > 0 ? effectivePresetSettings.min_p : undefined,
      repetitionPenalty:
        effectivePresetSettings.repetition_penalty > 1
          ? effectivePresetSettings.repetition_penalty
          : undefined,
      antiRepetition: antiRepetitionEnabled,
    });

    const sdkMessages = toSDKMessages(assembledMessages);
    const upstreamAbort = new AbortController();

    const result = streamText({
      model: languageModel,
      messages: sdkMessages,
      abortSignal: upstreamAbort.signal,
      temperature: sampling.temperature,
      maxOutputTokens: sampling.maxTokens,
      topP: sampling.topP,
      topK: sampling.topK,
      frequencyPenalty: sampling.frequencyPenalty,
      presencePenalty: sampling.presencePenalty,
      stopSequences: sampling.stopSequences.length > 0 ? sampling.stopSequences : undefined,
      seed: sampling.seed,
    });

    // 6. 旧客户端兼容：纯文本流
    if (reqData.streamFormat !== "ndjson") {
      return result.toTextStreamResponse();
    }

    // 7. 现代 NDJSON 结构化流（携带 reasoning 思考链 + text 正文 + usage + 透视元数据）
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const send = (obj: Record<string, unknown>) => {
          controller.enqueue(encoder.encode(JSON.stringify(obj) + "\n"));
        };
        const splitter = new ThinkTagSplitter();
        const startedAt = Date.now();
        let firstTokenMs: number | undefined;
        let reasoningStartMs: number | undefined;
        let reasoningDurationMs = 0;
        let accumulatedText = "";
        let lastLoopCheckLen = 0;
        let stoppedByRepetition = false;

        try {
          // 推送初始透视元数据（命中的世界书、regex、变量更新）
          send({
            type: "meta",
            activatedWorldInfoCount: wiResult?.activatedEntries?.length ?? 0,
            totalPromptTokens: inspectionReport?.totalTokens ?? 0,
            trimmedMessages: inspectionReport?.trimmedMessages ?? 0,
            updatedVariables: inspectionReport?.updatedChatVariables,
          });

          for await (const part of result.fullStream) {
            if (firstTokenMs === undefined && (part.type === "text-delta" || part.type === "reasoning-delta")) {
              firstTokenMs = Date.now() - startedAt;
            }
            if (part.type === "reasoning-delta") {
              if (!reasoningStartMs) reasoningStartMs = Date.now();
              if (part.text) send({ type: "reasoning", delta: part.text });
            } else if (part.type === "text-delta") {
              const pieces = splitter.push(part.text ?? "");
              for (const p of pieces) {
                if (p.type === "reasoning") {
                  if (!reasoningStartMs) reasoningStartMs = Date.now();
                } else if (p.type === "text") {
                  if (p.delta.trim().length > 0 && reasoningStartMs && reasoningDurationMs === 0) {
                    reasoningDurationMs = Math.max(1, Date.now() - reasoningStartMs);
                  }
                  accumulatedText += p.delta;
                }
                send(p);
              }

              // 运行时流式复读熔断：每增长约 32 字符检测一次，发现死循环立刻终止并修剪重复尾巴
              if (
                antiRepetitionEnabled &&
                accumulatedText.length >= 64 &&
                accumulatedText.length - lastLoopCheckLen >= 32
              ) {
                lastLoopCheckLen = accumulatedText.length;
                const check = detectStreamingRepetitionLoop(accumulatedText);
                if (check.loopDetected) {
                  stoppedByRepetition = true;
                  upstreamAbort.abort();
                  const cleanText =
                    typeof check.safeLength === "number" && check.safeLength > 0
                      ? accumulatedText.slice(0, check.safeLength).trimEnd()
                      : accumulatedText;
                  send({
                    type: "replace_text",
                    content: cleanText,
                  });
                  send({
                    type: "finish",
                    finishReason: "repetition_guard",
                    timeToFirstToken: firstTokenMs,
                    reasoningDuration: reasoningDurationMs || undefined,
                  });
                  break;
                }
              }
            } else if (part.type === "finish") {
              for (const p of splitter.flush()) {
                if (p.type === "text" && p.delta.trim().length > 0 && reasoningStartMs && reasoningDurationMs === 0) {
                  reasoningDurationMs = Math.max(1, Date.now() - reasoningStartMs);
                }
                send(p);
              }
              if (reasoningStartMs && reasoningDurationMs === 0) {
                reasoningDurationMs = Math.max(1, Date.now() - reasoningStartMs);
              }
              const usage = part.totalUsage;
              send({
                type: "finish",
                finishReason: part.finishReason,
                timeToFirstToken: firstTokenMs,
                reasoningDuration: reasoningDurationMs || undefined,
                tokenCount: usage?.outputTokens ?? undefined,
                promptTokens: usage?.inputTokens ?? undefined,
              });
            } else if (part.type === "error") {
              if (stoppedByRepetition) break;
              const msg =
                part.error instanceof Error && /fetch failed/i.test(part.error.message)
                  ? formatNetworkError(part.error, resolvedConn.baseUrl)
                  : part.error instanceof Error
                    ? part.error.message
                    : String(part.error);
              send({ type: "error", message: msg });
            }
          }
        } catch (err) {
          if (!stoppedByRepetition) {
            const msg =
              err instanceof Error && /fetch failed/i.test(err.message)
                ? formatNetworkError(err, resolvedConn.baseUrl)
                : err instanceof Error
                  ? err.message
                  : "Stream error";
            send({ type: "error", message: msg });
          }
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Internal server error";
    console.error("[Chat API Error]", error);
    return Response.json({ error: message }, { status: 500 });
  }
}
