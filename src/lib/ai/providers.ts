/**
 * AI 提供商适配器系统
 * 统一接口支持 30+ 提供商，兼容 OpenAI reasoning_content 流式思考链与思考模式开关
 */
import { createOpenAI } from "@ai-sdk/openai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import type { LanguageModel } from "ai";
import type { AIProvider } from "@/types";
import {
  PROVIDER_BASE_URLS,
  normalizeApiKey,
  normalizeBaseUrl,
} from "@/lib/ai/connection-utils";

/** 推理 / 思考模式控制（文游/RP 推荐默认 "off"，将全部 token 用于剧情正文） */
export type ThinkingMode = "off" | "auto" | "low" | "medium" | "high";

/** 提供商配置 */
export interface ProviderConfig {
  apiKey: string;
  baseURL?: string;
  headers?: Record<string, string>;
  thinkingMode?: ThinkingMode;
  /** OpenAI 兼容服务端高级防复读采样参数（llama.cpp / vLLM / SGLang 等原生支持） */
  minP?: number;
  repetitionPenalty?: number;
  /** 防复读兜底开关：当用户使用旧预设（所有惩罚为 0）时自动注入温和防死循环参数 */
  antiRepetition?: boolean;
}

/** OpenAI-compatible 提供商额外 headers */
const PROVIDER_HEADERS: Record<string, Record<string, string>> = {
  openrouter: {
    "HTTP-Referer": "https://sillytavern.app",
    "X-Title": "SillyTavern-Next",
  },
};

/**
 * 包装 fetch：
 * 1) 按 thinkingMode 注入思考控制参数（如 llama.cpp / vLLM / Qwen3-4 的
 *    `chat_template_kwargs.enable_thinking` 与 `reasoning_effort`）；
 * 2) 将 OpenAI-compatible SSE 流中的 `delta.reasoning_content` / `delta.reasoning`
 *    透明桥接为 `<think>...</think>`，让上游 ThinkTagSplitter 原生输出 reasoning 思考链。
 */
