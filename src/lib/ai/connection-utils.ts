import type { ReverseProxyPreset, UserConnectionConfig } from "@/types/api-connections";

/**
 * 所有 AI 提供商的默认 Base URL 映射（统一单一事实源）
 */
export const PROVIDER_BASE_URLS: Record<string, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  claude: "https://api.anthropic.com/v1",
  google: "https://generativelanguage.googleapis.com/v1beta",
  openrouter: "https://openrouter.ai/api/v1",
  openrouter_text: "https://openrouter.ai/api/v1",
  groq: "https://api.groq.com/openai/v1",
  deepseek: "https://api.deepseek.com/v1",
  xai: "https://api.x.ai/v1",
  perplexity: "https://api.perplexity.ai",
  fireworks: "https://api.fireworks.ai/inference/v1",
  moonshot: "https://api.moonshot.cn/v1",
  siliconflow: "https://api.siliconflow.cn/v1",
  minimax: "https://api.minimax.chat/v1",
  mistral: "https://api.mistral.ai/v1",
  cohere: "https://api.cohere.ai/compatibility/v1",
  zai: "https://open.bigmodel.cn/api/paas/v4",
  nanogpt: "https://api.nano-gpt.com/v1",
  electronhub: "https://api.electronhub.top/v1",
  chutes: "https://llm.chutes.ai/v1",
  pollinations: "https://text.pollinations.ai/openai",
  aimlapi: "https://api.aimlapi.com/v1",
  cometapi: "https://api.cometapi.com/v1",
  ai21: "https://api.ai21.com/studio/v1",
  togetherai: "https://api.together.xyz/v1",
  infermaticai: "https://api.infermatic.ai/v1",
  mancer: "https://neuro.mancer.tech/oai/v1",
  dreamgen: "https://dreamgen.com/api/openai/v1",
  featherless: "https://api.featherless.ai/v1",
  ollama: "http://127.0.0.1:11434/v1",
  koboldcpp: "http://127.0.0.1:5001/v1",
  llamacpp: "http://127.0.0.1:8080/v1",
  vllm: "http://127.0.0.1:8000/v1",
  aphrodite: "http://127.0.0.1:2242/v1",
  tabby: "http://127.0.0.1:5000/v1",
  ooba: "http://127.0.0.1:5000/v1",
};

/**
 * 规范化 Base URL：
 * - 去除首尾空白
 * - 去除误粘贴的 /chat/completions、/completions、/models、/messages 尾部路径
 * - 去除尾部斜杠
 */
export function normalizeBaseUrl(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  let url = raw.trim();
  if (!url) return undefined;
  url = url.replace(/\/+$/, "");
  url = url.replace(/\/(chat\/completions|completions|models|messages)$/i, "");
  url = url.replace(/\/+$/, "");
  return url || undefined;
}

/**
 * 规范化 API Key：去除首尾空白与误粘贴的 "Bearer " 前缀
 */
export function normalizeApiKey(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  let key = raw.trim();
  if (!key) return undefined;
  key = key.replace(/^Bearer\s+/i, "").trim();
  return key || undefined;
}

/**
 * 解析当前提供商激活的反向代理预设
 */
export function resolveActiveProxy(
  providerId: string,
  config?: Partial<UserConnectionConfig> | null,
): ReverseProxyPreset | undefined {
  const proxyId = config?.activeProxy?.[providerId];
  if (!proxyId || !config?.reverseProxies?.length) return undefined;
  return config.reverseProxies.find((p) => p.id === proxyId);
}

/**
 * 统一解析某提供商实际生效的 Base URL：
 * 优先级：显式 overrideUrl > 激活的反向代理 URL > 已保存的 baseUrls[providerId] > 默认 URL
 */
export function resolveEffectiveBaseUrl(
  providerId: string,
  config?: Partial<UserConnectionConfig> | null,
  overrideUrl?: string | null,
  fallbackDefault?: string | null,
): string | undefined {
  const explicit = normalizeBaseUrl(overrideUrl);
  if (explicit) return explicit;

  const activeProxy = resolveActiveProxy(providerId, config);
  const proxyUrl = normalizeBaseUrl(activeProxy?.url);
  if (proxyUrl) return proxyUrl;

  const saved = normalizeBaseUrl(config?.baseUrls?.[providerId]);
  if (saved) return saved;

  return normalizeBaseUrl(fallbackDefault) ?? PROVIDER_BASE_URLS[providerId];
}

/**
 * 从各家 /models 响应结构中提取规范化的模型列表
 * 兼容 OpenAI { data: [...] }、Ollama/Custom { models: [...] }、以及字符串数组
 */
