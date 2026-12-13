import { NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { regexService } from "@/lib/services/regex-service";

export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const characterId = req.nextUrl.searchParams.get("characterId");
  const scope = req.nextUrl.searchParams.get("scope");

  if (scope === "global") {
    return Response.json(await regexService.getAll(session.user.id, null));
  }
  if (scope === "effective") {
    return Response.json(await regexService.getEffective(session.user.id, characterId));
  }
  if (characterId) {
    return Response.json(await regexService.getAll(session.user.id, characterId));
  }
  return Response.json(await regexService.getAll(session.user.id));
}

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }
  try {
    const created = await regexService.create(session.user.id, body);
    return Response.json(created, { status: 201 });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
