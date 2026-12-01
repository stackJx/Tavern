import { isIP } from 'node:net';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context } from 'hono';

function first(value?: string) { return value?.split(',')[0].trim(); }

export function externalOrigin(c: Context, trusted: boolean) {
  const internal = new URL(c.req.url).origin;
  if (!trusted) return internal;
  const proto = first(c.req.header('x-forwarded-proto'));
  const host = first(c.req.header('x-forwarded-host'));
  if (!proto || !host || !/^(http|https)$/i.test(proto) || /[\/\\@?#\s]/.test(host)) return internal;
  try {
    return new URL(proto + '://' + host).origin;
  } catch { return internal; }
}

export function requestIp(c: Context, trusted: boolean) {
  const forwarded = trusted && first(c.req.header('x-forwarded-for'));
  if (forwarded && isIP(forwarded)) return forwarded;
  try { return getConnInfo(c).remote.address ?? 'local'; }
  catch { return 'local'; }
}

export function forwardedHttps(c: Context, trusted: boolean) {
  const proto = trusted ? first(c.req.header('x-forwarded-proto')) : undefined;
  return proto && /^https?$/i.test(proto) ? proto.toLowerCase() === 'https' : new URL(c.req.url).protocol === 'https:';
}
