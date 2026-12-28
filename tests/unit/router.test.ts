import { describe, expect, it } from 'vitest';
import { DETECTORS, detect, redact } from '../../src/router/detectors.js';
import { classify, route } from '../../src/router/route.js';
import { RULES } from '../../scripts/scan-sensitive.js';

// A real-format phone number, built from parts so the repository scanner doesn't flag the source.
const REAL_PHONE = ['415', '867', '5309'].join(' ');

const fake = {
  openai: ['sk', 'proj', 'a'.repeat(24)].join('-'),
  github: `ghp_${'b'.repeat(24)}`,
  aws: `AKIA${'C'.repeat(16)}`,
};

describe('detectors', () => {
  it('match the repository scanner rule for rule (drift test)', () => {
    expect(DETECTORS.map((d) => [d.id, d.re.source, d.re.flags])).toEqual(RULES.map((r) => [r.id, r.re.source, r.re.flags]));
  });
  it('report rule ids, never the text', () => {
    expect(detect(`key ${fake.openai} and ${fake.github}`)).toEqual(['openai-key', 'github-token']);
    expect(detect('plain words')).toEqual([]);
    expect(detect(`call 212-555-0123 or ${REAL_PHONE}`)).toEqual(['phone']);
    expect(detect('call (212) 555-0150')).toEqual([]);
    expect(detect('call +1 212 555 0150')).toEqual([]);
    expect(detect('mail a@example.com or b@users.noreply.github.com')).toEqual([]);
    expect(detect('Project Bluebird is secret', ['', 'bluebird'])).toEqual(['denylist#2']);
  });
  it('redact every match, including denylist terms and real phones', () => {
    expect(redact(`x ${fake.aws} y Bluebird ${REAL_PHONE} and 212-555-0123`, ['bluebird'])).toBe('x [redacted:aws-key] y [redacted:denylist#1] [redacted:phone] and 212-555-0123');
    expect(redact('a.b (c)', ['a.b (c)'])).toBe('[redacted:denylist#1]');
  });
});

describe('route', () => {
  const ctx = { publicPaths: ['/w/public'], denylist: ['bluebird'], localId: 'local', cloudId: 'cloud' };
  it('defaults to local and uses the cloud only when asked and clean', () => {
    expect(route({ text: 'hi' }, ctx)).toMatchObject({ provider: 'local', reason: 'kept local: default' });
    expect(route({ text: 'hi', flags: { local: true, cloud: true } }, ctx)).toMatchObject({ provider: 'local', reason: 'kept local: --local' });
    expect(route({ text: 'hi', flags: { cloud: true } }, ctx)).toMatchObject({ provider: 'cloud', locality: 'cloud', sensitive: false });
    expect(route({ text: 'hi', flags: { cloud: true } }, { ...ctx, cloudId: undefined }).reason).toBe('kept local: --cloud asked, but no cloud provider is enabled');
  });
  it('rule 1 beats --cloud', () => {
    expect(route({ text: 'about bluebird', flags: { cloud: true } }, ctx)).toMatchObject({ provider: 'local', reason: 'kept local: matched denylist#1 (--cloud refused)' });
    expect(route({ text: 'hi', attachedPaths: ['/w/private/x.md'] }, ctx).matchedRules).toEqual(['file-outside-public-paths']);
    expect(classify({ text: 'hi', attachedPaths: ['/w/public/x.md', '/w/public'] }, ctx)).toEqual({ sensitive: false, matchedRules: [] });
    expect(classify({ text: 'hi', attachedPaths: ['/w/publicity/x.md'] }, ctx).sensitive).toBe(true);
  });
});