function createReasoningAwareFetch(opts?: {
  thinkingMode?: ThinkingMode;
  isOfficialOpenAI?: boolean;
  minP?: number;
  repetitionPenalty?: number;
  antiRepetition?: boolean;
}): typeof fetch {
  const thinkingMode = opts?.thinkingMode;
  const isOfficialOpenAI = opts?.isOfficialOpenAI ?? false;
  const minP = opts?.minP;
  const repetitionPenalty = opts?.repetitionPenalty;
  const antiRepetition = opts?.antiRepetition ?? false;

  return async (input, init) => {
    let nextInit = init;

    // 注入思考控制与 OpenAI-compatible 采样防复读参数到 POST JSON body
    if (
      typeof init?.body === "string" &&
      init.body.trim().startsWith("{")
    ) {
      try {
        const parsed = JSON.parse(init.body) as Record<string, unknown>;
        if (Array.isArray(parsed.messages)) {
          let mutated = false;

          if (thinkingMode && thinkingMode !== "auto") {
            if (thinkingMode === "off") {
              if (!isOfficialOpenAI) {
                const existingKwargs =
                  parsed.chat_template_kwargs && typeof parsed.chat_template_kwargs === "object"
                    ? (parsed.chat_template_kwargs as Record<string, unknown>)
                    : {};
                parsed.chat_template_kwargs = { ...existingKwargs, enable_thinking: false };
                parsed.reasoning_effort = "none";
                mutated = true;
              } else if (
                typeof parsed.model === "string" &&
                /^(o[1-9]|gpt-5)/i.test(parsed.model)
              ) {
                parsed.reasoning_effort = "none";
                mutated = true;
              }
            } else {
              parsed.reasoning_effort = thinkingMode;
              mutated = true;
              if (!isOfficialOpenAI) {
                const existingKwargs =
                  parsed.chat_template_kwargs && typeof parsed.chat_template_kwargs === "object"
                    ? (parsed.chat_template_kwargs as Record<string, unknown>)
                    : {};
                parsed.chat_template_kwargs = { ...existingKwargs, enable_thinking: true };
              }
            }
          }

          // 透传 llama.cpp / vLLM 等 OpenAI 兼容服务端采样参数（min_p / repeat_penalty）
          if (!isOfficialOpenAI) {
            if (typeof minP === "number" && minP > 0 && minP < 1) {
              parsed.min_p = minP;
              mutated = true;
            }
            if (typeof repetitionPenalty === "number" && repetitionPenalty > 1) {
              parsed.repeat_penalty = repetitionPenalty;
              mutated = true;
            }

            // 防复读保护：量化本地模型（如 Qwen3/4 Q4_K_M）在 top_p=1 且所有惩罚为 0 时极易陷入短句死循环
            if (antiRepetition) {
              const curFreq = typeof parsed.frequency_penalty === "number" ? parsed.frequency_penalty : 0;
              const curPres = typeof parsed.presence_penalty === "number" ? parsed.presence_penalty : 0;
              const curRep = typeof parsed.repeat_penalty === "number" ? parsed.repeat_penalty : 1;
              const curTopP = typeof parsed.top_p === "number" ? parsed.top_p : 1;
              const curTemp = typeof parsed.temperature === "number" ? parsed.temperature : 1;

              if (curFreq === 0 && curPres === 0 && curRep <= 1) {
                parsed.presence_penalty = 0.55;
                parsed.frequency_penalty = 0.2;
                parsed.repeat_penalty = 1.07;
                mutated = true;
              }
              if (curTopP >= 0.99) {
                parsed.top_p = 0.88;
                mutated = true;
              }
              if (parsed.min_p === undefined) {
                parsed.min_p = 0.05;
                mutated = true;
              }
              if (thinkingMode === "off" && curTemp >= 0.98) {
                parsed.temperature = 0.8;
                mutated = true;
              }
            }
          }

          if (mutated) {
            nextInit = { ...init, body: JSON.stringify(parsed) };
          }
        }
      } catch {
        // body 非 JSON 时原样透传
      }
    }

    const res = await fetch(input, nextInit);
    const contentType = res.headers.get("content-type") || "";
    if (!res.ok || !contentType.includes("text/event-stream") || !res.body) {
      return res;
    }

    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let buffer = "";
    let inReasoning = false;

    const transform = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        buffer += decoder.decode(chunk, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        const outLines: string[] = [];
        for (const rawLine of lines) {
          const line = rawLine.replace(/\r$/, "");
          if (!line.startsWith("data:")) {
            outLines.push(rawLine);
            continue;
          }

          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") {
            if (inReasoning) {
              inReasoning = false;
              outLines.push(
                `data: ${JSON.stringify({
                  choices: [{ index: 0, delta: { content: "</think>" }, finish_reason: null }],
                })}`,
              );
              outLines.push("");
            }
            outLines.push(rawLine);
            continue;
          }

          try {
            const parsed = JSON.parse(payload) as {
              choices?: Array<{
                delta?: {
                  content?: string | null;
                  reasoning_content?: string | null;
                  reasoning?: string | null;
                };
              }>;
            };
            const delta = parsed?.choices?.[0]?.delta;
            if (!delta) {
              outLines.push(rawLine);
              continue;
            }

            const reasoningPart =
              typeof delta.reasoning_content === "string"
                ? delta.reasoning_content
                : typeof delta.reasoning === "string"
                  ? delta.reasoning
                  : "";
            const contentPart = typeof delta.content === "string" ? delta.content : "";

            if (reasoningPart) {
              let injected = reasoningPart;
              if (!inReasoning) {
                inReasoning = true;
                injected = `<think>${injected}`;
              }
              if (contentPart) {
                inReasoning = false;
                injected = `${injected}</think>${contentPart}`;
              }
              delta.content = injected;
              delete delta.reasoning_content;
              delete delta.reasoning;
              outLines.push(`data: ${JSON.stringify(parsed)}`);
            } else if (contentPart && inReasoning) {
              inReasoning = false;
              delta.content = `</think>${contentPart}`;
              outLines.push(`data: ${JSON.stringify(parsed)}`);
            } else {
              outLines.push(rawLine);
            }
          } catch {
            outLines.push(rawLine);
          }
        }

        if (outLines.length > 0) {
          controller.enqueue(encoder.encode(outLines.join("\n") + "\n"));
        }
      },
      flush(controller) {
        if (buffer) {
          controller.enqueue(encoder.encode(buffer));
        }
      },
    });

    return new Response(res.body.pipeThrough(transform), {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  };
}

/**
 * 获取 AI 语言模型实例
 */
