// api/download.js — Proxy Serverless Vercel untuk naze.dev (9xbuddy)
const { Readable } = require('stream');

const DEFAULT_ENDPOINT = 'https://naze.dev/api/v1/download/9xbuddy';
const MEDIA_URL_KEYS = ['downloadUrl', 'download_url', 'url', 'link', 'src', 'href'];
const SKIP_EXT_RE = /\.(jpe?g|png|webp|gif|svg|ico)(\?|$)/i;
const SKIP_PAGE_RE = /^https?:\/\/(www\.)?(youtube\.com\/watch|youtu\.be\/|tiktok\.com\/@|instagram\.com\/(p|reel)\/|pinterest\.com\/pin\/)/i;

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

function guessMediaMeta(obj, url) {
  const combined = `${obj.type || ''} ${obj.mime || ''} ${obj.mimeType || ''} ${obj.ext || ''} ${obj.format || ''} ${obj.quality || ''} ${url}`.toLowerCase();
  const isAudio =
    combined.includes('audio') ||
    /\.mp3(\?|$)|\.m4a(\?|$)|\.ogg(\?|$)|\.wav(\?|$)/.test(combined);
  const extMatch = combined.match(/\.(mp4|mp3|m4a|webm|ogg|wav)(\?|$)/);
  const ext = String(obj.ext || (extMatch ? extMatch[1] : isAudio ? 'mp3' : 'mp4'))
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase() || (isAudio ? 'mp3' : 'mp4');
  const quality = String(obj.quality || obj.resolution || obj.label || (isAudio ? 'audio' : 'hd')).trim();
  return { type: isAudio ? 'audio' : 'video', ext, quality };
}

function extractFormats(root, apiBase, baseTitle) {
  const seen = new Set();
  const results = [];
  const safeBase = sanitizeFilename(baseTitle, 'raga-media').replace(/\.[a-z0-9]{2,4}$/i, '');

  function walk(node, depth) {
    if (!node || depth > 6) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    if (typeof node !== 'object') return;

    for (const key of MEDIA_URL_KEYS) {
      const val = node[key];
      if (typeof val !== 'string' || !/^https?:\/\//i.test(val)) continue;
      if (seen.has(val) || SKIP_EXT_RE.test(val) || SKIP_PAGE_RE.test(val)) continue;
      if (/thumbnail|avatar|cover|image|poster/i.test(key)) continue;

      seen.add(val);
      const meta = guessMediaMeta(node, val);
      const filename = `${safeBase}-${meta.quality.replace(/[^a-zA-Z0-9]/g, '') || 'dl'}.${meta.ext}`;
      results.push({
        label: String(node.label || node.quality || node.resolution || meta.quality),
        quality: meta.quality,
        type: meta.type,
        ext: meta.ext,
        size: node.size || node.filesize || node.contentLength || null,
        url: val,
        proxyUrl: apiBase
          ? `${apiBase}/api/download?fileUrl=${encodeURIComponent(val)}&filename=${encodeURIComponent(filename)}`
          : ''
      });
    }

    for (const k of Object.keys(node)) {
      if (/thumb|image|avatar|poster|cover/i.test(k)) continue;
      const child = node[k];
      if (child && typeof child === 'object') walk(child, depth + 1);
    }
  }

  walk(root, 0);
  return results;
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

  // 1) Mode proxy binary agar file terunduh via Blob di dalam APK (tidak lempar ke Chrome)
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

  // 2) Mode ekstrak link download dari naze.dev/api/v1/download/9xbuddy
  const targetUrl = String(query.url || body.url || '').trim();
  if (!targetUrl || !isSafePublicHttpUrl(targetUrl)) {
    return res.status(400).json({
      success: false,
      error: 'Parameter url wajib diisi (http/https valid).'
    });
  }

  const endpoint = String(process.env.NAZE_ENDPOINT || DEFAULT_ENDPOINT).trim();
  let upstreamObj;
  try {
    upstreamObj = new URL(endpoint);
  } catch (_) {
    return res.status(500).json({ success: false, error: 'Format NAZE_ENDPOINT tidak valid.' });
  }
  upstreamObj.searchParams.set('url', targetUrl);

  const headers = {
    Accept: 'application/json',
    'User-Agent': 'RagaTools-VercelProxy/1.0'
  };

  const apiKey = String(process.env.NAZE_API_KEY || '').trim();
  const authMode = String(process.env.NAZE_AUTH_MODE || 'x-api-key').toLowerCase().trim();

  if (apiKey) {
    if (authMode === 'bearer') {
      headers.Authorization = `Bearer ${apiKey}`;
    } else if (authMode === 'query') {
      const paramName = String(process.env.NAZE_AUTH_PARAM || 'apikey').trim();
      upstreamObj.searchParams.set(paramName, apiKey);
    } else if (authMode !== 'none') {
      const headerName = String(process.env.NAZE_AUTH_HEADER || 'x-api-key').trim();
      headers[headerName] = apiKey;
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);

  try {
    const upstream = await fetch(upstreamObj.toString(), {
      method: 'GET',
      headers,
      signal: controller.signal
    });
    clearTimeout(timer);

    const text = await upstream.text();
    let json;
    try { json = JSON.parse(text); } catch (_) { json = { rawText: text.slice(0, 2000) }; }

    if (!upstream.ok) {
      return res.status(upstream.status).json({
        success: false,
        error: `Upstream naze.dev HTTP ${upstream.status}`,
        hint:
          upstream.status === 401 || upstream.status === 403
            ? 'Cek NAZE_API_KEY dan ubah NAZE_AUTH_MODE di Vercel (x-api-key / bearer / query).'
            : undefined,
        upstream: json
      });
    }

    const title =
      json?.title ||
      json?.data?.title ||
      json?.result?.title ||
      json?.metadata?.title ||
      'raga-media';
    const apiBase = getBaseUrl(req);
    const formats = extractFormats(json, apiBase, title);

    return res.status(200).json({
      success: true,
      source: 'naze.dev/9xbuddy',
      title,
      formats,
      raw: json
    });
  } catch (err) {
    clearTimeout(timer);
    return res.status(502).json({
      success: false,
      error: `Gagal menghubungi naze.dev: ${err.message}`
    });
  }
};
