// Recognises an uploaded banner image from its bytes (not from the file name or
// the browser's MIME type) and reads its size in pixels.
// Supported: PNG, JPEG and SVG.

const MAX_BYTES = 5 * 1024 * 1024;

function pngSize(buf) {
  // IHDR is always the first chunk: width and height at bytes 16–23.
  if (buf.length < 24 || buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function jpegSize(buf) {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i += 1; continue; }
    const marker = buf[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    const len = buf.readUInt16BE(i + 2);
    // SOF0–SOF15 carry the frame size (DHT 0xC4, JPG 0xC8 and DAC 0xCC are not frames).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

// width/height attributes in px (or unitless), else the viewBox.
function svgSize(text) {
  const tag = (text.match(/<svg\b[^>]*>/i) || [''])[0];
  const attr = (name) => {
    const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*["']\\s*([0-9.]+)\\s*(px)?\\s*["']`, 'i'));
    return m ? Number(m[1]) : null;
  };
  let width = attr('width');
  let height = attr('height');
  if (!(width > 0 && height > 0)) {
    const vb = tag.match(/\sviewBox\s*=\s*["']\s*[-0-9.]+[\s,]+[-0-9.]+[\s,]+([0-9.]+)[\s,]+([0-9.]+)\s*["']/i);
    width = vb ? Number(vb[1]) : null;
    height = vb ? Number(vb[2]) : null;
  }
  return width > 0 && height > 0 ? { width: Math.round(width), height: Math.round(height) } : { width: null, height: null };
}

// → { mime, width, height } or { error: i18n key }
function inspectImage(buf) {
  if (!buf || !buf.length) return { error: 'banners.errorEmpty' };
  if (buf.length > MAX_BYTES) return { error: 'banners.errorTooBig' };
  if (buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47) {
    const size = pngSize(buf);
    return size ? { mime: 'image/png', ...size } : { error: 'banners.errorType' };
  }
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    const size = jpegSize(buf);
    return size ? { mime: 'image/jpeg', ...size } : { error: 'banners.errorType' };
  }
  const head = buf.toString('utf8', 0, Math.min(buf.length, 4096)).replace(/^﻿/, '');
  if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg\b/i.test(head)) {
    return { mime: 'image/svg+xml', ...svgSize(buf.toString('utf8')) };
  }
  return { error: 'banners.errorType' };
}

module.exports = { inspectImage, MAX_BYTES };
