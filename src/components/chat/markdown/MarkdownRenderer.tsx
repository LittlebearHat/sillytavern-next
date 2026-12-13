"use client";

import { memo, Children, isValidElement, cloneElement, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import { cn } from "@/lib/utils";
import { FrontendHtmlBlock, splitFrontendHtmlSegments } from "./FrontendHtmlBlock";
import type { SlashCommandContext } from "@/lib/slash-commands/engine";

export interface MarkdownRendererProps {
  content: string;
  /** 是否允许内嵌 raw HTML（默认 true，对齐原项目 messageFormatting） */
  allowHtml?: boolean;
  /** 是否启用酒馆助手沙箱 iframe 渲染（默认 true） */
  enableFrontendRender?: boolean;
  /** 是否高亮对话引号（“...” / 「...」 / "..."）提升长篇文字游戏可扫读性 */
  highlightDialogue?: boolean;
  /** 关联消息 ID 与斜杠上下文（供前端卡片按钮调用 TavernHelper） */
  messageId?: string;
  slashContext?: SlashCommandContext;
  /** 强制紧凑型样式（用于 reasoning 等小区域） */
  compact?: boolean;
  className?: string;
}

function preprocess(input: string): string {
  if (!input) return input;
  return input.replace(/\r\n/g, "\n");
}

const DIALOGUE_RE = /(“[^”\n]+”|「[^」\n]+」|『[^』\n]+』|"[^"\n]{2,}")/g;

/** 仅对纯文本节点做对话引号高亮，绝不触碰代码块、HTML 属性或链接 */
function highlightDialogueText(text: string): ReactNode {
  if (!text || !/[“「『"]/.test(text)) return text;
  const parts = text.split(DIALOGUE_RE);
  if (parts.length <= 1) return text;
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <span key={i} className="rp-dialogue">
        {part}
      </span>
    ) : (
      part
    ),
  );
}

function decorateChildrenWithDialogue(children: ReactNode): ReactNode {
  return Children.map(children, (child) => {
    if (typeof child === "string") {
      return highlightDialogueText(child);
    }
    if (isValidElement<{ children?: ReactNode }>(child)) {
      const tag = typeof child.type === "string" ? child.type : "";
      if (tag === "code" || tag === "pre" || tag === "a" || tag === "em") {
        return child;
      }
      if (child.props && child.props.children !== undefined) {
        return cloneElement(child, undefined, decorateChildrenWithDialogue(child.props.children));
      }
    }
    return child;
  });
}

function createMarkdownComponents(enableDialogueHighlight: boolean): Components {
  return {
    p({ children, ...rest }) {
      return (
        <p {...rest}>
          {enableDialogueHighlight ? decorateChildrenWithDialogue(children) : children}
        </p>
      );
    },
    li({ children, ...rest }) {
      return (
        <li {...rest}>
          {enableDialogueHighlight ? decorateChildrenWithDialogue(children) : children}
        </li>
      );
    },
    a({ href, children, ...rest }) {
      return (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="text-primary underline underline-offset-4 hover:text-primary/80"
          {...rest}
        >
          {children}
        </a>
      );
    },
    code({ className, children, ...rest }) {
      const isBlock = /\blanguage-/.test(className ?? "");
      if (isBlock) {
        return (
          <code className={cn("font-mono text-[13px]", className)} {...rest}>
            {children}
          </code>
        );
      }
      return (
        <code
          className="rounded bg-muted/80 text-foreground px-1.5 py-0.5 text-[0.86em] font-mono break-words"
          {...rest}
        >
          {children}
        </code>
      );
    },
    pre({ children, ...rest }) {
      return (
        <pre
          className="my-3 overflow-x-auto rounded-lg border border-border bg-muted/40 px-4 py-3 text-xs leading-relaxed"
          {...rest}
        >
          {children}
        </pre>
      );
    },
    table({ children, ...rest }) {
      return (
        <div className="my-3 overflow-x-auto rounded-lg border border-border">
          <table className="min-w-full text-[0.88em]" {...rest}>
            {children}
          </table>
        </div>
      );
    },
    thead({ children, ...rest }) {
      return (
        <thead className="bg-muted/50 text-foreground" {...rest}>
          {children}
        </thead>
      );
    },
    th({ children, ...rest }) {
      return (
        <th className="px-3 py-1.5 text-left font-medium border-b border-border" {...rest}>
          {children}
        </th>
      );
    },
    td({ children, ...rest }) {
      return (
        <td className="px-3 py-1.5 border-b border-border/50" {...rest}>
          {children}
        </td>
      );
    },
    blockquote({ children, ...rest }) {
      return (
        <blockquote
          className="my-3 border-l-2 border-primary/50 bg-primary/[0.04] rounded-r-lg pl-4 pr-3 py-2 italic text-muted-foreground"
          {...rest}
        >
          {enableDialogueHighlight ? decorateChildrenWithDialogue(children) : children}
        </blockquote>
      );
    },
    hr() {
      return <hr className="my-5 border-border/60" />;
    },
    ul({ children, ...rest }) {
      return (
        <ul className="my-2.5 ml-5 list-disc space-y-1" {...rest}>
          {children}
        </ul>
      );
    },
    ol({ children, ...rest }) {
      return (
        <ol className="my-2.5 ml-5 list-decimal space-y-1" {...rest}>
          {children}
        </ol>
      );
    },
    h1({ children, ...rest }) {
      return (
        <h1 className="mt-4 mb-2 text-[1.26em] font-semibold tracking-tight" {...rest}>
          {children}
        </h1>
      );
    },
    h2({ children, ...rest }) {
      return (
        <h2 className="mt-3.5 mb-1.5 text-[1.15em] font-semibold tracking-tight" {...rest}>
          {children}
        </h2>
      );
    },
    h3({ children, ...rest }) {
      return (
        <h3 className="mt-3 mb-1.5 text-[1.06em] font-semibold" {...rest}>
          {children}
        </h3>
      );
    },
    img({ alt, src, ...rest }) {
      if (!src) return null;
      // eslint-disable-next-line @next/next/no-img-element
      return (
        <img
          alt={alt ?? ""}
          src={typeof src === "string" ? src : undefined}
          className="my-3 max-w-full rounded-xl border border-border shadow-sm"
          loading="lazy"
          {...rest}
        />
      );
    },
  };
}

const COMPONENTS_PLAIN = createMarkdownComponents(false);
const COMPONENTS_DIALOGUE = createMarkdownComponents(true);

function MarkdownRendererInner({
  content,
  allowHtml = true,
  enableFrontendRender = true,
  highlightDialogue = false,
  messageId,
  slashContext,
  compact = false,
  className,
}: MarkdownRendererProps) {
  const text = preprocess(content);
  const remarkPlugins = [remarkGfm, remarkBreaks, remarkMath];
  const rehypePlugins = allowHtml ? [rehypeRaw, rehypeKatex] : [rehypeKatex];

  const segments = splitFrontendHtmlSegments(text, enableFrontendRender && !compact);
  const activeComponents = !compact && highlightDialogue ? COMPONENTS_DIALOGUE : COMPONENTS_PLAIN;

  return (
    <div
      className={cn(
        "markdown-body break-words",
        compact
          ? "text-xs leading-relaxed [&>p]:my-1 [&>p:first-child]:mt-0 [&>p:last-child]:mb-0"
          : "rp-prose",
        className,
      )}
    >
      {segments.map((seg, i) =>
        seg.type === "html" ? (
          <FrontendHtmlBlock
            key={`html-${i}`}
            html={seg.content}
            messageId={messageId}
            slashContext={slashContext}
          />
        ) : (
          <ReactMarkdown
            key={`md-${i}`}
            remarkPlugins={remarkPlugins}
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            rehypePlugins={rehypePlugins as any}
            components={activeComponents}
          >
            {seg.content}
          </ReactMarkdown>
        ),
      )}
    </div>
  );
}

export const MarkdownRenderer = memo(MarkdownRendererInner);
