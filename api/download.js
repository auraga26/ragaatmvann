// api/download.js — Raga Tools Multi-Platform Downloader (v25)
// Mendukung: YouTube (Video, Shorts, MP3), TikTok (No-WM + Slide), Instagram (Reels/Post), Pinterest
// Fitur: Auto-CORS, Multi-Fallback YouTube (InnerTube + Cobalt + Web Extractor), & Stream Proxy untuk APK Blob

const { Readable } = require('stream');

const USER_AGENT_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const USER_AGENT_MOBILE =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

// Opsional: isi di Vercel Environment Variables jika punya server Cobalt pribadi (Railway/Render/VPS)
const CUSTOM_COBALT_URL = (process.env.COBALT_INSTANCE_URL || '').replace(/\/+$/, '');
const CUSTOM_COBALT_KEY = process.env.COBALT_API_KEY || '';

// Daftar instance komunitas Cobalt sebagai cadangan
const PUBLIC_COBALT_INSTANCES = [
  'https://cobalt-api.kwiatekmiki.com',
  'https://api.cobalt.best',
  'https://co.wuk.sh'
];

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Length, Content-Type');
}

function sanitizeFilename(name, ext = 'mp4') {
  const clean = String(name || 'raga-tools-media')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
    .replace(/\s+/g, '_')
    .slice(0, 80)
    .replace(/^_+|_+$/g, '');
  return `${clean || 'raga-tools-media'}.${ext}`;
}

function detectPlatform(url) {
  const u = url.toLowerCase();
  if (u.includes('youtube.com') || u.includes('youtu.be')) return 'youtube';
  if (u.includes('tiktok.com') || u.includes('vt.tiktok.com') || u.includes('vm.tiktok.com')) return 'tiktok';
  if (u.includes('instagram.com') || u.includes('instagr.am')) return 'instagram';
  if (u.includes('pinterest.') || u.includes('pin.it')) return 'pinterest';
  return 'unknown';
}

