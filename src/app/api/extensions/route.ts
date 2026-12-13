import { auth } from "@/lib/auth";
import { extensionService } from "@/lib/services/extension-service";

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const list = await extensionService.getAll(session.user.id);
  return Response.json(list);
}
