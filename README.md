# mcp-compass

把「币市罗盘」的行情分析能力封装成一个独立的 **MCP server**（stdio），让 Claude Desktop / Cursor 等任意 MCP 客户端直接查询永续合约数据、读取加权信号、检索合约知识库。

部署形态：本地进程，无需 API Key、无需数据库、无写入权限，只读公开行情。

```text
Claude Desktop / Cursor ──stdio──> mcp-compass ──https──> Binance USDT-M 永续
                                        └──────────────> alternative.me 恐贪指数
                                        └──────────────> 本地 BM25 知识库（22 块）
```

## 工具

| Tool | 用途 | 参数 | 关键返回 |
| --- | --- | --- | --- |
| `get_market_snapshot` | 一眼看清当前环境：价格、24h 涨跌、资金费率、持仓量、恐贪指数 | `symbol` | `price` `change24hPct` `funding{ratePct,annualizedPct,payer}` `openInterest{notionalUsd,change1hPct}` `fearGreed{value,classification}` |
| `get_signal` | 13 个指标加权打分，给方向、理由和风险 | `symbol` `interval`(`1h`/`4h`/`1d`) | `overall`(bull/bear/neutral) `overallScore`(-100~100) `verdict` `action` `reasons[]` `risks[]` `conflicts[]` |
| `search_education` | 用 BM25 检索《合约投教库》：杠杆/保证金/强平价/费率/指标/风控 | `query` `topK`(1-5) | `hitCount` `hits[]{title,score,text}` `note` |

设计约束：

- 只暴露**免费只读计算**能力，不包装付费权益（导出卡片、去水印等）。
- 每个成功结果都带 `schemaVersion: 1`，字段可演进。
- 失败不抛协议错误，而是 `isError: true` + `error.code` + `error.hint`，让模型能自己改正参数后重试。
- `search_education` 没有命中不算错误：返回 `hitCount: 0` 并提示"用通用知识回答"，避免模型硬编造文档内容。

## 快速开始

要求 Node.js ≥ 22.9（脚本用了 `--env-file-if-exists`）。

```bash
npm install
cp .env.example .env   # 可选：填自建 Binance 反代地址，见下方「环境变量」
npm run build          # tsc → dist/，并复制 RAG 数据到 dist/data/
npm run smoke          # 用官方 MCP client 真实拉起进程，跑 23 条断言
```

> 默认直连 `fapi.binance.com`。如果所在网络直连不通（国内常见），`smoke` 会报 `UPSTREAM_UNREACHABLE`，此时在 `.env` 里配置 `COMPASS_FAPI_BASE` 指向任意可达的 Binance 反代即可。`.env` 不进仓库。

`npm run smoke` 覆盖：工具清单、三个工具的正常返回、小写交易对归一化、非法交易对、非法 interval、无关问题的空结果、不存在的交易对。正常输出结尾：

```text
[smoke] 23 passed, 0 failed
```

想用图形化调试器逐个点工具：

```bash
npm run inspector   # npx @modelcontextprotocol/inspector node dist/index.js
```

## 接入客户端

### Claude Desktop（Windows）

编辑 `%APPDATA%\Claude\claude_desktop_config.json`：

```json
{
  "mcpServers": {
    "compass": {
      "command": "node",
      "args": [
        "--env-file-if-exists=D:/decenter/mcp-compass/.env",
        "D:/decenter/mcp-compass/dist/index.js"
      ]
    }
  }
}
```

macOS / Linux 把两个绝对路径换成 `/path/to/mcp-compass/...`；不需要反代就删掉第一个参数。保存后完全退出并重启 Claude Desktop，在输入框左侧「+」→ `Connectors` 里应能看到 `compass`（新版界面不显示锤子图标，工具在 Connectors 与 `Tool access` 里管理）。

### Cursor

`~/.cursor/mcp.json`（或项目内 `.cursor/mcp.json`）写入同样的 `mcpServers` 配置，然后在 Cursor 设置的 MCP 面板里启用。

### 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `COMPASS_FAPI_BASE` | `https://fapi.binance.com`（直连） | 改为自建反代地址后，请求先走反代；反代失败（网络异常 / 403 / 451 / 5xx）自动回退直连。地址只放本地 `.env`，不要提交到仓库 |

## 调用示例

问模型："帮我看下 BTC 现在的费率和持仓，再给个方向"。

模型会先调 `get_market_snapshot`：

```json
{
  "schemaVersion": 1,
  "tool": "get_market_snapshot",
  "symbol": "BTCUSDT",
  "price": 44574.7,
  "change24hPct": -0.85,
  "high24h": 46483.2,
  "low24h": 44316,
  "quoteVolume24hUsd": 14825927293,
  "funding": {
    "ratePct": 0.0065,
    "intervalHours": 8,
    "annualizedPct": 7.1,
    "nextFundingTime": "2026-12-18T08:00:00.000Z",
    "payer": "longs"
  },
  "openInterest": { "notionalUsd": 5009732146, "change1hPct": -0.42 },
  "fearGreed": { "value": 8, "classification": "Extreme Fear" },
  "updatedAt": "2026-12-18T03:39:40.289Z"
}
```

再调 `get_signal`（文字部分会同时返回，便于直接引用）：

