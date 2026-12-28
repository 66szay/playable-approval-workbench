import { check } from './common.js';
import { validPictureSize } from '../src/runtime/picture.js';

// Check real raster dimensions, not the submitted metadata. Canvas encodes
// JPEG or PNG. Existing WebP evidence may also be used as a source.
export function rasterSize(image, invalid = '批注截图格式或尺寸无效') {
  check(typeof image === 'string' && image.length <= 1600000, invalid);
  const match = /^data:image\/(jpeg|png|webp);base64,([a-z\d+/]+={0,2})$/i.exec(image);
  check(match, invalid);
  const bytes = Buffer.from(match[2], 'base64');
  check(bytes.length >= 24, invalid);
  let width, height;
  if (match[1] === 'png') {
    check(bytes.toString('hex', 0, 16) === '89504e470d0a1a0a0000000d49484452', invalid);
    width = bytes.readUInt32BE(16);
    height = bytes.readUInt32BE(20);
  } else if (match[1] === 'jpeg') {
    check(bytes.readUInt16BE(0) === 0xffd8, invalid);
    for (let i = 2; i + 9 < bytes.length && bytes[i] === 255;) {
      if (bytes[i + 1] === 255) { i++; continue; }
      const marker = bytes[i + 1];
      if (marker >= 0xc0 && marker <= 0xc3) {
        height = bytes.readUInt16BE(i + 5);
        width = bytes.readUInt16BE(i + 7);
        break;
      }
      const length = bytes.readUInt16BE(i + 2);
      if (length < 2 || marker === 0xda) break;
      i += 2 + length;
    }
  } else {
    check(bytes.length >= 30 && bytes.toString('ascii', 0, 4) === 'RIFF' &&
      bytes.toString('ascii', 8, 12) === 'WEBP', invalid);
    const kind = bytes.toString('ascii', 12, 16);
    if (kind === 'VP8X') {
      width = bytes.readUIntLE(24, 3) + 1;
      height = bytes.readUIntLE(27, 3) + 1;
    } else if (kind === 'VP8L') {
      width = (bytes.readUInt16LE(21) & 0x3fff) + 1;
      height = ((bytes.readUInt32LE(21) >> 14) & 0x3fff) + 1;
    } else if (kind === 'VP8 ') {
      width = bytes.readUInt16LE(26) & 0x3fff;
      height = bytes.readUInt16LE(28) & 0x3fff;
    }
  }
  check(validPictureSize({ width, height }), invalid);
  return { width, height, bytes, mime: 'image/' + match[1] };
}
