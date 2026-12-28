// Files that hold secret values, by name. Shared by the path jail (read, write, list) and the
// command checks (an argument may not name one), so the two can't disagree.
// Matching ignores case: macOS file systems usually do too, so ".ENV" is the same file as ".env".

const SECRET_NAME: readonly RegExp[] = [
  /^\.env(\..+)?$/, // .env, .env.local, .env.production
  /\.env$/, // prod.env
  /^\.envrc$/, // direnv: export KEY=...
  /^\.npmrc$/, // registry _authToken
  /^\.netrc$/,
  /^\.git-credentials$/,
  /\.(pem|key)$/,
  /^id_[a-z0-9_]+$/, // SSH private keys (id_rsa, id_ed25519); id_rsa.pub has an extension and stays readable
  /^credentials.*\.json$/,
  /^service-account.*\.json$/,
];

/** True for a file name that usually holds secret values. `*.example` copies are allowed. */
export function isSecretFileName(name: string): boolean {
  const n = name.toLowerCase();
  if (n.endsWith('.example')) return false;
  return SECRET_NAME.some((re) => re.test(n));
}

/**
 * Globs added to every rg search so a directory search skips secret files even with --hidden.
 * Case-insensitive (--iglob). User glob flags are denied, so nothing later on the command line
 * can re-include these (in rg the last matching glob wins).
 */
export const RG_SECRET_EXCLUDES: readonly string[] = [
  '.env', '.env.*', '*.env', '.envrc', '.npmrc', '.netrc', '.git-credentials', '*.pem', '*.key',
  'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'id_ecdsa_sk', 'id_ed25519_sk', 'credentials*.json', 'service-account*.json',
].map((g) => `--iglob=!${g}`);