function extractYouTubeId(url) {
  const patterns = [
    /(?:youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/,
    /(?:youtube\.com\/watch\?v=|youtube\.com\/watch\?.+&v=)([a-zA-Z0-9_-]{11})/,
    /(?:youtu\.be\/)([a-zA-Z0-9_-]{11})/,
    /(?:youtube\.com\/embed\/|youtube\.com\/v\/|youtube\.com\/live\/)([a-zA-Z0-9_-]{11})/
  ];
  for (const regex of patterns) {
    const match = url.match(regex);
    if (match && match[1]) return match[1];
  }
  return null;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

function buildProxyUrl(req, mediaUrl, filename) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'ragaatmvann.vercel.app';
  const params = new URLSearchParams({
    proxy: mediaUrl,
    filename: filename
  });
  return `${proto}://${host}/api/download?${params.toString()}`;
}

// ============================================================================
// 1. STREAM PROXY (Untuk Blob Download di dalam APK tanpa buka Chrome)
// ============================================================================
async function handleProxyStream(req, res, targetUrl, filename) {
  try {
    if (!/^https?:\/\//i.test(targetUrl)) {
      return res.status(400).json({ success: false, error: 'URL proxy tidak valid.' });
    }

    const parsed = new URL(targetUrl);
    const headers = {
      'User-Agent': USER_AGENT_DESKTOP,
      Accept: '*/*'
    };

    if (parsed.hostname.includes('tiktok') || parsed.hostname.includes('tikwm')) {
      headers.Referer = 'https://www.tiktok.com/';
    } else if (parsed.hostname.includes('instagram') || parsed.hostname.includes('cdninstagram') || parsed.hostname.includes('fbcdn')) {
      headers.Referer = 'https://www.instagram.com/';
    } else if (parsed.hostname.includes('pinimg')) {
      headers.Referer = 'https://www.pinterest.com/';
    } else if (parsed.hostname.includes('googlevideo')) {
      headers.Referer = 'https://www.youtube.com/';
    }

    if (req.headers.range) {
      headers.Range = req.headers.range;
    }

    const upstream = await fetchWithTimeout(targetUrl, { headers, redirect: 'follow' }, 25000);
    if (!upstream.ok && upstream.status !== 206) {
      return res.status(upstream.status).json({
        success: false,
        error: `Upstream gagal merespons (${upstream.status})`
      });
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    const contentLength = upstream.headers.get('content-length');
    const contentRange = upstream.headers.get('content-range');
    const safeName = sanitizeFilename(
      filename ? filename.replace(/\.[^.]+$/, '') : 'raga-tools-download',
      filename && filename.includes('.') ? filename.split('.').pop() : 'mp4'
    );

    res.status(upstream.status);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('Cache-Control', 'no-store');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    if (contentRange) res.setHeader('Content-Range', contentRange);

    if (upstream.body && typeof Readable.fromWeb === 'function') {
      Readable.fromWeb(upstream.body).pipe(res);
    } else {
      const arrayBuf = await upstream.arrayBuffer();
      res.send(Buffer.from(arrayBuf));
    }
  } catch (err) {
    res.status(502).json({
      success: false,
      error: `Proxy stream gagal: ${err.message}`
    });
  }
}

// ============================================================================
// 2. COBALT RESOLVER (Mendukung Private Instance & Public Fallback)
// ============================================================================
async function resolveViaCobalt(instanceBase, url, quality, isAudioOnly) {
  const endpoint = `${instanceBase}/`;
  const headers = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'User-Agent': USER_AGENT_DESKTOP
  };
  if (CUSTOM_COBALT_KEY && instanceBase === CUSTOM_COBALT_URL) {
    headers.Authorization = `Api-Key ${CUSTOM_COBALT_KEY}`;
  }

  const numericQuality = String(quality || '720p').replace(/[^0-9]/g, '') || '720';
  const payload = {
    url,
    videoQuality: ['1080', '720', '480', '360'].includes(numericQuality) ? numericQuality : '720',
    audioFormat: 'mp3',
    downloadMode: isAudioOnly ? 'audio' : 'auto',
    filenameStyle: 'basic'
  };

  const resp = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(payload)
    },
    10000
  );

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || data.status === 'error') {
    const code = data?.error?.code || `HTTP_${resp.status}`;
    throw new Error(`Cobalt (${instanceBase}) -> ${code}`);
  }

  if (data.status === 'picker' && Array.isArray(data.picker) && data.picker.length > 0) {
    const first = data.picker[0];
    return {
      downloadUrl: first.url,
      title: 'Media Carousel',
      thumbnail: first.thumb || '',
      ext: first.type === 'photo' ? 'jpg' : 'mp4',
      slides: data.picker.map((item, idx) => ({
        index: idx + 1,
        url: item.url,
        thumbnail: item.thumb || item.url,
        type: item.type || 'video'
      }))
    };
  }

  if (data.url) {
    return {
      downloadUrl: data.url,
      title: data.filename ? data.filename.replace(/\.[^.]+$/, '') : 'Raga_Tools_Media',
      thumbnail: '',
      ext: isAudioOnly ? 'mp3' : 'mp4'
    };
  }

  throw new Error(`Cobalt (${instanceBase}) -> URL kosong`);
}

