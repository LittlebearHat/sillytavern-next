export interface QuickReplyEntry {
  id: number;
  icon?: string;
  showLabel?: boolean;
  label: string;
  title?: string;
  message: string;
  contextList?: unknown[];
  preventAutoExecute?: boolean;
  isHidden?: boolean;
  executeOnStartup?: boolean;
  executeOnUser?: boolean;
  executeOnAi?: boolean;
  executeOnChatChange?: boolean;
  executeOnGroupMemberDraft?: boolean;
  executeOnNewChat?: boolean;
  automationId?: string;
}

export interface QuickReplySet {
  id: string;
  userId: string;
  characterId: string | null;
  name: string;
  entries: QuickReplyEntry[];
  isGlobal: boolean;
  enabled: boolean;
  createdAt: string | null;
  updatedAt: string | null;
}

/** 归一化 ST Quick Reply v2 JSON（兼容 qrList 字段或 entries 字段） */
export function normalizeQuickReplySetJson(
  raw: Record<string, unknown>,
  fallbackName = "Imported QR Set",
): {
  name: string;
  entries: QuickReplyEntry[];
} {
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : fallbackName;
  const listRaw = Array.isArray(raw.qrList)
    ? raw.qrList
    : Array.isArray(raw.entries)
      ? raw.entries
      : [];

  const entries: QuickReplyEntry[] = listRaw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item, idx) => ({
      id: typeof item.id === "number" ? item.id : idx + 1,
      icon: typeof item.icon === "string" ? item.icon : "",
      showLabel: typeof item.showLabel === "boolean" ? item.showLabel : true,
      label: typeof item.label === "string" ? item.label : `QR ${idx + 1}`,
      title: typeof item.title === "string" ? item.title : "",
      message: typeof item.message === "string" ? item.message : "",
      contextList: Array.isArray(item.contextList) ? item.contextList : [],
      preventAutoExecute: Boolean(item.preventAutoExecute),
      isHidden: Boolean(item.isHidden),
      executeOnStartup: Boolean(item.executeOnStartup),
      executeOnUser: Boolean(item.executeOnUser),
      executeOnAi: Boolean(item.executeOnAi),
      executeOnChatChange: Boolean(item.executeOnChatChange),
      executeOnNewChat: Boolean(item.executeOnNewChat),
      automationId: typeof item.automationId === "string" ? item.automationId : "",
    }));

  return { name, entries };
}

export function exportQuickReplySetToSTJson(set: QuickReplySet): Record<string, unknown> {
  return {
    version: 2,
    name: set.name,
    disableSend: false,
    placeBeforeInput: false,
    injectInput: false,
    color: "rgba(0, 0, 0, 0)",
    onlyBorderColor: false,
    qrList: set.entries,
  };
}
