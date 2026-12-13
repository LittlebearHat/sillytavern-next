import { NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { chatService } from "@/lib/services/chat-service";
import { characterService } from "@/lib/services/character-service";
import { personaService } from "@/lib/services/persona-service";

/**
 * GET /api/chats/[id]/export?format=jsonl|md
 *
 * 1:1 兼容 SillyTavern `.jsonl` 聊天记录导出：
 * 第 1 行：chat header `{ user_name, character_name, create_date, chat_metadata }`
 * 后续每行：`{ name, is_user, is_system, send_date, mes, swipes, swipe_id, swipe_info, gen_started, gen_finished, force_avatar, original_avatar, bookmark_link, extra }`
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const userId = session.user.id;
  const { id } = await ctx.params;

  const chat = await chatService.getById(id, userId);
  if (!chat) return Response.json({ error: "Chat not found" }, { status: 404 });

  const format = req.nextUrl.searchParams.get("format") || "jsonl";
  const char = chat.characterId ? await characterService.getById(chat.characterId, userId) : null;
  const persona = await personaService.getActive(userId);
  const safeTitle = (chat.title || char?.name || "chat").replace(/[^\w\u4e00-\u9fff.-]+/g, "_");

  if (format === "md" || format === "markdown") {
    const md = chat.messages
      .map((m) => {
        const time = m.sendDate || (m.createdAt ? new Date(m.createdAt).toISOString() : "");
        return `### ${m.name}${time ? ` (${time})` : ""}\n\n${m.content}`;
      })
      .join("\n\n---\n\n");
    return new Response(md, {
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="${encodeURIComponent(safeTitle)}.md"`,
      },
    });
  }

  // SillyTavern JSONL 标准格式
  const header = {
    user_name: persona?.name || "User",
    character_name: char?.name || "Character",
    create_date: chat.createdAt ? new Date(chat.createdAt).toISOString() : new Date().toISOString(),
    chat_metadata: chat.metadata ?? {},
  };

  const lines = [JSON.stringify(header)];
  for (const m of chat.messages) {
    lines.push(
      JSON.stringify({
        name: m.name,
        is_user: m.isUser,
        is_system: Boolean(m.isSystem),
        send_date: m.sendDate || (m.createdAt ? new Date(m.createdAt).toISOString() : ""),
        mes: m.content,
        swipes: m.swipes ?? [m.content],
        swipe_id: m.swipeId ?? 0,
        swipe_info: m.swipeInfo ?? [],
        gen_started: m.genStarted,
        gen_finished: m.genFinished,
        force_avatar: m.forceAvatar,
        original_avatar: m.originalAvatar,
        bookmark_link: m.bookmarkLink ?? undefined,
        extra: m.extra ?? {},
      }),
    );
  }

  return new Response(lines.join("\n"), {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Content-Disposition": `attachment; filename="${encodeURIComponent(safeTitle)}.jsonl"`,
    },
  });
}