// ============================================================================
// 3. YOUTUBE SCRAPERS (InnerTube Multi-Client + Cobalt + Web Fallback)
// ============================================================================
async function scrapeYouTubeInnerTube(videoId, quality, isAudioOnly, clientType = 'IOS') {
  const clients = {
    IOS: {
      clientName: 'IOS',
      clientVersion: '19.45.4',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '18.1.0',
      hl: 'id',
      gl: 'ID',
      userAgent: 'com.google.ios.youtube/19.45.4 (iPhone16,2; U; CPU iOS 18_1_0 like Mac OS X)'
    },
    ANDROID: {
      clientName: 'ANDROID',
      clientVersion: '19.44.38',
      androidSdkVersion: 34,
      hl: 'id',
      gl: 'ID',
      userAgent: 'com.google.android.youtube/19.44.38 (Linux; U; Android 14) gzip'
    },
    TV_EMBED: {
      clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER',
      clientVersion: '2.0',
      hl: 'id',
      gl: 'ID',
      userAgent: USER_AGENT_DESKTOP
    }
  };

  const cfg = clients[clientType] || clients.IOS;
  const body = {
    context: {
      client: {
        clientName: cfg.clientName,
        clientVersion: cfg.clientVersion,
        hl: cfg.hl,
        gl: cfg.gl,
        ...(cfg.deviceMake ? { deviceMake: cfg.deviceMake } : {}),
        ...(cfg.deviceModel ? { deviceModel: cfg.deviceModel } : {}),
        ...(cfg.osName ? { osName: cfg.osName } : {}),
        ...(cfg.osVersion ? { osVersion: cfg.osVersion } : {}),
        ...(cfg.androidSdkVersion ? { androidSdkVersion: cfg.androidSdkVersion } : {})
      },
      thirdParty: {
        embedUrl: 'https://www.youtube.com/'
      }
    },
    videoId,
    playbackContext: {
      contentPlaybackContext: {
        html5Preference: 'HTML5_PREF_WANTS'
      }
    },
    contentCheckOk: true,
    racyCheckOk: true
  };

  const resp = await fetchWithTimeout(
    'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': cfg.userAgent,
        'X-YouTube-Client-Name': clientType === 'IOS' ? '5' : clientType === 'ANDROID' ? '3' : '85',
        'X-YouTube-Client-Version': cfg.clientVersion,
        Origin: 'https://www.youtube.com',
        Referer: `https://www.youtube.com/watch?v=${videoId}`
      },
      body: JSON.stringify(body)
    },
    10000
  );

  if (!resp.ok) {
    throw new Error(`InnerTube ${clientType} HTTP ${resp.status}`);
  }

  const data = await resp.json();
  const playability = data?.playabilityStatus?.status;
  if (playability !== 'OK') {
    const reason = data?.playabilityStatus?.reason || playability || 'Blocked';
    throw new Error(`InnerTube ${clientType}: ${reason}`);
  }

  const streamingData = data?.streamingData || {};
  const progressiveFormats = (streamingData.formats || []).filter((f) => f.url);
  const adaptiveFormats = (streamingData.adaptiveFormats || []).filter((f) => f.url);
  const details = data?.videoDetails || {};
  const thumbs = details?.thumbnail?.thumbnails || [];
  const thumbnail = thumbs.length ? thumbs[thumbs.length - 1].url : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  const title = details.title || `YouTube_${videoId}`;

  if (isAudioOnly) {
    const audios = adaptiveFormats
      .filter((f) => (f.mimeType || '').includes('audio/'))
      .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));

    if (audios.length > 0) {
      return {
        downloadUrl: audios[0].url,
        title,
        thumbnail,
        ext: 'm4a',
        note: 'Audio stream langsung (M4A/AAC)'
      };
    }
  }

  // Pilih format progressive (video + audio menyatu dalam 1 MP4 tanpa butuh ffmpeg)
  if (progressiveFormats.length > 0) {
    const targetHeight = quality === '360p' ? 360 : 720;
    const sorted = [...progressiveFormats].sort((a, b) => (b.height || 0) - (a.height || 0));
    const chosen =
      sorted.find((f) => (f.height || 0) <= targetHeight) || sorted[sorted.length - 1];

    return {
      downloadUrl: chosen.url,
      title,
      thumbnail,
      ext: 'mp4',
      actualQuality: chosen.qualityLabel || `${chosen.height || 720}p`
    };
  }

  throw new Error(`InnerTube ${clientType}: Tidak ada URL stream langsung (terenkripsi/bot-check)`);
}

