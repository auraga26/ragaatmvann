// api/download.js (Vercel Serverless Function - CommonJS)
// Adaptasi alur scraper FURINA V17 tanpa hardcoded API key & tanpa vm/eval.
// Jika package.json memakai "type": "module", ubah baris terakhir menjadi: export default handler;

const crypto = require('crypto');

const UA_MOBILE =
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Mobile Safari/537.36';
const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';

const SUPPORTED_SERVICES = ['youtube', 'tiktok', 'instagram', 'pinterest'];
const MAX_PROXY_BYTES = 4500000; // ~4.5 MB aman untuk limit response Vercel Serverless

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
}

function isSafeRemoteUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const h = u.hostname.toLowerCase();
    if (
      h === 'localhost' ||
      h === '::1' ||
      h.endsWith('.local') ||
      /^127\./.test(h) ||
      /^10\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^169\.254\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(h) ||
      /^0\./.test(h)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function safeHttps(u) {
  const s = String(u || '').trim();
  if (/^https:\/\//i.test(s)) return s;
  if (/^http:\/\//i.test(s)) return s.replace(/^http:\/\//i, 'https://');
  return '';
}

function detectPlatform(rawUrl) {
  try {
    const h = new URL(rawUrl).hostname.toLowerCase();
    if (/(^|\.)(youtube\.com|youtu\.be)$/.test(h)) return 'youtube';
    if (/(^|\.)tiktok\.com$/.test(h)) return 'tiktok';
    if (/(^|\.)instagram\.com$/.test(h)) return 'instagram';
    if (/(^|\.)(pinterest\.[a-z.]+|pin\.it)$/.test(h)) return 'pinterest';
    return '';
  } catch {
    return '';
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getSetCookies(res) {
  if (typeof res.headers.getSetCookie === 'function') {
    return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  }
  const raw = res.headers.get('set-cookie') || '';
  return raw
    .split(/,(?=\s*[^;,\s]+=)/)
    .map((c) => c.split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function stripTags(str) {
  return decodeHtmlEntities(String(str || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

async function expandShortUrl(url) {
  try {
    const res = await fetchWithTimeout(
      url,
      { method: 'GET', redirect: 'follow', headers: { 'User-Agent': UA_DESKTOP } },
      7000
    );
    return res.url || url;
  } catch {
    return url;
  }
}

function dedupeItems(items) {
  const seen = new Set();
  return items.filter((it) => {
    const u = String(it.download || it.url || '').trim();
    if (!u || seen.has(u)) return false;
    seen.add(u);
    return true;
  });
}

// =========================================================================
// 1. TIKTOK (tikwm -> lovetik -> savetik)
// =========================================================================
async function resolveTikTok(rawUrl, quality) {
  const url = /https?:\/\/(vt|vm)\.tiktok\.com\//i.test(rawUrl)
    ? await expandShortUrl(rawUrl)
    : rawUrl;

  // Jalur 1: TikWM POST (hd=1)
  try {
    const body = new URLSearchParams({ url, count: '12', cursor: '0', web: '1', hd: '1' });
    const r = await fetchWithTimeout(
      'https://www.tikwm.com/api/',
      {
        method: 'POST',
        headers: {
          Accept: 'application/json, text/javascript, */*; q=0.01',
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          Origin: 'https://www.tikwm.com',
          Referer: 'https://www.tikwm.com/',
          'User-Agent': UA_DESKTOP,
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: body.toString(),
      },
      10000
    );
    const j = await r.json().catch(() => null);
    const d = j && j.data;
    if (d) {
      const fixUrl = (v) => (!v ? '' : /^https?:\/\//i.test(v) ? v : 'https://www.tikwm.com' + v);
      const items = [];
      const hd = fixUrl(d.hdplay);
      const play = fixUrl(d.play);
      const wm = fixUrl(d.wmplay);
      const music = fixUrl(d.music || (d.music_info && d.music_info.play));
      const cover = fixUrl(d.cover);

      if (d.duration === 0 && Array.isArray(d.images) && d.images.length) {
        if (quality === 'mp3' && music) {
          items.push({ label: 'Audio MP3', type: 'audio', download: music });
        } else {
          d.images.slice(0, 20).forEach((img, idx) => {
            items.push({ label: `Foto ${idx + 1}`, type: 'image', download: fixUrl(img) });
          });
          if (music) items.push({ label: 'Audio MP3', type: 'audio', download: music });
        }
      } else if (quality === 'mp3') {
        if (music) items.push({ label: 'Audio MP3', type: 'audio', download: music });
      } else {
        if (hd) items.push({ label: 'Video HD No-WM', type: 'video', download: hd });
        if (play && play !== hd) items.push({ label: 'Video No-WM', type: 'video', download: play });
        if (wm) items.push({ label: 'Video Watermark', type: 'video', download: wm });
        if (music) items.push({ label: 'Audio MP3', type: 'audio', download: music });
      }

      const finalItems = dedupeItems(items);
      if (finalItems.length) {
        return {
          ok: true,
          platform: 'tiktok',
          source: 'tikwm',
          title: d.title || 'TikTok Video',
          thumb: cover,
          items: finalItems,
        };
      }
    }
  } catch {}

  // Jalur 2: LoveTik (lib/tiktok.js)
  try {
    const r = await fetchWithTimeout(
      'https://lovetik.com/api/ajax/search',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'User-Agent': UA_DESKTOP,
        },
        body: new URLSearchParams({ query: url }).toString(),
      },
      9000
    );
    const j = await r.json().catch(() => null);
    if (j && Array.isArray(j.links) && j.links.length) {
      const items = [];
      const linkAt = (i) => safeHttps(j.links[i] && j.links[i].a);
      if (quality === 'mp3') {
        if (linkAt(2)) items.push({ label: 'Audio MP3', type: 'audio', download: linkAt(2) });
      } else {
        if (linkAt(0)) items.push({ label: 'Video No-WM', type: 'video', download: linkAt(0) });
        if (linkAt(1)) items.push({ label: 'Video Watermark', type: 'video', download: linkAt(1) });
        if (linkAt(2)) items.push({ label: 'Audio MP3', type: 'audio', download: linkAt(2) });
      }
      const finalItems = dedupeItems(items);
      if (finalItems.length) {
        return {
          ok: true,
          platform: 'tiktok',
          source: 'lovetik',
          title: stripTags(j.desc) || 'TikTok Video',
          thumb: safeHttps(j.cover),
          items: finalItems,
        };
      }
    }
  } catch {}

  // Jalur 3: SaveTik (scrape/tiktokdl.js)
  try {
    const r = await fetchWithTimeout(
      'https://savetik.io/api/ajaxSearch',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest',
          Origin: 'https://savetik.io',
          Referer: 'https://savetik.io/id/download-tiktok-photos',
          'User-Agent': UA_DESKTOP,
        },
        body: new URLSearchParams({ q: url, cursor: '0', page: '0', lang: 'id' }).toString(),
      },
      10000
    );
    const json = await r.json().catch(() => null);
    const html = typeof json?.data === 'string' ? json.data : '';
    if (html) {
      const items = [];
      const hrefs = [...html.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
      for (const m of hrefs) {
        const href = decodeHtmlEntities(m[1]);
        const label = stripTags(m[2]);
        if (!/^https?:\/\//i.test(href)) continue;
        if (/Unduh MP3/i.test(label)) items.push({ label: 'Audio MP3', type: 'audio', download: href });
        else if (/Unduh MP4 HD/i.test(label)) items.push({ label: 'Video HD No-WM', type: 'video', download: href });
        else if (/Unduh MP4/i.test(label)) items.push({ label: 'Video No-WM', type: 'video', download: href });
        else if (/Unduh Gambar/i.test(label)) items.push({ label: 'Foto Slide', type: 'image', download: href });
      }
      const filtered = quality === 'mp3' ? items.filter((i) => i.type === 'audio') : items;
      const finalItems = dedupeItems(filtered.length ? filtered : items);
      if (finalItems.length) {
        const titleM = html.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
        return {
          ok: true,
          platform: 'tiktok',
          source: 'savetik',
          title: titleM ? stripTags(titleM[1]) : 'TikTok Media',
          thumb: '',
          items: finalItems,
        };
      }
    }
  } catch {}

  return null;
}

// =========================================================================
// 2. YOUTUBE (hub.ytconvert.org -> p.lbserver.xyz -> SaveNow env -> ssyoutube MP3)
// =========================================================================
function extractYtId(url) {
  try {
    const u = new URL(url);
    if (u.searchParams.get('v')) return u.searchParams.get('v');
    if (u.hostname.includes('youtu.be')) return u.pathname.split('/')[1]?.split(/[?&#]/)[0] || null;
    if (u.pathname.includes('/shorts/')) return u.pathname.split('/shorts/')[1]?.split(/[?&#/]/)[0] || null;
    return null;
  } catch {
    return null;
  }
}

async function getYtMeta(url) {
  const id = extractYtId(url);
  const thumb = id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : '';
  try {
    const r = await fetchWithTimeout(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`,
      { headers: { 'User-Agent': UA_DESKTOP } },
      5000
    );
    const j = await r.json().catch(() => null);
    return { title: (j && j.title) || 'YouTube Video', thumb: (j && j.thumbnail_url) || thumb };
  } catch {
    return { title: 'YouTube Video', thumb };
  }
}

async function resolveYouTube(url, quality) {
  const meta = await getYtMeta(url);
  const isMp3 = quality === 'mp3';
  const qNum = ['1080', '720', '360'].includes(String(quality)) ? String(quality) : '720';

  // Jalur 1: hub.ytconvert.org (fitur/youtubedl.js primary)
  try {
    const r = await fetchWithTimeout(
      'https://hub.ytconvert.org/api/download',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Origin: 'https://media.ytmp3.gg',
          Referer: 'https://media.ytmp3.gg/',
          'User-Agent': UA_DESKTOP,
        },
        body: JSON.stringify({
          url,
          os: 'windows',
          output: isMp3
            ? { type: 'audio', format: 'mp3' }
            : { type: 'video', format: 'mp4', quality: qNum + 'p' },
        }),
      },
      8000
    );
    const conv = await r.json().catch(() => null);
    if (conv && conv.statusUrl && isSafeRemoteUrl(conv.statusUrl)) {
      for (let i = 0; i < 6; i++) {
        await sleep(1500);
        const stRes = await fetchWithTimeout(
          conv.statusUrl,
          { headers: { 'User-Agent': UA_DESKTOP } },
          6000
        );
        const st = await stRes.json().catch(() => null);
        if (!st) continue;
        if (st.status === 'error') break;
        if (st.status === 'completed' || st.downloadUrl) {
          const dl = st.downloadUrl;
          if (dl && isSafeRemoteUrl(dl)) {
            return {
              ok: true,
              platform: 'youtube',
              source: 'ytconvert',
              title: conv.title || meta.title,
              thumb: meta.thumb,
              items: [
                {
                  label: isMp3 ? 'Audio MP3' : `Video ${qNum}p`,
                  type: isMp3 ? 'audio' : 'video',
                  download: dl,
                },
              ],
            };
          }
          break;
        }
      }
    }
  } catch {}

  // Jalur 2: p.lbserver.xyz (fitur/youtubedl.js secondary)
  try {
    const params = isMp3
      ? new URLSearchParams({ format: 'mp3', audio_quality: '128', url })
      : new URLSearchParams({ format: qNum, url });
    const r = await fetchWithTimeout(
      `https://p.lbserver.xyz/ajax/download.php?${params.toString()}`,
      { headers: { 'User-Agent': UA_DESKTOP } },
      8000
    );
    const d = await r.json().catch(() => null);
    if (d && d.progress_url && isSafeRemoteUrl(d.progress_url)) {
      for (let i = 0; i < 8; i++) {
        await sleep(1000);
        const pr = await fetchWithTimeout(
          d.progress_url,
          { headers: { 'User-Agent': UA_DESKTOP } },
          6000
        );
        const p = await pr.json().catch(() => null);
        if (p && p.progress >= 1000 && p.download_url && isSafeRemoteUrl(p.download_url)) {
          return {
            ok: true,
            platform: 'youtube',
            source: 'lbserver',
            title: d.title || d.info?.title || meta.title,
            thumb: d.info?.image || meta.thumb,
            items: [
              {
                label: isMp3 ? 'Audio MP3' : `Video ${qNum}p`,
                type: isMp3 ? 'audio' : 'video',
                download: p.download_url,
              },
            ],
          };
        }
      }
    }
  } catch {}

  // Jalur 3: SaveNow (hanya aktif jika SAVENOW_KEY diset di env Vercel)
  if (process.env.SAVENOW_KEY) {
    try {
      const params = new URLSearchParams({
        format: isMp3 ? 'mp3' : qNum,
        url,
        api: process.env.SAVENOW_KEY,
      });
      const r = await fetchWithTimeout(
        `https://p.savenow.to/ajax/download.php?${params.toString()}`,
        { headers: { 'User-Agent': UA_DESKTOP } },
        8000
      );
      const d = await r.json().catch(() => null);
      if (d && d.progress_url && isSafeRemoteUrl(d.progress_url)) {
        for (let i = 0; i < 8; i++) {
          await sleep(1500);
          const pr = await fetchWithTimeout(d.progress_url, {}, 6000);
          const p = await pr.json().catch(() => null);
          if (p && p.success && p.download_url && isSafeRemoteUrl(p.download_url)) {
            return {
              ok: true,
              platform: 'youtube',
              source: 'savenow',
              title: d.info?.title || meta.title,
              thumb: d.info?.image || meta.thumb,
              items: [
                {
                  label: isMp3 ? 'Audio MP3' : `Video ${qNum}p`,
                  type: isMp3 ? 'audio' : 'video',
                  download: p.download_url,
                },
              ],
            };
          }
        }
      }
    } catch {}
  }

  // Jalur 4: ssyoutube.online khusus MP3 (fitur/youtubedl.js quaternary)
  if (isMp3) {
    try {
      const req = await fetchWithTimeout(
        'https://ssyoutube.online/wp-admin/admin-ajax.php',
        {
          method: 'POST',
          headers: {
            'User-Agent': UA_DESKTOP,
            'Content-Type': 'application/x-www-form-urlencoded',
            Origin: 'https://ssyoutube.online',
            Referer: 'https://ssyoutube.online/en12/',
          },
          body: new URLSearchParams({ action: 'get_mp3_conversion_url', videoUrl: url }).toString(),
        },
        9000
      );
      const j = await req.json().catch(() => null);
      if (j && j.data && j.data.url && isSafeRemoteUrl(j.data.url)) {
        return {
          ok: true,
          platform: 'youtube',
          source: 'ssyoutube',
          title: meta.title,
          thumb: meta.thumb,
          items: [{ label: 'Audio MP3', type: 'audio', download: j.data.url }],
        };
      }
    } catch {}
  }

  return null;
}

// =========================================================================
// 3. INSTAGRAM (indown.io -> downloadgram.org)
// =========================================================================
async function resolveInstagram(url) {
  // Jalur 1: indown.io (scrape/igdl.js)
  try {
    const page = await fetchWithTimeout(
      'https://indown.io/en1',
      { headers: { 'User-Agent': UA_DESKTOP } },
      9000
    );
    const cookie = getSetCookies(page);
    const html = await page.text();
    const tokenM = html.match(/name="_token"[^>]*value="([^"]+)"/i);
    if (tokenM) {
      const post = await fetchWithTimeout(
        'https://indown.io/download',
        {
          method: 'POST',
          headers: {
            'User-Agent': UA_DESKTOP,
            'Content-Type': 'application/x-www-form-urlencoded',
            Origin: 'https://indown.io',
            Referer: 'https://indown.io/en1',
            ...(cookie ? { Cookie: cookie } : {}),
          },
          body: new URLSearchParams({
            referer: 'https://indown.io/en1',
            locale: 'en',
            _token: tokenM[1],
            link: url,
            p: 'i',
          }).toString(),
        },
        10000
      );
      const outHtml = await post.text();
      const rawMatches = [...outHtml.matchAll(/(?:src|href)="(https?:\/\/[^"]+)"/gi)].map((m) =>
        decodeHtmlEntities(m[1])
      );

      const links = [];
      for (let link of rawMatches) {
        if (link.includes('/fetch?')) {
          try {
            const inner = new URL(link).searchParams.get('url');
            if (inner) link = decodeURIComponent(inner);
          } catch {}
        }
        if (/cdninstagram\.com|fbcdn\.net/i.test(link)) {
          links.push(link.replace(/&dl=1$/, ''));
        }
      }
      const unique = [...new Set(links)];
      if (unique.length) {
        return {
          ok: true,
          platform: 'instagram',
          source: 'indown',
          title: 'Instagram Media',
          thumb: '',
          items: unique.slice(0, 12).map((dl, idx) => {
            const isVid = /\.mp4(\?|$)/i.test(dl);
            return {
              label: (isVid ? 'Video ' : 'Foto ') + (unique.length > 1 ? idx + 1 : ''),
              type: isVid ? 'video' : 'image',
              download: dl,
            };
          }),
        };
      }
    }
  } catch {}

  // Jalur 2: downloadgram.org (scrape/XeonIgImg.js)
  try {
    const r = await fetchWithTimeout(
      'https://downloadgram.org/',
      {
        method: 'POST',
        headers: {
          'User-Agent': UA_DESKTOP,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ url, submit: '' }).toString(),
      },
      9000
    );
    const html = await r.text();
    const boxM = html.match(/id="downloadhere"[^>]*>([\s\S]*?)<\/div>/i);
    const scope = boxM ? boxM[1] : html;
    const links = [...scope.matchAll(/href="(https?:\/\/[^"]+)"/gi)]
      .map((m) => decodeHtmlEntities(m[1]))
      .filter((l) => /cdninstagram|fbcdn|rapidcdn|downloadgram/i.test(l));
    const unique = [...new Set(links)];
    if (unique.length) {
      return {
        ok: true,
        platform: 'instagram',
        source: 'downloadgram',
        title: 'Instagram Media',
        thumb: '',
        items: unique.slice(0, 12).map((dl, idx) => ({
          label: /\.mp4/i.test(dl) ? `Video ${idx + 1}` : `Media ${idx + 1}`,
          type: /\.mp4/i.test(dl) ? 'video' : 'image',
          download: dl,
        })),
      };
    }
  } catch {}

  return null;
}

// =========================================================================
// 4. PINTEREST (steptodown -> GraphQL v3GetPinQueryv2)
// =========================================================================
async function resolvePinterest(rawUrl) {
  const url = /pin\.it/i.test(rawUrl) ? await expandShortUrl(rawUrl) : rawUrl;

  // Jalur 1: steptodown.com (lib/pindl.js)
  try {
    const page = await fetchWithTimeout(
      'https://steptodown.com/pinterest-video-downloader/',
      { headers: { 'User-Agent': UA_DESKTOP } },
      9000
    );
    const html = await page.text();
    const tokenM = html.match(/name="token"\s+value="([^"]+)"/i);
    if (tokenM) {
      const api = await fetchWithTimeout(
        'https://steptodown.com/wp-json/aio-dl/video-data/',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': UA_DESKTOP,
            Origin: 'https://steptodown.com',
            Referer: 'https://steptodown.com/pinterest-video-downloader/',
          },
          body: new URLSearchParams({ url, token: tokenM[1] }).toString(),
        },
        10000
      );
      const data = await api.json().catch(() => null);
      const medias = Array.isArray(data?.medias) ? data.medias : [];
      if (medias.length) {
        const items = medias
          .filter((m) => m && m.url)
          .slice(0, 12)
          .map((m, idx) => {
            const ext = String(m.extension || '').toLowerCase();
            const isVid = ext === 'mp4' || m.videoAvailable;
            return {
              label: `${isVid ? 'Video' : 'Gambar'} ${m.quality || idx + 1}`,
              type: isVid ? 'video' : 'image',
              download: m.url,
            };
          });
        const finalItems = dedupeItems(items);
        if (finalItems.length) {
          return {
            ok: true,
            platform: 'pinterest',
            source: 'steptodown',
            title: data.title || 'Pinterest Media',
            thumb: safeHttps(data.thumbnail),
            items: finalItems,
          };
        }
      }
    }
  } catch {}

  // Jalur 2: Pinterest GraphQL (scrape/pinterestdl.js)
  try {
    const pinM = url.match(/\/pin\/(\d+)/);
    if (pinM) {
      const pinId = pinM[1];
      const hdr = {
        'User-Agent': UA_MOBILE,
        'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8',
        'Content-Type': 'application/json',
        'x-csrftoken': 'daaaed19c58a2787b0d6a23620be18e1',
        Cookie: 'csrftoken=daaaed19c58a2787b0d6a23620be18e1; _auth=1',
      };
      const [r1, r2] = await Promise.all([
        fetchWithTimeout(
          'https://id.pinterest.com/_/graphql/',
          {
            method: 'POST',
            headers: hdr,
            body: JSON.stringify({
              queryHash: '5444a9d6e1f023c6785830bbadc6f60fe2bb7a8775b86f77905d400cfb06991b',
              variables: {
                pinId,
                isAuth: true,
                isDesktop: false,
                isUnauth: false,
                shouldPrefetchStoryPinFragment: false,
                shouldSkipImageViewerOnPageQuery: true,
              },
            }),
          },
          9000
        ).then((x) => x.json()),
        fetchWithTimeout(
          'https://id.pinterest.com/_/graphql/',
          {
            method: 'POST',
            headers: hdr,
            body: JSON.stringify({
              queryHash: 'a03317b3c9329575ec06fe3aeff2a3f194dae93a4eaaf4d16eab671fd2efd198',
              variables: {
                pinId,
                isAuth: true,
                isDesktop: false,
                isUnauth: false,
                shouldDefer: false,
                shouldFetchAIInsight: false,
                shouldShowSeoDrawerOption: false,
              },
            }),
          },
          9000
        ).then((x) => x.json()),
      ]);
      const a = r1?.data?.v3GetPinQueryv2?.data || {};
      const b = r2?.data?.v3GetPinQueryv2?.data || {};
      const vidObj =
        b?.storyPinData?.pages?.[0]?.blocks?.[0]?.videoDataV2?.videoList720P?.v720P ||
        b?.videos?.videoList?.v720P;
      const items = [];
      if (vidObj?.url) items.push({ label: 'Video 720p', type: 'video', download: vidObj.url });
      Object.keys(a)
        .filter((k) => k.startsWith('images_') && a[k]?.url)
        .forEach((k) => items.push({ label: `Gambar (${k.replace('images_', '')})`, type: 'image', download: a[k].url }));
      const finalItems = dedupeItems(items);
      if (finalItems.length) {
        return {
          ok: true,
          platform: 'pinterest',
          source: 'pinterest-graphql',
          title: b?.title || b?.description || 'Pinterest Pin',
          thumb: a?.images_orig?.url || '',
          items: finalItems,
        };
      }
    }
  } catch {}

  return null;
}

// =========================================================================
// 5. FALLBACK ALL-IN-ONE: SnapAny (scrape/SnapAny.js) + RapidAPI env (lib/aio.js)
// =========================================================================
async function resolveSnapAny(url, quality) {
  try {
    const locale = 'en';
    const ts = String(Date.now());
    const footer = crypto
      .createHmac('sha256', 'snapany')
      .update(url + locale + ts)
      .digest('hex');

    const r = await fetchWithTimeout(
      'https://api.snapany.com/v1/extract/post',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept-Language': locale,
          'G-Timestamp': ts,
          'G-Footer': footer,
          Referer: 'https://snapany.com/',
          'User-Agent': UA_DESKTOP,
        },
        body: JSON.stringify({ link: url }),
      },
      10000
    );
    if (!r.ok) return null;
    const j = await r.json().catch(() => null);
    const medias = Array.isArray(j?.medias) ? j.medias : [];
    if (!medias.length) return null;
    const items = [];
    medias.forEach((m, idx) => {
      const resource = m.resource_url || m.url || m.download_url;
      if (!resource) return;
      const mt = String(m.media_type || m.type || '').toLowerCase();
      const type = mt.includes('audio') ? 'audio' : mt.includes('image') || mt.includes('photo') ? 'image' : 'video';
      if (quality === 'mp3' && type !== 'audio') return;
      items.push({ label: m.quality || `${type.toUpperCase()} ${idx + 1}`, type, download: resource });
    });
    const finalItems = dedupeItems(items);
    if (!finalItems.length) return null;
    return {
      ok: true,
      platform: detectPlatform(url),
      source: 'snapany',
      title: j.text || j.title || 'Media Download',
      thumb: safeHttps(j.preview_url || j.cover),
      items: finalItems,
    };
  } catch {
    return null;
  }
}

async function resolveRapidAio(url, quality) {
  const key = process.env.RAPIDAPI_KEY;
  if (!key) return null;
  try {
    const r = await fetchWithTimeout(
      'https://auto-download-all-in-one.p.rapidapi.com/v1/social/autolink',
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'x-rapidapi-host': 'auto-download-all-in-one.p.rapidapi.com',
          'x-rapidapi-key': key,
        },
        body: JSON.stringify({ url }),
      },
      10000
    );
    const json = await r.json().catch(() => null);
    const medias = json?.medias || json?.data?.medias || json?.result?.links || [];
    if (!Array.isArray(medias) || !medias.length) return null;
    const items = [];
    medias.forEach((m, idx) => {
      const dl = m.url || m.link;
      if (!dl) return;
      const t = String(m.type || m.mime || '').toLowerCase();
      const type = t.includes('audio') ? 'audio' : t.includes('image') ? 'image' : 'video';
      if (quality === 'mp3' && type !== 'audio') return;
      items.push({ label: m.quality || m.resolution || `${type.toUpperCase()} ${idx + 1}`, type, download: dl });
    });
    const finalItems = dedupeItems(items);
    if (!finalItems.length) return null;
    return {
      ok: true,
      platform: detectPlatform(url),
      source: 'rapidapi-aio',
      title: json.title || 'Media Download',
      thumb: safeHttps(json.thumbnail),
      items: finalItems,
    };
  } catch {
    return null;
  }
}

// =========================================================================
// MAIN HANDLER
// =========================================================================
async function handler(req, res) {
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  // Mode Proxy Download (mengatasi CORS & menjaga user tetap di dalam APK)
  if (req.method === 'GET' && String(req.query?.proxy || '') === '1') {
    const target = String(req.query?.url || '').trim();
    if (!isSafeRemoteUrl(target)) {
      return res.status(400).json({ ok: false, error: 'URL proxy tidak valid.' });
    }
    const rawName = String(req.query?.filename || 'raga-media.mp4').replace(/[^a-zA-Z0-9._-]/g, '_');
    try {
      const upstream = await fetchWithTimeout(
        target,
        { headers: { 'User-Agent': UA_DESKTOP } },
        20000
      );
      if (!upstream.ok) {
        return res.status(upstream.status).json({
          ok: false,
          error: 'File sumber menolak unduhan (HTTP ' + upstream.status + ').',
        });
      }
      const lenHeader = Number(upstream.headers.get('content-length') || 0);
      if (lenHeader > MAX_PROXY_BYTES) {
        return res.status(413).json({
          ok: false,
          error: 'Ukuran file melebihi batas proxy serverless (~4.5 MB).',
        });
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (buf.length > MAX_PROXY_BYTES) {
        return res.status(413).json({
          ok: false,
          error: 'Ukuran file melebihi batas proxy serverless (~4.5 MB).',
        });
      }
      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${rawName}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Length', String(buf.length));
      return res.status(200).send(buf);
    } catch (e) {
      return res.status(502).json({ ok: false, error: 'Proxy gagal mengambil file: ' + e.message });
    }
  }

  // Ambil parameter dari POST body atau GET query
  let body = {};
  if (req.method === 'POST') {
    if (typeof req.body === 'string') {
      try { body = JSON.parse(req.body); } catch { body = {}; }
    } else if (req.body && typeof req.body === 'object') {
      body = req.body;
    }
  } else {
    body = req.query || {};
  }

  if (String(body.action || '') === 'ping') {
    return res.status(200).json({
      ok: true,
      mode: 'furina-vercel',
      version: '24',
      services: SUPPORTED_SERVICES,
      rapidApiConfigured: !!process.env.RAPIDAPI_KEY,
      saveNowConfigured: !!process.env.SAVENOW_KEY,
    });
  }

  const url = String(body.url || '').trim();
  const quality = String(body.quality || '720').trim().toLowerCase();
  if (!isSafeRemoteUrl(url)) {
    return res.status(400).json({ ok: false, error: 'Tempel tautan video yang valid (https://...).' });
  }

  const platform = String(body.platform || detectPlatform(url)).toLowerCase();
  if (!SUPPORTED_SERVICES.includes(platform)) {
    return res.status(400).json({
      ok: false,
      error: 'Platform belum didukung. Gunakan YouTube, TikTok, Instagram, atau Pinterest.',
    });
  }

  let result = null;
  if (platform === 'tiktok') result = await resolveTikTok(url, quality);
  else if (platform === 'youtube') result = await resolveYouTube(url, quality);
  else if (platform === 'instagram') result = await resolveInstagram(url);
  else if (platform === 'pinterest') result = await resolvePinterest(url);

  if (!result) result = await resolveSnapAny(url, quality);
  if (!result) result = await resolveRapidAio(url, quality);

  if (!result) {
    return res.status(502).json({
      ok: false,
      error: `Semua jalur scraper untuk ${platform} gagal atau diblokir. Coba lagi nanti atau gunakan tautan lain.`,
    });
  }

  return res.status(200).json(result);
}

module.exports = handler;
