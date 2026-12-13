import { NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { regexService } from "@/lib/services/regex-service";

/** 导入 SillyTavern 正则 JSON（单条或数组，支持 multipart 或 JSON body） */
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const contentType = req.headers.get("content-type") || "";
  let raw: unknown;
  let characterId: string | null = null;

  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file");
    const cid = form.get("characterId");
    if (typeof cid === "string" && cid) characterId = cid;
    if (!(file instanceof File)) {
      return Response.json({ error: "file required" }, { status: 400 });
    }
    try {
      raw = JSON.parse(await file.text());
    } catch {
      return Response.json({ error: "Invalid JSON file" }, { status: 400 });
    }
  } else {
    const body = await req.json().catch(() => null);
    if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });
    if (typeof body === "object" && !Array.isArray(body) && "data" in body) {
      raw = (body as { data: unknown }).data;
      characterId = ((body as { characterId?: string | null }).characterId) ?? null;
    } else {
      raw = body;
    }
  }

  const imported = await regexService.importMany(session.user.id, raw, characterId);
  if (imported.length === 0) {
    return Response.json({ error: "No valid regex scripts found" }, { status: 400 });
  }
  return Response.json({ imported, count: imported.length }, { status: 201 });
}
