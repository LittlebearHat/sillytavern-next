"use client";

import { useState, useMemo } from "react";
import type { ChatMessage, Character } from "@/types";
import { cn } from "@/lib/utils";
import { MarkdownRenderer } from "@/components/chat/markdown/MarkdownRenderer";
import { MessageAttachments } from "@/components/chat/MessageAttachments";
import { AlertTriangle, ArrowRight, ChevronDown, ChevronUp } from "lucide-react";
import { useRegexStore } from "@/stores/regex-store";
import { useExtensionStore } from "@/stores/extension-store";
import { usePersonaStore } from "@/stores/persona-store";
import { useChatStore } from "@/stores/chat-store";
import { useReadingStore } from "@/stores/reading-store";
import {
  applyRegexScripts,
  extractCharacterRegexScripts,
  REGEX_PLACEMENT,
} from "@/lib/regex/engine";
import { replaceDisplayMacros } from "@/lib/macros/engine";
import type { SlashCommandContext } from "@/lib/slash-commands/engine";

/**
 * 折叠阈值（仅对超长日志折叠，正常 1500~8000 字的小说章节绝不自动截断折叠）
 */
const COLLAPSE_CHAR_THRESHOLD = 12000;
const COLLAPSE_LINE_THRESHOLD = 220;
const COLLAPSED_PREVIEW_CHARS = 1600;
const EMPTY_VARS: Record<string, unknown> = {};

export interface MessageBodyProps {
  message: ChatMessage;
  character?: Character | null;
  /** 消息深度（0 = 最新消息，供 Regex minDepth/maxDepth 使用） */
  depth?: number;
  /** 是否处于流式生成中（用于显示打字光标） */
  streaming?: boolean;
  /** 是否最后一条消息（用于在触及长度上限时显示一键续写） */
  isLast?: boolean;
  /** 正在生成（用于禁用续写按钮） */
  generating?: boolean;
  /** 一键续写回调 */
  onContinue?: () => void;
  /** 一键重生回调（触发复读熔断时） */
  onRegenerate?: () => void;
  /** 搜索高亮文本 */
  highlightText?: string;
  /** 透传给 Tavern Helper iframe 的斜杠命令执行上下文 */
  slashContext?: SlashCommandContext;
  className?: string;
}

