"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, AlertTriangle, Info, XCircle, X } from "lucide-react";
import { useUiStore } from "@/stores/ui-store";
import { useReadingStore } from "@/stores/reading-store";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { initSillyTavernCompat, loadEnabledThirdPartyExtensions } from "@/lib/extensions/st-compat";

/**
 * 全局 AppProviders：
 * 1. 初始化 SillyTavern Compat 运行时并自动加载已启用的第三方扩展
 * 2. 渲染现代非阻塞 Toast 气泡与 Confirm/Prompt/Alert 弹窗（替代浏览器原生 alert/confirm）
 */
export function AppProviders({ children }: { children: React.ReactNode }) {
  const toasts = useUiStore((s) => s.toasts);
  const dismissToast = useUiStore((s) => s.dismissToast);
  const dialog = useUiStore((s) => s.dialog);
  const closeDialog = useUiStore((s) => s.closeDialog);
  const hydrateReading = useReadingStore((s) => s.hydrate);
  const portraitLightbox = useReadingStore((s) => s.portraitLightbox);
  const closePortraitLightbox = useReadingStore((s) => s.closePortraitLightbox);

  useEffect(() => {
    hydrateReading();
    initSillyTavernCompat();
    // 延迟加载第三方扩展，避免阻塞首屏水合
    const timer = window.setTimeout(() => {
      void loadEnabledThirdPartyExtensions();
    }, 300);
    return () => window.clearTimeout(timer);
  }, [hydrateReading]);

  return (
    <>
      {children}

      {/* Toast 容器 */}
      {toasts.length > 0 && (
        <div className="fixed bottom-4 right-4 z-[100] flex flex-col gap-2 max-w-sm w-full pointer-events-none px-2">
          {toasts.map((t) => {
            const Icon =
              t.level === "success"
                ? CheckCircle2
                : t.level === "warning"
                  ? AlertTriangle
                  : t.level === "error"
                    ? XCircle
                    : Info;
            return (
              <div
                key={t.id}
                className={cn(
                  "pointer-events-auto flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 shadow-xl backdrop-blur-md text-xs animate-stream-in",
                  t.level === "success" && "border-emerald-500/40 bg-emerald-950/90 text-emerald-100",
                  t.level === "warning" && "border-amber-500/40 bg-amber-950/90 text-amber-100",
                  t.level === "error" && "border-red-500/40 bg-red-950/90 text-red-100",
                  t.level === "info" && "border-border bg-popover/95 text-popover-foreground",
                )}
              >
                <Icon size={15} className="shrink-0 mt-0.5 opacity-90" />
                <div className="flex-1 min-w-0">
                  {t.title && <div className="font-semibold mb-0.5">{t.title}</div>}
                  <div className="whitespace-pre-wrap break-words leading-relaxed">{t.message}</div>
                </div>
                <button
                  type="button"
                  onClick={() => dismissToast(t.id)}
                  className="opacity-60 hover:opacity-100 p-0.5"
                >
                  <X size={13} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* 全局 Modal 对话框 */}
      {dialog && (
        <DialogModal
          key={`${dialog.type}-${dialog.title ?? ""}-${dialog.message}`}
          dialog={dialog}
          onClose={closeDialog}
        />
      )}

      {/* 角色高清立绘灯箱预览 */}
      {portraitLightbox && (
        <div
          className="fixed inset-0 z-[120] flex flex-col items-center justify-center bg-black/82 backdrop-blur-md p-6 animate-stream-in"
          onClick={closePortraitLightbox}
        >
          <button
            type="button"
            onClick={closePortraitLightbox}
            className="absolute top-5 right-5 p-2 rounded-full bg-white/10 hover:bg-white/20 text-white transition-colors"
            title="关闭预览 (Esc)"
          >
            <X size={20} />
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={portraitLightbox.url}
            alt={portraitLightbox.name ?? "角色立绘"}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[84vh] max-w-[88vw] rounded-2xl shadow-2xl border border-white/15 object-contain"
          />
          {portraitLightbox.name && (
            <div className="mt-3 px-4 py-1 rounded-full bg-white/10 text-white/90 text-sm font-medium backdrop-blur-sm">
              {portraitLightbox.name}
            </div>
          )}
        </div>
      )}
    </>
  );
}

function DialogModal({
  dialog,
  onClose,
}: {
  dialog: NonNullable<ReturnType<typeof useUiStore.getState>["dialog"]>;
  onClose: (result: string | boolean | null) => void;
}) {
  const [promptVal, setPromptVal] = useState(dialog.defaultValue ?? "");
  return (
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      onClick={() => onClose(dialog.type === "confirm" ? false : null)}
    >
      <div
        className="w-full max-w-md rounded-xl border border-border bg-card shadow-2xl p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        {dialog.title && <h3 className="text-sm font-semibold">{dialog.title}</h3>}
        <div className="text-sm text-foreground/90 whitespace-pre-wrap break-words max-h-72 overflow-y-auto">
          {dialog.message}
        </div>
        {dialog.type === "prompt" && (
          <input
            type="text"
            autoFocus
            value={promptVal}
            onChange={(e) => setPromptVal(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onClose(promptVal);
              if (e.key === "Escape") onClose(null);
            }}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:border-primary focus:outline-none"
          />
        )}
        <div className="flex justify-end gap-2 pt-1">
          {dialog.type !== "alert" && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onClose(dialog.type === "confirm" ? false : null)}
            >
              {dialog.cancelLabel ?? "取消"}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            onClick={() =>
              onClose(
                dialog.type === "prompt"
                  ? promptVal
                  : dialog.type === "confirm"
                    ? true
                    : true,
              )
            }
          >
            {dialog.confirmLabel ?? "确定"}
          </Button>
        </div>
      </div>
    </div>
  );
}
