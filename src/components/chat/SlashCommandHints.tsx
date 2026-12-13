"use client";

import { cn } from "@/lib/utils";
import { SlashCommandParser, ensureBuiltinSlashCommands } from "@/lib/slash-commands/engine";

export interface SlashCommand {
  cmd: string;
  alias?: string;
  description: string;
  usage?: string;
  source?: string;
}

/** 动态从全局 SlashCommandParser 获取命令列表（自动包含所有第三方插件注册命令） */
export function getAllSlashCommands(): SlashCommand[] {
  ensureBuiltinSlashCommands();
  return SlashCommandParser.list().map((c) => ({
    cmd: c.name,
    alias: c.aliases?.[0],
    description: c.helpString || c.usage || "",
    usage: c.usage,
    source: c.source,
  }));
}

/** 获取过滤后的命令列表 */
export function getFilteredCommands(input: string): SlashCommand[] {
  if (!input.startsWith("/")) return [];
  const all = getAllSlashCommands();
  const typed = input.slice(1).toLowerCase().split(" ")[0];
  if (!typed) return all;
  return all.filter(
    (c) => c.cmd.startsWith(typed) || (c.alias && c.alias.startsWith(typed)),
  );
}

interface SlashCommandHintsProps {
  input: string;
  visible: boolean;
  selectedIndex: number;
  onSelect: (cmd: SlashCommand) => void;
}

/** 斜杠命令提示下拉面板（支持 STscript 管道提示与插件命令角标） */
export function SlashCommandHints({ input, visible, selectedIndex, onSelect }: SlashCommandHintsProps) {
  const filtered = getFilteredCommands(input);

  if (!visible || filtered.length === 0) return null;

  const typed = input.slice(1).toLowerCase();
  const hasSpace = typed.includes(" ");
  const exactMatch = filtered.some((c) => c.cmd === typed || c.alias === typed);
  if (hasSpace || exactMatch) return null;

  return (
    <div className="absolute bottom-full left-0 right-0 mb-1 max-h-56 overflow-y-auto rounded-lg border border-border bg-popover shadow-lg z-30">
      <div className="px-3 py-1 border-b border-border/60 text-[10px] text-muted-foreground flex justify-between">
        <span>STscript 斜杠命令（支持 | 管道串联）</span>
        <span>{filtered.length} 条</span>
      </div>
      {filtered.map((cmd, i) => (
        <button
          key={cmd.cmd}
          type="button"
          onClick={() => onSelect(cmd)}
          className={cn(
            "w-full flex items-baseline gap-2 px-3 py-1.5 text-left text-sm transition-colors",
            i === selectedIndex ? "bg-accent text-accent-foreground" : "hover:bg-muted/50",
          )}
        >
          <code className="text-xs font-mono text-primary shrink-0">/{cmd.cmd}</code>
          {cmd.alias && (
            <span className="text-[10px] text-muted-foreground shrink-0">/{cmd.alias}</span>
          )}
          {cmd.source && cmd.source !== "builtin" && (
            <span className="text-[9px] px-1 rounded bg-primary/15 text-primary shrink-0">
              {cmd.source}
            </span>
          )}
          <span className="text-xs text-muted-foreground truncate">{cmd.description}</span>
        </button>
      ))}
    </div>
  );
}
