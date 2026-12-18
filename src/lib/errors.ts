/**
 * 工具层的错误与结果约定
 *
 * 设计目标：**模型能读懂并自我纠正**。
 *   - 业务错误不让异常冒到 MCP 协议层，而是返回 isError:true + 结构化的 code/hint
 *   - 所有正例都带 schemaVersion，返回结构可演进（模型/客户端可据此判断字段语义）
 */

export interface ToolFailure {
  code:
    | 'INVALID_ARGUMENT'
    | 'INVALID_SYMBOL'
    | 'RATE_LIMITED'
    | 'UPSTREAM_UNREACHABLE'
    | 'NOT_FOUND'
    | 'INTERNAL';
  message: string;
  hint?: string;
}

export class ToolError extends Error {
  code: ToolFailure['code'];
  hint?: string;
  constructor(code: ToolFailure['code'], message: string, hint?: string) {
    super(message);
    this.code = code;
    this.hint = hint;
  }
}

export interface ToolResult {
  /** SDK 要求结果对象带索引签名（允许 _meta 等附加字段） */
  [key: string]: unknown;
  content: { type: 'text'; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

/** 返回成功结果：文字给人/模型看，structuredContent 给程序用，字段保持稳定 */
export function ok(payload: Record<string, unknown>, text?: string): ToolResult {
  const body = { schemaVersion: 1, ...payload };
  return {
    content: [{ type: 'text', text: text ?? JSON.stringify(body, null, 2) }],
    structuredContent: body,
  };
}

/** 把任意异常翻译成模型能自愈的错误信息 */
export function failure(e: unknown): ToolResult {
  const f = normalizeError(e);
  const payload = { schemaVersion: 1, ok: false, error: f };
  return {
    content: [
      {
        type: 'text',
        text: `调用失败（${f.code}）：${f.message}${f.hint ? `\n建议：${f.hint}` : ''}`,
      },
    ],
    structuredContent: payload,
    isError: true,
  };
}

export function normalizeError(e: unknown): ToolFailure {
  if (e instanceof ToolError) return { code: e.code, message: e.message, hint: e.hint };
  const msg = e instanceof Error ? e.message : String(e);

  if (/\b400\b/.test(msg)) {
    return {
      code: 'INVALID_SYMBOL',
      message: '行情接口拒绝了请求，通常是交易对不存在或拼写错误',
      hint: '只支持 USDT 本位永续，格式如 BTCUSDT / ETHUSDT / SOLUSDT（全大写、无分隔符）',
    };
  }
  if (/限流封禁|418/.test(msg)) {
    return {
      code: 'RATE_LIMITED',
      message: msg || '行情源限流封禁中',
      hint: '等待封禁时间结束再试；短时间内不要重复调用同一工具',
    };
  }
  if (/\b429\b/.test(msg)) {
    return {
      code: 'RATE_LIMITED',
      message: '行情源请求频率超限',
      hint: '等待 30 秒后重试，或减少调用频率',
    };
  }
  if (/fetch failed|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|aborted|timeout/i.test(msg)) {
    return {
      code: 'UPSTREAM_UNREACHABLE',
      message: '行情源暂时不可达（网络或代理问题）',
      hint: '稍后重试；长期失败可通过环境变量 COMPASS_FAPI_BASE 指定可用的 Binance 反代地址',
    };
  }
  return { code: 'INTERNAL', message: msg || '未知错误' };
}

/** 交易对校验：提前拦截明显错误，避免浪费一次上游请求 */
export function assertSymbol(raw: string): string {
  const s = String(raw || '').trim().toUpperCase().replace(/[-_/ ]/g, '');
  if (!s) {
    throw new ToolError('INVALID_ARGUMENT', '缺少 symbol 参数', '示例：BTCUSDT');
  }
  if (!/^[A-Z0-9]{4,20}$/.test(s)) {
    throw new ToolError('INVALID_ARGUMENT', `symbol 格式不合法：${raw}`, '只写字母数字，如 BTCUSDT');
  }
  if (!s.endsWith('USDT')) {
    throw new ToolError(
      'INVALID_ARGUMENT',
      `只支持 USDT 本位永续合约，收到：${raw}`,
      '把交易对改成以 USDT 结尾，如 BTCUSDT；不要传现货币种或合约代码',
    );
  }
  return s;
}
