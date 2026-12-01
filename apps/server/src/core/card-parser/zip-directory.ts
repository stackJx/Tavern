import { crc32, inflateRawSync } from 'node:zlib';

const endSignature = 0x06054b50;
const centralSignature = 0x02014b50;
const localSignature = 0x04034b50;
const zip64Signature = 0x06064b50;
const zip64Locator = 0x07064b50;
const zip64Marker = 0xffffffff;

interface ZipEntry {
  compression: number;
  size: number;
  originalSize: number;
  checksum: number;
  dataOffset: number;
}

function invalidZip(): never {
  throw new Error('Invalid .charx ZIP directory');
}

function uint64(input: Buffer, offset: number) {
  const value = input.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) invalidZip();
  return Number(value);
}

function zip64Fields(input: Buffer, extraStart: number, extraEnd: number, fields: number[]) {
  for (let start = extraStart; start + 4 <= extraEnd;) {
    const header = input.readUInt16LE(start);
    const size = input.readUInt16LE(start + 2);
    const end = start + 4 + size;
    if (end > extraEnd) invalidZip();
    if (header === 1) {
      let index = start + 4;
      return fields.map((value) => {
        if (value !== zip64Marker) return value;
        if (index + 8 > end) return invalidZip();
        const field = uint64(input, index);
        index += 8;
        return field;
      });
    }
    start = end;
  }
  return invalidZip();
}

/** Read the single-disk directory before extracting entries. */
export function zipDirectory(input: Buffer, maxEntries: number): ZipEntry[] {
  let end = input.length - 22;
  const minimum = Math.max(0, input.length - 65557);
  while (end >= minimum && input.readUInt32LE(end) !== endSignature) end--;
  if (end < minimum || end + 22 + input.readUInt16LE(end + 20) !== input.length
    || input.readUInt16LE(end + 4) || input.readUInt16LE(end + 6)) invalidZip();

  let count = input.readUInt16LE(end + 10);
  if (input.readUInt16LE(end + 8) !== count) invalidZip();
  let directoryOffset = input.readUInt32LE(end + 16);
  let directorySize = input.readUInt32LE(end + 12);
  let directoryEnd = end;
  const locator = end - 20;
  const zip64 = locator >= 0 && input.readUInt32LE(locator) === zip64Locator;
  if (zip64) {
    if (input.readUInt32LE(locator + 4) || input.readUInt32LE(locator + 16) !== 1) invalidZip();
    directoryEnd = uint64(input, locator + 8);
    if (directoryEnd + 56 > locator || input.readUInt32LE(directoryEnd) !== zip64Signature
      || directoryEnd + 12 + uint64(input, directoryEnd + 4) !== locator
      || input.readUInt32LE(directoryEnd + 16) || input.readUInt32LE(directoryEnd + 20)) invalidZip();
    count = uint64(input, directoryEnd + 32);
    if (count !== uint64(input, directoryEnd + 24)) invalidZip();
    directorySize = uint64(input, directoryEnd + 40);
    directoryOffset = uint64(input, directoryEnd + 48);
  }
  if (count > maxEntries) throw new Error('.charx exceeds the extraction limit');
  if (directoryOffset + directorySize !== directoryEnd) invalidZip();

  let start = directoryOffset;
  const entries: ZipEntry[] = [];
  for (let index = 0; index < count; index++) {
    if (start + 46 > directoryEnd || input.readUInt32LE(start) !== centralSignature) invalidZip();
    const flags = input.readUInt16LE(start + 8);
    const compression = input.readUInt16LE(start + 10);
    const checksum = input.readUInt32LE(start + 16);
    let size = input.readUInt32LE(start + 20);
    let originalSize = input.readUInt32LE(start + 24);
    const nameSize = input.readUInt16LE(start + 28);
    const extraStart = start + 46 + nameSize;
    const extraEnd = extraStart + input.readUInt16LE(start + 30);
    const next = extraEnd + input.readUInt16LE(start + 32);
    let localOffset = input.readUInt32LE(start + 42);
    if (next > directoryEnd || input.readUInt16LE(start + 34) || (flags & 1)) invalidZip();
    if ([originalSize, size, localOffset].includes(zip64Marker)) {
      if (!zip64) invalidZip();
      [originalSize, size, localOffset] = zip64Fields(input, extraStart, extraEnd, [originalSize, size, localOffset]);
    }
    if (localOffset + 30 > directoryOffset || input.readUInt32LE(localOffset) !== localSignature) invalidZip();

    const localNameSize = input.readUInt16LE(localOffset + 26);
    const dataOffset = localOffset + 30 + localNameSize + input.readUInt16LE(localOffset + 28);
    if (dataOffset + size > directoryOffset || localNameSize !== nameSize || input.readUInt16LE(localOffset + 8) !== compression
      || !input.subarray(start + 46, start + 46 + nameSize).equals(input.subarray(localOffset + 30, localOffset + 30 + nameSize))) {
      invalidZip();
    }
    entries.push({ compression, size, originalSize, checksum, dataOffset });
    start = next;
  }
  if (start !== directoryEnd) invalidZip();
  return entries;
}

export function validateZipPayload(input: Buffer, entry: ZipEntry) {
  const compressed = input.subarray(entry.dataOffset, entry.dataOffset + entry.size);
  let inflated: Buffer;
  if (entry.compression === 0) inflated = compressed;
  else if (entry.compression === 8) {
    // fflate accepts a fixed output buffer. A bounded inflate verifies the declared
    // length before extraction, so an inconsistent archive cannot pass on truncation.
    try {
      inflated = inflateRawSync(compressed, { maxOutputLength: Math.max(1, entry.originalSize) });
    } catch {
      throw new Error('.charx entry exceeds its declared size or has invalid compression');
    }
  } else throw new Error('.charx uses an unsupported compression method');
  if (inflated.length !== entry.originalSize || crc32(inflated) !== entry.checksum) invalidZip();
}
