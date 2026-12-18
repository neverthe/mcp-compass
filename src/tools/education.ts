/**
 * search_education：BM25 检索《合约投教库》22 个知识块
 *
 * 返回空结果是正常情况（问题与交易知识无关），不要当错误处理。
 */
import { searchRag, chunkCount } from '../lib/rag.js';
import { ToolError, failure, ok, type ToolResult } from '../lib/errors.js';

export async function searchEducation(args: { query: string; topK?: number }): Promise<ToolResult> {
  try {
    const query = String(args.query ?? '').trim();
    if (query.length < 2) {
      throw new ToolError('INVALID_ARGUMENT', 'query 太短，无法检索', '至少输入 2 个字符，如「强平价怎么算」');
    }
    if (query.length > 300) {
      throw new ToolError('INVALID_ARGUMENT', 'query 过长（上限 300 字）', '只保留核心问题即可');
    }

    const topK = Math.min(Math.max(args.topK ?? 3, 1), 5);
    const hits = searchRag(query, topK);

    if (!hits.length) {
      return ok(
        {
          tool: 'search_education',
          query,
          hitCount: 0,
          hits: [],
          note: `知识库（${chunkCount()} 个知识块）中没有与该问题直接相关的内容。这通常意味着问题不属于合约机制/指标/风控范畴，请用你的通用知识回答，或让用户换个问法。`,
        },
        `没有检索到相关片段（共 ${chunkCount()} 个知识块）。该问题可能不属于合约机制/指标/风控范畴。`,
      );
    }

    return ok(
      {
        tool: 'search_education',
        query,
        hitCount: hits.length,
        hits: hits.map((h) => ({
          title: h.title,
          source: h.source,
          score: h.score,
          text: h.text,
        })),
        note: '以下是知识库原文片段，回答时以这些内容为准；片段之间如有冲突，以标题更贴近问题的为准。',
      },
      hits.map((h, i) => `[${i + 1}] ${h.title}（相关度 ${h.score}）\n${h.text}`).join('\n\n'),
    );
  } catch (e) {
    return failure(e);
  }
}
