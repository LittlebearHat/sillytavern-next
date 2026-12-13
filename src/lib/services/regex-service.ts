import { db } from "@/lib/db";
import { regexScripts } from "@/lib/db/schema";
import { eq, and, asc, isNull } from "drizzle-orm";
import crypto from "node:crypto";
import {
  normalizeRegexScriptInput,
  type RegexScript,
} from "@/lib/regex/engine";

function rowToScript(row: typeof regexScripts.$inferSelect): RegexScript {
  const safeParse = <T,>(raw: string | null | undefined, fallback: T): T => {
    if (!raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  };
  return {
    id: row.id,
    scriptName: row.scriptName,
    findRegex: row.findRegex,
    replaceString: row.replaceString ?? "",
    trimStrings: safeParse<string[]>(row.trimStrings, []),
    placement: safeParse<number[]>(row.placement, [2]),
    disabled: Boolean(row.disabled),
    markdownOnly: Boolean(row.markdownOnly),
    promptOnly: Boolean(row.promptOnly),
    runOnEdit: Boolean(row.runOnEdit),
    substituteRegex: row.substituteRegex ?? 0,
    minDepth: row.minDepth ?? null,
    maxDepth: row.maxDepth ?? null,
    characterId: row.characterId ?? null,
    sortOrder: row.sortOrder ?? 0,
    scope: row.characterId ? "character" : "global",
  };
}

export const regexService = {
  async getAll(userId: string, characterId?: string | null): Promise<RegexScript[]> {
    const cond =
      characterId === undefined
        ? eq(regexScripts.userId, userId)
        : characterId === null
          ? and(eq(regexScripts.userId, userId), isNull(regexScripts.characterId))
          : and(eq(regexScripts.userId, userId), eq(regexScripts.characterId, characterId));

    const rows = db
      .select()
      .from(regexScripts)
      .where(cond)
      .orderBy(asc(regexScripts.sortOrder), asc(regexScripts.createdAt))
      .all();
    return rows.map(rowToScript);
  },

  /** 获取生效的正则列表（全局 + 指定角色局部正则） */
  async getEffective(userId: string, characterId?: string | null): Promise<RegexScript[]> {
    const globalList = await this.getAll(userId, null);
    if (!characterId) return globalList;
    const charList = await this.getAll(userId, characterId);
    return [...globalList, ...charList];
  },

  async getById(id: string, userId: string): Promise<RegexScript | null> {
    const row = db
      .select()
      .from(regexScripts)
      .where(and(eq(regexScripts.id, id), eq(regexScripts.userId, userId)))
      .get();
    return row ? rowToScript(row) : null;
  },

  async create(
    userId: string,
    input: Partial<RegexScript> & { characterId?: string | null },
  ): Promise<RegexScript> {
    const id = crypto.randomUUID();
    const now = new Date();
    const norm = normalizeRegexScriptInput(
      { ...input, id },
      input.sortOrder ?? 0,
      input.characterId ?? null,
      input.characterId ? "character" : "global",
    );
    if (!norm) throw new Error("Invalid regex script");

    db.insert(regexScripts)
      .values({
        id,
        userId,
        characterId: input.characterId ?? null,
        scriptName: norm.scriptName,
        findRegex: norm.findRegex,
        replaceString: norm.replaceString,
        trimStrings: JSON.stringify(norm.trimStrings),
        placement: JSON.stringify(norm.placement),
        disabled: norm.disabled,
        markdownOnly: norm.markdownOnly,
        promptOnly: norm.promptOnly,
        runOnEdit: norm.runOnEdit,
        substituteRegex: norm.substituteRegex,
        minDepth: norm.minDepth,
        maxDepth: norm.maxDepth,
        sortOrder: norm.sortOrder ?? 0,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    return (await this.getById(id, userId))!;
  },

  async update(
    id: string,
    userId: string,
    patch: Partial<RegexScript>,
  ): Promise<RegexScript | null> {
    const existing = await this.getById(id, userId);
    if (!existing) return null;

    const updateData: Record<string, unknown> = { updatedAt: new Date() };
    if (patch.scriptName !== undefined) updateData.scriptName = patch.scriptName;
    if (patch.findRegex !== undefined) updateData.findRegex = patch.findRegex;
    if (patch.replaceString !== undefined) updateData.replaceString = patch.replaceString;
    if (patch.trimStrings !== undefined) updateData.trimStrings = JSON.stringify(patch.trimStrings);
    if (patch.placement !== undefined) updateData.placement = JSON.stringify(patch.placement);
    if (patch.disabled !== undefined) updateData.disabled = patch.disabled;
    if (patch.markdownOnly !== undefined) updateData.markdownOnly = patch.markdownOnly;
    if (patch.promptOnly !== undefined) updateData.promptOnly = patch.promptOnly;
    if (patch.runOnEdit !== undefined) updateData.runOnEdit = patch.runOnEdit;
    if (patch.substituteRegex !== undefined) updateData.substituteRegex = patch.substituteRegex;
    if (patch.minDepth !== undefined) updateData.minDepth = patch.minDepth;
    if (patch.maxDepth !== undefined) updateData.maxDepth = patch.maxDepth;
    if (patch.sortOrder !== undefined) updateData.sortOrder = patch.sortOrder;
    if (patch.characterId !== undefined) updateData.characterId = patch.characterId;

    db.update(regexScripts)
      .set(updateData)
      .where(and(eq(regexScripts.id, id), eq(regexScripts.userId, userId)))
      .run();

    return this.getById(id, userId);
  },

  async delete(id: string, userId: string): Promise<boolean> {
    const res = db
      .delete(regexScripts)
      .where(and(eq(regexScripts.id, id), eq(regexScripts.userId, userId)))
      .run();
    return res.changes > 0;
  },

  /** 批量导入 SillyTavern 正则 JSON（单条对象或对象数组） */
  async importMany(
    userId: string,
    raw: unknown,
    characterId: string | null = null,
  ): Promise<RegexScript[]> {
    const items = Array.isArray(raw) ? raw : [raw];
    const created: RegexScript[] = [];
    for (let i = 0; i < items.length; i++) {
      const norm = normalizeRegexScriptInput(items[i], i, characterId, characterId ? "character" : "global");
      if (!norm) continue;
      const saved = await this.create(userId, { ...norm, characterId });
      created.push(saved);
    }
    return created;
  },
};
