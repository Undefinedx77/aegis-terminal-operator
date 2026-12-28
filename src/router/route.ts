// Decide, before anything leaves the machine, where a request goes.
//   1. Hard rules first, no model involved: anything the detectors flag, text from a file outside
//      publicPaths, or a denylist term keeps the request local.
//   2. --local always wins. --cloud is honored only if rule 1 passes.
//   3. Default: local. The cloud is used only when it was asked for, rule 1 passes, and a cloud
//      provider is turned on.

import { detect } from './detectors.js';

export interface RouteRequest {
  readonly text: string;
  /** Real paths of files whose contents are part of this request. */
  readonly attachedPaths?: readonly string[];
  readonly flags?: { readonly local?: boolean; readonly cloud?: boolean };
}

export interface RouteContext {
  readonly publicPaths: readonly string[];
  readonly denylist: readonly string[];
  readonly localId: string;
  /** Undefined when no cloud provider is enabled. */
  readonly cloudId: string | undefined;
}

export interface RouteDecision {
  readonly provider: string;
  readonly locality: 'local' | 'cloud';
  readonly reason: string;
  readonly sensitive: boolean;
  /** Rule ids only, never the matched text. */
  readonly matchedRules: readonly string[];
}

const inside = (path: string, root: string) => path === root || path.startsWith(root.endsWith('/') ? root : `${root}/`);

export function classify(req: RouteRequest, ctx: Pick<RouteContext, 'publicPaths' | 'denylist'>): { sensitive: boolean; matchedRules: string[] } {
  const matchedRules = detect(req.text, ctx.denylist);
  for (const p of req.attachedPaths ?? []) {
    if (!ctx.publicPaths.some((root) => inside(p, root))) {
      matchedRules.push('file-outside-public-paths');
      break;
    }
  }
  return { sensitive: matchedRules.length > 0, matchedRules };
}

export function route(req: RouteRequest, ctx: RouteContext): RouteDecision {
  const { sensitive, matchedRules } = classify(req, ctx);
  const local = (reason: string): RouteDecision => ({ provider: ctx.localId, locality: 'local', reason, sensitive, matchedRules });
  if (sensitive) return local(`kept local: matched ${matchedRules.join(', ')}${req.flags?.cloud ? ' (--cloud refused)' : ''}`);
  if (req.flags?.local) return local('kept local: --local');
  if (!req.flags?.cloud) return local('kept local: default');
  if (!ctx.cloudId) return local('kept local: --cloud asked, but no cloud provider is enabled');
  return { provider: ctx.cloudId, locality: 'cloud', reason: 'cloud: --cloud asked, no sensitive content found', sensitive, matchedRules };
}