export function getLanguageModel(
  provider: AIProvider,
  modelId: string,
  config: ProviderConfig,
): LanguageModel {
  const cleanKey = normalizeApiKey(config.apiKey) || "dummy";
  const cleanBaseURL = normalizeBaseUrl(config.baseURL);

  switch (provider) {
    case "anthropic":
      return createAnthropic({
        apiKey: cleanKey,
        baseURL: cleanBaseURL,
      })(modelId);

    case "google":
      return createGoogleGenerativeAI({
        apiKey: cleanKey,
        baseURL: cleanBaseURL,
      })(modelId);

    case "openai":
      return createOpenAI({
        apiKey: cleanKey,
        baseURL: cleanBaseURL,
        fetch: createReasoningAwareFetch({
          thinkingMode: config.thinkingMode,
          isOfficialOpenAI: !cleanBaseURL || cleanBaseURL.includes("api.openai.com"),
          minP: config.minP,
          repetitionPenalty: config.repetitionPenalty,
          antiRepetition: config.antiRepetition,
        }),
      }).chat(modelId);

    // 所有 OpenAI-compatible 提供商
    default: {
      const baseURL = cleanBaseURL || PROVIDER_BASE_URLS[provider];
      const headers = {
        ...PROVIDER_HEADERS[provider],
        ...config.headers,
      };

      return createOpenAI({
        apiKey: cleanKey,
        baseURL,
        headers: Object.keys(headers).length > 0 ? headers : undefined,
        fetch: createReasoningAwareFetch({
          thinkingMode: config.thinkingMode,
          isOfficialOpenAI: false,
          minP: config.minP,
          repetitionPenalty: config.repetitionPenalty,
          antiRepetition: config.antiRepetition,
        }),
      }).chat(modelId);
    }
  }
}

/**
 * 获取提供商对应的密钥名称
 */
export function getSecretKeyForProvider(provider: AIProvider): string {
  const map: Partial<Record<AIProvider, string>> = {
    openai: "openai_api_key",
    anthropic: "anthropic_api_key",
    google: "google_api_key",
    vertexai: "vertexai_api_key",
    openrouter: "openrouter_api_key",
    mistral: "mistral_api_key",
    cohere: "cohere_api_key",
    groq: "groq_api_key",
    deepseek: "deepseek_api_key",
    xai: "xai_api_key",
    perplexity: "perplexity_api_key",
    fireworks: "fireworks_api_key",
    moonshot: "moonshot_api_key",
    siliconflow: "siliconflow_api_key",
    minimax: "minimax_api_key",
    zai: "zai_api_key",
    azure_openai: "azure_openai_api_key",
    nanogpt: "nanogpt_api_key",
    workers_ai: "workers_ai_api_key",
    electronhub: "electronhub_api_key",
    chutes: "chutes_api_key",
    pollinations: "pollinations_api_key",
    aimlapi: "aimlapi_api_key",
    cometapi: "cometapi_api_key",
    ai21: "ai21_api_key",
    custom: "custom_api_key",
    koboldcpp: "koboldcpp_api_key",
    ollama: "ollama_api_key",
    llamacpp: "llamacpp_api_key",
    vllm: "vllm_api_key",
    aphrodite: "aphrodite_api_key",
    tabby: "tabby_api_key",
    ooba: "ooba_api_key",
    mancer: "mancer_api_key",
    dreamgen: "dreamgen_api_key",
    featherless: "featherless_api_key",
    infermaticai: "infermaticai_api_key",
    togetherai: "togetherai_api_key",
    huggingface: "huggingface_api_key",
    openrouter_text: "openrouter_api_key",
    generic: "generic_api_key",
    novelai: "novelai_api_key",
    ai_horde: "horde_api_key",
    kobold_classic: "kobold_api_key",
  };
  return map[provider] ?? "custom_api_key";
}

/** 默认模型 ID */
export const DEFAULT_MODELS: Partial<Record<AIProvider, string>> = {
  openai: "gpt-4o",
  anthropic: "claude-sonnet-4-20250514",
  google: "gemini-2.5-flash",
  vertexai: "gemini-2.5-flash",
  openrouter: "openai/gpt-4o",
  mistral: "mistral-large-latest",
  cohere: "command-r-plus",
  groq: "llama-3.3-70b-versatile",
  deepseek: "deepseek-chat",
  xai: "grok-2",
  perplexity: "sonar-pro",
  fireworks: "accounts/fireworks/models/llama-v3p3-70b-instruct",
  moonshot: "moonshot-v1-auto",
  siliconflow: "Qwen/Qwen2.5-72B-Instruct",
  minimax: "MiniMax-M2.7",
  zai: "glm-4.7",
  custom: "gpt-4o",
  novelai: "llama-3-erato-v1",
  ollama: "llama3",
};
