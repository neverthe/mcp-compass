import type {
  Ticker24h,
  FundingRate,
  KlineItem,
  OiHistPoint,
  AccountRatio,
  TakerRatio,
  Interval,
} from './binance.js';

export interface SignalItem {
  name: string;
  value: string;
  label: string;
  basis: string; // 计算依据/口径，让用户知道数据怎么来的
  group: '趋势与动量' | '资金流向' | '市场情绪' | '活跃与风险';
  bias: 'bull' | 'bear' | 'neutral'; // 偏多 / 偏空 / 中性
  window?: string; // 数据口径标签：固定口径指标标注（如 '24h'/'日线'/'实时'/'全市场'），不随所选分析周期变化；不标 = 跟随所选周期
  note: string; // 详细解读：事实 + 原因 + 操作参考
}

export interface SignalResult {
  overall: 'bull' | 'bear' | 'neutral';
  overallScore: number; // -100 ~ +100，正偏多负偏空
  overallText: string; // 综合判断文字（含理由与风险点）
  action: string; // 具体操作建议（方向 + 进场价格区间 + 止损 + 止盈点位）
  flowSummary: string; // 资金流向总览（净流入/流出 $ + 加仓/减仓）
  sentimentSummary: string; // 市场情绪总览
  resonance?: string; // 多周期共振提示（1h/4h 方向对比）
  signals: SignalItem[];
}

/** 生成可复制分享的纯文字版信号卡片（用于不想发图片的场景） */
export function buildTextExport(params: {
  symbol: string;
  price: number;
  priceChangePct: number;
  intervalLabel: string;
  s: SignalResult;
  updatedAt?: string; // 例如 2026/09/01 15:40
}): string {
  const { symbol, price, priceChangePct, intervalLabel, s, updatedAt } = params;
  const coin = symbol.replace('USDT', '');
  const score = s.overallScore;
  const scoreSign = score >= 0 ? '+' : '';
  const up = priceChangePct >= 0;
  const priceStr = `${up ? '+' : ''}${priceChangePct.toFixed(2)}%`;
  const biasEmoji = s.overall === 'bull' ? '🟢' : s.overall === 'bear' ? '🔴' : '🟡';
  const biasCn = s.overall === 'bull' ? '偏多' : s.overall === 'bear' ? '偏空' : '中性';

  const lines: string[] = [];
  lines.push(`🧭 币市罗盘 · ${coin}/USDT 永续合约 · ${intervalLabel}`);
  lines.push(`现价 $${price.toLocaleString('en-US', { maximumFractionDigits: 2 })}  24h ${priceStr}  ${updatedAt ? '  ·  ' + updatedAt : ''}`);
  lines.push('');
  lines.push(`【综合信号判断】${biasEmoji} ${biasCn}  ·  强度 ${scoreSign}${score.toFixed(0)}/100`);
  lines.push(`💡 ${s.overallText}`);
  lines.push('');
  lines.push(`📌 ${s.action}`);
  lines.push('');

  const groups = ['趋势与动量', '资金流向', '市场情绪', '活跃与风险'] as const;
  for (const g of groups) {
    const items = s.signals.filter((x) => x.group === g);
    if (!items.length) continue;
    lines.push(`——— ${g} · ${intervalLabel} ———`);
    for (const it of items) {
      const dir = it.bias === 'bull' ? '↗' : it.bias === 'bear' ? '↘' : '·';
      lines.push(`${dir} ${it.label}${it.window ? ` [${it.window}]` : ''}：${it.value}`);
      if (it.note) lines.push(`     ${it.note}`);
    }
    lines.push('');
  }

  if (s.flowSummary) {
    lines.push(`💰 ${s.flowSummary}`);
  }
  if (s.sentimentSummary) {
    lines.push(`🧠 ${s.sentimentSummary}`);
  }
  if (s.resonance) {
    lines.push(`⚡ ${s.resonance}`);
  }
  lines.push('');
  lines.push('——— 信号由算法生成，仅供参考，不构成投资建议，据此交易风险自负 ———');
  lines.push('🧭 币市罗盘 · TG @neverthelessingbot');

  return lines.join('\n');
}

/** 各指标贡献记录，用于生成综合结论文案 */
interface Contribution {
  label: string;
  value: string;
  score: number; // 加权后贡献
}

/* ---------------- 技术指标计算 ---------------- */

function sma(arr: number[], n: number): number | null {
  if (arr.length < n) return null;
  let sum = 0;
  for (let i = arr.length - n; i < arr.length; i++) sum += arr[i];
  return sum / n;
}

