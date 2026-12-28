// llama.cpp's llama-server, through its OpenAI-compatible /v1/chat/completions endpoint, with
// streaming. Loopback only: the config schema refuses any other host, and so does this code.
// Tested against a local stub server; see docs/MODELS.md for setting up the real runtime.

import type { ChatChunk, ChatRequest, HttpFetch, Provider } from './provider.js';
import { ProviderError, sseJson } from './provider.js';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function llamacppProvider(baseUrl: string, model: string, fetchImpl: HttpFetch = globalThis.fetch as unknown as HttpFetch): Provider {
  const url = new URL(`${baseUrl.replace(/\/$/, '')}/chat/completions`);
  if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname)) throw new ProviderError('the llama.cpp provider only talks to 127.0.0.1');
  return {
    id: `llamacpp:${model}`,
    locality: 'local',
    async *chat(req: ChatRequest, signal: AbortSignal): AsyncIterable<ChatChunk> {
      const body = {
        model,
        stream: true,
        max_tokens: req.maxTokens,
        messages: req.messages,
        ...(req.jsonSchema ? { response_format: { type: 'json_object', schema: req.jsonSchema } } : {}),
      };
      let res: Awaited<ReturnType<HttpFetch>>;
      try {
        res = await fetchImpl(url.href, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
      } catch {
        throw new ProviderError(signal.aborted ? 'cancelled' : `local model server not reachable at ${url.origin} (is llama-server running? try aegis doctor)`);
      }
      if (!res.ok || !res.body) throw new ProviderError(`local model server: HTTP ${res.status}`);
      for await (const event of sseJson(res.body)) {
        const delta = (event as { choices?: { delta?: { content?: unknown } }[] }).choices?.[0]?.delta?.content;
        if (typeof delta === 'string' && delta) yield { text: delta };
      }
    },
  };
}
