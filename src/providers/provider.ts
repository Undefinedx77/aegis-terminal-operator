export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

export interface ChatRequest {
  readonly messages: readonly ChatMessage[];
  readonly maxTokens: number;
  /** When set, ask the model for one JSON object matching this JSON Schema. */
  readonly jsonSchema?: Record<string, unknown>;
}

export interface ChatChunk {
  readonly text: string;
}

export interface Provider {
  /** e.g. 'llamacpp:qwen2.5-1.5b-instruct-q4', 'gemini-free', 'mock' */
  readonly id: string;
  readonly locality: 'local' | 'cloud';
  chat(req: ChatRequest, signal: AbortSignal): AsyncIterable<ChatChunk>;
}

export class ProviderError extends Error {
  override readonly name = 'ProviderError';
}

export type HttpFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  body: ReadableStream<Uint8Array> | null;
}>;

/** Collect a stream into one string (with a hard cap). */
export async function collect(chunks: AsyncIterable<ChatChunk>, onText?: (t: string) => void, cap = 200_000): Promise<string> {
  let out = '';
  for await (const c of chunks) {
    onText?.(c.text);
    out += c.text;
    if (out.length > cap) throw new ProviderError('model output exceeded the size cap');
  }
  return out;
}

/** Parse a server-sent-events body into the JSON payloads of its "data:" lines. */
export async function* sseJson(body: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const part of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(part, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      try {
        yield JSON.parse(data);
      } catch {
        throw new ProviderError('malformed stream from the model server');
      }
    }
  }
}
