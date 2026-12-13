import { db } from "@/lib/db";
import { extensions } from "@/lib/db/schema";
import { eq, and, asc } from "drizzle-orm";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { parseZipBuffer } from "@/lib/parsers/zip-utils";

const execFileAsync = promisify(execFile);

export type ExtensionType = "builtin" | "native" | "st_compat";

export interface ExtensionManifest {
  display_name?: string;
  name?: string;
  loading_order?: number;
  requires?: string[];
  optional?: string[];
  js?: string;
  css?: string;
  author?: string;
  version?: string;
  homePage?: string;
  description?: string;
  auto_update?: boolean;
  /** sillytavern-next 原生扩展标记 */
  stNext?: boolean;
  [key: string]: unknown;
}

export interface ExtensionRecord {
  id: string;
  userId: string;
  name: string;
  displayName: string;
  version: string;
  author: string;
  description: string;
  sourceUrl: string;
  type: ExtensionType;
  manifest: ExtensionManifest;
  installPath: string;
  enabled: boolean;
  settings: Record<string, unknown>;
  installedAt: string | null;
  updatedAt: string | null;
}

/** 内置官方生态扩展清单（自动随用户初始化，可自由开关与配置） */
export const BUILTIN_EXTENSIONS: Array<{
  name: string;
  displayName: string;
  version: string;
  author: string;
  description: string;
  defaultEnabled: boolean;
  defaultSettings: Record<string, unknown>;
}> = [
  {
    name: "regex-engine",
    displayName: "Regex 正则脚本引擎",
    version: "1.0.0",
    author: "SillyTavern Next",
    description: "兼容原版酒馆全局/角色局部正则（markdownOnly / promptOnly / minDepth / maxDepth / trimStrings）。",
    defaultEnabled: true,
    defaultSettings: { enabled: true },
  },
  {
    name: "tavern-helper",
    displayName: "酒馆助手前端渲染器 (Tavern Helper)",
    version: "1.0.0",
    author: "SillyTavern Next",
    description: "沙箱 iframe 渲染角色卡 HTML/CSS/JS 状态栏与互动界面，提供 TavernHelper / triggerSlash / getVariables / MVU 桥接 API。",
    defaultEnabled: true,
    defaultSettings: { allowScripts: true, autoResize: true, renderCodeBlockHtml: true },
  },
  {
    name: "quick-replies",
    displayName: "Quick Replies 快速回复栏",
    version: "1.0.0",
    author: "SillyTavern Next",
    description: "支持导入/导出 ST Quick Replies v2 JSON，在聊天输入框上方一键执行常用 STscript 管道命令。",
    defaultEnabled: true,
    defaultSettings: { showBar: true },
  },
  {
    name: "auto-summary",
    displayName: "对话摘要 / 记忆增强 (Summarize)",
    version: "1.0.0",
    author: "SillyTavern Next",
    description: "一键生成或手动维护剧情摘要，按指定深度注入上下文，突破长对话遗忘瓶颈。",
    defaultEnabled: true,
    defaultSettings: {
      defaultDepth: 2,
      prompt: "请用简洁、客观的中文总结以上对话的关键剧情、人物关系变化与当前状态（200字以内）：",
    },
  },
  {
    name: "variables-inspector",
    displayName: "变量与 MVU 状态检视器",
    version: "1.0.0",
    author: "SillyTavern Next",
    description: "实时查看、编辑当前会话变量（含类脑 MVU stat_data 嵌套树）与全局变量。",
    defaultEnabled: true,
    defaultSettings: {},
  },
  {
    name: "prompt-inspector",
    displayName: "Prompt 透视调试器",
    version: "1.0.0",
    author: "SillyTavern Next",
    description: "在不消耗额度的前提下预览最终发送给 LLM 的完整消息序列、Token 分布、世界书命中与正则追踪。",
    defaultEnabled: true,
    defaultSettings: {},
  },
];

export function getExtensionsRootDir(): string {
  const dir = path.join(process.cwd(), "data", "extensions");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function sanitizeSlug(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/\.git$/i, "")
    .replace(/\.zip$/i, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug || `ext-${Date.now()}`;
}

function rowToRecord(row: typeof extensions.$inferSelect): ExtensionRecord {
  const parseJson = <T,>(raw: string | null | undefined, fallback: T): T => {
    if (!raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  };
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    displayName: row.displayName,
    version: row.version ?? "1.0.0",
    author: row.author ?? "",
    description: row.description ?? "",
    sourceUrl: row.sourceUrl ?? "",
    type: (row.type as ExtensionType) || "st_compat",
    manifest: parseJson<ExtensionManifest>(row.manifest, {}),
    installPath: row.installPath ?? "",
    enabled: Boolean(row.enabled),
    settings: parseJson<Record<string, unknown>>(row.settings, {}),
    installedAt: row.installedAt?.toISOString() ?? null,
    updatedAt: row.updatedAt?.toISOString() ?? null,
  };
}

/** 从已解压目录读取 manifest.json（若缺少则自动生成最小 manifest） */
function readManifestFromDir(dir: string, fallbackName: string): ExtensionManifest {
  const manifestFile = path.join(dir, "manifest.json");
  if (fs.existsSync(manifestFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestFile, "utf-8")) as ExtensionManifest;
      return parsed;
    } catch {
      // fall through
    }
  }
  // 兜底查找 index.js 与 style.css
  const hasIndex = fs.existsSync(path.join(dir, "index.js"));
  const hasCss = fs.existsSync(path.join(dir, "style.css"));
  return {
    display_name: fallbackName,
    js: hasIndex ? "index.js" : undefined,
    css: hasCss ? "style.css" : undefined,
    version: "1.0.0",
  };
}