export function extractModelsFromPayload(payload: unknown): { id: string; name: string }[] {
  if (!payload) return [];

  const rawList: unknown[] = Array.isArray(payload)
    ? payload
    : Array.isArray((payload as { data?: unknown }).data)
      ? ((payload as { data: unknown[] }).data)
      : Array.isArray((payload as { models?: unknown }).models)
        ? ((payload as { models: unknown[] }).models)
        : [];

  const seen = new Set<string>();
  const out: { id: string; name: string }[] = [];

  for (const item of rawList) {
    if (typeof item === "string") {
      const id = item.trim();
      if (id && !seen.has(id)) {
        seen.add(id);
        out.push({ id, name: id });
      }
      continue;
    }
    if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      const rawId =
        typeof rec.id === "string"
          ? rec.id
          : typeof rec.name === "string"
            ? rec.name.replace(/^models\//, "")
            : typeof rec.model === "string"
              ? rec.model
              : "";
      const id = rawId.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const displayName =
        typeof rec.displayName === "string" && rec.displayName.trim()
          ? rec.displayName.trim()
          : typeof rec.name === "string" && rec.name.trim() && !rec.name.startsWith("models/")
            ? rec.name.trim()
            : id;
      out.push({ id, name: displayName });
    }
  }

  return out;
}

/**
 * 解包 Node.js fetch (undici) 的嵌套 error.cause，生成带目标 URL 与根因的可读错误提示
 */
export function formatNetworkError(err: unknown, targetUrl?: string): string {
  const prefix = targetUrl ? `请求 ${targetUrl} 失败：` : "网络请求失败：";

  if (!(err instanceof Error)) {
    return `${prefix}${String(err)}`;
  }

  if (err.name === "TimeoutError" || err.name === "AbortError") {
    return `${prefix}连接超时（目标服务无响应，或需要配置代理/检查防火墙）`;
  }

  // 收集整条 cause 链
  const chain: Array<{ code?: string; message?: string; name?: string }> = [];
  let cur: unknown = err;
  for (let depth = 0; depth < 6 && cur && typeof cur === "object"; depth++) {
    const obj = cur as { code?: unknown; message?: unknown; name?: unknown; cause?: unknown };
    chain.push({
      code: typeof obj.code === "string" ? obj.code : undefined,
      message: typeof obj.message === "string" ? obj.message : undefined,
      name: typeof obj.name === "string" ? obj.name : undefined,
    });
    cur = obj.cause;
  }

  const deepest = [...chain].reverse().find((c) => c.code || (c.message && c.message !== "fetch failed")) ?? chain[0];
  const codes = chain.map((c) => c.code).filter(Boolean) as string[];
  const messages = chain.map((c) => c.message).filter(Boolean).join(" | ");
  const detailTag = [deepest?.code, deepest?.message].filter(Boolean).join(": ");

  if (codes.includes("UND_ERR_SOCKET") || /other side closed/i.test(messages)) {
    return `${prefix}对端建立连接后直接断开且未返回任何数据（${detailTag || "other side closed"}）。常见原因：远端端口转发正常但后端推理服务未启动/已崩溃、HTTP/HTTPS 协议不匹配，或被远端安全策略直接拦截。`;
  }

  if (codes.includes("ECONNREFUSED") || /ECONNREFUSED/i.test(messages)) {
    return `${prefix}连接被拒绝（${detailTag || "ECONNREFUSED"}）。请确认目标地址与端口是否正确、对应服务是否已启动。`;
  }

  if (codes.includes("ENOTFOUND") || codes.includes("EAI_AGAIN") || /ENOTFOUND/i.test(messages)) {
    return `${prefix}域名无法解析（${detailTag || "ENOTFOUND"}）。请检查 Base URL 拼写或本机 DNS/网络设置。`;
  }

  if (
    codes.includes("ETIMEDOUT") ||
    codes.includes("UND_ERR_CONNECT_TIMEOUT") ||
    codes.includes("UND_ERR_HEADERS_TIMEOUT") ||
    /timeout/i.test(messages)
  ) {
    return `${prefix}连接超时（${detailTag || "ETIMEDOUT"}）。目标主机无响应、端口被拦截，或需要通过代理访问。`;
  }

  if (codes.includes("ECONNRESET") || /ECONNRESET/i.test(messages)) {
    return `${prefix}连接被对端重置（${detailTag || "ECONNRESET"}）。可能是 HTTP/HTTPS 填反、网络波动或防火墙中断连接。`;
  }

  if (
    codes.some((c) => /CERT|SSL|TLS/i.test(c)) ||
    /certificate|ssl|tls|wrong version number/i.test(messages)
  ) {
    return `${prefix}SSL/TLS 握手失败（${detailTag}）。请检查是否将 http:// 误填为 https://，或目标使用了不受信任的自签名证书。`;
  }

  if (/Invalid URL/i.test(messages)) {
    return `${prefix}URL 格式无效，请确认包含 http:// 或 https:// 前缀。`;
  }

  return `${prefix}${detailTag || err.message || "fetch failed"}`;
}
