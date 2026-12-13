import { NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { extensionService } from "@/lib/services/extension-service";

/**
 * POST /api/extensions/install
 * 支持 3 种安装方式：
 * 1. multipart/form-data 上传 `.zip` 扩展压缩包
 * 2. JSON `{ gitUrl: "https://github.com/..." }` 通过 git clone 安装
 * 3. JSON `{ zipBase64: "...", fileName?: "..." }`（便于自动化测试/脚本调用）
 */
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const userId = session.user.id;

  const contentType = req.headers.get("content-type") || "";

  try {
    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      if (!(file instanceof File)) {
        return Response.json({ error: "请上传 .zip 格式的扩展压缩包" }, { status: 400 });
      }
      const buf = Buffer.from(await file.arrayBuffer());
      const installed = await extensionService.installFromZip(userId, buf, file.name);
      return Response.json(installed, { status: 201 });
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return Response.json({ error: "Invalid request body" }, { status: 400 });
    }

    if (typeof body.gitUrl === "string" && body.gitUrl.trim()) {
      const installed = await extensionService.installFromGit(userId, body.gitUrl);
      return Response.json(installed, { status: 201 });
    }

    if (typeof body.zipBase64 === "string" && body.zipBase64.trim()) {
      const buf = Buffer.from(body.zipBase64, "base64");
      const installed = await extensionService.installFromZip(
        userId,
        buf,
        typeof body.fileName === "string" ? body.fileName : "extension.zip",
      );
      return Response.json(installed, { status: 201 });
    }

    return Response.json({ error: "请提供 gitUrl 或上传 .zip 文件" }, { status: 400 });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "安装扩展失败" },
      { status: 400 },
    );
  }
}