async function resolveYouTube(url, quality, isAudioOnly) {
  const videoId = extractYouTubeId(url);
  if (!videoId) {
    throw new Error('ID video YouTube tidak ditemukan. Pastikan format tautan valid.');
  }

  const normalizedUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const errors = [];

  // Jalur 1: Custom Cobalt Instance (jika admin set COBALT_INSTANCE_URL di Vercel)
  if (CUSTOM_COBALT_URL) {
    try {
      const res = await resolveViaCobalt(CUSTOM_COBALT_URL, normalizedUrl, quality, isAudioOnly);
      return { ...res, source: 'custom-cobalt' };
    } catch (e) {
      errors.push(e.message);
    }
  }

  // Jalur 2: YouTube InnerTube IOS Client
  try {
    const res = await scrapeYouTubeInnerTube(videoId, quality, isAudioOnly, 'IOS');
    return { ...res, source: 'innertube-ios' };
  } catch (e) {
    errors.push(e.message);
  }

  // Jalur 3: YouTube InnerTube ANDROID Client
  try {
    const res = await scrapeYouTubeInnerTube(videoId, quality, isAudioOnly, 'ANDROID');
    return { ...res, source: 'innertube-android' };
  } catch (e) {
    errors.push(e.message);
  }

  // Jalur 4: YouTube InnerTube TV Embedded Client
  try {
    const res = await scrapeYouTubeInnerTube(videoId, quality, isAudioOnly, 'TV_EMBED');
    return { ...res, source: 'innertube-tv' };
  } catch (e) {
    errors.push(e.message);
  }

  // Jalur 5: Public Cobalt Instances Fallback
  for (const instance of PUBLIC_COBALT_INSTANCES) {
    try {
      const res = await resolveViaCobalt(instance, normalizedUrl, quality, isAudioOnly);
      return { ...res, source: instance };
    } catch (e) {
      errors.push(e.message);
    }
  }

  const err = new Error(
    'Semua jalur scraper untuk youtube gagal atau diblokir oleh IP server. Coba lagi nanti atau gunakan tautan lain.'
  );
  err.debug = errors;
  throw err;
}

// ============================================================================
// 4. TIKTOK RESOLVER (TikWM No-Watermark + Audio + Foto Slide)
// ============================================================================
async function resolveTikTok(url, quality, isAudioOnly) {
  const apiUrl = `https://www.tikwm.com/api/?url=${encodeURIComponent(url)}&hd=1`;
  const resp = await fetchWithTimeout(
    apiUrl,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': USER_AGENT_DESKTOP
      }
    },
    12000
  );

  const json = await resp.json();
  if (!json || json.code !== 0 || !json.data) {
    throw new Error(json?.msg || 'Gagal mengambil data TikTok dari TikWM.');
  }

  const d = json.data;
  const title = d.title || `TikTok_${d.id || Date.now()}`;
  const thumbnail = d.cover || d.origin_cover || '';

  // Cek jika postingan berupa foto slide
  if (Array.isArray(d.images) && d.images.length > 0 && !isAudioOnly) {
    return {
      downloadUrl: d.images[0],
      title,
      thumbnail,
      ext: 'jpg',
      slides: d.images.map((imgUrl, idx) => ({
        index: idx + 1,
        url: imgUrl,
        thumbnail: imgUrl,
        type: 'photo'
      })),
      source: 'tikwm-slide'
    };
  }

  if (isAudioOnly) {
    const audioUrl = d.music || d.music_info?.play;
    if (!audioUrl) throw new Error('Audio MP3 tidak tersedia untuk video TikTok ini.');
    return {
      downloadUrl: audioUrl,
      title,
      thumbnail,
      ext: 'mp3',
      source: 'tikwm-audio'
    };
  }

  const videoUrl =
    quality === '360p' ? d.wmplay || d.play : d.hdplay || d.play || d.wmplay;

  if (!videoUrl) {
    throw new Error('Tautan video MP4 TikTok kosong.');
  }

  return {
    downloadUrl: videoUrl,
    title,
    thumbnail,
    ext: 'mp4',
    source: 'tikwm'
  };
}

