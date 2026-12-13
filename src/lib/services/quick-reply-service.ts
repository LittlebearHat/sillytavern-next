import { db } from "@/lib/db";
import { quickReplies } from "@/lib/db/schema";
import { eq, and, desc } from "drizzle-orm";
import crypto from "node:crypto";
import {
  normalizeQuickReplySetJson,
  exportQuickReplySetToSTJson,
  type QuickReplyEntry,
  type QuickReplySet,
} from "@/types/quick-replies";

export {
  normalizeQuickReplySetJson,
  exportQuickReplySetToSTJson,
  type QuickReplyEntry,
  type QuickReplySet,
};

function rowToSet(row: typeof quickReplies.$inferSelect): QuickReplySet {
  let entries: QuickReplyEntry[] = [];
  try {
    const parsed = JSON.parse(row.entries);
    if (Array.isArray(parsed)) entries = parsed;
  } catch {
    entries = [];
  }
  return {
    id: row.id,
    userId: row.userId,
    characterId: row.characterId ?? null,
    name: row.name,
    entries,
    isGlobal: Boolean(row.isGlobal),
    enabled: Boolean(row.enabled),
    createdAt: row.createdAt?.toISOString() ?? null,
    updatedAt: row.updatedAt?.toISOString() ?? null,
  };
}

export const quickReplyService = {
  async getAll(userId: string): Promise<QuickReplySet[]> {
    const rows = db
      .select()
      .from(quickReplies)
      .where(eq(quickReplies.userId, userId))
      .orderBy(desc(quickReplies.updatedAt))
      .all();
    return rows.map(rowToSet);
  },

  async getById(id: string, userId: string): Promise<QuickReplySet | null> {
    const row = db
      .select()
      .from(quickReplies)
      .where(and(eq(quickReplies.id, id), eq(quickReplies.userId, userId)))
      .get();
    return row ? rowToSet(row) : null;
  },

  async create(
    userId: string,
    input: {
      name: string;
      entries?: QuickReplyEntry[];
      isGlobal?: boolean;
      characterId?: string | null;
      enabled?: boolean;
    },
  ): Promise<QuickReplySet> {
    const id = crypto.randomUUID();
    const now = new Date();
    db.insert(quickReplies)
      .values({
        id,
        userId,
        characterId: input.characterId ?? null,
        name: input.name,
        entries: JSON.stringify(input.entries ?? []),
        isGlobal: input.isGlobal ?? !input.characterId,
        enabled: input.enabled ?? true,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    return (await this.getById(id, userId))!;
  },

  async update(
    id: string,
    userId: string,
    patch: Partial<{
      name: string;
      entries: QuickReplyEntry[];
      isGlobal: boolean;
      characterId: string | null;
      enabled: boolean;
    }>,
  ): Promise<QuickReplySet | null> {
    const existing = await this.getById(id, userId);
    if (!existing) return null;

    const updateData: Record<string, unknown> = { updatedAt: new Date() };
    if (patch.name !== undefined) updateData.name = patch.name;
    if (patch.entries !== undefined) updateData.entries = JSON.stringify(patch.entries);
    if (patch.isGlobal !== undefined) updateData.isGlobal = patch.isGlobal;
    if (patch.characterId !== undefined) updateData.characterId = patch.characterId;
    if (patch.enabled !== undefined) updateData.enabled = patch.enabled;

    db.update(quickReplies)
      .set(updateData)
      .where(and(eq(quickReplies.id, id), eq(quickReplies.userId, userId)))
      .run();

    return this.getById(id, userId);
  },

  async delete(id: string, userId: string): Promise<boolean> {
    const res = db
      .delete(quickReplies)
      .where(and(eq(quickReplies.id, id), eq(quickReplies.userId, userId)))
      .run();
    return res.changes > 0;
  },
};
