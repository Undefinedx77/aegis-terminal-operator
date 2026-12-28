import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../../src/config/schema.js';
import { matchAddress, normalizeBriefs, normalizeDeals, normalizeLeads, parseMatchText } from '../../src/skills/normalize.js';
import * as skills from '../../src/skills/registry.js';
import type { runCommand } from '../../src/tools/exec.js';
import { action, answer, baseConfig, fakeMachine, testSession, type Machine } from '../helpers.js';

let m: Machine;
beforeEach(() => {
  m = fakeMachine();
});
afterEach(() => m.cleanup());

const MATCH_1 = '1 Example St, Town, CA 00101  (buyer price $1, 2 eligible)\n  buyer-001  fit 99  A  [x]\n  buyer-003  fit 83  B  [y]\n  x buyer-002  does not buy in 00101\n';
const MATCH_2 = '2 Example St, Town, CA 00102  (buyer price $1, 0 eligible)\n  x buyer-002  inactive\n';
const deal = (address: string, score: number) => ({ address, score, tier: 'PRIORITY', signals: 'a+1; b+2', arv: 1, arv_source: 'provided', repair_level: 'light', repairs: 2, mao: 3, suggested_offer: 4, recommendation: 'STRONG' });

describe('normalizers', () => {
  it('parse buyer matches and their address', () => {
    expect(parseMatchText(MATCH_1)).toEqual([{ buyer_id: 'buyer-001', fit_score: 99 }, { buyer_id: 'buyer-003', fit_score: 83 }]);
    expect(parseMatchText(MATCH_2)).toEqual([]);
    expect(matchAddress(MATCH_1)).toBe('1 Example St, Town, CA 00101');
    expect(matchAddress('garbage')).toBeUndefined();
  });
  it('put deals back in input order with their own buyers', () => {
    const ranked = [deal('2 Example St, Town, CA 00102', 9), deal('1 Example St, Town, CA 00101', 5), deal('3 Unmatched', 1)];
    const out = normalizeDeals(ranked, [MATCH_1, MATCH_2, MATCH_1]);
    expect(out.map((d) => [d.address, d.top_buyers.length])).toEqual([['1 Example St, Town, CA 00101', 2], ['2 Example St, Town, CA 00102', 0], ['3 Unmatched', 0]]);
    expect(out[0]?.signals).toEqual(['a+1', 'b+2']);
    expect(normalizeDeals(ranked).map((d) => d.score)).toEqual([9, 5, 1]);
    expect(normalizeDeals([{ ...deal('x', 1), signals: '' }])[0]?.signals).toEqual([]);
  });
  it('strip points from lead signals and read caption outcomes', () => {
    expect(normalizeLeads([{ company: 'Co', score: 5, tier: 'WARM', score_breakdown: 'regulatory_mandate +4; recent_incident +3' }])).toEqual([{ company: 'Co', score: 5, tier: 'WARM', signals: ['regulatory_mandate', 'recent_incident'] }]);
    expect(normalizeBriefs([{ id: 'b', outputs: { youtube: {}, tiktok: {} }, warnings: ['w'] }, { id: 'c' }])).toEqual([{ id: 'b', platforms: ['youtube', 'tiktok'], warnings: ['w'] }, { id: 'c', platforms: [], warnings: [] }]);
  });
});