```json
{
  "schemaVersion": 1,
  "tool": "get_signal",
  "symbol": "BTCUSDT",
  "interval": "1h",
  "overall": "neutral",
  "overallScore": -18,
  "verdict": "多空交织：大户持仓方向(68% 多)、恐贪指数(8 · 极度恐惧) 偏多，但 持仓量变化(+1.1%)、MACD 动能(空头 · 动能增强) 偏空",
  "action": "……",
  "reasons": [{ "label": "恐贪指数", "value": "8 · 极度恐惧", "note": "……" }],
  "risks": ["MACD 动能 空头 · 动能增强（与综合方向相反）"],
  "indicatorCount": 13
}
```

问概念类问题（"强平价怎么算"）时，模型先调 `search_education`，拿到原文片段再回答：

```json
{
  "schemaVersion": 1,
  "tool": "search_education",
  "query": "强平价怎么算",
  "hitCount": 1,
  "hits": [{ "title": "强平价怎么来的", "source": "合约投教库.md", "score": 23.93, "text": "……" }],
  "note": "以下是知识库原文片段，回答时以这些内容为准……"
}
```

## 实际调用效果（Claude Desktop）

配好之后直接说人话即可，客户端会自动决定调哪个工具：

![Claude Desktop 里调用 compass](docs/claude-desktop-demo.png)

这一轮里模型自己决定调用了 `get_signal` 与 `get_market_snapshot`，拿到 JSON 后才写结论。要验证「数字不是模型编的」，把回复里的价格、涨跌幅、资金费率、持仓量与 `npm run smoke` 输出的真实返回值对一下——完全一致，模型只负责把结构化字段组织成中文。

## 错误契约

所有错误都走同一形状，模型可据此自我修正：

```json
{
  "schemaVersion": 1,
  "ok": false,
  "error": {
    "code": "INVALID_ARGUMENT",
    "message": "只支持 USDT 本位永续合约，收到：BTCXXX",
    "hint": "把交易对改成以 USDT 结尾，如 BTCUSDT；不要传现货币种或合约代码"
  }
}
```

| code | 触发场景 | 模型该怎么办 |
| --- | --- | --- |
| `INVALID_ARGUMENT` | symbol 为空/格式错/非 USDT 结尾；query 过短过长 | 按 `hint` 修正参数重试 |
| `INVALID_SYMBOL` | 上游返回 400：交易对不存在 | 换成有效交易对，或向用户确认币种 |
| `RATE_LIMITED` | 429 / 418 封禁 | 等待后重试，别连续重试 |
| `UPSTREAM_UNREACHABLE` | 网络不可达、超时 | 稍后重试；提示配置 `COMPASS_FAPI_BASE` |
| `INTERNAL` | 其他未预期异常 | 如实告知用户，不要编造数据 |

参数本身不合法时（如 `interval: "7m"`），由 SDK 在进入 handler 前用 zod schema 拦下，返回 `Input validation error: ... expected one of "1h"|"4h"|"1d"`。

## 项目结构

```text
mcp-compass/
├─ src/
│  ├─ index.ts            # serveStdio + 三个 registerTool（description 面向模型）
│  ├─ tools/
│  │  ├─ market.ts        # get_market_snapshot
│  │  ├─ signal.ts        # get_signal（复用 13 指标加权分析）
│  │  └─ education.ts     # search_education（BM25）
│  ├─ lib/
│  │  ├─ binance.ts       # 行情抓取：45s 缓存、并发去重、换源兜底、429 退避
│  │  ├─ signals.ts       # 13 指标纯函数打分层（与线上小程序同源）
│  │  ├─ rag.ts           # BM25 字符 bigram 检索（阈值 MIN_SCORE=8, RELATIVE_CUT=0.45）
│  │  └─ errors.ts        # 错误归一化 + symbol 校验 + 统一返回形状
│  └─ data/rag-data.json  # 构建时复制到 dist/data/
└─ scripts/
   ├─ copy-data.mjs
   └─ smoke.mjs           # stdio 端到端冒烟
```

## 设计取舍

- **只做 stdio**：求职演示与本地使用足够，远程 Streamable HTTP 版会让鉴权、限流、部署复杂度翻倍，收益很低，主动砍掉。
- **复制而非抽包**：`binance.ts` / `signals.ts` 从已有项目拷贝进本仓库，而不是发一个 npm 包被两边同时依赖。理由：线上产品不需要为一个演示项目改构建链，零回归风险。
- **反代 + 直连兜底**：stdio 进程没有页面 origin，必须用绝对地址；Binance 在部分网络下不可直连，所以默认走已有反代，失败自动切直连。
- **stdout 只跑协议**：所有日志走 `stderr`，避免污染 JSON-RPC 流。
- **不用 `outputSchema`**：返回结构由 TS 类型 + description 约束，避免客户端因 schema 校验差异把正常结果当失败。

## 简历写法

> 独立开发 MCP server「mcp-compass」：基于 MCP TypeScript SDK 将行情分析能力封装为 3 个可被大模型调用的工具（行情快照 / 13 指标加权信号 / BM25 知识库检索），采用结构化 JSON + `schemaVersion` 与 `error.code/hint` 契约让模型可自愈；编写 stdio 端到端冒烟脚本覆盖正常与错误路径共 23 条断言，可一行配置接入 Claude Desktop 与 Cursor。

更短的一行版：

> 用 MCP 协议把自研行情分析能力开放给大模型：3 个只读工具 + 结构化错误契约 + 23 条 stdio 端到端断言。

## License

[MIT](LICENSE) © 2026 neverthere

行情数据来自 Binance 与 alternative.me 的公开接口，本项目只做只读计算与整理，不构成投资建议。

