/**
 * Binance 公开 API 封装（无需 API Key）
 *
 * 生产环境默认走同源反代 /api/bn（api/bn/[...path].js，Vercel 函数转发到 Binance），
 * 浏览器不再直连 Binance，避免用户 IP 被封；本地 dev 直连。
 * 可用 VITE_FAPI_BASE 覆盖（例如改用 Cloudflare Worker：binance-proxy.js）。
 *
 * 429 = 请求频率超限（weight 用完，可退避重试）；418 = IP 已被封禁
 * （响应头 retry-after 给出解封秒数，重试只会加重惩罚，直接失败更快）。
 */

/**
 * MCP 版差异（相对 xcx 前端版本）：
 *   前端有页面 origin，可以直接写相对路径 /api/bn；stdio 进程没有 origin，
 *   所以这里必须用绝对地址。
 *   默认直连官方 Binance；国内直连不通时，在本地 .env 里配置 COMPASS_FAPI_BASE
 *   指向自建反代。反代地址不写进仓库——公开后容易被他人的脚本白嫖带宽。
 *   一旦配置了反代，反代失败（网络异常 / 403 / 451 / 5xx）会自动切回直连兜底。
 */
const DIRECT_FAPI = 'https://fapi.binance.com';
const PRIMARY_FAPI = (process.env.COMPASS_FAPI_BASE?.trim() || DIRECT_FAPI).replace(/\/+$/, '');
const FALLBACK_FAPI = PRIMARY_FAPI === DIRECT_FAPI ? '' : DIRECT_FAPI;
const FAPI = PRIMARY_FAPI;

/** Binance 限流/封禁错误：上层可据此提示「稍后再试」而不是暴露状态码 */
export class BinanceRateLimitError extends Error {}

/** Node 的 fetch 类型把 json() 标为 unknown（前端 DOM 类型是 any），这里集中收口 */
async function readJson(res: Response): Promise<any> {
  return res.json();
}

/** 配置了反代时，主通道失败就换直连（未配置反代则没有可换的地址） */
function swapBase(url: string): string | null {
  if (!FALLBACK_FAPI || !url.startsWith(PRIMARY_FAPI)) return null;
  return FALLBACK_FAPI + url.slice(PRIMARY_FAPI.length);
}

/** 带重试退避的 fetch：仅对 429 和网络抖动重试，418 立即失败；反代不可用时切直连兜底 */
async function fetchWithRetry(url: string, retries = 2): Promise<Response> {
  let lastErr: unknown;
  let current = url;
  let swapped = false;
  for (let i = 0; i <= retries; i++) {
    let res: Response;
    try {
      res = await fetch(current);
    } catch (e) {
      // 网络抖动（手机切网/WebView 抖动）：短暂等待后重试
      lastErr = e;
      const alt = swapped ? null : swapBase(current);
      if (alt) {
        current = alt;
        swapped = true;
        continue;
      }
      await new Promise((r) => setTimeout(r, 600 * (i + 1)));
      continue;
    }
    // 反代自身挂了（5xx）或被中间层拦（403/451）：切直连再试一次
    if (!swapped && (res.status === 403 || res.status === 451 || res.status >= 500)) {
      const alt = swapBase(current);
      if (alt) {
        current = alt;
        swapped = true;
        continue;
      }
    }
    if (res.status === 418) {
      // 已被封禁：重试只会叠加权重、延长封禁，这里直接失败
      const sec = Number(res.headers.get('retry-after') ?? 0);
      throw new BinanceRateLimitError(
        sec > 0
          ? `Binance 限流封禁中，约 ${Math.ceil(sec / 60)} 分钟后恢复，请稍后再试`
          : 'Binance 限流封禁中，请稍后再试',
      );
    }
    if (res.status === 429 && i < retries) {
      // 权重超限：指数退避后重试
      await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
      continue;
    }
    return res;
  }
  if (lastErr) throw lastErr;
  return fetch(current); // 最后一次原样返回（让上层按 status 报错）
}

export interface KlineItem {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  quoteVolume: number;
}

