import { create } from "zustand";

export type ToastLevel = "info" | "success" | "warning" | "error";

export interface ToastItem {
  id: string;
  title?: string;
  message: string;
  level: ToastLevel;
  createdAt: number;
}

export interface DialogRequest {
  type: "alert" | "confirm" | "prompt" | "html";
  title?: string;
  message: string;
  defaultValue?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  resolve: (value: string | boolean | null) => void;
}

interface UiState {
  toasts: ToastItem[];
  dialog: DialogRequest | null;
  pushToast: (message: string, level?: ToastLevel, title?: string, durationMs?: number) => void;
  dismissToast: (id: string) => void;
  openDialog: (req: Omit<DialogRequest, "resolve">) => Promise<string | boolean | null>;
  closeDialog: (result: string | boolean | null) => void;
}

export const useUiStore = create<UiState>((set, get) => ({
  toasts: [],
  dialog: null,

  pushToast: (message, level = "info", title, durationMs = 3600) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    set((s) => ({
      toasts: [...s.toasts.slice(-4), { id, title, message, level, createdAt: Date.now() }],
    }));
    if (durationMs > 0 && typeof window !== "undefined") {
      window.setTimeout(() => {
        get().dismissToast(id);
      }, durationMs);
    }
  },

  dismissToast: (id) =>
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  openDialog: (req) =>
    new Promise((resolve) => {
      set({ dialog: { ...req, resolve } });
    }),

  closeDialog: (result) => {
    const current = get().dialog;
    set({ dialog: null });
    current?.resolve(result);
  },
}));

/** 便捷全局 toast 方法（可在组件外、STscript、插件中直接调用） */
export const toast = {
  info: (msg: string, title?: string) => useUiStore.getState().pushToast(msg, "info", title),
  success: (msg: string, title?: string) => useUiStore.getState().pushToast(msg, "success", title),
  warning: (msg: string, title?: string) => useUiStore.getState().pushToast(msg, "warning", title),
  error: (msg: string, title?: string) => useUiStore.getState().pushToast(msg, "error", title, 5000),
};
