import { create } from "zustand";
import type { ExtensionRecord } from "@/types/extensions";

interface ExtensionState {
  extensions: ExtensionRecord[];
  loaded: boolean;
  loading: boolean;
  loadAll: () => Promise<void>;
  isEnabled: (name: string) => boolean;
  toggleExtension: (id: string, enabled: boolean) => Promise<void>;
  updateSettings: (id: string, settings: Record<string, unknown>) => Promise<void>;
  uninstall: (id: string) => Promise<boolean>;
}

export const useExtensionStore = create<ExtensionState>((set, get) => ({
  extensions: [],
  loaded: false,
  loading: false,

  loadAll: async () => {
    set({ loading: true });
    try {
      const res = await fetch("/api/extensions");
      if (res.ok) {
        const list = (await res.json()) as ExtensionRecord[];
        set({ extensions: Array.isArray(list) ? list : [], loaded: true });
      }
    } finally {
      set({ loading: false });
    }
  },

  isEnabled: (name: string) => {
    const found = get().extensions.find((e) => e.name === name);
    // 尚未加载完前默认启用核心内置能力
    return found ? found.enabled : true;
  },

  toggleExtension: async (id, enabled) => {
    set((s) => ({
      extensions: s.extensions.map((e) => (e.id === id ? { ...e, enabled } : e)),
    }));
    await fetch(`/api/extensions/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    }).catch(() => {});
  },

  updateSettings: async (id, settings) => {
    const res = await fetch(`/api/extensions/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings }),
    });
    if (res.ok) {
      const updated = (await res.json()) as ExtensionRecord;
      set((s) => ({
        extensions: s.extensions.map((e) => (e.id === id ? updated : e)),
      }));
    }
  },

  uninstall: async (id) => {
    const res = await fetch(`/api/extensions/${id}`, { method: "DELETE" });
    if (!res.ok && res.status !== 204) return false;
    set((s) => ({ extensions: s.extensions.filter((e) => e.id !== id) }));
    return true;
  },
}));