export interface Ticker24h {
  symbol: string;
  priceChange: number;
  priceChangePercent: number;
  lastPrice: number;
  highPrice: number;
  lowPrice: number;
  volume: number;
  quoteVolume: number;
}

export interface FundingRate {
  symbol: string;
  fundingRate: number;
  nextFundingTime: number;
  markPrice: number;
  indexPrice: number;
  /** 实际结算间隔（小时），来自官方 /fapi/v1/fundingInfo（未列出的默认 8h） */
  fundingIntervalHours: number;
}

/** OI 历史点（sumOpenInterest 为合约张数，notional 为名义价值） */
export interface OiHistPoint {
  openInterest: number;
  notional: number;
  time: number;
}

/** 多空比通用结构（账户/持仓口径共用） */
export interface AccountRatio {
  longShortRatio: number;
  longAccount: number; // 多头占比 0~1
  shortAccount: number;
  time: number;
}

/** 主动买卖比（taker） */
export interface TakerRatio {
  buySellRatio: number;
  buyVol: number;
  sellVol: number;
  time: number;
}

export interface OpenInterest {
  symbol: string;
  openInterest: number;
  time: number;
}

/**
 * 获取 K 线数据
 */
export async function fetchKlines(
  symbol: string,
  interval: string,
  limit = 100,
): Promise<KlineItem[]> {
  const url = `${FAPI}/fapi/v1/klines?symbol=${symbol.toUpperCase()}&interval=${interval}&limit=${limit}`;
  const res = await fetchWithRetry(url);
  if (!res.ok) throw new Error(`K线获取失败: ${res.status}`);
  const data = await readJson(res);
  return data.map((k: any[]) => ({
    time: k[0] / 1000,
    open: Number(k[1]),
    high: Number(k[2]),
    low: Number(k[3]),
    close: Number(k[4]),
    volume: Number(k[5]),
    quoteVolume: Number(k[7]),
  }));
}

/**
 * 获取 24h 行情
 */
export async function fetchTicker24h(symbol: string): Promise<Ticker24h> {
  const url = `${FAPI}/fapi/v1/ticker/24hr?symbol=${symbol.toUpperCase()}`;
  const res = await fetchWithRetry(url);
  if (!res.ok) throw new Error(`行情获取失败: ${res.status}`);
  const d = await readJson(res);
  return {
    symbol: d.symbol,
    priceChange: Number(d.priceChange),
    priceChangePercent: Number(d.priceChangePercent),
    lastPrice: Number(d.lastPrice),
    highPrice: Number(d.highPrice),
    lowPrice: Number(d.lowPrice),
    volume: Number(d.volume),
    quoteVolume: Number(d.quoteVolume),
  };
}

/**
 * fundingInfo 缓存：symbol → 结算间隔（小时）
 * Binance 只有部分币种是非默认间隔（1h/2h/4h…），未列出的默认 8h（如 BTC/ETH）
 */
let fundingIntervalsCache: Map<string, number> | null = null;
async function getFundingIntervals(): Promise<Map<string, number>> {
  if (fundingIntervalsCache) return fundingIntervalsCache;
  const map = new Map<string, number>();
  try {
    const res = await fetchWithRetry(`${FAPI}/fapi/v1/fundingInfo`);
    if (res.ok) {
      const list: any[] = await readJson(res);
      for (const d of list) {
        // 注意：官方字段名是 fundingIntervalHours（不是 fundingIntervals）
        const h = Number(d.fundingIntervalHours ?? d.fundingIntervals);
        if (d.symbol && h > 0) map.set(d.symbol, h);
      }
    }
  } catch { /* 拉取失败则全部按默认 8h */ }
  fundingIntervalsCache = map;
  return map;
}

/**
 * 获取最新资金费率；结算间隔以官方 /fapi/v1/fundingInfo 为准（默认 8h）
 */
