/**
 * SillyTavern 兼容事件总线 (eventSource & event_types)
 *
 * 供前端业务、Tavern Helper iframe 桥接层、以及第三方扩展共同订阅与派发事件。
 */

export const event_types = {
  APP_READY: "app_ready",
  EXTRAS_CONNECTED: "extras_connected",
  MESSAGE_SENT: "message_sent",
  MESSAGE_RECEIVED: "message_received",
  MESSAGE_EDITED: "message_edited",
  MESSAGE_DELETED: "message_deleted",
  MESSAGE_UPDATED: "message_updated",
  MESSAGE_SWIPED: "message_swiped",
  MESSAGE_RENDERED: "character_message_rendered",
  USER_MESSAGE_RENDERED: "user_message_rendered",
  CHAT_CHANGED: "chat_id_changed",
  CHAT_CREATED: "chat_created",
  CHARACTER_EDITED: "character_edited",
  CHARACTER_DELETED: "character_deleted",
  GENERATION_STARTED: "generation_started",
  GENERATION_AFTER_COMMANDS: "generation_after_commands",
  GENERATION_STOPPED: "generation_stopped",
  GENERATION_ENDED: "generation_ended",
  STREAM_TOKEN_RECEIVED: "stream_token_received",
  GENERATE_BEFORE_COMBINE_PROMPTS: "generate_before_combine_prompts",
  GENERATE_AFTER_COMBINE_PROMPTS: "generate_after_combine_prompts",
  GENERATE_AFTER_DATA: "generate_after_data",
  SETTINGS_UPDATED: "settings_updated",
  WORLDINFO_SETTINGS_UPDATED: "worldinfo_settings_updated",
  WORLDINFO_UPDATED: "worldinfo_updated",
  WORLDINFO_ENTRIES_LOADED: "world_info_activated",
  EXTENSION_SETTINGS_LOADED: "extension_settings_loaded",
  PRESET_CHANGED: "preset_changed",
  VARIABLE_UPDATED: "variable_updated",
} as const;

export type STEventType = (typeof event_types)[keyof typeof event_types] | string;
export type STEventListener = (...args: unknown[]) => unknown | Promise<unknown>;

class STEventSource {
  private listeners = new Map<string, Set<STEventListener>>();

  on(event: STEventType, listener: STEventListener): this {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event)!.add(listener);
    return this;
  }

  makeFirst(event: STEventType, listener: STEventListener): this {
    const existing = this.listeners.get(event);
    const next = new Set<STEventListener>([listener, ...(existing ? Array.from(existing) : [])]);
    this.listeners.set(event, next);
    return this;
  }

  makeLast(event: STEventType, listener: STEventListener): this {
    const existing = this.listeners.get(event);
    if (existing) existing.delete(listener);
    return this.on(event, listener);
  }

  once(event: STEventType, listener: STEventListener): this {
    const wrapper: STEventListener = (...args) => {
      this.removeListener(event, wrapper);
      return listener(...args);
    };
    return this.on(event, wrapper);
  }

  removeListener(event: STEventType, listener: STEventListener): this {
    this.listeners.get(event)?.delete(listener);
    return this;
  }

  off(event: STEventType, listener: STEventListener): this {
    return this.removeListener(event, listener);
  }

  async emit(event: STEventType, ...args: unknown[]): Promise<void> {
    const set = this.listeners.get(event);
    if (!set || set.size === 0) return;
    for (const listener of Array.from(set)) {
      try {
        await listener(...args);
      } catch (err) {
        console.error(`[STEventSource] listener error on "${event}":`, err);
      }
    }
  }

  emitSync(event: STEventType, ...args: unknown[]): void {
    const set = this.listeners.get(event);
    if (!set || set.size === 0) return;
    for (const listener of Array.from(set)) {
      try {
        void listener(...args);
      } catch (err) {
        console.error(`[STEventSource] sync listener error on "${event}":`, err);
      }
    }
  }

  listenerCount(event: STEventType): number {
    return this.listeners.get(event)?.size ?? 0;
  }
}

export const eventSource = new STEventSource();