function emaSeries(arr: number[], n: number): number[] {
  const k = 2 / (n + 1);
  const out: number[] = [];
  let prev = arr[0];
  for (let i = 0; i < arr.length; i++) {
    prev = i === 0 ? arr[0] : arr[i] * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

/** RSI（Wilder 平滑） */
function rsi(closes: number[], n = 14): number | null {
  if (closes.length < n + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= n; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  let avgGain = gain / n;
  let avgLoss = loss / n;
  for (let i = n + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgGain = (avgGain * (n - 1) + Math.max(d, 0)) / n;
    avgLoss = (avgLoss * (n - 1) + Math.max(-d, 0)) / n;
  }
  if (avgLoss === 0) return 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

function macd(closes: number[]): { dif: number; dea: number; hist: number; prevHist: number } | null {
  if (closes.length < 35) return null;
  const ema12 = emaSeries(closes, 12);
  const ema26 = emaSeries(closes, 26);
  const dif = closes.map((_, i) => ema12[i] - ema26[i]);
  const dea = emaSeries(dif, 9);
  const hist = dif.map((d, i) => d - dea[i]);
  const n = closes.length - 1;
  return { dif: dif[n], dea: dea[n], hist: hist[n], prevHist: hist[n - 1] };
}

// adx 函数已随"趋势强度"文字指标一并下线（用户反馈信息量低、与 MA排列/MACD 解读重叠）。
// 如需恢复：解开本函数与下方 2c 节注释块即可。
// function adx(klines: KlineItem[], n = 14): { adx: number; pdi: number; mdi: number } | null {
//   if (klines.length < n * 3) return null;
//   const tr: number[] = [];
//   const pdm: number[] = [];
//   const mdm: number[] = [];
//   for (let i = 1; i < klines.length; i++) {
//     const k = klines[i];
//     const p = klines[i - 1];
//     tr.push(Math.max(k.high - k.low, Math.abs(k.high - p.close), Math.abs(k.low - p.close)));
//     const up = k.high - p.high;
//     const dn = p.low - k.low;
//     pdm.push(up > dn && up > 0 ? up : 0);
//     mdm.push(dn > up && dn > 0 ? dn : 0);
//   }
//   const wilder = (src: number[]): number[] => {
//     const out: number[] = new Array(src.length).fill(0);
//     let acc = 0;
//     for (let i = 0; i < src.length; i++) {
//       if (i < n) {
//         acc += src[i];
//         if (i === n - 1) out[i] = acc;
//       } else {
//         out[i] = out[i - 1] - out[i - 1] / n + src[i];
//       }
//     }
//     return out;
//   };
//   const str = wilder(tr);
//   const spdm = wilder(pdm);
//   const smdm = wilder(mdm);
//   const dxs: Array<{ dx: number; pdi: number; mdi: number }> = [];
//   for (let i = n - 1; i < tr.length; i++) {
//     if (str[i] <= 0) continue;
//     const pdi = (100 * spdm[i]) / str[i];
//     const mdi = (100 * smdm[i]) / str[i];
//     const sum = pdi + mdi;
//     if (sum > 0) dxs.push({ dx: (100 * Math.abs(pdi - mdi)) / sum, pdi, mdi });
//   }
//   if (dxs.length < n) return null;
//   let a = dxs.slice(0, n).reduce((s, x) => s + x.dx, 0) / n;
//   for (let i = n; i < dxs.length; i++) a = (a * (n - 1) + dxs[i].dx) / n;
//   const last = dxs[dxs.length - 1];
//   return { adx: a, pdi: last.pdi, mdi: last.mdi };
// }

// boll 函数已随"布林带位置"文字指标一并下线（K 线图里可叠加 BOLL 三线直接看）。
// 如需恢复文字指标：解开本函数与下方第 4 节注释块即可。
// function boll(closes: number[], n = 20, k = 2): { mid: number; upper: number; lower: number } | null {
//   if (closes.length < n) return null;
//   const mid = sma(closes, n)!;
//   const slice = closes.slice(closes.length - n);
//   const variance = slice.reduce((s, c) => s + (c - mid) ** 2, 0) / n;
//   const sd = Math.sqrt(variance);
//   return { mid, upper: mid + k * sd, lower: mid - k * sd };
// }

/** ATR（Wilder） */
function atr(klines: KlineItem[], n = 14): number | null {
  if (klines.length < n + 1) return null;
  const trs: number[] = [];
  for (let i = 1; i < klines.length; i++) {
    const k = klines[i];
    const p = klines[i - 1];
    trs.push(Math.max(k.high - k.low, Math.abs(k.high - p.close), Math.abs(k.low - p.close)));
  }
  let a = trs.slice(0, n).reduce((s, t) => s + t, 0) / n;
  for (let i = n; i < trs.length; i++) a = (a * (n - 1) + trs[i]) / n;
  return a;
}

/* ---------------- 工具 ---------------- */

const clamp = (v: number, lo = -1, hi = 1) => Math.max(lo, Math.min(hi, v));

function biasOf(s: number): 'bull' | 'bear' | 'neutral' {
  return s > 0.15 ? 'bull' : s < -0.15 ? 'bear' : 'neutral';
}

function formatBigNum(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)}K`;
  return n.toFixed(0);
}

/**
 * 信号判断引擎 v3
 * 14 指标分 4 组，每项含：计算依据 basis + 事实 + 原因 + 操作参考 note
 * 综合结论含具体操作建议 action（方向 + 进场方式 + ATR 风控参考）
 */
export function analyzeSignals(params: {
  ticker: Ticker24h;
  funding: FundingRate;
  klines: KlineItem[];
  oiHist: OiHistPoint[];
  topPos: AccountRatio | null;
  globalAcct: AccountRatio | null;
  taker: TakerRatio | null;
  fearGreed: { value: number; classification: string } | null;
  interval?: Interval;
  /** 日线 K 线（可选）：牛熊分界 EMA200 固定用日线算，不随分析周期漂移 */
  dailyKlines?: KlineItem[];
}): SignalResult {
  const { ticker, funding, klines, oiHist, topPos, globalAcct, taker, fearGreed, interval = '1h', dailyKlines } = params;
  // 周期名：用于 ATR 等指标的 note 文案（basis 不写周期，避免顶部周期选择器重复）
  const periodLabel =
    interval === '4h' ? '4小时' :
    interval === '1d' ? '1天' :
    '1小时';

  const signals: SignalItem[] = [];
  const contributions: Contribution[] = [];

  const add = (
    item: Omit<SignalItem, 'bias'> & { s: number },
    weight: number,
  ) => {
    const { s, ...rest } = item;
    signals.push({ ...rest, bias: biasOf(s) });
    contributions.push({ label: rest.label, value: rest.value, score: s * weight });
    return s * weight;
  };
  // 组内顺序微调：资金流向固定为 持仓量变化 → 主动买卖比 → 资金费率；
  // 市场情绪固定为 大户持仓方向 → 散户情绪 → 恐贪指数
  const reorderGroups = () => {
    const flowOrder = ['持仓量变化', '主动买卖比', '资金费率'];
    const sentimentOrder = ['大户持仓方向', '散户情绪', '恐贪指数'];
    const orderOf = (label: string) => {
      const fi = flowOrder.indexOf(label);
      if (fi !== -1) return fi;
      const si = sentimentOrder.indexOf(label);
      return si !== -1 ? 100 + si : 999;
    };
    // 资金流向组
    const fStart = signals.findIndex((x) => x.label === '持仓量变化');
    const fEnd = signals.findIndex((x) => x.label === '资金费率');
    if (fStart !== -1 && fEnd > fStart) {
      const items = signals.slice(fStart, fEnd + 1).sort((a, b) => orderOf(a.label) - orderOf(b.label));
      signals.splice(fStart, items.length, ...items);
    }
    // 市场情绪组
    const sStart = signals.findIndex((x) => x.label === '大户持仓方向');
    const sEnd = signals.findIndex((x) => x.label === '恐贪指数');
    if (sStart !== -1 && sEnd > sStart) {
      const items = signals.slice(sStart, sEnd + 1).sort((a, b) => orderOf(a.label) - orderOf(b.label));
      signals.splice(sStart, items.length, ...items);
    }
  };

  let totalScore = 0;
  let weightSum = 0;
  const closes = klines.map((k) => k.close);
  const last = ticker.lastPrice;
  const chg = ticker.priceChangePercent;

  // 预先算 24h ATR%（用日K，最准；没有日K时用所选周期放大估算）——供 24h涨跌/OI阈值 区分币种波动率用
  const atr24hAbs = (dailyKlines && dailyKlines.length >= 30) ? atr(dailyKlines) : null;
  const atrPct24h: number | null = atr24hAbs !== null ? (atr24hAbs / last) * 100 : null;

  // 资金流/情绪总览数据捕获
  let takerNetUsd: number | null = null;
  let takerBuyUsd = 0;
  let takerSellUsd = 0;
  let oiNotionalChg: number | null = null;
  let oiPctChg: number | null = null; // 持仓名义价值变化百分比（供总览）

  /* ===== 组1：趋势与动量（1h 技术面） ===== */

  // 1. 均线排列 MA7/25/99
  const ma7 = sma(closes, 7);
  const ma25 = sma(closes, 25);
  const ma99 = sma(closes, 99);
  if (ma7 && ma25 && ma99) {
    let s = 0;
    let value = '均线纠缠';
    let note = '短中长期均线交织，无明确趋势方向。突破方向确认前不适合开趋势单，区间思路或观望为宜。';
    if (last > ma7 && ma7 > ma25 && ma25 > ma99) {
      s = 1;
      value = '多头排列';
      note = '价格站上 MA7/25/99，短中长期均线依次向上发散，趋势结构偏多。操作参考：回踩 MA7/MA25 不破可分批做多，跌破 MA25 视为趋势破坏止损离场。';
    } else if (last < ma7 && ma7 < ma25 && ma25 < ma99) {
      s = -1;
      value = '空头排列';
      note = '价格位于 MA7/25/99 下方，短中长期均线依次向下发散，趋势结构偏空。操作参考：反弹至 MA7/MA25 压力位可考虑分批试空，站回 MA25 止损。';
    } else if (last > ma25 && ma25 > ma99) {
      s = 0.5;
      value = '短多结构';
      note = '中期均线（MA25>MA99）多头排列，价格短线回踩 MA7 附近。操作参考：MA7/MA25 企稳是顺势多单参考进场位，跌破 MA25 转观望。';
    } else if (last < ma25 && ma25 < ma99) {
      s = -0.5;
      value = '短空结构';
      note = '中期均线（MA25<MA99）空头排列，价格短线反弹。操作参考：反弹至 MA7/MA25 压力位是顺势空单参考进场位，站回 MA25 转观望。';
    }
    totalScore += add({
      name: '均线排列',
      label: '趋势结构',
      value,
      basis: `MA7/MA25/MA99`,
      group: '趋势与动量',
      note,
      s,
    }, 12);
    weightSum += 12;
  }

  // 2. MACD 动能
  const m = macd(closes);
  if (m) {
    const histPct = (m.hist / last) * 100;
    const abs = Math.abs(histPct);
    const prevAbs = Math.abs(m.prevHist / last) * 100;
    const strength = abs >= 2 ? '强' : abs >= 0.5 ? '中' : '弱';
    const absGrowing = abs > prevAbs + 0.03;      // 柱的绝对值变大 = 方向力量变大（变小即衰竭，走 else 分支）
    // value 只说方向 + 动能变化（避免"空头弱 · 动能增强"这种自相矛盾的观感）；
    // 当前柱的规模（强/中/弱）放进 note 里解释
    let s = 0;
    let value = '';
    let note = '';
    if (m.hist > 0 && absGrowing) {
      s = 1;
      value = `多头 · 动能增强`;
      note = `MACD 柱在零轴上方且柱在变长：多头动能正在增强（当前柱规模：${strength}，${strength === '弱' ? '增强尚在初期' : '动能已具规模'}），上涨有真金白银推动。操作参考：顺势持多。`;
    } else if (m.hist > 0) {
      s = 0.3;
      value = `多头 · 动能减弱`;
      note = `MACD 柱仍在零轴上方，但柱在缩短——价格还在惯性上涨，但动能燃料在减少。这不是跌了，是冲顶阶段、赔率转差。操作参考：多单分批止盈、别追高；等重新出现「动能增强」再进。`;
    } else if (m.hist < 0 && absGrowing) {
      s = -1;
      value = `空头 · 动能增强`;
      note = `MACD 柱在零轴下方且柱的绝对值在变大：空头动能正在增强（当前柱规模：${strength}，${strength === '弱' ? '增强尚在初期' : '动能已具规模'}），下跌有真实空头推动。操作参考：反弹无力时顺势试空。`;
    } else {
      // 空头柱且绝对值在收缩（柱向零轴靠近）：空头力量在衰竭，跌速变慢
      s = -0.3;
      value = `空头 · 动能减弱`;
      note = `MACD 柱在零轴下方，但柱在向零轴靠近（绝对值缩小）：空头力量在衰竭，跌速变慢，不是上涨。操作参考：空单持有勿追空（赔率已差）；柱转正（金叉）空头必须离场。`;
    }
    totalScore += add({
      name: 'MACD',
      label: 'MACD 动能',
      value,
      basis: `EMA12/EMA26`,
      group: '趋势与动量',
      note,
      s,
    }, 8);
    weightSum += 8;
  }

  // 2b. 牛熊分界 EMA200：固定用日线算（牛熊是"大级别"概念，跟 1h 周期算会失真）
  {
    // 优先用传入的日线；没有就退化用当前周期 K 线（数据源异常时兜底）
    const srcCloses = (dailyKlines && dailyKlines.length >= 60 ? dailyKlines.map((k) => k.close) : closes);
    const srcLabel = dailyKlines && dailyKlines.length >= 60 ? '日K' : periodLabel;
    void srcLabel; // EMA200 固定用日K，文案不再引用周期标签
    const e200 = emaSeries(srcCloses, 200);
    const ema200 = e200[e200.length - 1];
    const distPct = ((last - ema200) / ema200) * 100;
    const bull = last > ema200;
    const near = Math.abs(distPct) <= 1.5;
    const fmt = (x: number) => `${x >= 0 ? '+' : ''}${x.toFixed(1)}%`;
    let s = 0;
    let value = '';
    let note = '';
    if (near) {
      value = `分界附近 ${fmt(distPct)}`;
      note = `现价距 EMA200（日K，约等于 200 日平均成本线）仅 ${Math.abs(distPct).toFixed(1)}%，处于牛熊分界处，方向选择位。收盘站稳线上做多 / 跌破做空，轻仓试错，止损放另一侧。`;
    } else if (bull) {
      s = 0.6;
      value = `牛市区 ${fmt(distPct)}`;
      note = `现价高于 EMA200 ${distPct.toFixed(1)}%，大级别多头环境，回调多为回踩而非反转。操作：不追多，等回踩支撑（MA25/EMA200）企稳再开多；收盘跌破 EMA200 离场。`;
    } else {
      s = -0.6;
      value = `熊市区 ${fmt(distPct)}`;
      note = `现价低于 EMA200 ${Math.abs(distPct).toFixed(1)}%，大级别空头环境，反弹多为修复而非反转。操作：不追空，等反弹至压力（MA25/EMA200）承压再开空；收盘收复 EMA200 离场。`;
    }
    totalScore += add({
      name: 'EMA200',
      label: '牛熊分界',
      value,
      basis: `EMA200（日K）· 现价高于该线=牛市区 / 低于=熊市区`,
      group: '趋势与动量',
      window: '日线',
      note,
      s,
    }, 8);
    weightSum += 8;
  }

  // 2c. ADX 趋势强度（已下线：用户反馈信息量低、与 MA排列/MACD 解读重叠）

  // 3. RSI(14)
  const r = rsi(closes);
  if (r !== null) {
    let s = 0;
    let note = '';
    if (r > 75) {
      s = -0.6;
      note = '严重超买：短期涨幅过大、价格乖离均值极远，回调概率显著升高。注意：单边强势中 RSI 可长期钝化（可在 80+ 停留很久），它不是做空依据——正确用法是持多者分批止盈、无仓者勿追高。';
    } else if (r > 65) {
      s = -0.25;
      note = '超买区：趋势仍强但乖离偏大，现价追多赔率不佳。操作参考：等回踩均线（MA7/MA25）企稳再顺势介入，比追高低 3-5% 的成本。';
    } else if (r > 55) {
      s = 0.5;
      note = '多头力量占优且尚未超买，是顺势做多较舒适的位置。止损参考最近一个波段止跌低点。';
    } else if (r > 45) {
      s = 0;
      note = '多空力量均衡（RSI 45-55），方向未明。等待价格突破近期区间上沿/下沿后再顺势进场。';
    } else if (r > 35) {
      s = -0.5;
      note = '空头力量占优，反弹乏力。操作参考：反弹至均线压力位（MA7/MA25）承压时可试空，站回 MA25 止损。';
    } else if (r > 25) {
      s = 0.25;
      note = '超卖区：跌势未止但乖离偏大。空单可持有勿追空（赔率已差），无仓者勿抄底——超卖可以更超卖。';
    } else {
      s = 0.6;
      note = '严重超卖：短线反弹概率大，空单建议止盈落袋。但反弹≠反转，抄底需等右侧信号（RSI 底背离、收复 MA7）确认。';
    }
    totalScore += add({
      name: 'RSI14',
      label: 'RSI 超买超卖',
      value: r.toFixed(0),
      basis: `RSI(14) · >70 超买（回调风险）/ <30 超卖（反弹概率）/ 50 中轴`,
      group: '趋势与动量',
      note,
      s,
    }, 8);
    weightSum += 8;
  }

  // 4. 布林带位置：已从信号卡片移除（K 线图里可以叠加 BOLL(20,2) 三条线直接看，
  //    文字指标重复且 %B 解释成本高）。如需恢复：解开下方注释块即可。
  /* eslint-disable */
  /*
  const b = boll(closes);
  if (b) {
    const bandWidth = b.upper - b.lower;
    const pb = bandWidth > 0 ? (last - b.lower) / bandWidth : 0.5;
    const bandMid = (b.upper + b.lower) / 2;
    const pctOfBand = Math.max(0, Math.min(100, pb * 100));
    const relFromLower = pctOfBand;
    const relFromUpper = 100 - pctOfBand;
    const relative = last > bandMid ? '中轨上方' : last < bandMid ? '中轨下方' : '中轨';
    let where = '';
    if (pb > 1) where = '已突破上轨（超上冲）';
    else if (pb < 0) where = '已跌破下轨（超下跌）';
    else if (relFromLower <= 5) where = '下轨';
    else if (relFromUpper <= 5) where = '上轨';
    else if (relFromLower < relFromUpper) where = `距下轨 ${relFromLower.toFixed(0)}%`;
    else if (relFromUpper < relFromLower) where = `距上轨 ${relFromUpper.toFixed(0)}%`;
    else where = `${relative}`;
    let s = 0;
    let note = '';
    if (pb > 1) {
      s = 0.4;
      note = '突破布林上轨：极强走势但乖离过大，冲高回落风险高。操作参考：持多者上移止损锁利润，现价追多极易买在短线顶部。';
    } else if (pb > 0.7) {
      s = 0.4;
      note = '靠近上轨运行，偏强格局。沿上轨爬升是强势特征。规则：跌回中轨 = 撤离信号，平多离场（不是加仓位）；中轨之上持多。';
    } else if (pb < 0) {
      s = -0.4;
      note = '跌破布林下轨：超卖但趋势极弱，切勿"接飞刀"。操作参考：等价格收回下轨上方且收复 MA7 再考虑介入。';
    } else if (pb < 0.3) {
      s = -0.4;
      note = '靠近下轨运行，偏弱格局。反弹大概率在中轨附近承压，反弹做空参考位 = 价格回升至中轨附近。';
    } else {
      s = 0;
      note = `${relative}，多空分界区。若布林上下轨同时收窄 + ATR 极低 → 往往临近变盘，可跟突破方向进场。`;
    }
    totalScore += add({
      name: 'BOLL',
      label: '布林带位置',
      value: where,
      basis: `${periodName} · BOLL(20根K线,2倍标准差) · 下轨=0% / 中轨=50% / 上轨=100%`,
      group: '趋势与动量',
      note,
      s,
    }, 5);
    weightSum += 5;
  }
  */
  /* eslint-enable */

  // 5. 24h 涨跌幅（结果性/热度指标，归入"活跃与风险"而非趋势与动量）
  //   用 24h ATR 作为"该币种的正常日振幅基准"来判定是不是震荡：
  //     BTC：ATR≈1% → 震荡阈值 ≈ 0.5%，强势阈值 ≈ 2%
  //     小币：ATR≈5% → 震荡阈值 ≈ 2.5%，强势阈值 ≈ 10%
  const dailyAtr = atrPct24h ?? 1.2;   // 兜底 1.2%（主流币日 ATR 中位数）
  const narrow = dailyAtr * 0.5;
  const strong = dailyAtr * 2;
  const extreme = dailyAtr * 4;
  function priceChgWord(v: number): string {
    const av = Math.abs(v);
    if (av > extreme) return v > 0 ? '极端暴涨' : '极端暴跌';
    if (av > strong) return v > 0 ? '强势大涨' : '深跌';
    if (av > narrow) return v > 0 ? '日内偏多' : '日内偏空';
    return '窄幅震荡';
  }
  const chgWord = priceChgWord(chg);
  // ATR 基准说明：日K不足 30 根（新币/数据短）时用估算值 1.2%，对高波动小币会偏低
  const atrLabel = atrPct24h !== null ? `该币种 ATR 基准（约 ${dailyAtr.toFixed(1)}%）` : `估算波动基准（1.2%，该币日K数据不足，实际波动可能更大）`;
  const chgNote =
    chgWord === '极端暴涨' ? `24h 暴涨 ${chg.toFixed(2)}%，远超 ${atrLabel}：赔率思维比方向思维重要——追多赔率极差，已有持仓用移动止盈保护利润，新单等深度回踩。` :
    chgWord === '极端暴跌' ? `24h 暴跌 ${chg.toFixed(2)}%，远超 ${atrLabel}：单日跌深后插针/轧空随时可能发生。与综合信号同向做空可以，但止损必须紧跟，禁止在深跌位加仓空单；抄底必须等右侧企稳信号。` :
    chgWord === '强势大涨' ? '单日涨幅超过正常日振幅的 2 倍，强势大涨。注意：涨幅越大回调越猛，追高易买在短线顶部；已有持仓可持移动止损，新单等回踩均线。' :
    chgWord === '深跌' ? '单日跌幅超过正常日振幅的 2 倍，短期深跌。空单注意分批止盈防超跌反弹；抄底必须等右侧企稳信号（收复 MA7 + RSI 底背离）。' :
    chgWord === '日内偏多' ? '日内多头占优，涨幅达到正常日振幅的一半到两倍之间。回踩不破 MA7 可继续顺势看多。' :
    chgWord === '日内偏空' ? '日内空头压制，跌幅达到正常日振幅的一半到两倍之间。反弹至均线压力承压时可试空。' :
    `窄幅震荡：24h 实际波动 ${chg.toFixed(2)}%，低于该币种 ATR 基准（约 ${dailyAtr.toFixed(1)}%）的 0.5 倍，处于低波动率区间，方向信号有效性不足。适合区间高抛低吸或观望，降低无方向开仓频率。`;
  totalScore += add({
    name: '24h涨跌',
    label: '24h 涨跌',
    value: `${chg >= 0 ? '+' : ''}${chg.toFixed(2)}% · ${chgWord}`,
    basis: '',
    group: '活跃与风险',
    window: '24h',
    note: chgNote,
    s: clamp(chg / Math.max(2, strong)),
  }, 6);
  weightSum += 6;

  /* ===== 组2：资金流向（衍生品资金） ===== */

  // 6. 资金费率 —— 定义后延后到本组末尾添加（用户要求放最后）

  // 7. 持仓量变化：按所选周期回看（1h 周期对比 1h 前、4h 对比 4h 前、1d 对比 24h 前）
  if (oiHist.length >= 2) {
    const lastIdx = oiHist.length - 1;
    const oiNow = oiHist[lastIdx].openInterest;
    const nowNotional = oiHist[lastIdx].notional;
    const pct = (x: number) => ((oiNow - x) / x) * 100;
    const fmtPct = (x: number) => `${x >= 0 ? '+' : ''}${x.toFixed(1)}%`;

    // oiHist 固定 1h 粒度：回看点数 = 周期小时数（1h→1、4h→4、1d→24）
    const winPts = interval === '4h' ? 4 : interval === '1d' ? 24 : 1;
    const winLabel = interval === '4h' ? '4h' : interval === '1d' ? '24h' : '1h';
    const idxW = Math.max(0, lastIdx - Math.min(winPts, oiHist.length - 1));
    const cW = oiHist[idxW].openInterest > 0 ? pct(oiHist[idxW].openInterest) : 0;
    oiNotionalChg = nowNotional - oiHist[idxW].notional;
    // 供资金流向总览使用的占比
    oiPctChg = oiHist[idxW].notional > 0 ? (oiNotionalChg / oiHist[idxW].notional) * 100 : 0;
    const chgStr = `${chg >= 0 ? '+' : ''}${chg.toFixed(1)}%`; // 同周期价格涨跌幅
    let s = 0;
    let note = '';
    if (chg >= 0 && cW > 1) {
      s = 1;
      note = `量增价涨（价格 ${chgStr}，${winLabel} 持仓 ${fmtPct(cW)}）：新多头带着真金白银进场，上涨有增量资金支撑。操作参考：顺势持多。`;
    } else if (chg >= 0 && cW < -1) {
      s = 0.2;
      note = `量减价涨（价格 ${chgStr}，${winLabel} 持仓 ${fmtPct(cW)}）：上涨靠空头回补（平仓）推动，不是新多进场——燃料容易耗尽。操作参考：多单见好就收，勿追高。`;
    } else if (chg < 0 && cW > 1) {
      s = -1;
      note = `量增价跌（价格 ${chgStr}，${winLabel} 持仓 ${fmtPct(cW)}）：新空头主动进场，抛压有真金白银推动，跌势通常未结束。操作参考：切勿抄底。`;
    } else if (chg < 0 && cW < -1) {
      s = -0.2;
      note = `量减价跌（价格 ${chgStr}，${winLabel} 持仓 ${fmtPct(cW)}）：多头主动平仓离场，抛压减弱，可能接近阶段性底部。操作参考：空单分批止盈，抄底仍需右侧信号确认。`;
    } else {
      note = `价格 ${chgStr}，${winLabel} 持仓基本持平（${fmtPct(cW)}），存量资金博弈，无明显的增量或撤离信号。`;
    }
    totalScore += add({
      name: 'OI变化',
      label: '持仓量变化',
      value: fmtPct(cW),
      basis: `对比${winLabel}前 · 当前持仓$${formatBigNum(nowNotional)}`,
      group: '资金流向',
      note,
      s,
    }, 12);
    weightSum += 12;
  }

  // 9. 主动买卖比（taker）
  if (taker) {
    const ratio = taker.buySellRatio;
    takerBuyUsd = taker.buyVol * last;
    takerSellUsd = taker.sellVol * last;
    takerNetUsd = takerBuyUsd - takerSellUsd;
    const s = clamp((ratio - 1) * 1.5);
    const verdict =
      ratio > 1.15 ? `买盘强 ${ratio.toFixed(2)}x` :
      ratio > 1.03 ? `买盘略强 ${ratio.toFixed(2)}x` :
      ratio > 0.97 ? `均衡 ${ratio.toFixed(2)}x` :
      ratio > 0.85 ? `卖盘略强 ${ratio.toFixed(2)}x` :
      `卖盘强 ${ratio.toFixed(2)}x`;
    const note =
      ratio > 1.15 ? `主动买盘明显占优（市价买单/卖单=${ratio.toFixed(2)}）：真金白银的资金在主动做多，比挂单数据更真实。与价格同向时信号可信度高，是多头趋势的健康确认。` :
      ratio > 1.03 ? '主动买盘略占优，资金流向温和偏多。' :
      ratio > 0.97 ? '主动买卖盘力量均衡，资金流向中性。' :
      ratio > 0.85 ? '主动卖盘略占优，资金流向温和偏空。' :
      `主动卖盘明显占优（市价买单/卖单=${ratio.toFixed(2)}）：资金在主动出逃，若叠加价跌仓增则是空头趋势的健康确认，反弹大概率乏力。`;
    totalScore += add({
      name: 'Taker',
      label: '主动买卖比',
      value: verdict,
      basis: '',
      group: '资金流向',
      note,
      s,
    }, 10);
    weightSum += 10;
    // （顺序：持仓量变化 → 大户持仓方向 → 主动买卖比 → 资金费率）
  }

  /* ===== 组3：市场情绪 ===== */

  // 10. 大户持仓多空比 + 11. 散户多空比（反向） + 背离检测
  let divergenceNote = '';
  if (topPos) {
    const tl = topPos.longAccount * 100;
    let s = clamp((topPos.longAccount - 0.5) * 5);
    let note =
      tl > 65 ? '大户（持仓量前20%账户）多头持仓极重：聪明钱方向明确偏多，顺势可跟，但拥挤度极高时防大户集中止盈的反杀。' :
      tl > 55 ? '大户持仓偏多：聪明钱方向向上。' :
      tl > 45 ? `大户多空持仓均衡（45-55%）：聪明钱未押注方向，大行情缺乏主力资金推动。${chg > 15 ? `⚠️ 注意：24h 已涨 ${chg.toFixed(0)}% 而大户仍未转多——上涨大概率是散户推动，聪明钱不追高，回落风险显著，勿追涨。` : ''}` :
      tl > 35 ? `大户持仓偏空：聪明钱方向向下，反弹大概率是散户行为，谨慎做多。${chg > 15 ? `⚠️ 价格大涨但大户偏空，警惕大户空头压制后的回落。` : ''}` :
      '大户空头持仓极重：聪明钱明确看空。注意大户也可能被轧空（尤其负费率时），跟随需带止损。';
    // 大户 vs 散户背离：大户方向与散户相反且均显著
    if (globalAcct) {
      const gl = globalAcct.longAccount;
      const topDir = topPos.longAccount - 0.5;
      const globDir = gl - 0.5;
      if (Math.sign(topDir) !== 0 && Math.sign(topDir) !== Math.sign(globDir) &&
          Math.abs(topDir) > 0.06 && Math.abs(globDir) > 0.06) {
        divergenceNote = `⚠️ 大户${topDir > 0 ? '做多' : '做空'} vs 散户${globDir > 0 ? '做多' : '做空'}严重背离，历史上跟随大户胜率更高`;
        s = clamp(s * 1.3); // 背离时放大大户信号
        note += '。当前与散户方向严重背离——大户收割散户的经典结构，跟大户不跟散户。';
      }
    }
    totalScore += add({
      name: '大户持仓比',
      label: '大户持仓方向',
      value: `${tl.toFixed(0)}% 多`,
      basis: '持仓量前 20% 账户 · 多头持仓占比',
      group: '市场情绪',
      note,
      s,
    }, 12);
    weightSum += 12;
  }

  // 6b. 资金费率（放资金流向组最后）
  {
    const fr = funding.fundingRate * 100;
    const frInterval = `${funding.fundingIntervalHours}h`; // 该合约真实的结算间隔（1h/4h/8h）
    // 折算成 8h 等效费率再评估拥挤度：结算越频繁、同样单次费率的 8h 成本越高，
    // 所以 8h 等效 = 单次费率 × (8 / 结算间隔小时数)。例：每 1h 结算 -0.347% → 8h 等效 -2.78%（极度负费率）
    const frHours = funding.fundingIntervalHours > 0 ? funding.fundingIntervalHours : 8;
    const fr8 = fr * (8 / frHours);
    const fr8Note = frHours !== 8 ? `（折算 8h 等效 ${fr8 >= 0 ? '+' : ''}${fr8.toFixed(3)}%）` : '';
    const frNote =
      fr8 > 0.1 ? `费率极高（8h 等效 >0.1%）${fr8Note}：多头极度拥挤且持续向空头付费，是典型的"多头共识过强"信号——行情越涨越危险，多头一旦获利了结容易踩踏。操作参考：持多者减仓保利润，切勿追多；激进者可等价格走弱信号试空。` :
      fr8 > 0.05 ? `多头付费偏高${fr8Note}：市场偏多但拥挤度上升，追多的隐性成本在增加（持仓费），趋势未破坏前多单可持但不加仓。` :
      fr8 > -0.05 ? '费率正常区间（8h 等效 ±0.05%）：多空成本平衡，无拥挤信号。' :
      fr8 > -0.1 ? `空头付费${fr8Note}：市场偏空但空头成本上升，空头拥挤度开始积累，防轧空插针。` :
      `费率极低（负）${fr8Note}：空头极度拥挤且持续付费——空头平仓单会持续推升价格，存在轧空爆拉燃料。操作参考：空单务必带止损（防插针），切勿在负费率极值处追空。`;
    totalScore += add({
      name: '资金费率',
      label: '资金费率',
      value: `${fr >= 0 ? '+' : ''}${fr.toFixed(3)}% · 每${frInterval}结算`,
      basis: '',
      group: '资金流向',
      window: '实时',
      note: frNote,
      // 评分用 8h 等效费率，且 ±0.05% 内不计分（正常区间）
      s: fr8 > 0.1 ? -0.8 : fr8 < -0.1 ? 0.8 : Math.abs(fr8) < 0.05 ? 0 : clamp(fr8 * -8),
    }, 10);
    weightSum += 10;
  }
  if (globalAcct) {
    const gl = globalAcct.longAccount * 100;
    const s = clamp((0.5 - globalAcct.longAccount) * 4); // 反向：散户多头拥挤看空
    const note =
      gl > 65 ? `散户多头极度拥挤（${gl.toFixed(0)}% 账户做多）：反向看空——散户一致看多时往往是阶段性顶部特征，警惕主力收割。` :
      gl > 55 ? `散户偏多（${gl.toFixed(0)}% 账户做多）：反向看空。散户共识方向常常是错的。` :
      gl > 45 ? '多空持仓均衡（45-55%）：中性，无明显拥挤，该指标无信号。' :
      gl > 35 ? `散户偏空（${gl.toFixed(0)}% 账户做多）：反向看多。散户一致看空时反而要留意轧空风险。` :
      `散户空头极度拥挤（${gl.toFixed(0)}% 账户做多，即多数账户做空）：反向看多，勿追空。`;
    totalScore += add({
      name: '散户多空比',
      label: '散户情绪',
      value: gl > 55 ? `${gl.toFixed(0)}% 多 · 拥挤` : gl < 45 ? `${gl.toFixed(0)}% 多 · 空头拥挤` : `${gl.toFixed(0)}% 多 · 均衡`,
      basis: '全体账户 · 多头持仓占比（>55% 偏多拥挤 / <45% 偏空拥挤 / 45-55% 均衡）',
      group: '市场情绪',
      note,
      s,
    }, 6);
    weightSum += 6;
  }

  // 12. 恐慌贪婪指数（反向指标）
  if (fearGreed) {
    const fg = fearGreed.value;
    // 把 alternative.me 的英文分类映射成中文（0-100分位）
    const fgCn =
      fg >= 80 ? '极度贪婪' :
      fg >= 65 ? '贪婪' :
      fg >= 45 ? '中性' :
      fg >= 25 ? '恐惧' :
      '极度恐惧';
    const fgNote =
      fg > 80 ? '极度贪婪：市场过热，历史上常对应阶段性顶部区域。操作参考：多单分批止盈，勿追高，等待情绪冷却。' :
      fg > 65 ? '贪婪区间：多头情绪高涨，趋势末段特征，注意移动止盈。' :
      fg > 45 ? '情绪中性偏多，无极端信号。' :
      fg > 25 ? '恐惧区间：市场偏谨慎。逆向思维——恐慌末期分批布局的赔率通常好于贪婪期追高。' :
      '极度恐惧：市场超卖，历史上常对应阶段性底部区域。操作参考：空单止盈，左侧资金可分批布局，但右侧信号（收复 MA25）确认前仓位要轻。';
    totalScore += add({
      name: '恐慌贪婪指数',
      label: '恐贪指数',
      value: `${fg} · ${fgCn}`,
      basis: 'alternative.me 全市场情绪 0-100',
      group: '市场情绪',
      window: '全市场·日',
      note: fgNote,
      s: fg > 70 ? -0.7 : fg < 30 ? 0.7 : clamp((50 - fg) / 50),
    }, 8);
    weightSum += 8;
  }

  /* ===== 组4：活跃与风险 ===== */

  // 币龄判断：用 1h K 线首条时间戳估算上线多久（Binance 合约最早上市数据都在 K 线里）
  const coinAgeDays = klines[0]?.time ? (Date.now() - klines[0].time) / 86_400_000 : 999;
  const isNewCoin = coinAgeDays < 7;

  // 13. 成交额 + 量比（近 24h vs 前 24h，由 1h K 线计算）
  let volRatio: number | null = null;
  if (klines.length >= 48) {
    const last24 = klines.slice(-24).reduce((s, k) => s + k.quoteVolume, 0);
    const prev24 = klines.slice(-48, -24).reduce((s, k) => s + k.quoteVolume, 0);
    if (prev24 > 0) volRatio = last24 / prev24;
  }
  {
    const vr = volRatio;
    let s = 0;
    let note = '';
    let verdict = `$${formatBigNum(ticker.quoteVolume)} · 流动性充足`;
    // 流动性分级：<$100M 偏低（滑点大）/$100M~$1B 一般（中小仓位正常）/$1B~$5B 充足（大仓位也从容）/>$5B 极佳
    if (ticker.quoteVolume < 100_000_000) {
      note = `24h 成交额 $${formatBigNum(ticker.quoteVolume)}（<$100M，流动性偏低）：滑点成本高，仓位减半、限价单进场。`;
      verdict = `$${formatBigNum(ticker.quoteVolume)} · 流动性偏低`;
    } else if (ticker.quoteVolume < 1_000_000_000) {
      note = `24h 成交额 $${formatBigNum(ticker.quoteVolume)}（$100M~$1B，流动性一般）：中小仓位正常交易，大仓位注意分批。`;
      verdict = `$${formatBigNum(ticker.quoteVolume)} · 流动性一般`;
    } else if (ticker.quoteVolume < 5_000_000_000) {
      note = `24h 成交额 $${formatBigNum(ticker.quoteVolume)}（$1B~$5B，流动性充足）：正常交易。`;
      verdict = `$${formatBigNum(ticker.quoteVolume)} · 流动性充足`;
    } else {
      note = `24h 成交额 $${formatBigNum(ticker.quoteVolume)}（>$5B，流动性极佳）：大额进出基本无滑点。`;
      verdict = `$${formatBigNum(ticker.quoteVolume)} · 流动性极佳`;
    }
    if (vr !== null) {
      if (vr > 5 && isNewCoin) {
        note = `⚠️ 新币（上线仅约 ${Math.max(1, coinAgeDays).toFixed(0)} 天）：量比 ${vr.toFixed(1)}x 是前一日几乎无成交导致的假象，不可作放量依据；请直接看 24h 成交额绝对值（$${formatBigNum(ticker.quoteVolume)}）判断流动性。`;
        verdict = `$${formatBigNum(ticker.quoteVolume)} · 新币量比失真`;
      } else if (vr > 5) {
        s = chg >= 0 ? 0.3 : -0.3;
        note = `量比 ${vr.toFixed(1)}x 异常放大（近24h成交/前24h成交），且 24h 价格${chg >= 0 ? `涨 ${chg.toFixed(2)}%` : `跌 ${Math.abs(chg).toFixed(2)}%`} → 大概率是突发行情异动（重大消息/${chg >= 0 ? '强轧空爆拉' : '强恐慌瀑布'}）。当前方向${chg >= 0 ? '向上：顺势偏多，勿逆势摸顶抄空' : '向下：顺势偏空，勿逆势接刀抄底'}，异动行情波动极大，仓位务必轻且止损跟紧。`;
        verdict = `$${formatBigNum(ticker.quoteVolume)} · 异常放量 ${vr.toFixed(1)}x${chg >= 0 ? ' ↑' : ' ↓'}`;
      } else if (vr > 1.5 && chg > 0) {
        s = 0.3;
        note = `量价齐升（量比 ${vr.toFixed(2)}x）：涨幅有放量确认，真实资金在追，顺势持多可信度高。`;
        verdict = `$${formatBigNum(ticker.quoteVolume)} · 量增价涨：真资金追`;
      } else if (vr > 1.5 && chg < 0) {
        s = -0.3;
        note = `量比 ${vr.toFixed(2)}x：抛压有放量确认，反弹勿急抄，等量能萎缩企稳再接。`;
        verdict = `$${formatBigNum(ticker.quoteVolume)} · 放量下跌：抛压重`;
      } else if (vr < 0.7) {
        note += `当前缩量（量比 ${vr.toFixed(2)}x）——缩量行情持续性存疑，突破需放量确认，警惕假突破。`;
        verdict = `$${formatBigNum(ticker.quoteVolume)} · 缩量 ${vr.toFixed(2)}x`;
      } else {
        verdict = `$${formatBigNum(ticker.quoteVolume)} · 量能平稳`;
      }
    }
    totalScore += add({
      name: '24h成交额',
      label: '成交量能',
      value: verdict,
      basis: '',
      group: '活跃与风险',
      window: '24h',
      note,
      s,
    }, 3);
    weightSum += 3;
  }

  // 14. ATR 波动率
  const a = atr(klines);
  let atrPct: number | null = null;
  if (a !== null) {
    atrPct = (a / last) * 100;
    const note =
      atrPct > 3 ? `波动剧烈（${periodLabel} ATR≈${atrPct.toFixed(2)}%）：单${periodLabel}平均波幅 3%+。操作参考：杠杆务必降档（建议 ≤3x），止损放宽至 1.5-2×ATR（约 ${(atrPct * 1.5).toFixed(1)}-${(atrPct * 2).toFixed(1)}%）否则极易被扫。` :
      atrPct > 1.2 ? `波动适中（${periodLabel} ATR≈${atrPct.toFixed(2)}%）：正常交易环境，止损参考 1.5-2×ATR（约 ${(atrPct * 1.5).toFixed(1)}-${(atrPct * 2).toFixed(1)}%）。` :
      `波动极低（${periodLabel} ATR≈${atrPct.toFixed(2)}%）：布林收口、动能萎缩，通常临近方向性变盘。`;
    totalScore += add({
      name: 'ATR14',
      label: '波动率 ATR',
      value: `${atrPct.toFixed(2)}%`,
      basis: `ATR(14) / 现价 · 风控参数 · 按当前周期K线计算`,
      group: '活跃与风险',
      note,
      s: 0,
    }, 0);
    weightSum += 0;
  }

  /* ===== 综合结论 ===== */

  const finalScore = weightSum > 0
    ? Math.max(-100, Math.min(100, (totalScore / weightSum) * 100))
    : 0;

  /* ===== 组内排序 ===== */
  reorderGroups();

  const sorted = [...contributions].sort((x, y) => Math.abs(y.score) - Math.abs(x.score));
  const topBull = sorted.filter((c) => c.score > 0).slice(0, 3);
  const topBear = sorted.filter((c) => c.score < 0).slice(0, 3);
  const fmt = (c: Contribution) => `${c.label}${c.value ? `(${c.value})` : ''}`;

  let overall: 'bull' | 'bear' | 'neutral';
  let overallText: string;

  if (finalScore > 20) {
    overall = 'bull';
    overallText = `偏多：${topBull.map(fmt).join('、')}`;
    if (topBear.length) overallText += `；风险点：${topBear.slice(0, 2).map(fmt).join('、')}`;
  } else if (finalScore < -20) {
    overall = 'bear';
    overallText = `偏空：${topBear.map(fmt).join('、')}`;
    if (topBull.length) overallText += `；潜在反弹因素：${topBull.slice(0, 2).map(fmt).join('、')}`;
  } else {
    overall = 'neutral';
    overallText = topBull.length && topBear.length
      ? `多空交织：${topBull.slice(0, 2).map(fmt).join('、')} 偏多，但 ${topBear.slice(0, 2).map(fmt).join('、')} 偏空`
      : '多空信号均衡';
  }
  if (divergenceNote) overallText += `。${divergenceNote}`;

  /* ===== 资金流向总览（具体流入/流出 + 加仓/减仓） ===== */

  const fmtUsd = (n: number) => `${n >= 0 ? '+' : '-'}$${formatBigNum(Math.abs(n))}`;
  const flowParts: string[] = [];
  if (takerNetUsd !== null) {
    // 净额占主动买卖总量的比例，衡量主动买卖失衡程度
    const takerTotal = takerBuyUsd + takerSellUsd;
    const netPct = takerTotal > 0 ? (takerNetUsd / takerTotal) * 100 : 0;
    const domWord = Math.abs(netPct) < 3 ? '买卖基本均衡' : Math.abs(netPct) < 10
      ? `${takerNetUsd >= 0 ? '买盘略' : '卖盘略'}占优`
      : `${takerNetUsd >= 0 ? '买盘' : '卖盘'}明显占优`;
    flowParts.push(`主动买卖净${takerNetUsd >= 0 ? '流入' : '流出'} ${fmtUsd(takerNetUsd)}（${netPct >= 0 ? '+' : ''}${netPct.toFixed(1)}%，${domWord}）`);
  }
  if (oiNotionalChg !== null) {
    const oiWinLabel = interval === '4h' ? '4h' : interval === '1d' ? '24h' : '1h';
    // 持仓变化的"幅度强弱"不再用固定阈值（BTC 和小币波动差异巨大）
    // 改为用 24h ATR% 作为该币种的"正常波动尺度"：
    //   BTC（ATR≈1%）→ OI 轻微<1%，中等1~2.5%，显著>2.5%
    //   小币（ATR≈5%）→ OI 轻微<5%，中等5~12.5%，显著>12.5%
    const base = atrPct24h ?? 1.2;
    const oiMinor = base;              // 轻微阈值 = 1× 日 ATR%
    const oiStrong = base * 2.5;       // 显著阈值 = 2.5× 日 ATR%
    const pctStr = oiPctChg !== null ? `（${oiPctChg >= 0 ? '+' : ''}${oiPctChg.toFixed(1)}%，${Math.abs(oiPctChg) < oiMinor ? '幅度轻微' : Math.abs(oiPctChg) < oiStrong ? '中等力度' : '力度显著'}）` : '';
    flowParts.push(`${oiWinLabel} 持仓名义价值 ${fmtUsd(oiNotionalChg)}${pctStr}${oiNotionalChg > 0 ? '（增量资金在加仓）' : oiNotionalChg < 0 ? '（资金在减仓离场）' : '（持平）'}`);
  }
  let flowVerdict = '';
  if (takerNetUsd !== null && oiNotionalChg !== null) {
    if (takerNetUsd > 0 && oiNotionalChg > 0) flowVerdict = '资金整体流入且持仓增加：增量做多，上涨有资金支撑';
    else if (takerNetUsd < 0 && oiNotionalChg > 0) flowVerdict = '主动卖盘占优但持仓增加：空头在加仓压价，防继续下探';
    else if (takerNetUsd > 0 && oiNotionalChg < 0) flowVerdict = '主动买盘占优但持仓下降：空头回补推动，新多未进场，涨幅持续性存疑';
    else flowVerdict = '资金流出且持仓下降：多头在离场，防守为主';
  }
  const flowSummary = flowParts.length
    ? `资金流向总览：${flowParts.join('；')}${flowVerdict ? `——${flowVerdict}` : ''}`
    : '资金流向总览：数据不足';

  /* ===== 市场情绪总览 ===== */

  const sParts: string[] = [];
  if (topPos) sParts.push(`大户 ${Math.round(topPos.longAccount * 100)}% 多（${topPos.longAccount > 0.55 ? '偏多' : topPos.longAccount < 0.45 ? '偏空' : '均衡'}）`);
  if (globalAcct) sParts.push(`散户 ${Math.round(globalAcct.longAccount * 100)}% 多（${globalAcct.longAccount > 0.55 ? '偏多' : globalAcct.longAccount < 0.45 ? '偏空' : '均衡'}）`);
  if (fearGreed) {
    const fg = fearGreed.value;
    const fgCn =
      fg >= 80 ? '极度贪婪' :
      fg >= 65 ? '贪婪' :
      fg >= 45 ? '中性' :
      fg >= 25 ? '恐惧' :
      '极度恐惧';
    // 恐贪指数是反向指标：贪婪=市场过热（回调风险），恐惧=超跌（反弹机会）
    const fgDir = fg >= 65 ? '偏空信号' : fg < 45 ? '偏多信号' : '中性';
    sParts.push(`恐贪 ${fg} ${fgCn}（反向：${fgDir}）`);
  }
  let sVerdict = '';
  if (topPos && globalAcct) {
    const tDir = topPos.longAccount - 0.5;
    const gDir = globalAcct.longAccount - 0.5;
    if (Math.abs(tDir) > 0.05 && Math.sign(tDir) !== Math.sign(gDir) && Math.abs(gDir) > 0.05) {
      sVerdict = `大户与散户方向对立，跟大户不跟散户`;
    } else if (tDir > 0.05 && gDir > 0.05) {
      sVerdict = '大户散户一致看多，情绪偏热，注意拥挤度';
    } else if (tDir < -0.05 && gDir < -0.05) {
      sVerdict = '大户散户一致看空，情绪偏冷，防轧空反弹';
    } else {
      sVerdict = '情绪总体中性，无明显拥挤';
    }
    // 恐贪是反向指标，和持仓方向对着看：大户偏多但恐贪贪婪 = 大户方向被恐贪部分抵消
    if (fearGreed) {
      const fg = fearGreed.value;
      if (fg >= 65 && tDir > 0.05) {
        sVerdict = '大户偏多但恐贪指数贪婪（反向偏空），多空信号互相抵消，整体中性';
      } else if (fg < 45 && tDir < -0.05) {
        sVerdict = '大户偏空但恐贪指数恐惧（反向偏多），空多信号互相抵消，整体中性';
      }
    }
  }
  const sentimentSummary = sParts.length
    ? `情绪总览：${sParts.join(' · ')}${sVerdict ? `——${sVerdict}` : ''}`
    : '情绪总览：数据不足';

  /* ===== 具体操作建议（价格点位） ===== */

  // 价格显示精度
  const dp = last >= 100 ? 2 : last >= 1 ? 4 : 5;
  const fp = (n: number) => n.toFixed(dp);
  const atrAbs = a ?? last * 0.02; // ATR 缺失时用 2% 兜底

  // 开单位置：多头回踩 MA7~MA25 区间；空头反弹至该区间。
  // 均线发散过大（如暴涨后 MA7 远离 MA25）时区间会宽达 20%+，收窄为锚定侧 1×ATR：
  //   多头锚定较低均线（更低的回踩价），空头锚定较高均线（更高的反弹价）
  const maLow = ma7 !== null && ma25 !== null ? Math.min(ma7, ma25) : null;
  const maHigh = ma7 !== null && ma25 !== null ? Math.max(ma7, ma25) : null;

  let action: string;
  if (finalScore > 20) {
    const stop = ma25 !== null ? ma25 - atrAbs * 0.8 : last - atrAbs * 1.5;
    const t1 = Math.max(ticker.highPrice, last + atrAbs * 1.5);
    const t2 = t1 + atrAbs * 2;
    const entryLow = maLow;
    const entryHigh = maHigh !== null ? Math.min(maHigh, maLow! + atrAbs) : null; // 区间过宽时收窄到 1×ATR
    action = entryLow !== null && entryHigh !== null
      ? `做多参考：开单位置 ${fp(entryLow)} ~ ${fp(entryHigh)}（回踩 MA7/MA25 企稳分批进场${finalScore <= 40 ? '，轻仓' : ''}）；止损 ${fp(stop)}（MA25 下方）；止盈 ${fp(t1)} → ${fp(t2)}（分批落袋）`
      : `做多参考：现价附近轻仓分批，止损 ${fp(stop)}，止盈 ${fp(t1)} → ${fp(t2)}`;
  } else if (finalScore < -20) {
    const stop = ma25 !== null ? ma25 + atrAbs * 0.8 : last + atrAbs * 1.5;
    const t1 = Math.min(ticker.lowPrice, last - atrAbs * 1.5);
    const t2 = t1 - atrAbs * 2;
    const entryHigh = maHigh;
    const entryLow = maLow !== null ? Math.max(maLow, maHigh! - atrAbs) : null; // 区间过宽时收窄到 1×ATR
    action = entryLow !== null && entryHigh !== null
      ? `做空参考：开单位置 ${fp(entryHigh)} ~ ${fp(entryLow)}（反弹至 MA7/MA25 压力位分批进场${finalScore >= -40 ? '，轻仓' : ''}）；止损 ${fp(stop)}（MA25 上方）；止盈 ${fp(t1)} → ${fp(t2)}（分批落袋）`
      : `做空参考：现价附近轻仓分批，止损 ${fp(stop)}，止盈 ${fp(t1)} → ${fp(t2)}`;
  } else {
    // 中性：不给开单建议，等方向明确
    action = `信号中性：多空力量均衡，暂不开单。等趋势结构（MA排列）与资金流向（持仓量变化+主动买卖）方向一致后再进场。`;
  }

  return {
    overall,
    overallScore: Math.round(finalScore),
    overallText,
    action,
    flowSummary,
    sentimentSummary,
    signals,
  };
}
