// api/download.js — Proxy Serverless Vercel untuk Nexa API (api.nexadev.my.id/api/aio)
const { Readable } = require('stream');

const DEFAULT_ENDPOINT = 'https://api.nexadev.my.id/api/aio';
const MEDIA_URL_KEYS = [
  'downloadUrl', 'download_url', 'url', 'link', 'src', 'href',
  'hdplay', 'play', 'wmplay', 'music', 'audio', 'video',
  'hd', 'sd', 'nowm', 'wm', 'download', 'mp4', 'mp3'
];
const SKIP_KEY_RE = /thumb|avatar|poster|cover|profile|icon|banner/i;
const SKIP_EXT_RE = /\.(svg|ico|css|js)(\?|$)/i;
const SKIP_PAGE_RE = /^https?:\/\/(www\.|m\.)?(youtube\.com\/(watch|shorts|live)|youtu\.be\/|tiktok\.com\/@|instagram\.com\/(p|reel|tv)\/|pinterest\.com\/pin\/|pin\.it\/)|^https?:\/\/(vt|vm)\.tiktok\.com\//i;

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, Range');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Length, Content-Range, Content-Type');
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
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 120);
  return cleaned || 'raga-download.mp4';
}

function normalizeYoutubeUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase().replace(/^(www\.|m\.)/, '');
    if (host === 'youtube.com') {
      const shortMatch = u.pathname.match(/^\/shorts\/([a-zA-Z0-9_-]{6,})/);
      if (shortMatch) return `https://www.youtube.com/watch?v=${shortMatch[1]}`;
      const liveMatch = u.pathname.match(/^\/live\/([a-zA-Z0-9_-]{6,})/);
      if (liveMatch) return `https://www.youtube.com/watch?v=${liveMatch[1]}`;
      const v = u.searchParams.get('v');
      if (u.pathname === '/watch' && v) return `https://www.youtube.com/watch?v=${v}`;
    } else if (host === 'youtu.be') {
      const id = u.pathname.replace(/^\/+/, '').split('/')[0];
      if (/^[a-zA-Z0-9_-]{6,}$/.test(id)) return `https://www.youtube.com/watch?v=${id}`;
    }
    return rawUrl;
  } catch (_) {
    return rawUrl;
  }
}

function guessMediaMeta(obj, url, key) {
  const k = String(key || '').toLowerCase();
  const rawMime = obj.mime || obj.mimeType || obj.mime_type || '';
  const rawExt = obj.ext || obj.extension || '';
  const combined = `${obj.type || ''} ${rawMime} ${rawExt} ${obj.format || ''} ${obj.quality || ''} ${k} ${url}`.toLowerCase();

  const isAudio =
    k === 'music' ||
    k === 'audio' ||
    k === 'mp3' ||
    combined.includes('audio') ||
    /\.(mp3|m4a|ogg|wav)(\?|$)/.test(combined);

  if (isAudio) {
    const aMatch = combined.match(/\.(mp3|m4a|ogg|wav)(\?|$)/);
    const ext = String(rawExt || (aMatch ? aMatch[1] : 'mp3')).replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp3';
    const quality = String(obj.quality || obj.label || 'audio').trim();
    return { type: 'audio', ext, quality };
  }

  const iMatch = url.toLowerCase().match(/\.(jpe?g|png|webp|gif)(\?|$)/);
  const isImage = !/video|mp4|webm/.test(combined) && (String(obj.type || '').toLowerCase() === 'image' || Boolean(iMatch));
  if (isImage) {
    let ext = String(rawExt || (iMatch ? iMatch[1] : 'jpg')).replace(/[^a-z0-9]/gi, '').toLowerCase() || 'jpg';
    if (ext === 'jpeg') ext = 'jpg';
    const quality = String(obj.quality || obj.label || 'image').trim();
    return { type: 'image', ext, quality };
  }

  const vMatch = combined.match(/\.(mp4|webm)(\?|$)/);
  const ext = String(rawExt || (vMatch ? vMatch[1] : 'mp4')).replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp4';
  const quality = String(obj.quality || obj.resolution || obj.label || (k === 'hdplay' || k === 'hd' ? 'hd' : k === 'sd' ? 'sd' : 'video')).trim();
  return { type: 'video', ext, quality };
}

function findThumbnail(root) {
  return (
    root?.thumbnail ||
    root?.thumb ||
    root?.cover ||
    root?.data?.thumbnail ||
    root?.data?.thumb ||
    root?.data?.cover ||
    root?.result?.thumbnail ||
    root?.result?.cover ||
    ''
  );
}

