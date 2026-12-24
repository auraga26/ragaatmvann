// api/download.js — Proxy Serverless Vercel untuk Nexa API (api.nexadev.my.id/api/aio)
// Tanpa API key. Mendukung YouTube (Shorts/Watch), TikTok, Instagram, Pinterest, dll.
// Plus mode proxy binary (?fileUrl=...) agar unduhan Blob tetap di dalam APK WebView.
const { Readable } = require('stream');

const NEXA_ENDPOINT = 'https://api.nexadev.my.id/api/aio';
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const FALLBACK_URL_KEYS = [
  'downloadUrl', 'download_url', 'url', 'link', 'src', 'href',
  'hdplay', 'play', 'wmplay', 'music', 'audio', 'video',
  'hd', 'sd', 'nowm', 'wm', 'download', 'mp4', 'mp3'
];
const SKIP_KEY_RE = /thumb|avatar|poster|cover|profile|icon|banner|author/i;
const SKIP_EXT_RE = /\.(svg|ico|css|js)(\?|$)/i;
const SKIP_PAGE_RE =
  /^https?:\/\/(www\.|m\.)?(youtube\.com\/(watch|shorts|live)|youtu\.be\/|tiktok\.com\/@|instagram\.com\/(p|reel|tv)\/|pinterest\.com\/pin\/|pin\.it\/)|^https?:\/\/(vt|vm)\.tiktok\.com\//i;

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, Range');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'Content-Disposition, Content-Length, Content-Range, Accept-Ranges, Content-Type'
  );
}

function isSafePublicHttpUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      host === 'localhost' ||
      host.endsWith('.local') ||
      host === '0.0.0.0' ||
      host === '::1' ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch (_) {
    return false;
  }
}

function getBaseUrl(req) {
  const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return host ? `${proto}://${host}` : '';
}

function sanitizeFilename(name, fallback) {
  const cleaned = String(name || fallback || 'raga-download.mp4')
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 100);
  return cleaned || 'raga-download.mp4';
}

function parseDurationSec(json) {
  const direct = Number(json?.duration);
  if (Number.isFinite(direct) && direct > 0) return Math.round(direct);
  const desc = String(json?.description || '');
  const m = desc.match(/durasi\s*:\s*(\d+)/i);
  return m ? parseInt(m[1], 10) : null;
}

function detectQuality(label, url, isAudio) {
  const text = `${label || ''} ${url || ''}`.toLowerCase();
  if (isAudio) {
    const kbps = text.match(/(?:^|[^0-9])(320|256|192|160|128|96|64)(?:kbps|[^0-9]|$)/);
    return kbps ? `${kbps[1]}kbps` : '128kbps';
  }
  const res = text.match(/(?:^|[^0-9])(2160|1440|1080|720|480|360|240|144)p?(?:[^0-9]|$)/);
  if (res) return `${res[1]}p`;
  if (/\bhd\b|hdplay|nowm/.test(text)) return 'hd';
  if (/\bsd\b/.test(text)) return 'sd';
  return 'video';
}

function detectMeta(rawType, url, extraObj = {}) {
  const t = String(rawType || '').toLowerCase();
  const extHint = String(extraObj.ext || extraObj.extension || '').toLowerCase();
  const mimeHint = String(extraObj.mime || extraObj.mimeType || extraObj.mime_type || '').toLowerCase();
  const combined = `${t} ${extHint} ${mimeHint} ${url}`.toLowerCase();

  const isAudio =
    t.includes('audio') ||
    t.includes('mp3') ||
    t.includes('music') ||
    mimeHint.includes('audio/') ||
    /\.(mp3|m4a|ogg|wav)(\?|$)/i.test(url);

  if (isAudio) {
    const m = combined.match(/\.(mp3|m4a|ogg|wav)(\?|$)/i);
    const ext = extHint.replace(/[^a-z0-9]/g, '') || (m ? m[1].toLowerCase() : 'mp3');
    return {
      type: 'audio',
      ext,
      quality: detectQuality(rawType, url, true)
    };
  }

  const imgMatch = url.match(/\.(jpe?g|png|webp|gif)(\?|$)/i);
  const isImage =
    !combined.includes('video') &&
    !combined.includes('mp4') &&
    !combined.includes('webm') &&
    (t.includes('image') || t.includes('foto') || t.includes('photo') || Boolean(imgMatch));

  if (isImage) {
    let ext = extHint.replace(/[^a-z0-9]/g, '') || (imgMatch ? imgMatch[1].toLowerCase() : 'jpg');
    if (ext === 'jpeg') ext = 'jpg';
    return {
      type: 'image',
      ext,
      quality: 'image'
    };
  }

  const vMatch = url.match(/\.(mp4|webm)(\?|$)/i);
  const ext = extHint.replace(/[^a-z0-9]/g, '') || (vMatch ? vMatch[1].toLowerCase() : 'mp4');
  return {
    type: 'video',
    ext,
    quality: detectQuality(rawType, url, false)
  };
}

