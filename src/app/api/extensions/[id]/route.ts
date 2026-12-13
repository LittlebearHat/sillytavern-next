import { NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { extensionService } from "@/lib/services/extension-service";

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const ext = await extensionService.getById(id, session.user.id);
  if (!ext) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json(ext);
}

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  try {
    if (body.action === "update") {
      const updated = await extensionService.gitPullUpdate(id, session.user.id);
      if (!updated) return Response.json({ error: "Not found" }, { status: 404 });
      return Response.json(updated);
    }

    const updated = await extensionService.update(id, session.user.id, {
      enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
      settings: body.settings && typeof body.settings === "object" ? body.settings : undefined,
    });
    if (!updated) return Response.json({ error: "Not found" }, { status: 404 });
    return Response.json(updated);
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "更新扩展失败" },
      { status: 400 },
    );
  }
}

export async function DELETE(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  try {
    const ok = await extensionService.uninstall(id, session.user.id);
    if (!ok) return Response.json({ error: "Not found" }, { status: 404 });
    return new Response(null, { status: 204 });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "卸载扩展失败" },
      { status: 400 },
    );
  }
}