describe('skills (fake sibling repos, fake processes)', () => {
  let config: Config;
  let runs: (readonly string[])[];
  const replies = new Map<string, { code: number; stdout: string; stderr?: string }>();
  const exec: typeof runCommand = async (argv, opts) => {
    runs.push([...argv, `@${opts.cwd}`]);
    const key = [...replies.keys()].find((k) => argv.join(' ').includes(k));
    const r = key ? replies.get(key) : undefined;
    return { code: r?.code ?? 0, signal: null, stdout: r?.stdout ?? '', stderr: r?.stderr ?? '', truncated: false, timedOut: false };
  };
  const repo = (name: string) => {
    const dir = join(m.ws, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), '{}');
    return dir;
  };
  const ctxWith = (cfg: Config, confirm: 'yes' | 'no' = 'yes') => {
    const { session } = testSession(m, [], { config: cfg, confirm, exec });
    return { session, config: cfg, userHome: m.home, cwd: m.ws, denylist: ['bluebird'], logsDir: m.paths.logs, now: () => new Date('2026-03-01T12:00:00Z') };
  };
  beforeEach(() => {
    runs = [];
    replies.clear();
    config = baseConfig(m, { skills: { reDealIntelligence: repo('rdi'), leadScoring: repo('lse'), contentPipeline: repo('acp') } });
  });

  it('score-deals runs score then one match per row, in the repo folder', async () => {
    replies.set('rdi -- score', { code: 0, stdout: JSON.stringify([deal('2 Example St, Town, CA 00102', 9), deal('1 Example St, Town, CA 00101', 5)]) });
    replies.set('--row 1', { code: 0, stdout: MATCH_1 });
    replies.set('--row 2', { code: 0, stdout: MATCH_2 });
    const out = await skills.scoreDeals(ctxWith(config), 'deals.csv', { medians: 'm.json', buyers: 'b.csv' });
    expect(runs[0]).toEqual(['npm', 'run', '--silent', 'rdi', '--', 'score', join(m.ws, 'deals.csv'), '--format', 'json', '--medians', join(m.ws, 'm.json'), `@${join(m.ws, 'rdi')}`]);
    expect(runs[1]).toEqual(['npm', 'run', '--silent', 'rdi', '--', 'match', join(m.ws, 'deals.csv'), join(m.ws, 'b.csv'), '--row', '1', '--top', '3', `@${join(m.ws, 'rdi')}`]);
    expect(runs).toHaveLength(3);
    expect(out.text.split('\n')[0]).toBe('score  tier      offer  call    address');
  });
  it('offer, match-buyers, score-leads and captions call the right CLI', async () => {
    replies.set('lse -- score', { code: 0, stdout: JSON.stringify([{ company: 'Co', score: 5, tier: 'WARM', score_breakdown: 'a +1' }]) });
    replies.set('acp -- captions', { code: 0, stdout: JSON.stringify([{ id: 'b1', outputs: { youtube: {} }, warnings: ['w'] }]) });
    replies.set('rdi -- offer', { code: 0, stdout: 'Offer: $1\n' });
    replies.set('rdi -- match', { code: 0, stdout: MATCH_1 });
    const ctx = ctxWith(config);
    expect((await skills.offer(ctx, 'd.csv', 2)).text).toBe('Offer: $1');
    expect((await skills.matchBuyers(ctx, 'd.csv', 'b.csv', 1)).text).toContain('buyer-001');
    expect((await skills.scoreLeads(ctx, 'l.csv', 'security-services')).text).toBe('score  tier  company\n5      WARM  Co');
    await skills.scoreLeads(ctx, 'l.csv', 'my-rubric.json');
    expect((await skills.captions(ctx, 'briefs.json')).text).toBe('b1  youtube  (w)');
    expect(runs.map((r) => r.slice(3, 7).join(' '))).toEqual(['rdi -- offer ' + join(m.ws, 'd.csv'), 'rdi -- match ' + join(m.ws, 'd.csv'), 'lse -- score ' + join(m.ws, 'l.csv'), 'lse -- score ' + join(m.ws, 'l.csv'), 'acp -- captions ' + join(m.ws, 'briefs.json')]);
    expect(runs[2]).toContain('security-services');
    expect(runs[3]).toContain(join(m.ws, 'my-rubric.json'));
    expect(runs[4]).toEqual(expect.arrayContaining(['--provider', 'mock', '--out', join(m.ws, 'aegis-captions')]));
  });
  it('explains what is wrong: unset, missing repo, failed CLI, not JSON, declined', async () => {
    await expect(skills.scoreLeads(ctxWith(baseConfig(m)), 'l.csv')).rejects.toThrow('set skills.leadScoring in config.json');
    await expect(skills.scoreLeads(ctxWith(baseConfig(m, { skills: { leadScoring: join(m.ws, 'nope') } })), 'l.csv')).rejects.toThrow(/b2b-lead-scoring-engine not found/);
    replies.set('lse -- score', { code: 1, stdout: '', stderr: 'line1\nbad file\n' });
    await expect(skills.scoreLeads(ctxWith(config), 'l.csv')).rejects.toThrow('score-leads: b2b-lead-scoring-engine exited 1: line1 bad file');
    replies.set('lse -- score', { code: 0, stdout: 'not json' });
    await expect(skills.scoreLeads(ctxWith(config), 'l.csv')).rejects.toThrow('did not return a JSON array');
    replies.set('lse -- score', { code: 0, stdout: '{}' });
    await expect(skills.scoreLeads(ctxWith(config), 'l.csv')).rejects.toThrow('did not return a JSON array');
    await expect(skills.scoreLeads(ctxWith(config, 'no'), 'l.csv')).rejects.toThrow(/DECLINED/);
    await expect(skills.scoreLeads(ctxWith(config), '/etc/passwd')).rejects.toThrow(/outside the workspace/);
  });
  it('brief counts open tasks and git status per repo', async () => {
    writeFileSync(join(m.ws, 'TASKS.md'), '- [ ] one\n- [x] done\n* [ ] two\n');
    replies.set('status --short', { code: 0, stdout: ' M a\n?? b\n' });
    const out = await skills.brief(ctxWith(config), [m.ws], [join(m.ws, 'TASKS.md')], (p) => readFileSync(p, 'utf8'));
    expect(out.text).toBe(`${join(m.ws, 'TASKS.md')}: 2 open\n  - [ ] one\n  * [ ] two\n${m.ws}: 2 changed files`);
    replies.set('status --short', { code: 128, stdout: '' });
    expect((await skills.brief(ctxWith(config), [m.ws], [], () => '')).text).toBe(`${m.ws}: not a git repository`);
    expect((await skills.brief(ctxWith(config), [], [], () => '')).text).toBe('Nothing to report.');
  });
  it('handoff writes a summary from the audit log, and refuses if the scanner finds anything', async () => {
    const ctx = ctxWith(config);
    const t = testSession(m, [action('write', { path: 'a.md', content: 'x' }), answer('ok')], { config, confirm: 'yes', now: ctx.now });
    await t.session.ask('write a.md');
    const out = await skills.handoff(ctx, join(m.ws, 'HANDOFF.md'));
    expect(out.text).toMatch(/^wrote .*HANDOFF.md/);
    const text = readFileSync(join(m.ws, 'HANDOFF.md'), 'utf8');
    expect(text).toContain('# Handoff, 2026-03-01');
    expect(text).toContain('- write: ok');
    // a session whose log kept a term the handoff's denylist knows (the denylist grew since)
    t.session.audit.write({ kind: 'decision', tier: 'T4', verdict: 'deny', summary: 'read: about project bluebird' });
    await expect(skills.handoff(ctx, join(m.ws, 'H2.md'))).rejects.toThrow('handoff not written: the scanner found denylist#1 in it');
    expect(existsSync(join(m.ws, 'H2.md'))).toBe(false);
    // and a declined write is reported, not silently skipped
    const declined = testSession(m, [], { config, confirm: 'no' });
    await expect(skills.handoff({ ...ctx, session: declined.session, denylist: [] }, join(m.ws, 'H3.md'))).rejects.toThrow('handoff not written: DECLINED by the user.');
  });
});
