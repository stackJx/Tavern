import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { Fetch } from '../providers/adapter.js';

export const maxImageBytes = 15 * 1024 * 1024;

export async function boundedResponse(response: Response, limit: number) {
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Image provider response exceeds the limit');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Image response is empty');
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        throw new Error('Image provider response exceeds the limit');
      }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(parts, size);
}

const excluded = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) excluded.addSubnet(address, bits);
for (const [address, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16]] as const) excluded.addSubnet(address, bits, 'ipv6');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

function pinnedDownload(url: URL, address: { address: string; family: number }, signal: AbortSignal): Promise<Buffer> {
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const outgoing = request(url, {
      signal, agent: false, family: address.family,
      lookup: (_hostname, _options, callback) => callback(null, address.address, address.family),
    }, (incoming) => {
      const status = incoming.statusCode ?? 0;
      if (status < 200 || status >= 300 || Number(incoming.headers['content-length']) > maxImageBytes) {
        incoming.destroy();
        reject(new Error('Image download rejected'));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      incoming.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxImageBytes) incoming.destroy(new Error('Image exceeds the limit'));
        else chunks.push(chunk);
      });
      incoming.on('end', () => resolve(Buffer.concat(chunks, size)));
      incoming.on('error', reject);
    });
    outgoing.on('error', reject);
    outgoing.end();
  });
}

export async function downloadImage(fetcher: Fetch, location: string, providerBase: string, signal: AbortSignal) {
  const url = new URL(location);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid image URL');
  // Local backends may return an image from their configured origin. A third-party
  // URL is fetched anonymously and its DNS resolution is pinned to a public IP.
  if (url.origin !== new URL(providerBase).origin) {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const literal = isIP(host);
    const addresses = literal ? [{ address: host, family: literal }] : await lookup(host, { all: true });
    signal.throwIfAborted();
    if (!addresses.length || addresses.some(({ address, family }) => family === 4
      ? excluded.check(address) : !globalV6.check(address, 'ipv6') || excluded.check(address, 'ipv6'))) {
      throw new Error('Image URL is outside the public network');
    }
    if (fetcher === fetch) return pinnedDownload(url, addresses[0], signal);
  }
  const response = await fetcher(url, { signal, redirect: 'error' });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Image download failed');
  }
  return boundedResponse(response, maxImageBytes);
}
