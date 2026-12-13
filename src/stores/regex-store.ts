import { create } from "zustand";
import type { RegexScript } from "@/lib/regex/engine";

interface RegexState {
  scripts: RegexScript[];
  loading: boolean;
  loadAll: () => Promise<void>;
  createScript: (input: Partial<RegexScript> & { characterId?: string | null }) => Promise<RegexScript | null>;
  updateScript: (id: string, patch: Partial<RegexScript>) => Promise<RegexScript | null>;
  deleteScript: (id: string) => Promise<boolean>;
  importJson: (data: unknown, characterId?: string | null) => Promise<number>;
}

export const useRegexStore = create<RegexState>((set) => ({
  scripts: [],
  loading: false,

  loadAll: async () => {
    set({ loading: true });
    try {
      const res = await fetch("/api/regex");
      if (res.ok) {
        const list = (await res.json()) as RegexScript[];
        set({ scripts: Array.isArray(list) ? list : [] });
      }
    } finally {
      set({ loading: false });
    }
  },

  createScript: async (input) => {
    const res = await fetch("/api/regex", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!res.ok) return null;
    const created = (await res.json()) as RegexScript;
    set((s) => ({ scripts: [...s.scripts, created] }));
    return created;
  },

  updateScript: async (id, patch) => {
    const res = await fetch(`/api/regex/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) return null;
    const updated = (await res.json()) as RegexScript;
    set((s) => ({
      scripts: s.scripts.map((item) => (item.id === id ? updated : item)),
    }));
    return updated;
  },

  deleteScript: async (id) => {
    const res = await fetch(`/api/regex/${id}`, { method: "DELETE" });
    if (!res.ok && res.status !== 204) return false;
    set((s) => ({ scripts: s.scripts.filter((item) => item.id !== id) }));
    return true;
  },

  importJson: async (data, characterId = null) => {
    const res = await fetch("/api/regex/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data, characterId }),
    });
    if (!res.ok) return 0;
    const json = (await res.json()) as { imported?: RegexScript[]; count?: number };
    if (Array.isArray(json.imported)) {
      set((s) => ({ scripts: [...s.scripts, ...json.imported!] }));
    }
    return json.count ?? 0;
  },
}));