export async function fetchFundingRate(symbol: string): Promise<FundingRate> {
  const url = `${FAPI}/fapi/v1/premiumIndex?symbol=${symbol.toUpperCase()}`;
  const res = await fetchWithRetry(url);
  if (!res.ok) throw new Error(`资金费率获取失败: ${res.status}`);
  const d = await readJson(res);
  const nextMs = Number(d.nextFundingTime) ?? 0;
  const intervals = await getFundingIntervals();
  const fundingIntervalHours = intervals.get(d.symbol) ?? 8;
  return {
    symbol: d.symbol,
    fundingRate: Number(d.lastFundingRate),
    nextFundingTime: nextMs,
    markPrice: Number(d.markPrice),
    indexPrice: Number(d.indexPrice),
    fundingIntervalHours,
  };
}

/**
 * 获取 OI 历史（默认 1h 粒度 25 点 = 约 24h 变化）
 */
export async function fetchOpenInterestHist(
  symbol: string,
  period = '1h',
  limit = 25,
): Promise<OiHistPoint[]> {
  const url = `${FAPI}/futures/data/openInterestHist?symbol=${symbol.toUpperCase()}&period=${period}&limit=${limit}`;
  const res = await fetchWithRetry(url);
  if (!res.ok) throw new Error(`OI历史获取失败: ${res.status}`);
  const data = await readJson(res);
  if (!Array.isArray(data) || !data.length) throw new Error('OI历史数据为空');
  return data.map((d: any) => ({
    openInterest: Number(d.sumOpenInterest),
    notional: Number(d.sumOpenInterestValue),
    time: Number(d.timestamp),
  }));
}

/**
 * 大户持仓多空比（持仓口径，含金量高于账户口径）
 */
export async function fetchTopPositionRatio(
  symbol: string,
  period = '1h',
): Promise<AccountRatio> {
  const url = `${FAPI}/futures/data/topLongShortPositionRatio?symbol=${symbol.toUpperCase()}&period=${period}&limit=1`;
  const res = await fetchWithRetry(url);
  if (!res.ok) throw new Error(`大户持仓比获取失败: ${res.status}`);
  const data = await readJson(res);
  if (!data.length) throw new Error('大户持仓比数据为空');
  const d = data[data.length - 1];
  return {
    longShortRatio: Number(d.longShortRatio),
    longAccount: Number(d.longAccount),
    shortAccount: Number(d.shortAccount),
    time: Number(d.timestamp),
  };
}

/**
 * 全体账户多空比（散户口径，做反向/背离参照）
 */
export async function fetchGlobalAccountRatio(
  symbol: string,
  period = '1h',
): Promise<AccountRatio> {
  const url = `${FAPI}/futures/data/globalLongShortAccountRatio?symbol=${symbol.toUpperCase()}&period=${period}&limit=1`;
  const res = await fetchWithRetry(url);
  if (!res.ok) throw new Error(`散户多空比获取失败: ${res.status}`);
  const data = await readJson(res);
  if (!data.length) throw new Error('散户多空比数据为空');
  const d = data[data.length - 1];
  return {
    longShortRatio: Number(d.longShortRatio),
    longAccount: Number(d.longAccount),
    shortAccount: Number(d.shortAccount),
    time: Number(d.timestamp),
  };
}

/**
 * 主动买卖比（taker buy/sell，真实成交方向）
 */
export async function fetchTakerRatio(
  symbol: string,
  period = '1h',
): Promise<TakerRatio> {
  const url = `${FAPI}/futures/data/takerlongshortRatio?symbol=${symbol.toUpperCase()}&period=${period}&limit=1`;
  const res = await fetchWithRetry(url);
  if (!res.ok) throw new Error(`主动买卖比获取失败: ${res.status}`);
  const data = await readJson(res);
  if (!data.length) throw new Error('主动买卖比数据为空');
  const d = data[data.length - 1];
  return {
    buySellRatio: Number(d.buySellRatio),
    buyVol: Number(d.buyVol),
    sellVol: Number(d.sellVol),
    time: Number(d.timestamp),
  };
}

/** 单币种数据集（一个 symbol + 一个分析周期） */
export interface FuturesData {
  ticker: Ticker24h;
  funding: FundingRate;
  klines: KlineItem[];
  oiHist: OiHistPoint[];
  topPos: AccountRatio | null;
  globalAcct: AccountRatio | null;
  taker: TakerRatio | null;
  interval: Interval;
}

