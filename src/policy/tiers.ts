// The one function that turns a tier into a verdict. Every decision goes through it, and its
// whole input space is small enough that a test enumerates it: T4 can never come out "allow",
// and T3 never comes out "allow" either.
import type { Tier } from '../audit/log.js';

export type Verdict = 'allow' | 'confirm' | 'deny';

export interface VerdictInput {
  readonly tier: Tier;
  /** The exact command was allowed for this session by the user (honored for T2 only). */
  readonly sessionAllowed: boolean;
}

export function verdictFor({ tier, sessionAllowed }: VerdictInput): Verdict {
  switch (tier) {
    case 'T0':
      return 'allow';
    case 'T1':
      return 'confirm';
    case 'T2':
      return sessionAllowed ? 'allow' : 'confirm';
    case 'T3':
      return 'confirm';
    case 'T4':
      return 'deny';
  }
}

export const TIERS: readonly Tier[] = ['T0', 'T1', 'T2', 'T3', 'T4'];
