/**
 * get_market_snapshot：价格 / 24h 涨跌 / 资金费率 / 持仓量 / 恐贪指数
 *
 * 只取「一眼判断环境」的字段，不做打分——打分是 get_signal 的职责。
 */
import { fetchFuturesData, fetchFearGreed } from '../lib/binance.js';
import { assertSymbol, failure, ok, type ToolResult } from '../lib/errors.js';

export async function getMarketSnapshot(args: { symbol: string }): Promise<ToolResult> {
  try {
    const symbol = assertSymbol(args.symbol);
    const data = await fetchFuturesData(symbol, '1h');
    const fearGreed = await fetchFearGreed().catch(() => null);

    const { ticker, funding, oiHist } = data;

    // 持仓量：取 1h 粒度最后两点算 1h 变化（拿不到历史就只给绝对值）
    const lastOi = oiHist.length ? oiHist[oiHist.length - 1] : null;
    const prevOi = oiHist.length > 1 ? oiHist[oiHist.length - 2] : null;
    const oiChange1hPct =
      lastOi && prevOi && prevOi.notional > 0
        ? Number((((lastOi.notional - prevOi.notional) / prevOi.notional) * 100).toFixed(2))
        : null;

    const fundingRatePct = Number((funding.fundingRate * 100).toFixed(4));
    const annualizedPct = Number(
      (funding.fundingRate * (24 / funding.fundingIntervalHours) * 365 * 100).toFixed(1),
    );

    return ok(
      {
        tool: 'get_market_snapshot',
        symbol,
        price: ticker.lastPrice,
        change24hPct: Number(ticker.priceChangePercent.toFixed(2)),
        high24h: ticker.highPrice,
        low24h: ticker.lowPrice,
        quoteVolume24hUsd: Math.round(ticker.quoteVolume),
        funding: {
          ratePct: fundingRatePct,
          intervalHours: funding.fundingIntervalHours,
          annualizedPct,
          nextFundingTime: new Date(funding.nextFundingTime).toISOString(),
          /** 正数=多头付费，负数=空头付费 */
          payer: fundingRatePct >= 0 ? 'longs' : 'shorts',
          markPrice: funding.markPrice,
        },
        openInterest: {
          notionalUsd: lastOi ? Math.round(lastOi.notional) : null,
          change1hPct: oiChange1hPct,
        },
        fearGreed: fearGreed
          ? { value: fearGreed.value, classification: fearGreed.classification }
          : null,
        updatedAt: new Date().toISOString(),
      },
      [
        `${symbol} ${ticker.lastPrice}（24h ${ticker.priceChangePercent.toFixed(2)}%）`,
        `资金费率 ${fundingRatePct}% / ${funding.fundingIntervalHours}h，${fundingRatePct >= 0 ? '多头付费' : '空头付费'}，年化约 ${annualizedPct}%`,
        lastOi ? `持仓量 $${Math.round(lastOi.notional).toLocaleString()}${oiChange1hPct === null ? '' : `，1h ${oiChange1hPct}%`}` : '持仓量不可用',
        fearGreed ? `恐贪指数 ${fearGreed.value}（${fearGreed.classification}）` : '恐贪指数不可用',
      ].join('\n'),
    );
  } catch (e) {
    return failure(e);
  }
}
