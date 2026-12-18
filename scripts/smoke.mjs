/**
 * stdio 端到端冒烟：真实拉起 dist/index.js，按 MCP 协议握手、列工具、逐个调用。
 * 跑法：npm run build && npm run smoke
 * 需要联网（走 Binance 反代 / 直连兜底）。
 */
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const entry = path.join(root, 'dist', 'index.js');

let pass = 0;
const failures = [];

function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const client = new Client({ name: 'compass-smoke', version: '1.0.0' });
// SDK 默认只继承 PATH 等少量环境变量，这里显式透传，保证 .env 里的 COMPASS_FAPI_BASE 能到子进程
const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => typeof v === 'string'));
const transport = new StdioClientTransport({ command: process.execPath, args: [entry], env, stderr: 'inherit' });

await client.connect(transport);
console.log(`[smoke] connected · ${client.getServerVersion()?.name} ${client.getServerVersion()?.version}`);

// 1. 工具清单
const { tools } = await client.listTools();
const names = tools.map((t) => t.name).sort();
check('listTools 返回 3 个工具', names.length === 3, JSON.stringify(names));
check(
  '工具名齐全',
  ['get_market_snapshot', 'get_signal', 'search_education'].every((n) => names.includes(n)),
  JSON.stringify(names),
);
check(
  '每个工具都有 description 与 inputSchema',
  tools.every((t) => t.description && t.description.length > 80 && t.inputSchema?.type === 'object'),
);

async function call(name, args) {
  const t0 = Date.now();
  const res = await client.callTool({ name, arguments: args });
  return { res, ms: Date.now() - t0, data: res.structuredContent };
}

// 2. 正常路径
const snap = await call('get_market_snapshot', { symbol: 'btcusdt' });
check('snapshot 成功', !snap.res.isError, snap.res.content?.[0]?.text?.slice(0, 120));
check('snapshot schemaVersion=1', snap.data?.schemaVersion === 1);
check('snapshot 小写 symbol 被归一化', snap.data?.symbol === 'BTCUSDT', String(snap.data?.symbol));
check('snapshot 有价格', typeof snap.data?.price === 'number' && snap.data.price > 0);
check('snapshot 有资金费率', typeof snap.data?.funding?.ratePct === 'number');
check('snapshot 有恐贪指数', typeof snap.data?.fearGreed?.value === 'number');
console.log(`        BTC ${snap.data?.price} · 24h ${snap.data?.change24hPct}% · ${snap.ms}ms`);

const sig = await call('get_signal', { symbol: 'BTCUSDT', interval: '1h' });
check('signal 成功', !sig.res.isError, sig.res.content?.[0]?.text?.slice(0, 120));
check('signal 13 个指标', sig.data?.indicatorCount === 13, String(sig.data?.indicatorCount));
check('signal 有结论与打分', !!sig.data?.verdict && typeof sig.data?.overallScore === 'number');
check('signal 有理由数组', Array.isArray(sig.data?.reasons) && sig.data.reasons.length > 0);
console.log(`        ${sig.data?.overall} ${sig.data?.overallScore} · ${sig.data?.verdict} · ${sig.ms}ms`);

const rag = await call('search_education', { query: '强平价怎么算' });
check('education 有命中', (rag.data?.hitCount ?? 0) > 0, String(rag.data?.hitCount));
check('education 命中带原文', typeof rag.data?.hits?.[0]?.text === 'string' && rag.data.hits[0].text.length > 40);
console.log(`        ${rag.data?.hitCount} hits · 首条「${rag.data?.hits?.[0]?.title}」· ${rag.ms}ms`);

// 3. 错误 / 边界路径（模型能否自愈）
const badSym = await call('get_market_snapshot', { symbol: 'BTCXXX' });
check('非法交易对 → isError', badSym.res.isError === true);
check('非法交易对 → INVALID_ARGUMENT', badSym.data?.error?.code === 'INVALID_ARGUMENT', String(badSym.data?.error?.code));
check('非法交易对 → 带 hint', !!badSym.data?.error?.hint);
console.log(`        ${badSym.data?.error?.message}`);

const badItv = await call('get_signal', { symbol: 'BTCUSDT', interval: '7m' });
check('非法 interval 被 schema 拦下', badItv.res.isError === true || !!badItv.data?.error);
console.log(`        ${badItv.res.content?.[0]?.text?.slice(0, 140)}`);

const miss = await call('search_education', { query: '你好' });
check('无关问题不算错误', !miss.res.isError);
check('无关问题 hitCount=0 且有提示', miss.data?.hitCount === 0 && !!miss.data?.note);
console.log(`        ${miss.data?.note}`);

const notFound = await call('get_market_snapshot', { symbol: 'ZZZUSDT' });
check('不存在的交易对 → isError', notFound.res.isError === true);
check(
  '不存在的交易对 → 可读错误码',
  ['INVALID_SYMBOL', 'UPSTREAM_UNREACHABLE', 'RATE_LIMITED'].includes(notFound.data?.error?.code),
  String(notFound.data?.error?.code),
);

await client.close();

console.log(`\n[smoke] ${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
