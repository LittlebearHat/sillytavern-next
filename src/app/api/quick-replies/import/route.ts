import { NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import {
  quickReplyService,
  normalizeQuickReplySetJson,
} from "@/lib/services/quick-reply-service";

/** 导入 SillyTavern Quick Reply v2 JSON */
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const contentType = req.headers.get("content-type") || "";
  let raw: Record<string, unknown>;
  let fallbackName = "Imported QR Set";
  let characterId: string | null = null;

  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file");
    const cid = form.get("characterId");
    if (typeof cid === "string" && cid) characterId = cid;
    if (!(file instanceof File)) return Response.json({ error: "file required" }, { status: 400 });
    fallbackName = file.name.replace(/\.json$/i, "");
    try {
      raw = JSON.parse(await file.text()) as Record<string, unknown>;
    } catch {
      return Response.json({ error: "Invalid JSON" }, { status: 400 });
    }
  } else {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") return Response.json({ error: "Invalid JSON" }, { status: 400 });
    raw = (body.data ?? body) as Record<string, unknown>;
    if (typeof body.fileName === "string") fallbackName = body.fileName;
    if (typeof body.characterId === "string") characterId = body.characterId;
  }

  const normalized = normalizeQuickReplySetJson(raw, fallbackName);
  const created = await quickReplyService.create(session.user.id, {
    name: normalized.name,
    entries: normalized.entries,
    isGlobal: !characterId,
    characterId,
    enabled: true,
  });
  return Response.json(created, { status: 201 });
}
