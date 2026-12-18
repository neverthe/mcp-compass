#!/usr/bin/env node
/**
 * mcp-compass — 币市罗盘 MCP server（stdio）
 *
 * 暴露三个只读工具：
 *   get_signal           13 指标加权打分 + 综合方向 + 理由/风险
 *   get_market_snapshot  价格 / 24h 涨跌 / 资金费率 / 持仓量 / 恐贪指数
 *   search_education     BM25 检索《合约投教库》22 个知识块
 *
 * 注意：stdout 是 MCP 协议通道，日志一律走 stderr。
 */
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod';

import { getSignal } from './tools/signal.js';
import { getMarketSnapshot } from './tools/market.js';
import { searchEducation } from './tools/education.js';
import { chunkCount } from './lib/rag.js';

serveStdio(() => {
  const server = new McpServer(
    { name: 'mcp-compass', version: '1.0.0' },
    {
      instructions:
        'Crypto perpetual futures toolkit. Use get_market_snapshot for raw numbers (price, funding, open interest, fear & greed), ' +
        'get_signal for a weighted multi-indicator verdict with reasons and risks, and search_education for contract mechanics / indicator / risk-management concepts. ' +
        'Data is read-only and public (no API key needed). Always quote the numbers returned instead of inventing them.',
    },
  );

  server.registerTool(
    'get_signal',
    {
      title: 'Get weighted trading signal',
      description:
        'Score a USDT-margined perpetual futures pair across 13 indicators (trend, momentum, capital flow, sentiment, volatility) ' +
        'and get one weighted verdict in [-100, 100] plus the top supporting reasons and the most likely risks. ' +
        'Use this when the user asks "can I long/short X now", "what is the trend", or wants a directional read rather than raw numbers. ' +
        'Returns: overall (bull|bear|neutral), overallScore, verdict, action, reasons[], risks[], conflicts[], flowSummary, sentimentSummary. ' +
        'Note: a score is a structured second opinion, not investment advice; confidence is not win rate.',
      inputSchema: z.object({
        symbol: z
          .string()
          .describe('USDT-margined perpetual symbol in upper case, e.g. BTCUSDT, ETHUSDT, SOLUSDT'),
        interval: z
          .enum(['1h', '4h', '1d'])
          .default('1h')
          .describe('Analysis timeframe. 1h for intraday, 4h for swing, 1d for trend structure'),
      }),
    },
    async (args) => getSignal(args),
  );

  server.registerTool(
    'get_market_snapshot',
    {
      title: 'Get market snapshot',
      description:
        'Fetch a compact snapshot of one perpetual pair: last price, 24h change, 24h high/low, 24h quote volume, ' +
        'funding rate (with interval, annualized and who pays), open interest (notional + 1h change) and the Fear & Greed index. ' +
        'Use this for factual questions like "BTC price now", "how much is funding", "is open interest rising". ' +
        'Returns: price, change24hPct, funding{ratePct,intervalHours,annualizedPct,payer}, openInterest{notionalUsd,change1hPct}, fearGreed{value,classification}. ' +
        'All values are live from Binance USDT-M futures (fear & greed from alternative.me); none of them are estimated.',
      inputSchema: z.object({
        symbol: z.string().describe('USDT-margined perpetual symbol in upper case, e.g. BTCUSDT'),
      }),
    },
    async (args) => getMarketSnapshot(args),
  );

  server.registerTool(
    'search_education',
    {
      title: 'Search contract trading knowledge base',
      description:
        'Search a curated knowledge base of 22 contract-trading topics (leverage & margin modes, liquidation price formula, maintenance margin, ' +
        'funding rate mechanics, open interest quadrants, long/short ratio, MA/RSI/MACD/BOLL/ATR, volume-price, fear & greed, support & resistance, ' +
        'position sizing, risk/reward, drawdown control, common fatal mistakes, slippage & wicks) using BM25 over Chinese and English text. ' +
        'Use this when the user asks how something works, what a formula is, or how to interpret an indicator, BEFORE answering from memory. ' +
        'Returns: hits[] with title, source, relevance score and the original text; hitCount = 0 means the question is unrelated to this knowledge base ' +
        '(answer from general knowledge instead of pretending the document said something).',
      inputSchema: z.object({
        query: z
          .string()
          .describe('Natural-language question or keywords, e.g. "强平价怎么算", "funding rate cost", "RSI overbought"'),
        topK: z
          .number()
          .int()
          .min(1)
          .max(5)
          .default(3)
          .describe('How many passages to return (1-5, default 3). Increase to 5 when the first result misses.'),
      }),
    },
    async (args) => searchEducation(args),
  );

  console.error(`[mcp-compass] ready · 3 tools · ${chunkCount()} knowledge chunks`);
  return server;
});