function hasInteractiveHtml(content: string): boolean {
  return /(<!DOCTYPE\s+html|<html[\s>]|<script[\s>]|<style[\s>]|```html)/i.test(content);
}

/** 判断内容是否应该折叠 */
function shouldCollapse(content: string): boolean {
  if (hasInteractiveHtml(content)) return false;
  if (content.length > COLLAPSE_CHAR_THRESHOLD) return true;
  const lines = content.split("\n").length;
  return lines > COLLAPSE_LINE_THRESHOLD;
}

/**
 * 消息正文渲染：
 * - 执行 SillyTavern 展示阶段正则（全局 + 角色局部 regex_scripts，支持 depth & markdownOnly）
 * - 支持 Tavern Helper 沙箱 iframe 前端卡片渲染 + 小说级阅读排版 + 对话引号高亮
 * - 触及长度上限（finish_reason === "length"）时展示一键续写提示条
 */
export function MessageBody({
  message,
  character,
  depth = 0,
  streaming,
  isLast,
  generating,
  onContinue,
  onRegenerate,
  slashContext,
  className,
}: MessageBodyProps) {
  const rawContent = message.content ?? "";
  const isEmpty = !rawContent.trim();
  const bias = message.extra?.bias?.trim();
  const finishReason = message.extra?.finish_reason;
  const isTruncated =
    !streaming &&
    isLast &&
    !message.isUser &&
    message.role === "assistant" &&
    finishReason === "length";
  const isRepetitionStopped =
    !streaming &&
    isLast &&
    !message.isUser &&
    message.role === "assistant" &&
    finishReason === "repetition_guard";

  const dbRegexScripts = useRegexStore((s) => s.scripts);
  const regexEnabled = useExtensionStore((s) => s.isEnabled("regex-engine"));
  const tavernHelperEnabled = useExtensionStore((s) => s.isEnabled("tavern-helper"));
  const activePersona = usePersonaStore((s) => s.activePersona);
  const highlightDialogue = useReadingStore((s) => s.highlightDialogue);
  const rawChatVariables = useChatStore(
    (s) => s.currentChat?.metadata?.variables as Record<string, unknown> | undefined,
  );
  const chatVariables = rawChatVariables ?? EMPTY_VARS;

  const formattedContent = useMemo(() => {
    if (!rawContent) return rawContent;
    const macroCtx = {
      user: activePersona?.name || "User",
      char: character?.name || message.name || "Assistant",
      persona: activePersona?.description ?? "",
      chatVariables,
    };
    // 先替换展示期纯身份/只读宏（{{user}} / {{char}} / {{persona}} / {{getvar}}），对齐原版酒馆 messageFormatting
    const substituted = replaceDisplayMacros(rawContent, macroCtx);
    if (!regexEnabled) return substituted;
    const relevantGlobal = dbRegexScripts.filter((s) => !s.characterId);
    const relevantCharDb = character?.id
      ? dbRegexScripts.filter((s) => s.characterId === character.id)
      : [];
    const extRegex = extractCharacterRegexScripts(character?.extensions, character?.id);
    const seen = new Set(
      [...relevantGlobal, ...relevantCharDb].map((r) => `${r.scriptName}::${r.findRegex}`),
    );
    const merged = [
      ...relevantGlobal,
      ...relevantCharDb,
      ...extRegex.filter((r) => !seen.has(`${r.scriptName}::${r.findRegex}`)),
    ];
    if (merged.length === 0) return substituted;

    const placement =
      message.isUser || message.role === "user"
        ? REGEX_PLACEMENT.USER_INPUT
        : REGEX_PLACEMENT.AI_OUTPUT;

    return applyRegexScripts(substituted, {
      scripts: merged,
      placement,
      isMarkdown: true,
      depth,
      macros: macroCtx,
    }).output;
  }, [
    rawContent,
    regexEnabled,
    dbRegexScripts,
    character,
    message.isUser,
    message.role,
    message.name,
    depth,
    activePersona,
    chatVariables,
  ]);

  const needsCollapse = !streaming && shouldCollapse(formattedContent);
  const [collapsed, setCollapsed] = useState(needsCollapse);

  const displayContent = useMemo(() => {
    if (streaming && tavernHelperEnabled && hasInteractiveHtml(formattedContent)) {
      return formattedContent
        .replace(
          /```html\s*\n[\s\S]*?(?:```|$)/gi,
          "\n> ⚡ *前端交互面板生成中，流式完成后自动渲染…*\n",
        )
        .replace(
          /(<!DOCTYPE\s+html[\s\S]*?<\/html>|<html[\s>][\s\S]*?<\/html>)/gi,
          "\n> ⚡ *前端交互面板生成中，流式完成后自动渲染…*\n",
        );
    }
    if (!collapsed || !needsCollapse) return formattedContent;
    return formattedContent.slice(0, COLLAPSED_PREVIEW_CHARS);
  }, [streaming, tavernHelperEnabled, collapsed, needsCollapse, formattedContent]);

  return (
    <div className={cn("space-y-2", className)}>
      {isEmpty && streaming ? (
        <div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
          <span className="inline-flex gap-1 items-end h-4">
            <span
              className="w-1.5 h-1.5 bg-primary/80 rounded-full animate-bounce"
              style={{ animationDelay: "0ms" }}
            />
            <span
              className="w-1.5 h-1.5 bg-primary/80 rounded-full animate-bounce"
              style={{ animationDelay: "150ms" }}
            />
            <span
              className="w-1.5 h-1.5 bg-primary/80 rounded-full animate-bounce"
              style={{ animationDelay: "300ms" }}
            />
          </span>
          <span className="text-xs opacity-80">正在酝酿剧情…</span>
        </div>
      ) : (
        <div className="break-words relative">
          <div className={cn(collapsed && needsCollapse && "relative overflow-hidden")}>
            <MarkdownRenderer
              content={displayContent}
              enableFrontendRender={tavernHelperEnabled && !streaming}
              highlightDialogue={highlightDialogue && !message.isUser && message.role !== "user"}
              messageId={message.id}
              slashContext={slashContext}
            />
            {collapsed && needsCollapse && (
              <div className="absolute bottom-0 left-0 right-0 h-16 bg-gradient-to-t from-card to-transparent pointer-events-none" />
            )}
          </div>
          {streaming && (
            <span className="inline-block w-1.5 h-4 ml-1 -mb-0.5 bg-primary/85 align-baseline animate-cursor-blink rounded-xs" />
          )}
          {needsCollapse && (
            <button
              type="button"
              onClick={() => setCollapsed(!collapsed)}
              className="mt-2 inline-flex items-center gap-1 text-xs text-primary hover:underline"
            >
              {collapsed ? (
                <>
                  <ChevronDown size={13} /> 展开全文（共 {formattedContent.length} 字）
                </>
              ) : (
                <>
                  <ChevronUp size={13} /> 收起长文
                </>
              )}
            </button>
          )}
        </div>
      )}

      {/* 检测到模型复读死循环被自动熔断时的恢复提示条 */}
      {isRepetitionStopped && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200/95">
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle size={14} className="text-amber-400 shrink-0" />
            <span>检测到模型陷入短句复读循环，已自动截停并清理重复尾巴。</span>
          </span>
          <div className="flex items-center gap-1.5">
            {onContinue && (
              <button
                type="button"
                disabled={generating}
                onClick={onContinue}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 font-medium transition-colors disabled:opacity-50"
              >
                <span>接着续写</span>
                <ArrowRight size={12} />
              </button>
            )}
            {onRegenerate && (
              <button
                type="button"
                disabled={generating}
                onClick={onRegenerate}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-amber-400/30 hover:bg-amber-500/20 text-amber-100 font-medium transition-colors disabled:opacity-50"
              >
                <span>重新生成</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* 触及最大长度上限（被截断）时的一键续写条 */}
      {isTruncated && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200/95">
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle size={14} className="text-amber-400 shrink-0" />
            <span>本轮输出已达到长度上限，剧情可能被截断（可在顶部关闭思考或调高字数上限）。</span>
          </span>
          {onContinue && (
            <button
              type="button"
              disabled={generating}
              onClick={onContinue}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 font-medium transition-colors disabled:opacity-50"
            >
              <span>接着续写</span>
              <ArrowRight size={12} />
            </button>
          )}
        </div>
      )}

      {bias && (
        <div className="text-[11px] text-muted-foreground/80 italic">Bias: {bias}</div>
      )}

      {message.extra?.files && message.extra.files.length > 0 && (
        <MessageAttachments files={message.extra.files} />
      )}
    </div>
  );
}
