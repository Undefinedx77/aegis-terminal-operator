import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ConfigSchema, PolicySchema } from '../../src/config/schema.js';

const read = (name: string): unknown => JSON.parse(readFileSync(new URL(`../../examples/${name}`, import.meta.url), 'utf8'));

describe('example config files', () => {
  it('are valid and start with everything that leaves the machine turned off', () => {
    const config = ConfigSchema.parse(read('config.example.json'));
    expect(config.providers.gemini?.enabled).toBe(false);
    expect(config.delegates.claudeCode.enabled).toBe(false);
    expect(config.delegates.geminiCli.enabled).toBe(false);
    expect(config.voice.enabled).toBe(false);
    expect(PolicySchema.parse(read('policy.example.json')).allowHosts).toEqual([]);
  });
});
