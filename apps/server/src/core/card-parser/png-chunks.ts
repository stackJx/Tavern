import { crc32, deflateSync, inflateSync } from 'node:zlib';

const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const keywordSet = new Set(['chara', 'ccv3']);
const maxTextBytes = 16 * 1024 * 1024;

function* chunks(png: Buffer) {
  if (!png.subarray(0, 8).equals(signature)) throw new Error('Invalid PNG signature');
  for (let start = 8; start + 12 <= png.length;) {
    const length = png.readUInt32BE(start);
    const end = start + 12 + length;
    if (end > png.length) throw new Error('Truncated PNG chunk');
    const type = png.toString('ascii', start + 4, start + 8);
    const data = png.subarray(start + 8, end - 4);
    if (start === 8 && (type !== 'IHDR' || length !== 13)) throw new Error('Invalid PNG header');
    if (crc32(png.subarray(start + 4, end - 4)) !== png.readUInt32BE(end - 4)) {
      throw new Error('Invalid PNG chunk checksum');
    }
    yield { type, data, raw: png.subarray(start, end) };
    if (type === 'IEND') {
      if (length !== 0) throw new Error('Invalid PNG end chunk');
      return;
    }
    start = end;
  }
  throw new Error('PNG end chunk is missing');
}

function textKeyword(data: Buffer) {
  const separator = data.indexOf(0);
  return separator > 0 ? data.toString('latin1', 0, separator) : '';
}

function internationalText(data: Buffer, keywordLength: number) {
  const flag = data[keywordLength + 1];
  const method = data[keywordLength + 2];
  const languageEnd = data.indexOf(0, keywordLength + 3);
  const translationEnd = languageEnd < 0 ? -1 : data.indexOf(0, languageEnd + 1);
  if (translationEnd < 0 || (flag !== 0 && flag !== 1) || method !== 0) throw new Error('Invalid PNG international text');
  const text = data.subarray(translationEnd + 1);
  return flag === 1 ? inflateSync(text, { maxOutputLength: maxTextBytes }) : text;
}

export function readPngCard(png: Buffer): unknown {
  const texts = new Map<string, { data: Buffer; type: string }>();
  for (const { type, data } of chunks(png)) {
    if (type !== 'tEXt' && type !== 'iTXt') continue;
    const keyword = textKeyword(data);
    if (keywordSet.has(keyword) && !texts.has(keyword)) texts.set(keyword, { data, type });
  }
  const keyword = texts.has('ccv3') ? 'ccv3' : 'chara';
  const entry = texts.get(keyword);
  if (!entry) throw new Error('PNG does not contain character metadata');
  const text = entry.type === 'iTXt'
    ? internationalText(entry.data, keyword.length)
    : entry.data.subarray(keyword.length + 1);
  if (text.length > maxTextBytes) throw new Error('PNG character metadata is too large');
  const payload = text.toString('utf8').trim();
  if (!/^[A-Za-z0-9+/_=\s-]+$/.test(payload)) throw new Error('Invalid PNG character metadata');
  return JSON.parse(Buffer.from(payload, 'base64').toString('utf8')) as unknown;
}

export function pngChunk(type: string, data: Buffer) {
  const result = Buffer.alloc(12 + data.length);
  result.writeUInt32BE(data.length);
  result.write(type, 4, 4, 'ascii');
  data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}

export function validatePng(png: Buffer) {
  let imageData = false;
  for (const chunk of chunks(png)) if (chunk.type === 'IDAT') imageData = true;
  if (!imageData) throw new Error('PNG image data is missing');
}

export function solidPng() {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    signature, pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(Buffer.from([0, 58, 44, 38]))), pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function writePngCard(png: Buffer, card: unknown) {
  const payload = Buffer.from(JSON.stringify(card)).toString('base64');
  const metadata = pngChunk('tEXt', Buffer.from(`chara\0${payload}`));
  const result: Buffer[] = [signature];
  for (const { type, data, raw } of chunks(png)) {
    if ((type === 'tEXt' || type === 'iTXt') && keywordSet.has(textKeyword(data))) continue;
    result.push(raw);
    if (type === 'IHDR') result.push(metadata);
  }
  return Buffer.concat(result);
}
