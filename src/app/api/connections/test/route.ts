import { NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { getProviderById } from "@/lib/constants/providers-registry";
import {
  extractModelsFromPayload,
  formatNetworkError,
} from "@/lib/ai/connection-utils";
import { resolveServerProviderConnection } from "@/lib/ai/server-connection";

/**
 * POST /api/connections/test - 测试 API 连接
 * 发送测试请求验证连接可用性并拉取可用模型列表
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
    const { provider: providerId, apiKey, baseUrl } = body as {
      provider?: string;
      apiKey?: string;
      baseUrl?: string;
    };

    if (!providerId) {
      return Response.json({ error: "provider is required" }, { status: 400 });
    }

    const providerDef = getProviderById(providerId);
    if (!providerDef) {
      return Response.json({ error: "Unknown provider" }, { status: 400 });
    }

    const resolved = await resolveServerProviderConnection(userId, providerId, {
      apiKey,
      baseUrl,
    });

    if (providerDef.requiresApiKey && !providerDef.optionalApiKey && !resolved.apiKey) {
      return Response.json({
        success: false,
        error: "未配置 API Key，请先输入密钥再点击连接。",
      });
    }

    if (!resolved.baseUrl) {
      return Response.json({
        success: false,
        error: "未配置 Base URL，请填写端点地址（例如 http://host:port/v1）。",
      });
    }

    const testResult = await testProviderConnection(
      providerId,
      resolved.apiKey,
      resolved.baseUrl,
      (u) => {
        targetUrl = u;
      },
    );

    return Response.json(testResult);
  } catch (error) {
    console.error("[Connection Test Error]", { targetUrl, error });
    return Response.json({
      success: false,
      error: formatNetworkError(error, targetUrl),
    });
  }
}

async function testProviderConnection(
  providerId: string,
  apiKey: string | null,
  base: string,
  onTargetUrl: (url: string) => void,
): Promise<{ success: boolean; model?: string; models?: string[]; warning?: string; error?: string }> {
  // Google uses a different endpoint structure
  if (providerId === "google") {
    const url = `${base}/models?key=${encodeURIComponent(apiKey || "")}`;
    onTargetUrl(`${base}/models`);
    const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
    if (!res.ok) {
      const text = await res.text();
      return { success: false, error: `HTTP ${res.status}: ${text.slice(0, 240)}` };
    }
    try {
      const data = await res.json();
      const models = extractModelsFromPayload(data).map((m) => m.id);
      return { success: true, models };
    } catch {
      return { success: true };
    }
  }

  // Anthropic uses x-api-key + /messages
  if (providerId === "anthropic" || providerId === "claude") {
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
        model: "claude-3-5-haiku-latest",
        max_tokens: 1,
        messages: [{ role: "user", content: "hi" }],
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 401 || res.status === 403) {
      return { success: false, error: "API Key 无效或无权限 (HTTP " + res.status + ")" };
    }
    return { success: true };
  }

  // Ollama 优先探测 /api/tags，回退 /v1/models
  if (providerId === "ollama") {
    const rootBase = base.replace(/\/v1$/i, "");
    const tagsUrl = `${rootBase}/api/tags`;
    onTargetUrl(tagsUrl);
    const res = await fetch(tagsUrl, { signal: AbortSignal.timeout(10000) });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      const models = extractModelsFromPayload(data).map((m) => m.id);
      return { success: true, models };
    }
  }

  // Standard OpenAI-compatible: hit /models endpoint
  const modelsUrl = `${base}/models`;
  onTargetUrl(modelsUrl);
  const headers: Record<string, string> = {};
  if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }

  const res = await fetch(modelsUrl, {
    headers,
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      const text = await res.text().catch(() => "");
      return {
        success: false,
        error: `鉴权失败 (HTTP ${res.status})${text ? `: ${text.slice(0, 200)}` : "，请检查 API Key / Token 是否正确"}`,
      };
    }
    if ((res.status === 404 || res.status === 405 || res.status === 501) && (providerId === "custom" || providerId === "generic")) {
      return {
        success: false,
        error: `端点 ${modelsUrl} 返回 HTTP ${res.status}（服务可能未实现 /models 接口，或路径缺少 /v1）。你可以手动输入模型名后直接点击「测试消息」验证。`,
      };
    }
    const text = await res.text().catch(() => "");
    return { success: false, error: `HTTP ${res.status} (${modelsUrl}): ${text.slice(0, 240)}` };
  }

  try {
    const data = await res.json();
    const models = extractModelsFromPayload(data)
      .map((m) => m.id)
      .slice(0, 500);
    return { success: true, models };
  } catch {
    return { success: true };
  }
}
