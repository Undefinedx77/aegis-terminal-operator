// Gemini API (free tier) for non-sensitive requests only: the router decides before this is
// called. The key comes from a Keychain reference, is sent in a header, and is never logged.
// Google's free-tier terms let human reviewers read inputs and outputs: never send private data.

import type { ChatChunk, ChatRequest, HttpFetch, Provider } from './provider.js';
import { ProviderError, sseJson } from './provider.js';

export const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

export function geminiProvider(model: string, getKey: () => Promise<string>, fetchImpl: HttpFetch = globalThis.fetch as unknown as HttpFetch): Provider {
  return {
    id: 'gemini-free',
    locality: 'cloud',
    async *chat(req: ChatRequest, signal: AbortSignal): AsyncIterable<ChatChunk> {
      const key = await getKey();
      const system = req.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
      const body = {
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        contents: req.messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
        generationConfig: { maxOutputTokens: req.maxTokens, ...(req.jsonSchema ? { responseMimeType: 'application/json' } : {}) },
      };
      let res: Awaited<ReturnType<HttpFetch>>;
      try {
        res = await fetchImpl(`${GEMINI_BASE}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify(body),
          signal,
        });
      } catch {
        throw new ProviderError(signal.aborted ? 'cancelled' : 'gemini: network error');
      }
      if (!res.ok || !res.body) throw new ProviderError(`gemini: HTTP ${res.status}`);
      for await (const event of sseJson(res.body)) {
        const parts = (event as { candidates?: { content?: { parts?: { text?: unknown }[] } }[] }).candidates?.[0]?.content?.parts ?? [];
        for (const p of parts) if (typeof p.text === 'string' && p.text) yield { text: p.text };
      }
    },
  };
}
