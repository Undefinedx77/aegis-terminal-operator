// Rule 5: no network by default. The fetch tool may reach loopback only on the local model's
// port and the ports listed in policy.json, and the hosts listed in policy.json, by exact name,
// over https (http only for loopback). Other local services (a dev server, a local n8n, an admin
// UI) are not reachable unless their port is listed.

export type UrlVerdict = { ok: true; url: URL } | { ok: false; reason: string };

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** The port a URL uses, with the scheme's default when none is written. */
export const portOf = (url: URL): number => (url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80);

export function checkUrl(raw: string, allowHosts: readonly string[], loopbackPorts: readonly number[] = []): UrlVerdict {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'not a valid URL' };
  }
  if (url.username || url.password) return { ok: false, reason: 'URLs with credentials are not allowed' };
  if (LOOPBACK.has(url.hostname)) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, reason: 'only http(s) is allowed' };
    if (!loopbackPorts.includes(portOf(url))) return { ok: false, reason: `local port ${portOf(url)} is not allowed (only the local model's port and loopbackPorts in policy.json)` };
    return { ok: true, url };
  }
  if (url.protocol !== 'https:') return { ok: false, reason: 'only https is allowed for non-local hosts' };
  if (!allowHosts.includes(url.hostname.toLowerCase())) return { ok: false, reason: `${url.hostname} is not on the allowlist in policy.json` };
  return { ok: true, url };
}
