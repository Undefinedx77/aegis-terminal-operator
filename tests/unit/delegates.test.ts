import { describe, expect, it } from 'vitest';
import { buildClaudeCommand, buildGeminiCommand, DelegateError, showCommand } from '../../src/delegates/delegates.js';

describe('delegate commands', () => {
  it('build claude -p with explicit tools, a turn cap and JSON output', () => {
    expect(buildClaudeCommand({ prompt: 'fix the test', allowedTools: ['Read', 'Edit'], maxTurns: 5 })).toEqual(['claude', '-p', 'fix the test', '--allowedTools', 'Read,Edit', '--max-turns', '5', '--output-format', 'json']);
    expect(buildGeminiCommand({ prompt: 'summarise' })).toEqual(['gemini', '-p', 'summarise']);
  });
  it('refuse empty tool lists, bad turn caps and leash-cutting tools', () => {
    expect(() => buildClaudeCommand({ prompt: 'x', allowedTools: [], maxTurns: 5 })).toThrow(/explicit allowedTools/);
    expect(() => buildClaudeCommand({ prompt: 'x', allowedTools: ['Read'], maxTurns: 0 })).toThrow(/1 to 50/);
    expect(() => buildClaudeCommand({ prompt: 'x', allowedTools: ['Read'], maxTurns: 1.5 })).toThrow(DelegateError);
    expect(() => buildClaudeCommand({ prompt: 'x', allowedTools: ['bypassPermissions'], maxTurns: 1 })).toThrow(/refusing allowed tool/);
    expect(() => buildGeminiCommand({ prompt: '--yolo' })).toThrow(DelegateError);
  });
  it('show every argument, quoted when needed', () => {
    expect(showCommand(['claude', '-p', "it's a test", '--max-turns', '5'])).toBe("claude -p 'it'\\''s a test' --max-turns 5");
  });
});