function extractFormats(root, apiBase, baseTitle, inputUrl) {
  const seen = new Set();
  const results = [];
  const safeBase = sanitizeFilename(baseTitle, 'raga-media').replace(/\.[a-z0-9]{2,4}$/i, '');

  function walk(node, depth) {
    if (!node || depth > 7) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    if (typeof node !== 'object') return;

    for (const key of MEDIA_URL_KEYS) {
      const val = node[key];
      if (typeof val !== 'string' || !/^https?:\/\//i.test(val)) continue;
      if (seen.has(val) || val === inputUrl || SKIP_KEY_RE.test(key) || SKIP_EXT_RE.test(val) || SKIP_PAGE_RE.test(val)) continue;

      seen.add(val);
      const meta = guessMediaMeta(node, val, key);
      const tag = meta.quality.replace(/[^a-zA-Z0-9]/g, '') || 'dl';
      const filename = `${safeBase}-${tag}.${meta.ext}`;

      results.push({
        label: String(node.label || node.quality || node.resolution || (key === 'hdplay' ? 'HD No WM' : key === 'play' ? 'No WM' : key === 'wmplay' ? 'Watermark' : meta.quality)),
        quality: meta.quality,
        type: meta.type,
        ext: meta.ext,
        size: node.formattedSize || node.size || node.filesize || node.contentLength || null,
        url: val,
        proxyUrl: apiBase
          ? `${apiBase}/api/download?fileUrl=${encodeURIComponent(val)}&filename=${encodeURIComponent(filename)}`
          : ''
      });
    }

    for (const k of Object.keys(node)) {
      if (SKIP_KEY_RE.test(k)) continue;
      const child = node[k];
      if (child && typeof child === 'object') walk(child, depth + 1);
    }
  }

  walk(root, 0);
  return results;
}

async function callNexa(endpoint, urlValue, extraHeaders) {
  const upstreamObj = new URL(endpoint);
  upstreamObj.searchParams.set('url', urlValue);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const upstream = await fetch(upstreamObj.toString(), {
      method: 'GET',
      headers: extraHeaders,
      signal: controller.signal
    });
    const text = await upstream.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch (_) {
      json = { rawText: text.slice(0, 2000) };
    }
    return { ok: upstream.ok, status: upstream.status, json };
  } finally {
    clearTimeout(timer);
  }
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

  // 1) Mode proxy binary agar file terunduh via Blob di dalam APK (tanpa keluar ke Chrome)
  const fileUrl = String(query.fileUrl || body.fileUrl || '').trim();
  if (fileUrl) {
    if (!isSafePublicHttpUrl(fileUrl)) {
      return res.status(400).json({ success: false, error: 'fileUrl tidak valid atau diblokir.' });
    }
    const filename = sanitizeFilename(query.filename || body.filename, 'raga-download.mp4');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);

    try {
      const headers = { 'User-Agent': 'RagaTools-VercelProxy/1.0' };
      if (req.headers.range) {
        headers.Range = Array.isArray(req.headers.range) ? req.headers.range[0] : req.headers.range;
      }

      const upstream = await fetch(fileUrl, {
        headers,
        redirect: 'follow',
        signal: controller.signal
      });
      clearTimeout(timer);

      if (!upstream.ok && upstream.status !== 206) {
        return res.status(upstream.status).json({
          success: false,
          error: `Gagal mengambil file media (HTTP ${upstream.status}).`
        });
      }

      res.status(upstream.status);
      res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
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
      return res.status(502).json({ success: false, error: `Proxy file gagal: ${err.message}` });
    }
  }

  // 2) Mode ekstrak media lewat Nexa API (/api/aio — tanpa API key)
  const targetUrl = String(query.url || body.url || '').trim();
  if (!targetUrl || !isSafePublicHttpUrl(targetUrl)) {
    return res.status(400).json({
      success: false,
      error: 'Parameter url wajib diisi (http/https valid).'
    });
  }

  const endpoint = String(process.env.NEXADEV_ENDPOINT || DEFAULT_ENDPOINT).trim();
  try {
    new URL(endpoint);
  } catch (_) {
    return res.status(500).json({ success: false, error: 'Format NEXADEV_ENDPOINT tidak valid.' });
  }

  const headers = {
    Accept: 'application/json',
    'User-Agent': 'RagaTools-VercelProxy/1.0'
  };

  try {
    const apiBase = getBaseUrl(req);
    let sentUrl = targetUrl;
    let attempt = await callNexa(endpoint, sentUrl, headers);
    let title =
      attempt.json?.title ||
      attempt.json?.data?.title ||
      attempt.json?.result?.title ||
      attempt.json?.metadata?.title ||
      'raga-media';
    let formats = attempt.ok ? extractFormats(attempt.json, apiBase, title, sentUrl) : [];

    // Fallback otomatis: jika link YouTube Shorts/youtu.be gagal atau kosong, coba format watch?v=
    const normalizedUrl = normalizeYoutubeUrl(targetUrl);
    if ((!attempt.ok || formats.length === 0) && normalizedUrl !== targetUrl) {
      const retry = await callNexa(endpoint, normalizedUrl, headers);
      const retryTitle =
        retry.json?.title ||
        retry.json?.data?.title ||
        retry.json?.result?.title ||
        retry.json?.metadata?.title ||
        'raga-media';
      const retryFormats = retry.ok ? extractFormats(retry.json, apiBase, retryTitle, normalizedUrl) : [];
      if (retry.ok && (retryFormats.length > 0 || !attempt.ok)) {
        attempt = retry;
        sentUrl = normalizedUrl;
        title = retryTitle;
        formats = retryFormats;
      }
    }

    const upstreamMsg =
      typeof attempt.json?.error === 'string'
        ? attempt.json.error
        : attempt.json?.message || attempt.json?.msg || attempt.json?.detail || attempt.json?.error?.message || '';

    if (!attempt.ok) {
      return res.status(attempt.status).json({
        success: false,
        error: upstreamMsg
          ? `Nexa API HTTP ${attempt.status}: ${String(upstreamMsg).slice(0, 180)}`
          : `Upstream Nexa API HTTP ${attempt.status}`,
        sentUrl,
        upstream: attempt.json
      });
    }

    if (formats.length === 0 && (attempt.json?.status === false || attempt.json?.success === false || attempt.json?.error)) {
      return res.status(400).json({
        success: false,
        error: upstreamMsg
          ? `Nexa API gagal: ${String(upstreamMsg).slice(0, 180)}`
          : 'Nexa API mengembalikan status gagal.',
        sentUrl,
        raw: attempt.json
      });
    }

    return res.status(200).json({
      success: true,
      source: 'api.nexadev.my.id/aio',
      title,
      thumbnail: findThumbnail(attempt.json),
      formats,
      raw: attempt.json
    });
  } catch (err) {
    return res.status(502).json({
      success: false,
      error: `Gagal menghubungi Nexa API: ${err.message}`
    });
  }
};