function buildFormatsFromNexa(json, apiBase, title, inputUrl) {
  const seen = new Set();
  const formats = [];
  const safeBase = sanitizeFilename(title, 'raga-media').replace(/\.[a-z0-9]{2,4}$/i, '');

  function pushItem(url, labelText, extraObj = {}) {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return;
    if (seen.has(url) || url === inputUrl || SKIP_EXT_RE.test(url) || SKIP_PAGE_RE.test(url)) return;
    seen.add(url);

    const meta = detectMeta(labelText, url, extraObj);
    const filename = `${safeBase}-${meta.quality}.${meta.ext}`;
    const proxyUrl = apiBase
      ? `${apiBase}/api/download?fileUrl=${encodeURIComponent(url)}&filename=${encodeURIComponent(filename)}`
      : '';

    formats.push({
      label: String(labelText || `${meta.type.toUpperCase()} (${meta.quality})`),
      quality: meta.quality,
      type: meta.type,
      ext: meta.ext,
      size: extraObj.formattedSize || extraObj.size || extraObj.filesize || null,
      url,
      proxyUrl
    });
  }

  // 1) Jalur utama sesuai respons asli Nexa API: json.downloads[]
  if (Array.isArray(json?.downloads) && json.downloads.length > 0) {
    for (const item of json.downloads) {
      if (!item || typeof item !== 'object') continue;
      pushItem(item.url || item.downloadUrl || item.link, item.type || item.quality || item.label, item);
    }
  }

  // 2) Fallback otomatis jika platform lain (TikTok/IG/Pinterest) memakai struktur field berbeda
  if (formats.length === 0) {
    function walk(node, depth) {
      if (!node || depth > 7) return;
      if (Array.isArray(node)) {
        for (const el of node) walk(el, depth + 1);
        return;
      }
      if (typeof node !== 'object') return;

      for (const key of FALLBACK_URL_KEYS) {
        const val = node[key];
        if (typeof val !== 'string' || !/^https?:\/\//i.test(val)) continue;
        if (SKIP_KEY_RE.test(key)) continue;
        const lbl =
          node.type ||
          node.label ||
          node.quality ||
          (key === 'hdplay' ? 'HD No WM' : key === 'play' ? 'No WM' : key === 'wmplay' ? 'Watermark' : key);
        pushItem(val, lbl, node);
      }

      for (const k of Object.keys(node)) {
        if (SKIP_KEY_RE.test(k)) continue;
        const child = node[k];
        if (child && typeof child === 'object') walk(child, depth + 1);
      }
    }
    walk(json, 0);
  }

  return formats;
}

module.exports = async function handler(req, res) {
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();

  const query = req.query || {};
  let body = {};
  if (req.method === 'POST') {
    if (typeof req.body === 'string') {
      try { body = JSON.parse(req.body); } catch (_) { body = {}; }
    } else if (req.body && typeof req.body === 'object') {
      body = req.body;
    }
  }

  // MODE 1: Proxy file binary (Blob download langsung di dalam APK WebView, tidak lempar ke Chrome)
  const fileUrl = String(query.fileUrl || body.fileUrl || '').trim();
  if (fileUrl) {
    if (!isSafePublicHttpUrl(fileUrl)) {
      return res.status(400).json({ success: false, error: 'fileUrl tidak valid atau diblokir.' });
    }
    const filename = sanitizeFilename(query.filename || body.filename, 'raga-download.mp4');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);

    try {
      const headers = {
        'User-Agent': BROWSER_UA,
        'Accept': '*/*',
        'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7'
      };
      if (req.headers.range) {
        headers.Range = Array.isArray(req.headers.range) ? req.headers.range[0] : req.headers.range;
      }

      const upstream = await fetch(fileUrl, {
        method: 'GET',
        headers,
        redirect: 'follow',
        signal: controller.signal
      });
      clearTimeout(timer);

      if (!upstream.ok && upstream.status !== 206) {
        return res.status(upstream.status).json({
          success: false,
          error: `Gagal mengunduh file dari CDN (HTTP ${upstream.status}).`
        });
      }

      res.status(upstream.status);
      res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Accept-Ranges', 'bytes');
      const len = upstream.headers.get('content-length');
      const cr = upstream.headers.get('content-range');
      if (len) res.setHeader('Content-Length', len);
      if (cr) res.setHeader('Content-Range', cr);

      if (upstream.body && typeof Readable.fromWeb === 'function') {
        Readable.fromWeb(upstream.body).pipe(res);
      } else {
        const buf = await upstream.arrayBuffer();
        res.send(Buffer.from(buf));
      }
      return;
    } catch (err) {
      clearTimeout(timer);
      return res.status(502).json({
        success: false,
        error: `Proxy file gagal: ${err.message}`
      });
    }
  }

  // MODE 2: Ekstrak link media dari Nexa API (tanpa API key)
  const targetUrl = String(query.url || body.url || '').trim();
  if (!targetUrl || !isSafePublicHttpUrl(targetUrl)) {
    return res.status(400).json({
      success: false,
      error: 'Parameter url wajib diisi dengan tautan http/https yang valid.'
    });
  }

  const endpoint = String(process.env.NEXADEV_ENDPOINT || NEXA_ENDPOINT).trim();
  let upstreamObj;
  try {
    upstreamObj = new URL(endpoint);
  } catch (_) {
    return res.status(500).json({ success: false, error: 'Format NEXADEV_ENDPOINT tidak valid.' });
  }
  upstreamObj.searchParams.set('url', targetUrl);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);

  try {
    const upstream = await fetch(upstreamObj.toString(), {
      method: 'GET',
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept': 'application/json, text/plain, */*',
        'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7'
      },
      redirect: 'follow',
      signal: controller.signal
    });
    clearTimeout(timer);

    const text = await upstream.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch (_) {
      json = { rawText: text.slice(0, 2000) };
    }

    if (!upstream.ok || json?.status === false || (json?.statusCode && json.statusCode >= 400)) {
      const msg =
        json?.message ||
        json?.msg ||
        (typeof json?.error === 'string' ? json.error : json?.error?.message) ||
        `HTTP ${json?.statusCode || upstream.status}`;
      return res.status(upstream.ok ? 400 : upstream.status).json({
        success: false,
        error: `Nexa API gagal: ${String(msg).slice(0, 180)}`,
        upstream: json
      });
    }

    const title = String(json?.title || json?.data?.title || 'raga-media').trim();
    const thumbnail = String(json?.thumbnail || json?.data?.thumbnail || '').trim();
    const duration = parseDurationSec(json);
    const apiBase = getBaseUrl(req);
    const formats = buildFormatsFromNexa(json, apiBase, title, targetUrl);

    if (formats.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Link berhasil dibaca Nexa API, tetapi tidak ada file media di dalamnya.',
        raw: json
      });
    }

    return res.status(200).json({
      success: true,
      source: 'api.nexadev.my.id/aio',
      title,
      description: json?.description || null,
      duration,
      thumbnail,
      formats,
      downloads: formats,
      raw: json
    });
  } catch (err) {
    clearTimeout(timer);
    return res.status(502).json({
      success: false,
      error: `Gagal menghubungi Nexa API: ${err.message}`
    });
  }
};