// ============================================================================
// 5. INSTAGRAM RESOLVER (Cobalt + HTML/Embed Extractor)
// ============================================================================
async function resolveInstagram(url, quality, isAudioOnly) {
  const errors = [];
  const instances = CUSTOM_COBALT_URL
    ? [CUSTOM_COBALT_URL, ...PUBLIC_COBALT_INSTANCES]
    : PUBLIC_COBALT_INSTANCES;

  for (const instance of instances) {
    try {
      const res = await resolveViaCobalt(instance, url, quality, isAudioOnly);
      return { ...res, source: instance };
    } catch (e) {
      errors.push(e.message);
    }
  }

  // Fallback: Scrape halaman embed Instagram
  try {
    const cleanUrl = url.split('?')[0].replace(/\/+$/, '');
    const embedUrl = `${cleanUrl}/embed/captioned/`;
    const resp = await fetchWithTimeout(
      embedUrl,
      {
        headers: {
          'User-Agent': USER_AGENT_DESKTOP,
          Accept: 'text/html,application/xhtml+xml'
        }
      },
      10000
    );

    const html = await resp.text();
    const videoMatch = html.match(/"video_url":"([^"]+)"/);
    const imgMatch = html.match(/class="EmbeddedMediaImage"[^>]+src="([^"]+)"/);

    if (videoMatch && videoMatch[1]) {
      const rawVideo = JSON.parse(`"${videoMatch[1]}"`);
      return {
        downloadUrl: rawVideo,
        title: 'Instagram_Reels',
        thumbnail: imgMatch ? imgMatch[1].replace(/&amp;/g, '&') : '',
        ext: 'mp4',
        source: 'ig-embed'
      };
    }

    if (imgMatch && imgMatch[1]) {
      return {
        downloadUrl: imgMatch[1].replace(/&amp;/g, '&'),
        title: 'Instagram_Post',
        thumbnail: imgMatch[1].replace(/&amp;/g, '&'),
        ext: 'jpg',
        source: 'ig-embed-img'
      };
    }
  } catch (e) {
    errors.push(`IG Embed: ${e.message}`);
  }

  const err = new Error('Gagal mengunduh dari Instagram. Pastikan akun tidak dikunci (private).');
  err.debug = errors;
  throw err;
}

