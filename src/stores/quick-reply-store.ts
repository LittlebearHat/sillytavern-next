import { create } from "zustand";
import type { QuickReplyEntry, QuickReplySet } from "@/types/quick-replies";

interface QuickReplyState {
  sets: QuickReplySet[];
  loading: boolean;
  loadAll: () => Promise<void>;
  createSet: (name: string, entries?: QuickReplyEntry[], characterId?: string | null) => Promise<QuickReplySet | null>;
  updateSet: (id: string, patch: Partial<QuickReplySet>) => Promise<QuickReplySet | null>;
  deleteSet: (id: string) => Promise<boolean>;
  importSetJson: (data: Record<string, unknown>, fileName?: string, characterId?: string | null) => Promise<QuickReplySet | null>;
}

export const useQuickReplyStore = create<QuickReplyState>((set) => ({
  sets: [],
  loading: false,

  loadAll: async () => {
    set({ loading: true });
    try {
      const res = await fetch("/api/quick-replies");
      if (res.ok) {
        const list = (await res.json()) as QuickReplySet[];
        set({ sets: Array.isArray(list) ? list : [] });
      }
    } finally {
      set({ loading: false });
    }
  },

  createSet: async (name, entries = [], characterId = null) => {
    const res = await fetch("/api/quick-replies", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, entries, characterId, isGlobal: !characterId }),
    });
    if (!res.ok) return null;
    const created = (await res.json()) as QuickReplySet;
    set((s) => ({ sets: [created, ...s.sets] }));
    return created;
  },

  updateSet: async (id, patch) => {
    const res = await fetch(`/api/quick-replies/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) return null;
    const updated = (await res.json()) as QuickReplySet;
    set((s) => ({ sets: s.sets.map((x) => (x.id === id ? updated : x)) }));
    return updated;
  },

  deleteSet: async (id) => {
    const res = await fetch(`/api/quick-replies/${id}`, { method: "DELETE" });
    if (!res.ok && res.status !== 204) return false;
    set((s) => ({ sets: s.sets.filter((x) => x.id !== id) }));
    return true;
  },

  importSetJson: async (data, fileName, characterId = null) => {
    const res = await fetch("/api/quick-replies/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data, fileName, characterId }),
    });
    if (!res.ok) return null;
    const created = (await res.json()) as QuickReplySet;
    set((s) => ({ sets: [created, ...s.sets] }));
    return created;
  },
}));
