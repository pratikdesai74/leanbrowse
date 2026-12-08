import { getEncoding, type Tiktoken } from 'js-tiktoken';

/**
 * Token counting. We use the o200k_base BPE as a model-neutral approximation:
 * exact counts differ per model, but the ratio between two outputs is stable,
 * which is what budgets and benchmarks need.
 */
let enc: Tiktoken | undefined;

export function countTokens(text: string): number {
  if (!text) return 0;
  enc ??= getEncoding('o200k_base');
  return enc.encode(text).length;
}

/** Cheap estimate for hot loops (greedy packing). Slightly pessimistic. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.6) + 1;
}

/** Truncate text to at most `maxTokens`, cutting on a line boundary when possible. */
export function truncateToTokens(text: string, maxTokens: number): { text: string; truncated: boolean } {
  if (countTokens(text) <= maxTokens) return { text, truncated: false };
  const lines = text.split('\n');
  const out: string[] = [];
  let used = 0;
  for (const line of lines) {
    const t = countTokens(line + '\n');
    if (used + t > maxTokens) break;
    out.push(line);
    used += t;
  }
  return { text: out.join('\n'), truncated: true };
}
