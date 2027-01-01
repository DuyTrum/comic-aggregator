const net = require('net');

function parseChapterNumber(title) {
  if (!title) return 0.0;
  const match = String(title).match(/(?:chapter|chương|chap|\b)\s*(\d+(?:\.\d+)?)/i);
  if (match) {
    const val = parseFloat(match[1]);
    return Number.isNaN(val) ? 0.0 : val;
  }
  return 0.0;
}

function stripSourcePrefix(id) {
  if (!id) return '';
  const str = String(id);
  const idx = str.indexOf('::');
  return idx >= 0 ? str.slice(idx + 2) : str;
}

function sanitizePath(segment) {
  if (!segment) return '';
  return String(segment).replace(/[\\/:*?"<>|]/g, '_');
}

function detectImageContentType(buf, fallback = 'image/jpeg') {
  if (!buf || buf.length < 4) return fallback;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46) return 'image/webp';
  return fallback;
}

function getRefererForUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    const host = (parsed.hostname || '').toLowerCase();
    const full = urlStr.toLowerCase();

    if (
      host.includes('truyenvua.com') ||
      host.includes('hinhhinh.com') ||
      host.includes('tintruyen.net') ||
      host.includes('truyenqq')
    ) {
      return 'https://truyenqqko.com/';
    }
    if (host.includes('truyengg') || host.includes('foxtruyen') || host.includes('cdnfox')) {
      return 'https://truyenggvn.com/';
    }
    if (host.includes('beercloudy.com') || host.includes('nhattruyen')) {
      return 'https://nhattruyenqq.com/';
    }
    if (
      host.includes('kcgsbok.com') ||
      host.includes('boxtruyen') ||
      host.includes('nettruyen') ||
      host.includes('hinettruyen')
    ) {
      return 'https://hinettruyen.com/';
    }
    if (
      host.includes('anhvip.xyz') ||
      full.includes('anhvip.xyz') ||
      host.includes('doctruyen3q')
    ) {
      return 'https://doctruyen3qhub.co/';
    }
    if (host.includes('readdetectiveconan.com') || host.includes('mangapill')) {
      return 'https://mangapill.com/';
    }
    return `https://${host}/`;
  } catch {
    return '';
  }
}

function isSafeExternalUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = (parsed.hostname || '').toLowerCase();
    if (!host) return false;
    if (host === 'localhost' || host === '::1' || host.endsWith('.local')) return false;
    if (net.isIP(host)) {
      if (
        host.startsWith('127.') ||
        host.startsWith('10.') ||
        host.startsWith('0.') ||
        host.startsWith('169.254.') ||
        host.startsWith('192.168.') ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
        host === '::1' ||
        host.startsWith('fc') ||
        host.startsWith('fd') ||
        host.startsWith('fe80')
      ) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  parseChapterNumber,
  stripSourcePrefix,
  sanitizePath,
  detectImageContentType,
  getRefererForUrl,
  isSafeExternalUrl,
};