// ============================================================================
// 6. PINTEREST RESOLVER (Direct Pin Page Extractor + Cobalt)
// ============================================================================
async function resolvePinterest(url, quality, isAudioOnly) {
  const errors = [];

  try {
    const resp = await fetchWithTimeout(
      url,
      {
        headers: {
          'User-Agent': USER_AGENT_DESKTOP,
          Accept: 'text/html,application/xhtml+xml'
        },
        redirect: 'follow'
      },
      10000
    );
    const html = await resp.text();

    // Cari video MP4 langsung dari CDN Pinterest (v1.pinimg.com)
    const mp4Matches = html.match(/https:\/\/v1\.pinimg\.com\/videos\/[^"'\\\s]+\.mp4/g);
    const thumbMatch = html.match(/https:\/\/i\.pinimg\.com\/(?:originals|736x)\/[^"'\\\s]+\.(?:jpg|png|webp)/);
    const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    const title = titleMatch ? titleMatch[1].replace(/\s*\|\s*Pinterest.*/i, '').trim() : 'Pinterest_Pin';

    if (mp4Matches && mp4Matches.length > 0) {
      // Prioritaskan kualitas tertinggi (720p / originals)
      const bestMp4 =
        mp4Matches.find((u) => u.includes('720p')) ||
        mp4Matches.find((u) => u.includes('mc/expMp4')) ||
        mp4Matches[0];

      return {
        downloadUrl: bestMp4,
        title,
        thumbnail: thumbMatch ? thumbMatch[0] : '',
        ext: 'mp4',
        source: 'pinterest-direct'
      };
    }

    if (thumbMatch && thumbMatch[0]) {
      return {
        downloadUrl: thumbMatch[0],
        title,
        thumbnail: thumbMatch[0],
        ext: 'jpg',
        source: 'pinterest-image'
      };
    }
  } catch (e) {
    errors.push(`Pinterest Direct: ${e.message}`);
  }

  const instances = CUSTOM_COBALT_URL
    ? [CUSTOM_COBALT_URL, ...PUBLIC_COBALT_INSTANCES]
    : PUBLIC_COBALT_INSTANCES;

  for (const instance of instances) {
    try {
      const res = await resolveViaCobalt(instance, url, quality, isAudioOnly);
      return { ...res, source: instance };
    } catch (e) {
      errors.push(e.message);
    }
  }

  const err = new Error('Gagal mengambil video/gambar Pinterest.');
  err.debug = errors;
  throw err;
}

// ============================================================================
// MAIN HANDLER VERCEL
// ============================================================================
module.exports = async function handler(req, res) {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  // Mode Proxy Binary Stream (GET /api/download?proxy=...&filename=...)
  if (req.method === 'GET' && req.query && req.query.proxy) {
    return handleProxyStream(req, res, req.query.proxy, req.query.filename);
  }

  try {
    let body = req.body || {};
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch (_) {
        body = {};
      }
    }

    const url = String(body.url || req.query?.url || '').trim();
    const quality = String(body.quality || req.query?.quality || '720p').trim().toLowerCase();
    const requestedPlatform = String(body.platform || req.query?.platform || '').trim().toLowerCase();

    if (!url) {
      return res.status(400).json({
        success: false,
        error: 'Masukkan tautan video terlebih dahulu.'
      });
    }

    if (!/^https?:\/\//i.test(url)) {
      return res.status(400).json({
        success: false,
        error: 'Format tautan tidak valid. Harus diawali http:// atau https://'
      });
    }

    const platform =
      requestedPlatform && requestedPlatform !== 'auto'
        ? requestedPlatform
        : detectPlatform(url);

    const isAudioOnly = quality === 'mp3' || quality === 'audio';
    let result;

    switch (platform) {
      case 'youtube':
        result = await resolveYouTube(url, quality, isAudioOnly);
        break;
      case 'tiktok':
        result = await resolveTikTok(url, quality, isAudioOnly);
        break;
      case 'instagram':
      case 'ig':
        result = await resolveInstagram(url, quality, isAudioOnly);
        break;
      case 'pinterest':
        result = await resolvePinterest(url, quality, isAudioOnly);
        break;
      default:
        return res.status(400).json({
          success: false,
          error: 'Platform tidak dikenali. Gunakan tautan YouTube, TikTok, Instagram, atau Pinterest.'
        });
    }

    const filename = sanitizeFilename(result.title, result.ext || (isAudioOnly ? 'mp3' : 'mp4'));
    const proxyUrl = buildProxyUrl(req, result.downloadUrl, filename);

    // Sertakan semua variasi field agar kompatibel dengan frontend v20-v25
    return res.status(200).json({
      success: true,
      status: 'success',
      platform,
      quality: result.actualQuality || quality,
      audioOnly: isAudioOnly,
      title: result.title || 'Raga_Tools_Media',
      thumbnail: result.thumbnail || '',
      filename,
      url: result.downloadUrl,
      downloadUrl: result.downloadUrl,
      proxyUrl,
      slides: result.slides || null,
      source: result.source || 'raga-api'
    });
  } catch (err) {
    return res.status(502).json({
      success: false,
      status: 'error',
      error: err.message || 'Terjadi kesalahan pada server pengunduh.',
      debug: err.debug || []
    });
  }
};
