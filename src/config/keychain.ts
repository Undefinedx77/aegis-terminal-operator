// Read one named macOS Keychain entry with `security find-generic-password`. Called only by
// Aegis's own provider code, never reachable as an agent tool: the policy engine denies the
// `security` command outright (rule 2). The value is returned to the caller and never logged.

import { execFile } from 'node:child_process';

export type RunFile = (file: string, args: readonly string[]) => Promise<string>;

const defaultRun: RunFile = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, [...args], { timeout: 5000, env: { PATH: '/usr/bin:/bin' } }, (error, stdout) => (error ? reject(new Error('keychain lookup failed')) : resolve(stdout)));
  });

export class KeychainError extends Error {
  override readonly name = 'KeychainError';
}

/** `ref` is "keychain:<entry-name>". */
export async function readKeychainRef(ref: string, run: RunFile = defaultRun): Promise<string> {
  const m = /^keychain:([A-Za-z0-9._-]{1,64})$/.exec(ref);
  if (!m?.[1]) throw new KeychainError('apiKeyRef must look like keychain:<entry-name>');
  let out: string;
  try {
    out = await run('/usr/bin/security', ['find-generic-password', '-s', m[1], '-w']);
  } catch {
    throw new KeychainError(`no keychain entry named "${m[1]}" (create it yourself: see docs/SETUP-MACOS-12.md)`);
  }
  const value = out.replace(/\r?\n$/, '');
  if (!value) throw new KeychainError(`keychain entry "${m[1]}" is empty`);
  return value;
}
