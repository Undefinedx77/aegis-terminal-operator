// The sensitive-data rules from scripts/scan-sensitive.ts, used on text before it can leave the
// machine and before it is written to the audit log. A test checks the two stay in step.

export interface Detector {
  readonly id: string;
  readonly re: RegExp;
}

export const DETECTORS: readonly Detector[] = [
  { id: 'openai-key', re: /\bsk-(proj-)?[A-Za-z0-9_-]{20,}/ },
  { id: 'notion-token', re: /\b(secret_|ntn_)[A-Za-z0-9]{20,}/ },
  { id: 'github-token', re: /\b(ghp_|gho_|ghs_|github_pat_)[A-Za-z0-9_]{20,}/ },
  { id: 'slack-token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { id: 'aws-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{30,}/ },
  { id: 'bearer-token', re: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/ },
  { id: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  { id: 'private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { id: 'n8n-cloud-host', re: /\b[a-z0-9-]+\.app\.n8n\.cloud\b/i },
  { id: 'uuid', re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i },
  { id: 'long-hex', re: /\b[0-9a-f]{32,}\b/i },
  { id: 'n8n-style-id', re: /\b(?=[A-Za-z0-9]*[A-Z])(?=[A-Za-z0-9]*[a-z])(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{16}\b/ },
  { id: 'mac-home-path', re: /\/Users\/[A-Za-z0-9._-]+/ },
  { id: 'linux-home-path', re: /\/home\/(?!claude\b|runner\b|node\b)[A-Za-z0-9._-]+/ },
  { id: 'email-not-example', re: /\b[A-Za-z0-9._%+-]+@(?!(?:[a-z0-9-]+\.)*example\.(?:com|org|net)\b)(?!users\.noreply\.github\.com\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/ },
];

const PHONE = /(?<![\d])(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?![\d])/g;

function isFictionalPhone(match: string): boolean {
  let digits = match.replace(/\D/g, '');
  if (digits.length === 11) digits = digits.slice(1);
  const line = Number(digits.slice(6));
  return digits.slice(3, 6) === '555' && line >= 100 && line <= 199;
}

/** Rule ids that match `text` (never the matched text). Denylist terms are reported as "denylist#N". */
export function detect(text: string, denylist: readonly string[] = []): string[] {
  const ids = new Set<string>();
  for (const d of DETECTORS) if (d.re.test(text)) ids.add(d.id);
  for (const m of text.matchAll(PHONE)) if (!isFictionalPhone(m[0])) ids.add('phone');
  const lower = text.toLowerCase();
  denylist.forEach((term, i) => {
    if (term && lower.includes(term.toLowerCase())) ids.add(`denylist#${i + 1}`);
  });
  return [...ids];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Replace every match with [redacted:<rule>], for anything written to the audit log. */
export function redact(text: string, denylist: readonly string[] = []): string {
  let out = text;
  for (const d of DETECTORS) out = out.replace(new RegExp(d.re.source, d.re.flags.includes('g') ? d.re.flags : `${d.re.flags}g`), `[redacted:${d.id}]`);
  out = out.replace(PHONE, (m) => (isFictionalPhone(m) ? m : '[redacted:phone]'));
  denylist.forEach((term, i) => {
    if (term) out = out.replace(new RegExp(escapeRegExp(term), 'gi'), `[redacted:denylist#${i + 1}]`);
  });
  return out;
}
