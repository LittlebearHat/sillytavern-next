/**
 * 文本补全 SSE / JSONL 流式解析
 * 兼容多家后端：
 *   - OOBA / Mancer / vLLM / Aphrodite / Tabby / Generic / Featherless / OpenRouter (OpenAI-like)
 *   - llama.cpp 原生
 *   - KoboldCpp
 *   - Ollama (NDJSON)
 */

export interface ConsumeStreamOptions {
  /** 每收到一段新 token 时回调当前 fullContent */
  onChunk: (fullContent: string) => void;
  /** 不抛错，结束时返回 fullContent */
  signal?: AbortSignal;
}

/** 从 SSE / NDJSON 字符串中提取本次新增 token */
function extractToken(json: unknown): string {
  if (!json || typeof json !== "object") return "";
  const j = json as Record<string, unknown> & {
    choices?: Array<{ text?: string; delta?: { content?: string } }>;
  };
  const choice = j.choices?.[0];
  return (
    choice?.text ??
    choice?.delta?.content ??
    (typeof j.content === "string" ? (j.content as string) : "") ??
    (typeof j.token === "string"
      ? (j.token as string)
      : typeof (j.token as Record<string, unknown> | undefined)?.text === "string"
        ? ((j.token as Record<string, unknown>).text as string)
        : "") ??
    (typeof j.response === "string" ? (j.response as string) : "") ??
    ""
  );
}

/** 消费一个 textgen SSE/NDJSON 流，按行解析并回调 onChunk */
export async function consumeTextgenStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  options: ConsumeStreamOptions,
): Promise<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  let full = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";

    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      // SSE 注释行
      if (line.startsWith(":")) continue;

      let payload = line;
      if (payload.startsWith("data:")) payload = payload.slice(5).trim();
      if (payload === "[DONE]") continue;

      try {
        const json = JSON.parse(payload);
        const piece = extractToken(json);
        if (piece) {
          full += piece;
          options.onChunk(full);
        }
      } catch {
        // 非 JSON 行（部分后端可能直接输出纯文本）按原样追加
        full += payload;
        options.onChunk(full);
      }
    }
  }

  // 末尾未换行的缓冲
  const tail = buffer.trim();
  if (tail) {
    const payload = tail.startsWith("data:") ? tail.slice(5).trim() : tail;
    if (payload && payload !== "[DONE]") {
      try {
        const json = JSON.parse(payload);
        const piece = extractToken(json);
        if (piece) {
          full += piece;
          options.onChunk(full);
        }
      } catch {
        // ignore
      }
    }
  }

  return full;
}

/** /api/chat（vercel AI SDK）的纯文本流；逐 chunk 直接拼接 */
export async function consumePlainTextStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  options: ConsumeStreamOptions,
): Promise<string> {
  const decoder = new TextDecoder();
  let full = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    full += decoder.decode(value, { stream: true });
    options.onChunk(full);
  }
  return full;
}

export interface ChatNdjsonResult {
  content: string;
  reasoning: string;
  reasoningDuration?: number;
  timeToFirstToken?: number;
  tokenCount?: number;
  promptTokens?: number;
  finishReason?: string;
  activatedWorldInfoCount?: number;
  updatedVariables?: Record<string, unknown>;
}

/** 消费 /api/chat streamFormat="ndjson" 结构化流（支持思考链 reasoning + 正文 text + token usage + 变量同步） */
export async function consumeChatNdjsonStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  callbacks: {
    onChunk: (fullContent: string) => void;
    onReasoning?: (fullReasoning: string) => void;
    onMeta?: (meta: {
      activatedWorldInfoCount?: number;
      totalPromptTokens?: number;
      trimmedMessages?: number;
      updatedVariables?: Record<string, unknown>;
    }) => void;
  },
): Promise<ChatNdjsonResult> {
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let reasoning = "";
  let reasoningDuration: number | undefined;
  let timeToFirstToken: number | undefined;
  let tokenCount: number | undefined;
  let promptTokens: number | undefined;
  let finishReason: string | undefined;
  let activatedWorldInfoCount: number | undefined;
  let updatedVariables: Record<string, unknown> | undefined;

  const handleLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const ev = JSON.parse(trimmed) as Record<string, unknown>;
      switch (ev.type) {
        case "text": {
          const delta = typeof ev.delta === "string" ? ev.delta : "";
          if (delta) {
            content += delta;
            callbacks.onChunk(content);
          }
          break;
        }
        case "replace_text": {
          if (typeof ev.content === "string") {
            content = ev.content;
            callbacks.onChunk(content);
          }
          break;
        }
        case "reasoning": {
          const delta = typeof ev.delta === "string" ? ev.delta : "";
          if (delta) {
            reasoning += delta;
            callbacks.onReasoning?.(reasoning);
          }
          break;
        }
        case "meta": {
          activatedWorldInfoCount =
            typeof ev.activatedWorldInfoCount === "number" ? ev.activatedWorldInfoCount : undefined;
          updatedVariables =
            ev.updatedVariables && typeof ev.updatedVariables === "object"
              ? (ev.updatedVariables as Record<string, unknown>)
              : undefined;
          callbacks.onMeta?.({
            activatedWorldInfoCount,
            totalPromptTokens: typeof ev.totalPromptTokens === "number" ? ev.totalPromptTokens : undefined,
            trimmedMessages: typeof ev.trimmedMessages === "number" ? ev.trimmedMessages : undefined,
            updatedVariables,
          });
          break;
        }
        case "finish": {
          if (typeof ev.finishReason === "string") finishReason = ev.finishReason;
          if (typeof ev.reasoningDuration === "number") reasoningDuration = ev.reasoningDuration;
          if (typeof ev.timeToFirstToken === "number") timeToFirstToken = ev.timeToFirstToken;
          if (typeof ev.tokenCount === "number") tokenCount = ev.tokenCount;
          if (typeof ev.promptTokens === "number") promptTokens = ev.promptTokens;
          break;
        }
        case "error": {
          throw new Error(typeof ev.message === "string" ? ev.message : "Generation stream error");
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message !== "Unexpected token") {
        // 如果不是 JSON 解析错误，则是上游 error 事件，向上抛出
        if (!(err instanceof SyntaxError)) throw err;
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const l of lines) handleLine(l);
  }
  if (buffer.trim()) handleLine(buffer);

  return {
    content,
    reasoning,
    reasoningDuration,
    timeToFirstToken,
    tokenCount,
    promptTokens,
    finishReason,
    activatedWorldInfoCount,
    updatedVariables,
  };
}
