import { styleText } from 'node:util';
import type { RouteDecision } from '../router/route.js';

export const routeTag = (r: RouteDecision) => styleText('dim', `[${r.locality === 'local' ? 'local ' : ''}${r.provider}]`);
export const warn = (t: string) => styleText('yellow', t);
export const bad = (t: string) => styleText('red', t);
export const good = (t: string) => styleText('green', t);
export const dim = (t: string) => styleText('dim', t);