/** 同 symbol+周期 45s 内复用；多周期共振会同时要 1h/4h/1d 三份，切换周期时也靠它省请求 */
const FUTURES_TTL = 45_000;
const futuresCache = new Map<string, { at: number; data: FuturesData }>();
const futuresInFlight = new Map<string, Promise<FuturesData>>();

/**
 * 一次性拉取所有合约数据（并行，弱依赖接口失败返回 null/空数组）
 * @param interval K 线周期（1h/4h/1d），联动多空比/主动买卖比的统计周期
 */
export async function fetchFuturesData(symbol: string, interval: Interval = '1h'): Promise<FuturesData> {
  const key = `${symbol.toUpperCase()}|${interval}`;
  const hit = futuresCache.get(key);
  if (hit && Date.now() - hit.at < FUTURES_TTL) return hit.data;
  const running = futuresInFlight.get(key);
  if (running) return running;

  const task = (async (): Promise<FuturesData> => {
    // 周期接口支持的粒度（futures/data 系列仅支持 5m/15m/30m/1h/2h/4h/6h/12h/1d）
    const period = interval === '4h' ? '4h' : interval === '1d' ? '1d' : '1h';
    const [ticker, funding, klines, oiHist, topPos, globalAcct, taker] = await Promise.all([
      fetchTicker24h(symbol),
      fetchFundingRate(symbol),
      fetchKlines(symbol, interval, 300).catch(() => [] as KlineItem[]),
      // OI 历史固定 1h 粒度 25 点，方便按小时数回看任意窗口（1h/4h/24h 前）
      fetchOpenInterestHist(symbol, '1h', 25).catch(() => [] as OiHistPoint[]),
      fetchTopPositionRatio(symbol, period).catch(() => null),
      fetchGlobalAccountRatio(symbol, period).catch(() => null),
      fetchTakerRatio(symbol, period).catch(() => null),
    ]);
    const data: FuturesData = { ticker, funding, klines, oiHist, topPos, globalAcct, taker, interval };
    futuresCache.set(key, { at: Date.now(), data });
    return data;
  })();

  futuresInFlight.set(key, task);
  try {
    return await task;
  } finally {
    futuresInFlight.delete(key);
  }
}

/** 信号分析周期 */
export type Interval = '1h' | '4h' | '1d';

/**
 * 恐慌贪婪指数（alternative.me 公开 API，CORS 全开）
 * 返回 0-100，0=极度恐惧，100=极度贪婪
 */
export async function fetchFearGreed(): Promise<{ value: number; classification: string }> {
  const url = 'https://api.alternative.me/fng/?limit=1';
  const res = await fetchWithRetry(url);
  if (!res.ok) throw new Error(`恐慌贪婪指数获取失败: ${res.status}`);
  const d = await readJson(res);
  const item = d.data[0];
  return {
    value: Number(item.value),
    classification: item.value_classification,
  };
}

/** 全市场 24h ticker 缓存（三个榜单共用，60s 复用避免重复拉全量） */
let allTickersCache: { at: number; list: Ticker24h[] } | null = null;
/** 同一时刻只允许一个全市场请求在飞（挂载时三个榜单会并发调这里） */
let allTickersInFlight: Promise<Ticker24h[]> | null = null;

/**
 * 获取全市场合约 24h ticker（不指定 symbol 返回所有合约）
 * 过滤 USDT 本位，去掉 BUSD/USDC 稳定币对和杠杆代币
 */
