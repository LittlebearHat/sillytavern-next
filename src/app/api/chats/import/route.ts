import { NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { chatService } from "@/lib/services/chat-service";
import type { ChatMetadata, MessageExtra, SwipeInfo } from "@/types";

/**
 * POST /api/chats/import - 导入 SillyTavern `.jsonl` 聊天记录
 * 支持 multipart/form-data (file, characterId?, groupId?, title?) 或 JSON body ({ jsonl, characterId?, groupId?, title? })
 */
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const userId = session.user.id;

  const contentType = req.headers.get("content-type") || "";
  let jsonlText = "";
  let characterId: string | undefined;
  let groupId: string | undefined;
  let title: string | undefined;

  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return Response.json({ error: "file required" }, { status: 400 });
    jsonlText = await file.text();
    const cid = form.get("characterId");
    const gid = form.get("groupId");
    const t = form.get("title");
    if (typeof cid === "string" && cid) characterId = cid;
    if (typeof gid === "string" && gid) groupId = gid;
    title = (typeof t === "string" && t.trim()) || file.name.replace(/\.(jsonl|json)$/i, "");
  } else {
    const body = await req.json().catch(() => null);
    if (!body || typeof body.jsonl !== "string") {
      return Response.json({ error: "jsonl string required" }, { status: 400 });
    }
    jsonlText = body.jsonl;
    characterId = body.characterId || undefined;
    groupId = body.groupId || undefined;
    title = body.title || undefined;
  }

  const rawLines = jsonlText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (rawLines.length === 0) {
    return Response.json({ error: "Empty JSONL file" }, { status: 400 });
  }

  let metadata: ChatMetadata = {};
  let startIdx = 0;

  // 检测首行是否为 SillyTavern Header 行（含 chat_metadata 或 character_name 且无 mes）
  try {
    const first = JSON.parse(rawLines[0]) as Record<string, unknown>;
    if ("chat_metadata" in first || ("character_name" in first && !("mes" in first))) {
      metadata = (first.chat_metadata as ChatMetadata) ?? {};
      if (!title && typeof first.character_name === "string") {
        title = `${first.character_name} (导入)`;
      }
      startIdx = 1;
    }
  } catch {
    return Response.json({ error: "Invalid JSON on line 1" }, { status: 400 });
  }

  const chat = await chatService.create(userId, {
    characterId,
    groupId,
    title: title || `导入聊天 · ${new Date().toLocaleDateString("zh-CN")}`,
    metadata,
  });

  let importedCount = 0;
  for (let i = startIdx; i < rawLines.length; i++) {
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(rawLines[i]) as Record<string, unknown>;
    } catch {
      continue;
    }
    const content = typeof row.mes === "string" ? row.mes : typeof row.content === "string" ? row.content : "";
    const isUser = Boolean(row.is_user ?? row.isUser);
    const isSystem = Boolean(row.is_system ?? row.isSystem);
    const name = typeof row.name === "string" && row.name ? row.name : isUser ? "User" : "Assistant";
    const role: "user" | "assistant" | "system" = isUser
      ? "user"
      : isSystem && !row.swipes
        ? "system"
        : "assistant";

    const msg = await chatService.addMessage(chat.id, userId, {
      name,
      isUser,
      isSystem,
      role,
      content,
      extra: (row.extra as MessageExtra | undefined) ?? undefined,
      forceAvatar: typeof row.force_avatar === "string" ? row.force_avatar : undefined,
      originalAvatar: typeof row.original_avatar === "string" ? row.original_avatar : undefined,
      genStarted: typeof row.gen_started === "string" ? row.gen_started : undefined,
      genFinished: typeof row.gen_finished === "string" ? row.gen_finished : undefined,
    });

    // 若原消息包含多条 swipes，写回完整 swipes / swipeId / swipeInfo
    if (msg && Array.isArray(row.swipes) && row.swipes.length > 0) {
      const swipes = row.swipes.map((s) => String(s ?? ""));
      const swipeId = typeof row.swipe_id === "number" ? Math.max(0, Math.min(swipes.length - 1, row.swipe_id)) : 0;
      const swipeInfo = Array.isArray(row.swipe_info) ? (row.swipe_info as SwipeInfo[]) : undefined;
      await chatService.updateMessage(msg.id, chat.id, userId, {
        swipes,
        swipeId,
        swipeInfo,
        content: swipes[swipeId] ?? content,
      });
    }

    if (msg) importedCount++;
  }

  const fullChat = await chatService.getById(chat.id, userId);
  return Response.json({ chat: fullChat, importedCount }, { status: 201 });
}
