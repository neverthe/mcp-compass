/**
 * BM25 检索（移植自 xcx/api/rag.js，逻辑保持一致，仅改成 TS + 本地 json 读取）
 *
 * 为什么复用而不是重写：MCP 版和线上小程序必须给出同一套检索结果，
 * 否则「同一个问题两个入口答案不一致」，作品演示时会很难解释。
 * 差异只在加载路径：这里从 src/data/rag-data.json 读（构建时复制到 dist/data）。
 */
import { readFileSync } from 'node:fs';

export interface RagChunk {
  title: string;
  source: string;
  text: string;
}

export interface RagHit extends RagChunk {
  score: number;
}

interface Doc extends RagChunk {
  i: number;
  grams: string[];
  freq: Map<string, number>;
}

interface Index {
  docs: Doc[];
  df: Map<string, number>;
  N: number;
  avgdl: number;
}

/** 相关性阈值：低于该分数视为与本知识库无关（寒暄、纯行情问题） */
const MIN_SCORE = 8;
/** 相对阈值：只保留与最高分相差不超过约 2.2 倍的片段 */
const RELATIVE_CUT = 0.45;

let index: Index | null = null;

/** 字符 n-gram：去掉标点后拆 bigram + 单字（无分词器场景下处理中文的常见做法） */
function tokenize(s: string): string[] {
  const t = String(s || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
  const grams: string[] = [];
  for (let i = 0; i < t.length - 1; i++) grams.push(t.slice(i, i + 2));
  for (const c of t) grams.push(c);
  return grams;
}

function buildIndex(): Index {
  if (index) return index;
  const chunks: RagChunk[] = JSON.parse(
    readFileSync(new URL('../data/rag-data.json', import.meta.url), 'utf8'),
  );

  const docs: Doc[] = chunks.map((c, i) => {
    // 标题重复一次：BM25 没有字段权重，靠重复标题提升「标题命中」的权重
    const grams = tokenize([c.title, c.title, c.text].join(' '));
    const freq = new Map<string, number>();
    for (const g of grams) freq.set(g, (freq.get(g) || 0) + 1);
    return { i, ...c, grams, freq };
  });

  const df = new Map<string, number>();
  for (const d of docs) for (const g of d.freq.keys()) df.set(g, (df.get(g) || 0) + 1);

  const N = docs.length;
  const avgdl = docs.reduce((a, d) => a + d.grams.length, 0) / N;
  index = { docs, df, N, avgdl };
  return index;
}

function bm25Score(query: string, doc: Doc, idx: Index): number {
  const k1 = 1.5;
  const b = 0.75;
  let score = 0;
  for (const g of tokenize(query)) {
    const d = idx.df.get(g);
    if (!d) continue;
    const f = doc.freq.get(g) || 0;
    const idf = Math.log(1 + (idx.N - d + 0.5) / (d + 0.5));
    score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (doc.grams.length / idx.avgdl))));
  }
  return score;
}

/**
 * 检索 top-k 相关片段。
 * 返回空数组 = 问题与交易知识库无关（寒暄/纯行情/无关话题），调用方应如实告诉模型「没有资料」。
 */
export function searchRag(query: string, k = 3): RagHit[] {
  const idx = buildIndex();
  const scored = idx.docs
    .map((d) => ({ d, s: bm25Score(query, d, idx) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s);

  if (!scored.length || scored[0]!.s < MIN_SCORE) return [];
  const cut = Math.max(MIN_SCORE, scored[0]!.s * RELATIVE_CUT);
  return scored
    .filter((x) => x.s >= cut)
    .slice(0, k)
    .map((x) => ({ title: x.d.title, source: x.d.source, text: x.d.text, score: Math.round(x.s * 100) / 100 }));
}

/** 知识库块数（给 health / README 用） */
export function chunkCount(): number {
  return buildIndex().N;
}