export async function fetchAllTickers24h(): Promise<Ticker24h[]> {
  if (allTickersCache && Date.now() - allTickersCache.at < 60_000) return allTickersCache.list;
  if (allTickersInFlight) return allTickersInFlight;
  allTickersInFlight = (async () => {
    const res = await fetchWithRetry(`${FAPI}/fapi/v1/ticker/24hr`);
    if (!res.ok) throw new Error(`全市场行情获取失败: ${res.status}`);
    const list: any[] = await readJson(res);
    const EXCLUDE = ['BUSD', 'USDC', 'TUSD', 'FDUSD', 'USDP', 'DAI', 'SUSD', 'BULL', 'BEAR', 'UP', 'DOWN'];
    const filtered = list
      .filter((d) => d.symbol.endsWith('USDT'))
      .filter((d) => {
        const base = d.symbol.slice(0, -4);
        return !EXCLUDE.some((e) => base === e || base.includes(e));
      })
      .filter((d) => Number(d.lastPrice) > 0)
      .map((d) => ({
        symbol: d.symbol,
        priceChange: Number(d.priceChange),
        priceChangePercent: Number(d.priceChangePercent),
        lastPrice: Number(d.lastPrice),
        highPrice: Number(d.highPrice),
        lowPrice: Number(d.lowPrice),
        volume: Number(d.volume),
        quoteVolume: Number(d.quoteVolume),
      }));
    allTickersCache = { at: Date.now(), list: filtered };
    return filtered;
  })();
  try {
    return await allTickersInFlight;
  } finally {
    allTickersInFlight = null;
  }
}

/** 涨幅榜 Top N（24h 涨幅最高，过滤成交额过小的币避免垃圾插针币霸榜） */
export async function fetchTopGainers(n = 4): Promise<string[]> {
  const list = await fetchAllTickers24h();
  return list
    .filter((t) => t.quoteVolume > 10_000_000)
    .sort((a, b) => b.priceChangePercent - a.priceChangePercent)
    .slice(0, n)
    .map((t) => t.symbol);
}

/** 成交额榜 Top N（24h 成交额最高） */
export async function fetchTopVolume(n = 4): Promise<string[]> {
  const list = await fetchAllTickers24h();
  return list
    .sort((a, b) => b.quoteVolume - a.quoteVolume)
    .slice(0, n)
    .map((t) => t.symbol);
}

/**
 * 振幅榜 Top N：按用户所选周期统计
 * - 24h 周期：直接用全市场 ticker 的 24h high/low 计算（零额外请求，秒回、无限流风险）
 * - 1h/4h 周期：对成交额 > $10M 的合约分批拉最新 1 根对应周期 K 线，按 (high-low)/low 排序
 */
export async function fetchTopAmplitude(
  n = 4,
  interval: '1h' | '4h' | '1d' = '1h',
  poolSize = 30,
): Promise<string[]> {
  const list = await fetchAllTickers24h();

  // 24h 振幅：ticker 自带 24h 最高/最低价，直接算，不发任何额外请求
  if (interval === '1d') {
    return list
      .filter((t) => t.quoteVolume > 10_000_000 && t.lowPrice > 0)
      .map((t) => ({ symbol: t.symbol, amp: ((t.highPrice - t.lowPrice) / t.lowPrice) * 100 }))
      .sort((a, b) => b.amp - a.amp)
      .slice(0, n)
      .map((x) => x.symbol);
  }

  // 1h/4h 振幅：需要逐币拉 K 线，分批 + 批间隔缓解限流（429/418）
  const pool = list
    .filter((t) => t.quoteVolume > 10_000_000)
    .sort((a, b) => b.quoteVolume - a.quoteVolume)
    .slice(0, poolSize);
  const ampList: Array<{ symbol: string; amp: number } | null> = [];
  const BATCH = 5;
  for (let i = 0; i < pool.length; i += BATCH) {
    if (i > 0) await new Promise((r) => setTimeout(r, 250)); // 批间隔，缓解限流
    const batch = pool.slice(i, i + BATCH);
    const results = await Promise.all(batch.map(async (t) => {
      try {
        const ks = await fetchKlines(t.symbol, interval, 2);
        const k = ks[ks.length - 1];
        if (!k || !k.low) return null;
        return { symbol: t.symbol, amp: ((k.high - k.low) / k.low) * 100 };
      } catch { return null; }
    }));
    ampList.push(...results);
  }
  return ampList
    .filter((x): x is { symbol: string; amp: number } => !!x)
    .sort((a, b) => b.amp - a.amp)
    .slice(0, n)
    .map((x) => x.symbol);
}
