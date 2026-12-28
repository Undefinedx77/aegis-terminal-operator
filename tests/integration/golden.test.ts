// Golden parity through Aegis: the skills run the sibling repos' real CLIs (through the policy
// engine, with confirmations answered "yes") and must reproduce reference-pack's
// expected-results.json. Skipped when the sibling repos are not checked out next to this one.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { captions, scoreDeals, scoreLeads, type SkillContext } from '../../src/skills/registry.js';
import type { BriefResult, DealResult, LeadResult } from '../../src/skills/normalize.js';
import { baseConfig, fakeMachine, INSTALL, testSession, type Machine } from '../helpers.js';

const REPOS = dirname(INSTALL);
const RDI = join(REPOS, 're-deal-intelligence');
const LSE = join(REPOS, 'b2b-lead-scoring-engine');
const ACP = join(REPOS, 'ai-content-pipeline');
const present = [RDI, LSE, ACP].every((r) => existsSync(join(r, 'node_modules')) && existsSync(join(r, 'examples/sample-data/expected-results.json')));
const GOLDEN_SHA = 'e241b7d222cdb9d269238ec0c04e07307984f516d92b534265db84517d93df1b'; // public hash of the synthetic golden file, scan:allow

describe.skipIf(!present)('golden parity through the skills (sibling repos present)', () => {
  let m: Machine;
  let ctx: SkillContext;
  let golden: { deals: DealResult[]; leads: LeadResult[]; briefs: BriefResult[] };
  beforeAll(() => {
    m = fakeMachine();
    const goldenFile = join(RDI, 'examples/sample-data/expected-results.json');
    const bytes = readFileSync(goldenFile);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(GOLDEN_SHA);
    golden = JSON.parse(bytes.toString('utf8')) as typeof golden;
    mkdirSync(join(m.ws, 'out'), { recursive: true });
    const config = baseConfig(m, { workspaceRoots: [m.ws, RDI, LSE, ACP], skills: { reDealIntelligence: RDI, leadScoring: LSE, contentPipeline: ACP } });
    const { session } = testSession(m, [], { config, confirm: 'yes' });
    ctx = { session, config, userHome: m.home, cwd: m.ws, denylist: [], logsDir: m.paths.logs };
  });
  afterAll(() => m.cleanup());

  it('score-deals + match-buyers reproduce all 12 deals', async () => {
    const S = join(RDI, 'examples/sample-data');
    const out = await scoreDeals(ctx, join(S, 'deals.sample.csv'), { medians: join(S, 'market-medians.sample.json'), buyers: join(S, 'buyers.sample.csv'), top: 3 });
    // As in re-deal-intelligence's own golden test: the golden file stores the first word of the
    // reference text ("LONG SHOT" → "LONG"); the CLI's code is LONG_SHOT.
    const expected = golden.deals.map((d) => ({ ...d, recommendation: d.recommendation === 'LONG' ? 'LONG_SHOT' : d.recommendation }));
    expect(out.data).toEqual(expected);
  }, 120_000);

  it('score-leads reproduces all 10 leads', async () => {
    const out = await scoreLeads(ctx, join(LSE, 'examples/sample-data/leads.sample.csv'));
    const byCompany = (xs: LeadResult[]) => [...xs].sort((a, b) => a.company.localeCompare(b.company));
    expect(byCompany(out.data as LeadResult[])).toEqual(byCompany(golden.leads));
  }, 60_000);

  it('captions reproduces all 3 briefs (mock provider)', async () => {
    const out = await captions(ctx, join(ACP, 'examples/sample-data/content-briefs.sample.json'), join(m.ws, 'out'));
    expect(out.data).toEqual(golden.briefs);
    expect(existsSync(join(m.ws, 'out', 'captions.json'))).toBe(true);
  }, 60_000);
});
