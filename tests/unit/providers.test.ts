import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GEMINI_BASE, geminiProvider } from '../../src/providers/gemini.js';
import { llamacppProvider } from '../../src/providers/llamacpp.js';
import { mockProvider } from '../../src/providers/mock.js';
import { collect, ProviderError, sseJson, type HttpFetch } from '../../src/providers/provider.js';

const signal = () => new AbortController().signal;
const sse = (events: unknown[]) => events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('');
const bodyOf = (text: string) => new Response(text).body as ReadableStream<Uint8Array>;

describe('llama.cpp provider against a real server on 127.0.0.1 (no other host is ever called)', () => {
  let server: Server;
  let base: string;
  const requests: { url: string | undefined; body: string }[] = [];
  const hosts: string[] = [];
  const guardedFetch: HttpFetch = async (url, init) => {
    const host = new URL(url).hostname;
    hosts.push(host);
    if (host !== '127.0.0.1') throw new Error(`network test: unexpected host ${host}`);
    return (await fetch(url, init)) as unknown as Awaited<ReturnType<HttpFetch>>;
  };
  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        requests.push({ url: req.url, body });
        if (req.url === '/v1/fail/chat/completions') {
          res.writeHead(503).end();
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(sse([{ choices: [{ delta: { role: 'assistant' } }] }, { choices: [{ delta: { content: '{"type":"answer",' } }] }, { choices: [{ delta: { content: '"text":"hi"}' } }] }, '[DONE]', { choices: [{ delta: { content: 'after done' } }] }]));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('streams a reply and sends the JSON schema as response_format', async () => {
    const p = llamacppProvider(base, 'qwen-test', guardedFetch);
    expect(p).toMatchObject({ id: 'llamacpp:qwen-test', locality: 'local' });
    const text = await collect(p.chat({ messages: [{ role: 'user', content: 'hello' }], maxTokens: 64, jsonSchema: { type: 'object' } }, signal()));
    expect(text).toBe('{"type":"answer","text":"hi"}');
    const sent = JSON.parse(requests.at(-1)?.body ?? '{}') as Record<string, unknown>;
    expect(sent).toMatchObject({ model: 'qwen-test', stream: true, max_tokens: 64, response_format: { type: 'json_object', schema: { type: 'object' } } });
    expect(requests.at(-1)?.url).toBe('/v1/chat/completions');
    expect(new Set(hosts)).toEqual(new Set(['127.0.0.1']));
  });
  it('reports HTTP errors and an unreachable server clearly', async () => {
    await expect(collect(llamacppProvider(`${base}/fail`, 'm', guardedFetch).chat({ messages: [], maxTokens: 1 }, signal()))).rejects.toThrow('local model server: HTTP 503');
    await expect(collect(llamacppProvider('http://127.0.0.1:9/v1', 'm', guardedFetch).chat({ messages: [], maxTokens: 1 }, signal()))).rejects.toThrow(/not reachable .*aegis doctor/);
  });
  it('refuses any host but loopback', () => {
    expect(() => llamacppProvider('http://10.0.0.2:8080/v1', 'm')).toThrow(ProviderError);
    expect(() => llamacppProvider('https://127.0.0.1:8080/v1', 'm')).toThrow(/only talks to 127.0.0.1/);
  });
});

describe('gemini provider (stubbed fetch only: never called live in tests)', () => {
  it('puts the key in a header, not the URL, and maps roles', async () => {
    const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
    const fake: HttpFetch = async (url, init) => {
      calls.push({ url, headers: init.headers, body: init.body ?? '' });
      return { ok: true, status: 200, body: bodyOf(sse([{ candidates: [{ content: { parts: [{ text: 'he' }, { text: 'llo' }] } }] }, { candidates: [] }])) };
    };
    const p = geminiProvider('gemini-test', async () => 'KEY-VALUE', fake);
    const text = await collect(p.chat({ messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }], maxTokens: 10, jsonSchema: {} }, signal()));
    expect(text).toBe('hello');
    expect(calls[0]?.url).toBe(`${GEMINI_BASE}/models/gemini-test:streamGenerateContent?alt=sse`);
    expect(calls[0]?.url).not.toContain('KEY-VALUE');
    expect(calls[0]?.headers['x-goog-api-key']).toBe('KEY-VALUE');
    expect(JSON.parse(calls[0]?.body ?? '')).toEqual({
      systemInstruction: { parts: [{ text: 'sys' }] },
      contents: [{ role: 'user', parts: [{ text: 'q' }] }, { role: 'model', parts: [{ text: 'a' }] }],
      generationConfig: { maxOutputTokens: 10, responseMimeType: 'application/json' },
    });
  });
  it('reports errors without the key', async () => {
    const p = geminiProvider('m', async () => 'KEY-VALUE', async () => ({ ok: false, status: 429, body: null }));
    await expect(collect(p.chat({ messages: [{ role: 'user', content: 'q' }], maxTokens: 1 }, signal()))).rejects.toThrow(/^gemini: HTTP 429$/);
    const down = geminiProvider('m', async () => 'k', async () => Promise.reject(new Error('KEY-VALUE leaked?')));
    await expect(collect(down.chat({ messages: [{ role: 'user', content: 'q' }], maxTokens: 1 }, signal()))).rejects.toThrow(/^gemini: network error$/);
  });
});

describe('stream helpers and the mock provider', () => {
  it('collect caps output; sseJson rejects malformed data and ignores other lines', async () => {
    await expect(collect(mockProvider(['x'.repeat(100)]).chat({ messages: [], maxTokens: 1 }, signal()), undefined, 50)).rejects.toThrow(/size cap/);
    const seen: string[] = [];
    expect(await collect(mockProvider(['abc']).chat({ messages: [], maxTokens: 1 }, signal()), (t) => seen.push(t))).toBe('abc');
    expect(seen).toEqual(['abc']);
    const events: unknown[] = [];
    for await (const e of sseJson(bodyOf(': comment\nevent: x\ndata: {"a":1}\n'))) events.push(e);
    expect(events).toEqual([{ a: 1 }]);
    await expect(async () => {
      for await (const _ of sseJson(bodyOf('data: {nope\n'))) void _;
    }).rejects.toThrow(/malformed stream/);
  });
  it('mock replies in order, from a function, stops when cancelled, and errors when out of script', async () => {
    const p = mockProvider((_req, turn) => `turn ${turn}`);
    expect(await collect(p.chat({ messages: [], maxTokens: 1 }, signal()))).toBe('turn 0');
    const ac = new AbortController();
    ac.abort();
    await expect(collect(mockProvider(['x'.repeat(40)]).chat({ messages: [], maxTokens: 1 }, ac.signal))).rejects.toThrow('cancelled');
    await expect(collect(mockProvider([]).chat({ messages: [], maxTokens: 1 }, signal()))).rejects.toThrow(/no more replies/);
  });
});
