import { NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { getProviderById } from "@/lib/constants/providers-registry";
import {
  extractModelsFromPayload,
  formatNetworkError,
} from "@/lib/ai/connection-utils";
import { resolveServerProviderConnection } from "@/lib/ai/server-connection";

/**
 * POST /api/connections/test-message
 * 发送一条真实的测试消息 (Hi) 到 API 验证连接可用性
 * 注意：这会消耗少量 API 额度
 */
export async function POST(req: NextRequest) {
  let targetUrl: string | undefined;
  try {
    const session = await auth();
    if (!session?.user) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    const userId = (session.user as { id: string }).id;

    const body = await req.json();
    const {
      provider: providerId,
      baseUrl,
      apiKey: bodyApiKey,
      model: bodyModel,
    } = body as {
      provider?: string;
      baseUrl?: string;
      apiKey?: string;
      model?: string;
    };

    if (!providerId) {
      return Response.json({ error: "provider is required" }, { status: 400 });
    }

    const providerDef = getProviderById(providerId);
    if (!providerDef) {
      return Response.json({ error: "Unknown provider" }, { status: 400 });
    }

    const resolved = await resolveServerProviderConnection(userId, providerId, {
      apiKey: bodyApiKey,
      baseUrl,
    });

    if (providerDef.requiresApiKey && !providerDef.optionalApiKey && !resolved.apiKey) {
      return Response.json({
        success: false,
        error: "未配置 API Key，请先输入密钥后再测试。",
      });
    }

    if (!resolved.baseUrl) {
      return Response.json({
        success: false,
        error: "未配置 Base URL，请填写端点地址（例如 http://host:port/v1）。",
      });
    }

    const savedModel = resolved.userConfig?.selectedModels?.[providerId];
    const effectiveModel = bodyModel?.trim() || savedModel?.trim() || undefined;

    const result = await sendTestMessage(
      providerId,
      resolved.apiKey,
      resolved.baseUrl,
      effectiveModel,
      (u) => {
        targetUrl = u;
      },
    );
    return Response.json(result);
  } catch (error) {
    console.error("[Test Message Error]", { targetUrl, error });
    return Response.json({
      success: false,
      error: formatNetworkError(error, targetUrl),
    });
  }
}

async function sendTestMessage(
  providerId: string,
  apiKey: string | null,
  base: string,
  modelOverride: string | undefined,
  onTargetUrl: (url: string) => void,
): Promise<{ success: boolean; model?: string; reply?: string; reasoning?: string; error?: string }> {
  // Google Gemini 使用不同的 API 格式
  if (providerId === "google") {
    const model = modelOverride || "gemini-2.5-flash";
    const url = `${base}/models/${model}:generateContent?key=${encodeURIComponent(apiKey || "")}`;
    onTargetUrl(`${base}/models/${model}:generateContent`);
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: "Hi" }] }],
        generationConfig: { maxOutputTokens: 32 },
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) {
      const text = await res.text();
      return { success: false, error: `HTTP ${res.status}: ${text.slice(0, 240)}` };
    }
    const data = await res.json();
    const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    return { success: true, model, reply };
  }

  // Anthropic Claude 使用不同的请求格式
  if (providerId === "anthropic" || providerId === "claude") {
    const model = modelOverride || "claude-3-5-haiku-latest";
    const url = `${base}/messages`;
    onTargetUrl(url);
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "x-api-key": apiKey || "",
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model,
        max_tokens: 32,
        messages: [{ role: "user", content: "Hi" }],
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) {
      const text = await res.text();
      if (res.status === 401 || res.status === 403) {
        return { success: false, error: `鉴权失败 (HTTP ${res.status}): ${text.slice(0, 200)}` };
      }
      return { success: false, error: `HTTP ${res.status}: ${text.slice(0, 240)}` };
    }
    const data = await res.json();
    const reply = data?.content?.[0]?.text || "";
    return { success: true, model, reply };
  }

  // 标准 OpenAI-compatible chat/completions 端点
  const chatUrl = `${base}/chat/completions`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }

  // 确定要使用的模型：优先用户指定 > 动态获取 /models 第一个（custom/本地服务）> 提供商默认
  let model = modelOverride;
  if (!model && (providerId === "custom" || providerId === "generic" || providerId === "vllm" || providerId === "llamacpp" || providerId === "ollama")) {
    try {
      const modelsUrl = `${base}/models`;
      onTargetUrl(modelsUrl);
      const modelsRes = await fetch(modelsUrl, { headers, signal: AbortSignal.timeout(10000) });
      if (modelsRes.ok) {
        const modelsData = await modelsRes.json();
        const firstModel = extractModelsFromPayload(modelsData)[0]?.id;
        if (firstModel) model = firstModel;
      }
    } catch {
      // ignore and fall back
    }
  }
  model = model || getDefaultModel(providerId);

  onTargetUrl(chatUrl);
  // OpenAI 推理/GPT-5 系列优先 max_completion_tokens；其余 OpenAI 兼容服务端优先 max_tokens（64 兼容思考模型）
  const preferCompletionTokens =
    providerId === "openai" && /^(o[1-9]|gpt-5)/i.test(model);

  const buildPayload = (useCompletionTokens: boolean) => ({
    model,
    messages: [{ role: "user", content: "Hi" }],
    ...(useCompletionTokens ? { max_completion_tokens: 64 } : { max_tokens: 64 }),
  });

  let res = await fetch(chatUrl, {
    method: "POST",
    headers,
    body: JSON.stringify(buildPayload(preferCompletionTokens)),
    signal: AbortSignal.timeout(30000),
  });

  if (!res.ok) {
    const text = await res.text();
    const shouldRetryAltParam =
      text.includes("max_completion_tokens") ||
      text.includes("max_tokens") ||
      text.includes("unsupported_parameter");

    if (shouldRetryAltParam) {
      res = await fetch(chatUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(buildPayload(!preferCompletionTokens)),
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) {
        const retryText = await res.text();
        const detail = retryText ? `: ${retryText.slice(0, 300)}` : "";
        return { success: false, error: `HTTP ${res.status}${detail}` };
      }
    } else {
      const detail = text ? `: ${text.slice(0, 300)}` : "";
      if (res.status === 401 || res.status === 403) {
        return {
          success: false,
          error: apiKey
            ? `鉴权失败 (HTTP ${res.status})${detail}`
            : "服务端需要鉴权，请先填写 API Key / Token。",
        };
      }
      return { success: false, error: `HTTP ${res.status}${detail}` };
    }
  }

  const data = await res.json();
  const message = data?.choices?.[0]?.message;
  const reply = (typeof message?.content === "string" ? message.content : "").trim();
  const reasoning = (
    typeof message?.reasoning_content === "string"
      ? message.reasoning_content
      : typeof message?.reasoning === "string"
        ? message.reasoning
        : ""
  ).trim();

  return {
    success: true,
    model,
    reply: reply || (reasoning ? `[思考中] ${reasoning}` : "(已返回空内容)"),
    reasoning: reasoning || undefined,
  };
}

function getDefaultModel(providerId: string): string {
  const defaults: Record<string, string> = {
    openai: "gpt-4o-mini",
    openrouter: "openai/gpt-4o-mini",
    groq: "llama-3.1-8b-instant",
    deepseek: "deepseek-chat",
    xai: "grok-2",
    mistral: "mistral-small-latest",
    perplexity: "llama-3.1-sonar-small-128k-online",
    moonshot: "moonshot-v1-8k",
    siliconflow: "deepseek-ai/DeepSeek-V3",
    minimax: "MiniMax-Text-01",
    zai: "glm-4-flash",
    fireworks: "accounts/fireworks/models/llama-v3p1-8b-instruct",
    cohere: "command-r",
  };
  return defaults[providerId] || "gpt-3.5-turbo";
}
