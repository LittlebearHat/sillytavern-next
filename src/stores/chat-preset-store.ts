import { create } from "zustand";
import {
  createDefaultChatCompletionPreset,
  normalizeChatCompletionPreset,
  type ChatCompletionPresetSettings,
} from "@/lib/chat-completion/preset";

export interface ChatPresetItem {
  id: string;
  name: string;
  provider: string;
  apiType: string | null;
  settings: ChatCompletionPresetSettings;
  isDefault: boolean | null;
  isActive: boolean | null;
}

interface ChatPresetState {
  presets: ChatPresetItem[];
  activeId: string | null;
  current: ChatCompletionPresetSettings;
  loading: boolean;
  dirty: boolean;

  loadAll: () => Promise<void>;
  selectPreset: (id: string) => Promise<void>;
  updateCurrent: (patch: Partial<ChatCompletionPresetSettings>) => void;
  replaceCurrent: (next: ChatCompletionPresetSettings) => void;
  saveCurrent: () => Promise<boolean>;
  createPreset: (name: string, settings?: ChatCompletionPresetSettings) => Promise<ChatPresetItem | null>;
  deletePreset: (id: string) => Promise<boolean>;
  importPresetJson: (data: Record<string, unknown>, fileName?: string) => Promise<ChatPresetItem | null>;
}

export const useChatPresetStore = create<ChatPresetState>((set, get) => ({
  presets: [],
  activeId: null,
  current: createDefaultChatCompletionPreset(),
  loading: false,
  dirty: false,

  loadAll: async () => {
    set({ loading: true });
    try {
      const res = await fetch("/api/presets?apiType=openai");
      if (!res.ok) return;
      const rawList = (await res.json()) as Array<{
        id: string;
        name: string;
        provider: string;
        apiType: string | null;
        settings: Record<string, unknown>;
        isDefault: boolean | null;
        isActive: boolean | null;
      }>;
      const list: ChatPresetItem[] = rawList.map((p) => ({
        ...p,
        settings: normalizeChatCompletionPreset(p.settings),
      }));
      const active = list.find((p) => p.isActive) ?? list[0] ?? null;
      set({
        presets: list,
        activeId: active?.id ?? null,
        current: active ? active.settings : createDefaultChatCompletionPreset(),
        dirty: false,
      });
    } finally {
      set({ loading: false });
    }
  },

  selectPreset: async (id: string) => {
    const target = get().presets.find((p) => p.id === id);
    if (!target) return;
    set({
      activeId: id,
      current: target.settings,
      dirty: false,
      presets: get().presets.map((p) => ({ ...p, isActive: p.id === id })),
    });
    await fetch(`/api/presets/${id}/activate`, { method: "POST" }).catch(() => {});
  },

  updateCurrent: (patch) =>
    set((s) => ({
      current: { ...s.current, ...patch },
      dirty: true,
    })),

  replaceCurrent: (next) => set({ current: next, dirty: true }),

  saveCurrent: async () => {
    const { activeId, current } = get();
    if (!activeId) return false;
    const res = await fetch(`/api/presets/${activeId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: current }),
    });
    if (!res.ok) return false;
    set((s) => ({
      dirty: false,
      presets: s.presets.map((p) => (p.id === activeId ? { ...p, settings: current } : p)),
    }));
    return true;
  },

  createPreset: async (name, settings) => {
    const payload = settings ?? get().current;
    const res = await fetch("/api/presets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        provider: "openai",
        apiType: "openai",
        settings: payload,
      }),
    });
    if (!res.ok) return null;
    const created = (await res.json()) as {
      id: string;
      name: string;
      provider: string;
      apiType: string | null;
      settings: Record<string, unknown>;
      isDefault: boolean | null;
      isActive: boolean | null;
    };
    const item: ChatPresetItem = {
      ...created,
      settings: normalizeChatCompletionPreset(created.settings),
    };
    set((s) => ({ presets: [item, ...s.presets] }));
    await get().selectPreset(item.id);
    return item;
  },

  deletePreset: async (id) => {
    const res = await fetch(`/api/presets/${id}`, { method: "DELETE" });
    if (!res.ok && res.status !== 204) return false;
    const remaining = get().presets.filter((p) => p.id !== id);
    const next = remaining[0] ?? null;
    set({
      presets: remaining,
      activeId: next?.id ?? null,
      current: next ? next.settings : createDefaultChatCompletionPreset(),
      dirty: false,
    });
    if (next) await get().selectPreset(next.id);
    return true;
  },

  importPresetJson: async (data, fileName) => {
    const res = await fetch("/api/presets/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data, fileName }),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { id?: string };
    await get().loadAll();
    if (json.id) {
      await get().selectPreset(json.id);
      return get().presets.find((p) => p.id === json.id) ?? null;
    }
    return get().presets[0] ?? null;
  },
}));
