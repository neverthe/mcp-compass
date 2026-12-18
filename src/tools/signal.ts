/**
 * get_signal：13 指标加权打分 + 综合方向 + 理由/风险
 *
 * 直接复用 xcx 的 signals.ts（纯函数），保证 MCP 入口和线上小程序得出同一个分数。
 */
import { fetchFuturesData, fetchFearGreed, fetchKlines, type Interval } from '../lib/binance.js';
import { analyzeSignals } from '../lib/signals.js';
import { assertSymbol, failure, ok, type ToolResult } from '../lib/errors.js';

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

export async function getSignal(args: { symbol: string; interval: Interval }): Promise<ToolResult> {
  try {
    const symbol = assertSymbol(args.symbol);
    const interval = args.interval;

    const data = await fetchFuturesData(symbol, interval);
    const [fearGreed, dailyKlines] = await Promise.all([
      fetchFearGreed().catch(() => null),
      fetchKlines(symbol, '1d', 300).catch(() => []),
    ]);

    const s = analyzeSignals({ ...data, fearGreed, interval, dailyKlines });

    // 只挑与综合方向一致的信号作为「理由」，最多 4 条，避免把 14 条全塞给模型
    const reasons = s.signals
      .filter((i) => i.bias === s.overall)
      .slice(0, 4)
      .map((i) => ({ label: i.label, value: i.value, basis: i.basis, note: clip(i.note, 160) }));

    // 反向信号即最可能错的地方，作为风险提示交给模型
    const conflicts = s.signals
      .filter((i) => i.bias !== 'neutral' && i.bias !== s.overall)
      .slice(0, 3)
      .map((i) => ({ label: i.label, value: i.value, note: clip(i.note, 120) }));

    const risks = conflicts.map((c) => `${c.label} ${c.value}（与综合方向相反）`);
    if (s.resonance) risks.push(s.resonance);
    if (!risks.length) {
      risks.push('各维度方向基本一致；主要风险来自突发消息、流动性与插针滑点，而非技术面分歧');
    }

    return ok(
      {
        tool: 'get_signal',
        symbol,
        interval,
        price: data.ticker.lastPrice,
        change24hPct: Number(data.ticker.priceChangePercent.toFixed(2)),
        overall: s.overall,
        overallScore: Math.round(s.overallScore),
        verdict: s.overallText,
        action: s.action,
        reasons,
        risks,
        conflicts,
        flowSummary: s.flowSummary,
        sentimentSummary: s.sentimentSummary,
        indicatorCount: s.signals.length,
        updatedAt: new Date().toISOString(),
      },
      [
        `${symbol} ${interval} 综合评分 ${Math.round(s.overallScore)}（${s.overall === 'bull' ? '偏多' : s.overall === 'bear' ? '偏空' : '中性'}）`,
        `价格 ${data.ticker.lastPrice}，24h ${data.ticker.priceChangePercent.toFixed(2)}%`,
        s.overallText,
        `风险：${risks.join('；')}`,
      ].join('\n'),
    );
  } catch (e) {
    return failure(e);
  }
}
