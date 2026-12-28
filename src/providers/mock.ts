// A scripted provider for tests and the demo: replies come from a list (or a function), streamed
// in small pieces like a real model. No network.
import type { ChatChunk, ChatRequest, Provider } from './provider.js';
import { ProviderError } from './provider.js';

export type Script = readonly string[] | ((req: ChatRequest, turn: number) => string);

export function mockProvider(script: Script, id = 'mock', locality: 'local' | 'cloud' = 'local'): Provider & { readonly calls: ChatRequest[] } {
  const calls: ChatRequest[] = [];
  return {
    id,
    locality,
    calls,
    async *chat(req: ChatRequest, signal: AbortSignal): AsyncIterable<ChatChunk> {
      const turn = calls.length;
      calls.push(req);
      const reply = typeof script === 'function' ? script(req, turn) : script[turn];
      if (reply === undefined) throw new ProviderError('mock script has no more replies');
      for (let i = 0; i < reply.length; i += 16) {
        if (signal.aborted) throw new ProviderError('cancelled');
        yield { text: reply.slice(i, i + 16) };
      }
    },
  };
}
