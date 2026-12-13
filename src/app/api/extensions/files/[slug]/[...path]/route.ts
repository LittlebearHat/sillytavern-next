import { NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { getExtensionsRootDir, sanitizeSlug } from "@/lib/services/extension-service";
import fs from "node:fs";
import path from "node:path";

const MIME_MAP: Record<string, string> = {
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

/**
 * 自动重写 SillyTavern 第三方插件中指向原版内部核心模块的相对 import 路径
 * 例：`import { eventSource } from "../../../../script.js"` -> `from "/api/st-shim/script.js"`
 */
export function rewriteSillyTavernImports(source: string): string {
  return source.replace(
    /((?:import|export)\s+[\s\S]*?\s+from\s+["']|import\s*\(\s*["'])((?:\.\.\/)+[^"']+)(["'])/g,
    (full, prefix: string, specifier: string, quote: string) => {
      const normalized = specifier.replace(/\\/g, "/");
      // 识别指向 SillyTavern 核心脚本的跨层级相对路径
      if (/\/script\.js$/i.test(normalized) || normalized === "../script.js") {
        return `${prefix}/api/st-shim/script.js${quote}`;
      }
      if (/\/extensions\.js$/i.test(normalized)) {
        return `${prefix}/api/st-shim/extensions.js${quote}`;
      }
      if (/\/slash-commands\/[^"']+\.js$/i.test(normalized)) {
        return `${prefix}/api/st-shim/slash-commands.js${quote}`;
      }
      if (/\/popup\.js$/i.test(normalized)) {
        return `${prefix}/api/st-shim/popup.js${quote}`;
      }
      if (/\/(utils|power-user|world-info|chats|openai|textgen-settings|RossAscends-mods)\.js$/i.test(normalized)) {
        return `${prefix}/api/st-shim/utils.js${quote}`;
      }
      return full;
    },
  );
}

/**
 * GET /api/extensions/files/[slug]/[...path]
 * 安全托管已安装第三方扩展的静态文件，并对 JS 模块自动执行 ST Core Shim 路径重写
 */
export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ slug: string; path: string[] }> },
) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { slug, path: segments } = await ctx.params;
  const safeSlug = sanitizeSlug(slug);
  const root = path.resolve(getExtensionsRootDir(), safeSlug);
  const rel = segments.join("/");
  const filePath = path.resolve(root, rel);

  // 严格防路径穿越
  if (!filePath.startsWith(root + path.sep) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    return Response.json({ error: "Extension asset not found" }, { status: 404 });
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_MAP[ext] ?? "application/octet-stream";

  if (ext === ".js" || ext === ".mjs") {
    const raw = fs.readFileSync(filePath, "utf-8");
    const rewritten = rewriteSillyTavernImports(raw);
    return new Response(rewritten, {
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "no-store",
      },
    });
  }

  const buf = fs.readFileSync(filePath);
  return new Response(buf, {
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "no-store",
    },
  });
}
