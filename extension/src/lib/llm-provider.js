/**
 * LLM 协议适配层 — 支持 OpenAI 与 Anthropic，含多模态截图
 */

import { parseDataUrl } from './screenshot.js';

export const PROTOCOLS = {
  openai: { label: 'OpenAI', hint: '/v1/chat/completions' },
  anthropic: { label: 'Anthropic', hint: '/v1/messages' },
};

const ANTHROPIC_VERSION = '2023-06-01';

function normalizeBase(base) {
  return (base || '').trim().replace(/\/+$/, '');
}

export function resolveOpenAIUrl(base) {
  const b = normalizeBase(base) || 'https://api.openai.com/v1';
  if (b.endsWith('/chat/completions')) return b;
  if (b.endsWith('/v1')) return `${b}/chat/completions`;
  return `${b}/v1/chat/completions`;
}

export function resolveAnthropicUrl(base) {
  const b = normalizeBase(base) || 'https://api.anthropic.com';
  if (b.endsWith('/messages')) return b;
  if (b.endsWith('/v1')) return `${b}/messages`;
  return `${b}/v1/messages`;
}

function parseResponseBody(text) {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('API 返回空响应');
  if (trimmed.startsWith('<!') || trimmed.startsWith('<html')) {
    throw new Error(
      'API 返回了 HTML 页面而非 JSON。请检查协议类型和 Base URL 是否正确',
    );
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    throw new Error(`无法解析 API 响应为 JSON：${trimmed.slice(0, 160)}`);
  }
}

function extractError(data, status) {
  const msg =
    data?.error?.message ||
    data?.error?.msg ||
    data?.message ||
    (typeof data?.error === 'string' ? data.error : null);
  return msg || `HTTP ${status}`;
}

function messageText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
  }
  return '';
}

function splitAnthropicMessages(messages) {
  let system = '';
  const chat = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      system += (system ? '\n\n' : '') + messageText(msg.content);
    } else if (msg.role === 'user' || msg.role === 'assistant') {
      chat.push({ role: msg.role, content: msg.content });
    }
  }

  if (chat.length === 0 || chat[chat.length - 1].role !== 'user') {
    chat.push({ role: 'user', content: '请继续' });
  }

  return { system, messages: chat };
}

function normalizeOpenAIMessages(messages) {
  return messages.map((msg) => {
    if (msg.role === 'system') return msg;
    if (typeof msg.content === 'string') return msg;
    return { role: msg.role, content: msg.content };
  });
}

function normalizeAnthropicUserContent(content, screenshot) {
  if (!screenshot) {
    return typeof content === 'string' ? content : messageText(content);
  }

  const parsed = parseDataUrl(screenshot);
  if (!parsed) return typeof content === 'string' ? content : messageText(content);

  const parts = [];
  parts.push({
    type: 'image',
    source: {
      type: 'base64',
      media_type: parsed.mediaType,
      data: parsed.base64,
    },
  });
  parts.push({
    type: 'text',
    text: typeof content === 'string' ? content : messageText(content),
  });
  return parts;
}

async function chatOpenAI({ apiKey, apiBase, model, messages, jsonMode = false, maxTokens = 2048 }) {
  const url = resolveOpenAIUrl(apiBase);
  const body = {
    model: model || 'gpt-4o-mini',
    messages: normalizeOpenAIMessages(messages),
    temperature: 0.2,
    max_tokens: maxTokens,
  };
  if (jsonMode) body.response_format = { type: 'json_object' };

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });

  const text = await response.text();
  const data = parseResponseBody(text);

  if (!response.ok) {
    throw new Error(`OpenAI 协议请求失败 (${response.status}): ${extractError(data, response.status)}`);
  }

  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error('OpenAI 协议未返回有效内容');
  return content;
}

