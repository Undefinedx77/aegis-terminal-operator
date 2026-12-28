// Rule 5: no network by default. The fetch tool may reach 127.0.0.1 and the hosts listed in
// policy.json, by exact name, over https (http only for loopback).

export type UrlVerdict = { ok: true; url: URL } | { ok: false; reason: string };

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function checkUrl(raw: string, allowHosts: readonly string[]): UrlVerdict {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'not a valid URL' };
  }
  if (url.username || url.password) return { ok: false, reason: 'URLs with credentials are not allowed' };
  if (LOOPBACK.has(url.hostname)) return url.protocol === 'http:' || url.protocol === 'https:' ? { ok: true, url } : { ok: false, reason: 'only http(s) is allowed' };
  if (url.protocol !== 'https:') return { ok: false, reason: 'only https is allowed for non-local hosts' };
  if (!allowHosts.includes(url.hostname.toLowerCase())) return { ok: false, reason: `${url.hostname} is not on the allowlist in policy.json` };
  return { ok: true, url };
}