export const extensionService = {
  /** 确保用户的内置官方扩展已注册 */
  async ensureBuiltins(userId: string): Promise<void> {
    const existing = db
      .select({ name: extensions.name })
      .from(extensions)
      .where(eq(extensions.userId, userId))
      .all();
    const existingNames = new Set(existing.map((e) => e.name));
    const now = new Date();

    for (const b of BUILTIN_EXTENSIONS) {
      if (existingNames.has(b.name)) continue;
      db.insert(extensions)
        .values({
          id: crypto.randomUUID(),
          userId,
          name: b.name,
          displayName: b.displayName,
          version: b.version,
          author: b.author,
          description: b.description,
          sourceUrl: "builtin",
          type: "builtin",
          manifest: JSON.stringify({ display_name: b.displayName, version: b.version, stNext: true }),
          installPath: "",
          enabled: b.defaultEnabled,
          settings: JSON.stringify(b.defaultSettings),
          installedAt: now,
          updatedAt: now,
        })
        .run();
    }
  },

  async getAll(userId: string): Promise<ExtensionRecord[]> {
    await this.ensureBuiltins(userId);
    const rows = db
      .select()
      .from(extensions)
      .where(eq(extensions.userId, userId))
      .orderBy(asc(extensions.type), asc(extensions.installedAt))
      .all();
    return rows.map(rowToRecord);
  },

  async getById(id: string, userId: string): Promise<ExtensionRecord | null> {
    const row = db
      .select()
      .from(extensions)
      .where(and(eq(extensions.id, id), eq(extensions.userId, userId)))
      .get();
    return row ? rowToRecord(row) : null;
  },

  async getByName(name: string, userId: string): Promise<ExtensionRecord | null> {
    const row = db
      .select()
      .from(extensions)
      .where(and(eq(extensions.name, name), eq(extensions.userId, userId)))
      .get();
    return row ? rowToRecord(row) : null;
  },

  /** 通过 Git URL 克隆安装 SillyTavern / 原生扩展 */
  async installFromGit(userId: string, gitUrl: string): Promise<ExtensionRecord> {
    const trimmed = gitUrl.trim();
    if (!/^https?:\/\/|^git@/i.test(trimmed)) {
      throw new Error("无效的 Git 仓库地址（仅支持 https:// / http:// / git@）");
    }

    const repoSegment = trimmed.split("/").filter(Boolean).pop() ?? "extension";
    const slug = sanitizeSlug(repoSegment);
    const rootDir = getExtensionsRootDir();
    const targetDir = path.join(rootDir, slug);

    if (fs.existsSync(targetDir)) {
      fs.rmSync(targetDir, { recursive: true, force: true });
    }

    try {
      await execFileAsync("git", ["clone", "--depth", "1", trimmed, targetDir], {
        timeout: 60_000,
      });
    } catch (err) {
      if (fs.existsSync(targetDir)) fs.rmSync(targetDir, { recursive: true, force: true });
      throw new Error(`git clone 失败: ${err instanceof Error ? err.message : String(err)}`);
    }

    return this.registerInstalledDir(userId, slug, targetDir, trimmed);
  },

  /** 通过 ZIP Buffer 解压安装扩展（兼容 GitHub 源码包自动剥离单层顶目录） */
  async installFromZip(
    userId: string,
    zipBuffer: Buffer,
    fileName = "extension.zip",
  ): Promise<ExtensionRecord> {
    const entries = parseZipBuffer(zipBuffer);
    if (entries.length === 0) {
      throw new Error("ZIP 压缩包为空");
    }

    // 检测是否所有条目都共享同一个顶层目录（如 repo-main/manifest.json）
    const firstSegs = new Set(entries.map((e) => e.name.split("/")[0]));
    const stripPrefix =
      firstSegs.size === 1 && entries.every((e) => e.name.includes("/"))
        ? `${Array.from(firstSegs)[0]}/`
        : "";

    const manifestEntry = entries.find((e) => {
      const rel = stripPrefix ? e.name.slice(stripPrefix.length) : e.name;
      return rel.toLowerCase() === "manifest.json";
    });
    let manifestHint: ExtensionManifest | null = null;
    if (manifestEntry) {
      try {
        manifestHint = JSON.parse(manifestEntry.data.toString("utf-8")) as ExtensionManifest;
      } catch {
        // ignore
      }
    }

    const slug = sanitizeSlug(
      manifestHint?.name ||
        manifestHint?.display_name ||
        fileName.replace(/\.zip$/i, ""),
    );
    const rootDir = getExtensionsRootDir();
    const targetDir = path.join(rootDir, slug);

    if (fs.existsSync(targetDir)) {
      fs.rmSync(targetDir, { recursive: true, force: true });
    }
    fs.mkdirSync(targetDir, { recursive: true });

    const resolvedTarget = path.resolve(targetDir);

    for (const entry of entries) {
      const relPath = stripPrefix ? entry.name.slice(stripPrefix.length) : entry.name;
      if (!relPath || relPath.startsWith("/") || relPath.includes("..")) continue;
      const dest = path.resolve(resolvedTarget, relPath);
      if (!dest.startsWith(resolvedTarget + path.sep) && dest !== resolvedTarget) {
        continue; // 严格防止路径穿越
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, entry.data);
    }

    return this.registerInstalledDir(userId, slug, targetDir, `zip://${fileName}`);
  },

  async registerInstalledDir(
    userId: string,
    slug: string,
    targetDir: string,
    sourceUrl: string,
  ): Promise<ExtensionRecord> {
    const manifest = readManifestFromDir(targetDir, slug);
    const displayName = (manifest.display_name || manifest.name || slug).trim();
    const version = String(manifest.version || "1.0.0");
    const author = String(manifest.author || "Third-party");
    const description = String(
      manifest.description ||
        (manifest.homePage ? `主页: ${manifest.homePage}` : "第三方 SillyTavern 兼容扩展"),
    );
    const type: ExtensionType = manifest.stNext ? "native" : "st_compat";
    const now = new Date();

    const existing = await this.getByName(slug, userId);
    if (existing) {
      db.update(extensions)
        .set({
          displayName,
          version,
          author,
          description,
          sourceUrl,
          type,
          manifest: JSON.stringify(manifest),
          installPath: slug,
          enabled: true,
          updatedAt: now,
        })
        .where(and(eq(extensions.id, existing.id), eq(extensions.userId, userId)))
        .run();
      return (await this.getById(existing.id, userId))!;
    }

    const id = crypto.randomUUID();
    db.insert(extensions)
      .values({
        id,
        userId,
        name: slug,
        displayName,
        version,
        author,
        description,
        sourceUrl,
        type,
        manifest: JSON.stringify(manifest),
        installPath: slug,
        enabled: true,
        settings: "{}",
        installedAt: now,
        updatedAt: now,
      })
      .run();

    return (await this.getById(id, userId))!;
  },

  async update(
    id: string,
    userId: string,
    patch: Partial<{ enabled: boolean; settings: Record<string, unknown> }>,
  ): Promise<ExtensionRecord | null> {
    const existing = await this.getById(id, userId);
    if (!existing) return null;

    const updateData: Record<string, unknown> = { updatedAt: new Date() };
    if (patch.enabled !== undefined) updateData.enabled = patch.enabled;
    if (patch.settings !== undefined) {
      updateData.settings = JSON.stringify({ ...existing.settings, ...patch.settings });
    }

    db.update(extensions)
      .set(updateData)
      .where(and(eq(extensions.id, id), eq(extensions.userId, userId)))
      .run();

    return this.getById(id, userId);
  },

  async gitPullUpdate(id: string, userId: string): Promise<ExtensionRecord | null> {
    const existing = await this.getById(id, userId);
    if (!existing || !existing.installPath) return null;

    const dir = path.join(getExtensionsRootDir(), existing.installPath);
    if (!fs.existsSync(path.join(dir, ".git"))) {
      throw new Error("该扩展不是通过 Git 安装的，无法执行 git pull 更新");
    }

    await execFileAsync("git", ["-C", dir, "pull", "--ff-only"], { timeout: 60_000 });
    return this.registerInstalledDir(userId, existing.name, dir, existing.sourceUrl);
  },

  async uninstall(id: string, userId: string): Promise<boolean> {
    const existing = await this.getById(id, userId);
    if (!existing) return false;
    if (existing.type === "builtin") {
      throw new Error("内置官方扩展不可卸载，可通过开关禁用");
    }

    if (existing.installPath) {
      const root = path.resolve(getExtensionsRootDir());
      const dir = path.resolve(root, existing.installPath);
      if (dir.startsWith(root + path.sep) && fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }

    const res = db
      .delete(extensions)
      .where(and(eq(extensions.id, id), eq(extensions.userId, userId)))
      .run();
    return res.changes > 0;
  },
};
