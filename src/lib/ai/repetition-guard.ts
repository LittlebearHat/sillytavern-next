/**
 * 运行时流式复读死循环检测器
 *
 * 针对量化本地模型（如 Qwen Q4_K_M / Llama）偶尔在短对话乒乓中陷入
 * `"你问了" / "我没问"` 式无限循环的问题，实时检测连续周期性重复并及时止损。
 * 保守阈值设计：仅在出现 >= 6 次连续短周期重复（或单短行连续重复 >= 6 次）时触发，
 * 绝不误伤正常文学排比、状态栏标签或对话。
 */
export interface RepetitionCheckResult {
  loopDetected: boolean;
  /** 检测到死循环时，建议截断保留的安全正文长度 */
  safeLength?: number;
  /** 重复的典型片段（用于日志/提示） */
  sample?: string;
}

/** 归一化一行文本用于周期比较（忽略首尾空白与引号差异） */
function normUnit(s: string): string {
  return s
    .trim()
    .replace(/^[“”"'「」『』\s]+|[“”"'「」『』\s]+$/g, "")
    .replace(/\s+/g, " ");
}

export function detectStreamingRepetitionLoop(fullText: string): RepetitionCheckResult {
  if (fullText.length < 64) return { loopDetected: false };

  // 1) 行级短周期检测（捕获 "你问了" / "我没问" / "你问了" / "我没问" 等 1~4 行周期重复）
  const rawLines = fullText.split("\n");
  const nonEmpty: Array<{ norm: string; endCharIdx: number; startCharIdx: number }> = [];
  let cursor = 0;
  for (const line of rawLines) {
    const start = cursor;
    const end = cursor + line.length;
    cursor = end + 1;
    const n = normUnit(line);
    if (n.length >= 2) {
      nonEmpty.push({ norm: n, startCharIdx: start, endCharIdx: end });
    }
  }

  const total = nonEmpty.length;
  if (total >= 8) {
    // 检查周期 p = 1, 2, 3, 4
    for (let period = 1; period <= 4; period++) {
      const minRepeats = period === 1 ? 6 : 5;
      const needed = period * minRepeats;
      if (total < needed) continue;

      const tailStart = total - needed;
      // 仅针对较短对话/短句周期（避免误判结构化 HTML 表格）
      let maxUnitLen = 0;
      for (let k = 0; k < period; k++) {
        maxUnitLen = Math.max(maxUnitLen, nonEmpty[tailStart + k].norm.length);
      }
      if (maxUnitLen > 48) continue;

      // 跳过 XML/HTML/Markdown 代码结构行
      const looksLikeMarkup = nonEmpty
        .slice(tailStart, tailStart + period)
        .some((u) => /^<|^```|^\|/.test(u.norm));
      if (looksLikeMarkup) continue;

      let matched = true;
      for (let i = period; i < needed; i++) {
        if (nonEmpty[tailStart + i].norm !== nonEmpty[tailStart + (i % period)].norm) {
          matched = false;
          break;
        }
      }

      if (matched) {
        // 向前追溯这个循环最初开始的位置，仅保留循环前的正常剧情 + 最多 1 轮原始对话
        let loopOrigin = tailStart;
        while (
          loopOrigin >= period &&
          nonEmpty[loopOrigin - period].norm === nonEmpty[tailStart + ((loopOrigin - period - tailStart) % period + period) % period].norm
        ) {
          loopOrigin -= period;
        }
        const keepUntilIdx = Math.min(total - 1, loopOrigin + period - 1);
        const safeLength = nonEmpty[keepUntilIdx].endCharIdx;
        const sample = nonEmpty
          .slice(tailStart, tailStart + period)
          .map((u) => u.norm)
          .join(" / ");
        return { loopDetected: true, safeLength, sample };
      }
    }
  }

  // 2) 字符级单行内无缝重复检测（如 "你问了我没问你问了我没问..." 连续 7 次以上）
  const tailSlice = fullText.slice(-360);
  const charLoopMatch = tailSlice.match(/([^\s<>`]{3,28}?)\1{6,}$/);
  if (charLoopMatch && charLoopMatch[1]) {
    const pattern = charLoopMatch[1];
    // 排除纯标点/分隔线（如 "——————" 或 "……"）
    if (!/^[\p{P}\p{S}\s]+$/u.test(pattern)) {
      const matchStartInTail = tailSlice.length - charLoopMatch[0].length;
      const safeLength = fullText.length - tailSlice.length + matchStartInTail + pattern.length;
      return { loopDetected: true, safeLength, sample: pattern };
    }
  }

  return { loopDetected: false };
}
