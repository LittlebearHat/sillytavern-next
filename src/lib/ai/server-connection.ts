import { db } from "@/lib/db";
import { settings } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { getProviderById } from "@/lib/constants/providers-registry";
import { getSecretKeyForProvider } from "@/lib/ai/providers";
import { secretsService } from "@/lib/services/secrets-service";
import {
  normalizeApiKey,
  resolveActiveProxy,
  resolveEffectiveBaseUrl,
} from "@/lib/ai/connection-utils";
import type { AIProvider } from "@/types";
import type { UserConnectionConfig } from "@/types/api-connections";

/**
 * 读取数据库中的用户连接配置（用于服务端接口自动兜底 baseUrls 与 activeProxy）
 */
export async function getUserConnectionConfig(
  userId: string,
): Promise<Partial<UserConnectionConfig> | null> {
  try {
    const rows = await db
      .select({ data: settings.data })
      .from(settings)
      .where(eq(settings.userId, userId))
      .limit(1);
    if (rows.length === 0) return null;
    return JSON.parse(rows[0].data) as Partial<UserConnectionConfig>;
  } catch {
    return null;
  }
}

export interface ResolvedServerConnection {
  apiKey: string | null;
  baseUrl: string | undefined;
  proxyPassword?: string;
  userConfig: Partial<UserConnectionConfig> | null;
}

/**
 * 统一解析服务端调用 AI 提供商所需的 baseUrl 与 apiKey
 * - 自动规范化 URL（去掉尾部 /、/chat/completions、/models）与 API Key（去掉 Bearer 前缀）
 * - 优先使用请求参数，其次激活的反向代理、数据库已保存的 baseUrls、提供商默认 URL
 * - 密钥优先使用请求参数，其次 DB secrets、环境变量、反向代理密码
 */
export async function resolveServerProviderConnection(
  userId: string,
  providerId: string,
  overrides?: { baseUrl?: string | null; apiKey?: string | null },
): Promise<ResolvedServerConnection> {
  const providerDef = getProviderById(providerId);
  const userConfig = await getUserConnectionConfig(userId);
  const activeProxy = resolveActiveProxy(providerId, userConfig);

  const baseUrl = resolveEffectiveBaseUrl(
    providerId,
    userConfig,
    overrides?.baseUrl,
    providerDef?.defaultBaseUrl,
  );

  let apiKey = normalizeApiKey(overrides?.apiKey);
  if (!apiKey) {
    const secretKey = providerDef?.secretKey || getSecretKeyForProvider(providerId as AIProvider);
    apiKey = normalizeApiKey(await secretsService.getSecret(userId, secretKey));
  }
  if (!apiKey) {
    const envKey = `${providerId.toUpperCase()}_API_KEY`;
    apiKey = normalizeApiKey(process.env[envKey]);
  }
  if (!apiKey && activeProxy?.password) {
    apiKey = normalizeApiKey(activeProxy.password);
  }

  return {
    apiKey: apiKey ?? null,
    baseUrl,
    proxyPassword: activeProxy?.password,
    userConfig,
  };
}
