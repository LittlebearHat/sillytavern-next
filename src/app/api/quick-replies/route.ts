import { NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { quickReplyService } from "@/lib/services/quick-reply-service";

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: "Unauthorized" }, { status: 401 });
  return Response.json(await quickReplyService.getAll(session.user.id));
}

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || typeof body.name !== "string" || !body.name.trim()) {
    return Response.json({ error: "name required" }, { status: 400 });
  }
  const created = await quickReplyService.create(session.user.id, {
    name: body.name.trim(),
    entries: Array.isArray(body.entries) ? body.entries : [],
    isGlobal: body.isGlobal,
    characterId: body.characterId ?? null,
    enabled: body.enabled ?? true,
  });
  return Response.json(created, { status: 201 });
}
