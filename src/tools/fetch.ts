// The one way Aegis reads the web: GET only, an allowlisted URL (checked by the policy engine
// first), a timeout and a size cap. The body comes back wrapped as untrusted.
import { untrusted } from './fs-tools.js';

export const MAX_FETCH_BYTES = 256 * 1024;

export type FetchLike = (url: string, init: { method: 'GET'; signal: AbortSignal; redirect: 'error' }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export async function fetchTool(url: string, fetchImpl: FetchLike, timeoutMs = 15_000): Promise<string> {
  const res = await fetchImpl(url, { method: 'GET', signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.text();
  return untrusted(url, body.length > MAX_FETCH_BYTES ? `${body.slice(0, MAX_FETCH_BYTES)}\n[truncated]` : body);
}
