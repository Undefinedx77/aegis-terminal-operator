// Turn the sibling CLIs' output into the shape of reference-pack/sample-data/expected-results.json,
// so golden parity can be checked through Aegis.

export interface DealResult {
  address: string;
  score: number;
  tier: string;
  signals: string[];
  arv: number;
  arv_source: string;
  repair_level: string;
  repairs: number;
  mao: number;
  suggested_offer: number;
  recommendation: string;
  top_buyers: { buyer_id: string; fit_score: number }[];
}

export interface LeadResult {
  company: string;
  score: number;
  tier: string;
  signals: string[];
}

export interface BriefResult {
  id: string;
  platforms: string[];
  warnings: string[];
}

const splitList = (v: unknown): string[] => (typeof v === 'string' && v.trim() ? v.split(';').map((s) => s.trim()).filter(Boolean) : []);

/** `rdi match --row N` text: eligible buyers are lines like "  buyer-001  fit 99  Name  [...]". */
export function parseMatchText(text: string): { buyer_id: string; fit_score: number }[] {
  const out: { buyer_id: string; fit_score: number }[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s{2}(\S+)\s+fit (\d+)\b/.exec(line);
    if (m?.[1] && m[2] && !line.trimStart().startsWith('x ')) out.push({ buyer_id: m[1], fit_score: Number(m[2]) });
  }
  return out;
}

/** The address on the first line of `rdi match` output: "<address>  (buyer price $…, N eligible)". */
export function matchAddress(text: string): string | undefined {
  const first = text.split('\n')[0] ?? '';
  const m = /^(.*?)\s{2}\(buyer price /.exec(first);
  return m?.[1];
}

/**
 * `rdi score` rows (ranked by score) plus `rdi match --row N` outputs (input order). With matches,
 * deals come back in input order, each with the buyers matched to its own address; without, in the
 * ranked order `rdi score` printed.
 */
export function normalizeDeals(rows: readonly Record<string, unknown>[], matches: readonly string[] = []): DealResult[] {
  const byAddress = new Map<string, string>();
  for (const text of matches) {
    const address = matchAddress(text);
    if (address !== undefined && !byAddress.has(address)) byAddress.set(address, text);
  }
  const order = [...byAddress.keys()];
  const ordered = matches.length ? [...rows].sort((a, b) => rank(order, a) - rank(order, b)) : rows;
  return ordered.map((r) => ({
    address: String(r['address']),
    score: Number(r['score']),
    tier: String(r['tier']),
    signals: splitList(r['signals']),
    arv: Number(r['arv']),
    arv_source: String(r['arv_source']),
    repair_level: String(r['repair_level']),
    repairs: Number(r['repairs']),
    mao: Number(r['mao']),
    suggested_offer: Number(r['suggested_offer']),
    recommendation: String(r['recommendation']),
    top_buyers: parseMatchText(byAddress.get(String(r['address'])) ?? ''),
  }));
}

function rank(order: readonly string[], row: Record<string, unknown>): number {
  const i = order.indexOf(String(row['address']));
  return i === -1 ? order.length : i;
}

/** `lse score --format json`: score_breakdown is "id +N; id +N". */
export function normalizeLeads(rows: readonly Record<string, unknown>[]): LeadResult[] {
  return rows.map((r) => ({
    company: String(r['company']),
    score: Number(r['score']),
    tier: String(r['tier']),
    signals: splitList(r['score_breakdown']).map((s) => s.replace(/\s*[+-]\d+$/, '')),
  }));
}

/** `acp captions --format json` outcomes. */
export function normalizeBriefs(outcomes: readonly Record<string, unknown>[]): BriefResult[] {
  return outcomes.map((o) => ({
    id: String(o['id']),
    platforms: o['outputs'] && typeof o['outputs'] === 'object' ? Object.keys(o['outputs']) : [],
    warnings: Array.isArray(o['warnings']) ? o['warnings'].map(String) : [],
  }));
}
