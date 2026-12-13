import { NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { getProviderById } from "@/lib/constants/providers-registry";
import {
  extractModelsFromPayload,
  formatNetworkError,
} from "@/lib/ai/connection-utils";
import { resolveServerProviderConnection } from "@/lib/ai/server-connection";

/**
 * GET /api/connections/models?provider=xxx&baseUrl=yyy
 * 获取指定提供商的可用模型列表
 * 对于 dynamic 类型提供商，会实时从远程 API 拉取（支持 query baseUrl、已保存 baseUrls 与反向代理）
 */
export async function GET(req: NextRequest) {
  let targetUrl: string | undefined;
  try {
    const session = await auth();
    if (!session?.user) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    const userId = (session.user as { id: string }).id;

    const providerId = req.nextUrl.searchParams.get("provider");
    const baseUrlParam = req.nextUrl.searchParams.get("baseUrl");
    if (!providerId) {
      return Response.json({ error: "provider parameter is required" }, { status: 400 });
    }

    const providerDef = getProviderById(providerId);
    if (!providerDef) {
      return Response.json({ error: "Unknown provider" }, { status: 400 });
    }

    // 静态模型列表直接返回
    if (providerDef.models !== "dynamic") {
      return Response.json({ models: providerDef.models, source: "static" });
    }

    const resolved = await resolveServerProviderConnection(userId, providerId, {
      baseUrl: baseUrlParam,
    });

    if (providerDef.requiresApiKey && !providerDef.optionalApiKey && !resolved.apiKey) {
      return Response.json({
        models: [],
        source: "dynamic",
        error: "API key not configured - cannot fetch models",
      });
    }

    if (!resolved.baseUrl) {
      return Response.json({
        models: [],
        source: "dynamic",
        error: "No base URL configured",
      });
    }

    const models = await fetchRemoteModels(
      providerId,
      resolved.apiKey,
      resolved.baseUrl,
      (u) => {
        targetUrl = u;
      },
    );
    return Response.json({ models, source: "dynamic" });
  } catch (error) {
    console.error("[Models Fetch Error]", { targetUrl, error });
    return Response.json(
      { models: [], source: "dynamic", error: formatNetworkError(error, targetUrl) },
      { status: 200 },
    );
  }
}

async function fetchRemoteModels(
  providerId: string,
  apiKey: string | null,
  baseUrl: string,
  onTargetUrl: (url: string) => void,
): Promise<{ id: string; name?: string }[]> {
  // Google / Vertex AI
  if (providerId === "google" || providerId === "vertexai") {
    const url =
      providerId === "google"
        ? `${baseUrl}/models?key=${encodeURIComponent(apiKey || "")}`
        : `${baseUrl}/models`;
    onTargetUrl(`${baseUrl}/models`);
    const headers: Record<string, string> = {};
    if (providerId === "vertexai" && apiKey) {
      headers["Authorization"] = `Bearer ${apiKey}`;
    }
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    if (!res.ok) return [];
    const data = await res.json();
    return extractModelsFromPayload(data);
  }

  // Ollama 使用 /api/tags
  if (providerId === "ollama") {
    const url = `${baseUrl.replace(/\/v1\/?$/, "")}/api/tags`;
    onTargetUrl(url);
    const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return [];
    const data = await res.json();
    return extractModelsFromPayload(data);
  }

  // OpenRouter（公开 /models，允许覆盖 baseUrl）
  if (providerId === "openrouter" || providerId === "openrouter_text") {
    const url = `${baseUrl}/models`;
    onTargetUrl(url);
    const headers: Record<string, string> = {};
    if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    if (!res.ok) return [];
    const data = await res.json();
    return extractModelsFromPayload(data);
  }

  // 标准 OpenAI-compatible /models 端点
  const modelsUrl = `${baseUrl}/models`;
  onTargetUrl(modelsUrl);
  const headers: Record<string, string> = {};
  if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }

  const res = await fetch(modelsUrl, { headers, signal: AbortSignal.timeout(12000) });
  if (!res.ok) return [];

  const data = await res.json();
  return extractModelsFromPayload(data);
}