async function chatAnthropic({ apiKey, apiBase, model, messages, maxTokens = 2048 }) {
  const url = resolveAnthropicUrl(apiBase);
  const { system, messages: chatMessages } = splitAnthropicMessages(messages);

  const body = {
    model: model || 'claude-3-5-sonnet-20241022',
    max_tokens: maxTokens,
    messages: chatMessages,
  };
  if (system) body.system = system;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify(body),
  });

  const text = await response.text();
  const data = parseResponseBody(text);

  if (!response.ok) {
    throw new Error(`Anthropic 协议请求失败 (${response.status}): ${extractError(data, response.status)}`);
  }

  const content = data.content?.find((b) => b.type === 'text')?.text;
  if (!content) throw new Error('Anthropic 协议未返回有效内容');
  return content;
}

/** 构建带截图的用户消息 */
export function buildVisionUserContent(text, screenshot) {
  if (!screenshot) return text;

  const parsed = parseDataUrl(screenshot);
  if (!parsed) return text;

  return [
    { type: 'text', text },
    {
      type: 'image_url',
      image_url: { url: screenshot, detail: 'high' },
    },
  ];
}

/** Anthropic 专用：在 split 之前把 screenshot 合入最后一条 user 消息 */
export function injectScreenshotIntoMessages(messages, screenshot) {
  if (!screenshot) return messages;

  const parsed = parseDataUrl(screenshot);
  if (!parsed) return messages;

  const result = [...messages];
  for (let i = result.length - 1; i >= 0; i -= 1) {
    if (result[i].role === 'user') {
      const text = messageText(result[i].content);
      result[i] = {
        role: 'user',
        content: normalizeAnthropicUserContent(text, screenshot),
      };
      return result;
    }
  }

  result.push({
    role: 'user',
    content: normalizeAnthropicUserContent('', screenshot),
  });
  return result;
}

/** @param {{ protocol?: string, apiKey: string, apiBase?: string, model?: string, messages: Array, jsonMode?: boolean, maxTokens?: number, screenshot?: string|null }} opts */
export async function chatCompletion(opts) {
  const protocol = opts.protocol === 'anthropic' ? 'anthropic' : 'openai';
  if (!opts.apiKey?.trim()) throw new Error('请先填写 API Key');

  let messages = opts.messages;

  if (opts.screenshot) {
    if (protocol === 'anthropic') {
      messages = injectScreenshotIntoMessages(messages, opts.screenshot);
    } else {
      messages = messages.map((msg, idx) => {
        const isLastUser = msg.role === 'user' &&
          !messages.slice(idx + 1).some((m) => m.role === 'user');
        if (!isLastUser || msg.role !== 'user') return msg;
        return {
          role: 'user',
          content: buildVisionUserContent(messageText(msg.content), opts.screenshot),
        };
      });
    }
  }

  const hasVision = Boolean(opts.screenshot);
  const jsonMode = protocol === 'openai' && opts.jsonMode !== false && !hasVision;

  if (protocol === 'anthropic') {
    return chatAnthropic({ ...opts, messages });
  }
  return chatOpenAI({ ...opts, messages, jsonMode });
}

/** @param {{ protocol?: string, apiKey: string, apiBase?: string, model?: string }} config */
export async function testConnection(config) {
  if (!config.apiKey?.trim()) throw new Error('请先填写 API Key');
  if (!config.model?.trim()) throw new Error('请先填写模型名称');

  const protocol = config.protocol === 'anthropic' ? 'anthropic' : 'openai';
  const start = performance.now();

  const reply = await chatCompletion({
    ...config,
    protocol,
    messages: [{ role: 'user', content: '请只回复 OK' }],
    jsonMode: false,
    maxTokens: 16,
  });

  return {
    success: true,
    latency: Math.round(performance.now() - start),
    model: config.model.trim(),
    protocol,
    reply: reply.trim() || '（无文本回复，但 API 响应正常）',
  };
}

export function protocolLabel(protocol) {
  return PROTOCOLS[protocol === 'anthropic' ? 'anthropic' : 'openai'].label;
}
