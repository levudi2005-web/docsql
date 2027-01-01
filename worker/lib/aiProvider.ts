/**
 * Bộ chuyển đổi giao thức cho từng họ nhà cung cấp AI. Chỉ dùng `fetch` của
 * runtime (Cloudflare Workers / Node), không thêm phụ thuộc.
 *
 * Không có hàm nào ở đây ghi log URL hay header: API key chỉ nằm trong request
 * gửi đi và không bao giờ được trả về, ghi log hay đưa vào phản hồi lỗi.
 */

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string }

export type ChatResult = {
  text: string
  promptTokens: number
  completionTokens: number
  requestId: string | null
  modelKey: string
}

export type ChatOptions = { maxTokens: number; temperature?: number; timeoutMs: number }

export type AiError = Error & { code: string; httpStatus: number }

export function aiError(code: string, httpStatus: number, message: string): AiError {
  const error = new Error(message) as AiError
  error.code = code
  error.httpStatus = httpStatus
  return error
}

export function isAiError(error: unknown): error is AiError {
  return error instanceof Error && typeof (error as AiError).code === 'string'
}

export type ProviderKindInfo = {
  kind: string
  label: string
  baseUrl: string
  defaultModel: string
}

/** Danh mục họ nhà cung cấp hỗ trợ; `openai-compatible` dùng cho mọi API tương thích OpenAI. */
export const PROVIDER_KINDS: ProviderKindInfo[] = [
  { kind: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini' },
  { kind: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-chat' },
  { kind: 'anthropic', label: 'Anthropic Claude', baseUrl: 'https://api.anthropic.com/v1', defaultModel: 'claude-3-5-haiku-latest' },
  { kind: 'gemini', label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', defaultModel: 'gemini-1.5-flash' },
  { kind: 'groq', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', defaultModel: 'llama-3.1-8b-instant' },
  { kind: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', defaultModel: 'openai/gpt-4o-mini' },
  { kind: 'openai-compatible', label: 'OpenAI-compatible', baseUrl: '', defaultModel: '' },
]

export function providerKindInfo(kind: string): ProviderKindInfo | null {
  return PROVIDER_KINDS.find((item) => item.kind === kind) ?? null
}

function trimSlash(value: string): string {
  return value.replace(/\/+$/, '')
}

async function postJson(url: string, headers: Record<string, string>, body: unknown, timeoutMs: number): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(1_000, timeoutMs))
  try {
    return await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw aiError('timeout', 504, 'provider_timeout')
    throw aiError('network_error', 502, 'provider_unreachable')
  } finally {
    clearTimeout(timer)
  }
}

/** Đọc thông điệp lỗi của nhà cung cấp nhưng cắt ngắn và che mọi chuỗi giống key. */
async function providerError(response: Response): Promise<string> {
  let text = ''
  try {
    text = (await response.text()).slice(0, 400)
  } catch {
    text = ''
  }
  return text.replace(/(sk-|key=)[A-Za-z0-9_-]{8,}/g, '$1***').replace(/\s+/g, ' ').trim().slice(0, 180)
}

type OpenAiResponse = {
  choices?: Array<{ message?: { content?: string | null } }>
  usage?: { prompt_tokens?: number; completion_tokens?: number }
  id?: string
}

type AnthropicResponse = {
  content?: Array<{ type?: string; text?: string }>
  usage?: { input_tokens?: number; output_tokens?: number }
  id?: string
}

type GeminiResponse = {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number }
  responseId?: string
}

export async function chatCompletion(
  input: { kind: string; baseUrl: string; modelKey: string; apiKey: string },
  messages: ChatMessage[],
  options: ChatOptions,
): Promise<ChatResult> {
  const base = trimSlash(input.baseUrl)
  if (!/^https?:\/\//i.test(base)) throw aiError('bad_provider_url', 400, 'invalid_base_url')

  if (input.kind === 'anthropic') {
    const system = messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n\n')
    const turns = messages.filter((message) => message.role !== 'system').map((message) => ({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content: message.content,
    }))
    const response = await postJson(
      `${base}/messages`,
      { 'x-api-key': input.apiKey, 'anthropic-version': '2023-06-01' },
      { model: input.modelKey, max_tokens: options.maxTokens, temperature: options.temperature ?? 0.2, system, messages: turns },
      options.timeoutMs,
    )
    if (!response.ok) throw aiError('upstream_http', response.status, await providerError(response))
    const data = (await response.json()) as AnthropicResponse
    return {
      text: (data.content ?? []).filter((part) => part.type === 'text').map((part) => part.text ?? '').join('').trim(),
      promptTokens: Number(data.usage?.input_tokens ?? 0),
      completionTokens: Number(data.usage?.output_tokens ?? 0),
      requestId: data.id ?? null,
      modelKey: input.modelKey,
    }
  }

  if (input.kind === 'gemini') {
    const system = messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n\n')
    const contents = messages.filter((message) => message.role !== 'system').map((message) => ({
      role: message.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: message.content }],
    }))
    const url = `${base}/models/${encodeURIComponent(input.modelKey)}:generateContent?key=${encodeURIComponent(input.apiKey)}`
    const response = await postJson(url, {}, {
      systemInstruction: system ? { parts: [{ text: system }] } : undefined,
      contents,
      generationConfig: { maxOutputTokens: options.maxTokens, temperature: options.temperature ?? 0.2 },
    }, options.timeoutMs)
    if (!response.ok) throw aiError('upstream_http', response.status, await providerError(response))
    const data = (await response.json()) as GeminiResponse
    return {
      text: (data.candidates?.[0]?.content?.parts ?? []).map((part) => part.text ?? '').join('').trim(),
      promptTokens: Number(data.usageMetadata?.promptTokenCount ?? 0),
      completionTokens: Number(data.usageMetadata?.candidatesTokenCount ?? 0),
      requestId: data.responseId ?? null,
      modelKey: input.modelKey,
    }
  }

  // openai | deepseek | groq | openrouter | openai-compatible
  const response = await postJson(
    `${base}/chat/completions`,
    { authorization: `Bearer ${input.apiKey}` },
    {
      model: input.modelKey,
      messages: messages.map((message) => ({ role: message.role, content: message.content })),
      max_tokens: options.maxTokens,
      temperature: options.temperature ?? 0.2,
    },
    options.timeoutMs,
  )
  if (!response.ok) throw aiError('upstream_http', response.status, await providerError(response))
  const data = (await response.json()) as OpenAiResponse
  return {
    text: (data.choices?.[0]?.message?.content ?? '').trim(),
    promptTokens: Number(data.usage?.prompt_tokens ?? 0),
    completionTokens: Number(data.usage?.completion_tokens ?? 0),
    requestId: data.id ?? null,
    modelKey: input.modelKey,
  }
}
