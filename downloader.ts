// Supabase Edge Function: downloader
// Meneruskan link sosmed ke penyedia API downloader pilihan Anda (kunci disimpan di Secrets),
// lalu memberi tautan unduhan bertanda tangan lewat fungsi ini sendiri.

const enc = new TextEncoder();
const env = (k: string, d = '') => Deno.env.get(k) ?? d;
const MAX_BYTES = 300 * 1024 * 1024;
const LINK_TTL = 30 * 60;

const HOSTS: Record<string, string[]> = {
  tiktok: ['tiktok.com'],
  instagram: ['instagram.com'],
  youtube: ['youtube.com', 'youtu.be'],
  pinterest: ['pinterest.com', 'pin.it'],
};
const ALL_HOSTS = Object.values(HOSTS).flat();

const cors = () => ({
  'access-control-allow-origin': env('ALLOWED_ORIGIN', '*'),
  'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info, range',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-expose-headers': 'content-length, content-range, accept-ranges',
});
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...cors(), 'content-type': 'application/json' } });

const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64uDec = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function hmac(msg: string) {
  const secret = env('SIGN_SECRET') || env('SUPABASE_SERVICE_ROLE_KEY');
  if (!secret) throw new Error('no-secret');
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(msg))));
}

function hostOk(link: string, platform: string) {
  try {
    const u = new URL(link);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const list = platform && HOSTS[platform] ? HOSTS[platform] : ALL_HOSTS;
    return list.some((h) => u.hostname === h || u.hostname.endsWith('.' + h));
  } catch { return false; }
}

function safeMediaUrl(link: string) {
  try {
    const u = new URL(link);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost')) return false;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':')) return false;
    return true;
  } catch { return false; }
}

async function allowed(ip: string) {
  const base = env('SUPABASE_URL'), key = env('SUPABASE_SERVICE_ROLE_KEY');
  if (!base || !key) return false;
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(ip + ':' + key.slice(-12))));
  try {
    const r = await fetch(`${base}/rest/v1/rpc/dl_hit`, {
      method: 'POST',
      headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ p_ip: b64u(d).slice(0, 22) }),
    });
    return r.ok && (await r.json()) === true;
  } catch { return false; }
}

type Item = { label: string; type: 'video' | 'audio' | 'image'; url: string };
function extract(data: unknown) {
  const found: { key: string; val: string }[] = [];
  const texts: { key: string; val: string }[] = [];
  const walk = (v: unknown, k: string, depth: number) => {
    if (depth > 8) return;
    if (typeof v === 'string') {
      if (/^https?:\/\//i.test(v)) found.push({ key: k, val: v });
      else if (v.length > 0 && v.length < 400) texts.push({ key: k, val: v });
    } else if (Array.isArray(v)) v.slice(0, 60).forEach((x) => walk(x, k, depth + 1));
    else if (v && typeof v === 'object') for (const [kk, vv] of Object.entries(v)) walk(vv, kk, depth + 1);
  };
  walk(data, '', 0);
  let thumb = '';
  const items: Item[] = [];
  const seen = new Set<string>();
  for (const { key, val } of found) {
    if (!safeMediaUrl(val) || seen.has(val)) continue;
    const path = (() => { try { return new URL(val).pathname; } catch { return ''; } })();
    const isThumb = /thumb|cover|poster|preview|avatar|author/i.test(key);
    if (isThumb) { if (!thumb && !/avatar|author/i.test(key)) thumb = val; continue; }
    let type: Item['type'] | '' = '';
    if (/\.(mp4|webm|mov|m4v)$/i.test(path) || /video|play|nowm|hd|mp4|download/i.test(key)) type = 'video';
    if (/\.(mp3|m4a|aac|ogg)$/i.test(path) || /audio|music|mp3/i.test(key)) type = 'audio';
    if (/\.(jpe?g|png|webp|gif)$/i.test(path) || /image|photo|pic|img/i.test(key)) type = type || 'image';
    if (!type) continue;
    seen.add(val);
    const label = type === 'video' ? (/hd/i.test(key) ? 'Video HD' : /wm|water/i.test(key) ? 'Video (watermark)' : 'Video')
      : type === 'audio' ? 'Audio (MP3)' : 'Gambar';
    items.push({ label, type, url: val });
    if (items.length >= 8) break;
  }
  const title = (texts.find((t) => /^(title|desc|description|caption|text)$/i.test(t.key))?.val || '').slice(0, 150);
  return { title, thumb, items };
}


// ---------- Mode COBALT (server cobalt milik sendiri) ----------
function cobaltError(code: string) {
  const c = String(code || '');
  if (/auth/i.test(c)) return 'Kunci API server downloader salah atau belum diisi (cek COBALT_API_KEY).';
  if (/rate/i.test(c)) return 'Server downloader sedang kewalahan. Coba lagi sebentar lagi.';
  if (/youtube/i.test(c)) return 'YouTube sedang memblokir server downloader. Coba lagi nanti atau pakai video lain.';
  if (/private/i.test(c)) return 'Video atau postingan ini privat, tidak bisa diunduh.';
  if (/age/i.test(c)) return 'Konten dibatasi usia, tidak bisa diunduh.';
  if (/unavailable|not_found|empty|fetch\.empty/i.test(c)) return 'Konten tidak tersedia (dihapus, privat, atau dibatasi wilayah).';
  if (/link\.(invalid|unsupported)|service\.unsupported/i.test(c)) return 'Link tidak valid atau tidak didukung.';
  return 'Server downloader menolak permintaan (' + (c || 'tanpa kode') + ').';
}

async function viaCobalt(link: string, q: string) {
  const base = env('COBALT_URL').trim();
  if (!/^https:\/\//i.test(base)) return json({ ok: false, error: 'COBALT_URL harus diawali https://' }, 500);
  const headers: Record<string, string> = { Accept: 'application/json', 'Content-Type': 'application/json' };
  const key = env('COBALT_API_KEY').trim();
  if (key) headers.Authorization = `Api-Key ${key}`;
  const quality = ['144', '240', '360', '480', '720', '1080', '1440', '2160', 'max'].includes(q) ? q : '1080';
  const payload = { url: link, videoQuality: quality, downloadMode: q === 'mp3' ? 'audio' : 'auto', filenameStyle: 'basic' };
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 30000);
  let d: any;
  try {
    const r = await fetch(base.replace(/\/?$/, '/'), { method: 'POST', headers, body: JSON.stringify(payload), signal: ctrl.signal });
    d = await r.json().catch(() => null);
    if (!d) return json({ ok: false, error: `Server cobalt menjawab ${r.status} tanpa JSON.` }, 502);
  } catch { return json({ ok: false, error: 'Server cobalt tidak menjawab. Pastikan servernya hidup.' }, 504); }
  finally { clearTimeout(t); }

  if (d.status === 'error') return json({ ok: false, error: cobaltError(d.error && d.error.code) }, 422);
  const items: { label: string; type: string; download: string; watch: string }[] = [];
  const add = (label: string, type: string, url: unknown) => {
    if (typeof url === 'string' && safeMediaUrl(url) && !items.some((i) => i.download === url)) items.push({ label, type, download: url, watch: type === 'video' ? url : '' });
  };
  if (d.status === 'tunnel' || d.status === 'redirect') {
    const mp3 = q === 'mp3' || /\.(mp3|m4a|opus|ogg)$/i.test(String(d.filename || ''));
    add(mp3 ? 'Audio (MP3)' : 'Video', mp3 ? 'audio' : 'video', d.url);
  } else if (d.status === 'picker' && Array.isArray(d.picker)) {
    d.picker.slice(0, 12).forEach((p: any, i: number) => {
      const kind = p.type === 'photo' ? 'image' : 'video';
      add(`${kind === 'image' ? 'Foto' : 'Video'} ${i + 1}`, kind, p.url);
    });
    add('Audio', 'audio', d.audio);
  } else if (d.status === 'local-processing') {
    return json({ ok: false, error: 'Konten ini butuh pemrosesan khusus yang belum didukung. Coba kualitas lain.' }, 422);
  }
  if (!items.length) return json({ ok: false, error: 'Tidak ada file yang bisa diunduh dari link ini.' }, 404);
  const title = String(d.filename || '').replace(/\.[a-z0-9]{2,4}$/i, '').slice(0, 150);
  return json({ ok: true, title, thumb: '', items });
}

async function proxy(req: Request, u: URL) {
  const f = u.searchParams.get('f') || '', e = Number(u.searchParams.get('e') || 0), s = u.searchParams.get('s') || '';
  const n = (u.searchParams.get('n') || 'file').replace(/[^\w.\-]/g, '_').slice(0, 60);
  if (!f || !e || e < Date.now() / 1000) return json({ ok: false, error: 'Tautan kedaluwarsa' }, 410);
  if (s !== (await hmac(`${f}.${e}.${n}`))) return json({ ok: false, error: 'Tautan tidak valid' }, 403);
  let target = '';
  try { target = new TextDecoder().decode(b64uDec(f)); } catch { return json({ ok: false, error: 'Tautan rusak' }, 400); }
  if (!safeMediaUrl(target)) return json({ ok: false, error: 'Alamat ditolak' }, 400);
  const h: Record<string, string> = { 'user-agent': 'Mozilla/5.0' };
  const rg = req.headers.get('range'); if (rg) h.range = rg;
  const up = await fetch(target, { headers: h, redirect: 'follow' });
  if (!up.ok && up.status !== 206) return json({ ok: false, error: `Sumber menjawab ${up.status}` }, 502);
  const len = Number(up.headers.get('content-length') || 0);
  if (len > MAX_BYTES) return json({ ok: false, error: 'File terlalu besar' }, 413);
  const out: Record<string, string> = {
    ...cors(),
    'content-type': up.headers.get('content-type') || 'application/octet-stream',
    'content-disposition': u.searchParams.get('i') === '1' ? 'inline' : `attachment; filename="${n}"`,
    'cache-control': 'private, max-age=0',
    'accept-ranges': 'bytes',
  };
  if (len) out['content-length'] = String(len);
  const cr = up.headers.get('content-range'); if (cr) out['content-range'] = cr;
  return new Response(up.body, { status: up.status, headers: out });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors() });
  const u = new URL(req.url);
  try {
    if (req.method === 'GET' && u.searchParams.has('f')) return await proxy(req, u);
    if (req.method !== 'POST') return json({ ok: false, error: 'Metode tidak didukung' }, 405);

    let body: { url?: string; platform?: string; quality?: string; action?: string } = {};
    try { body = await req.json(); } catch { return json({ ok: false, error: 'Permintaan tidak valid' }, 400); }

    // ---- tes koneksi untuk admin (tanpa mengunduh apa pun) ----
    if (body.action === 'ping') {
      const ip0 = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'x';
      if (!(await allowed(ip0))) return json({ ok: false, mode: 'limit', error: 'Terlalu banyak permintaan.' }, 429);
      const cb = env('COBALT_URL').trim();
      if (cb) {
        if (!/^https:\/\//i.test(cb)) return json({ ok: false, mode: 'cobalt', error: 'COBALT_URL harus diawali https://' });
        try {
          const ctrl = new AbortController(); const tm = setTimeout(() => ctrl.abort(), 12000);
          const r = await fetch(cb.replace(/\/?$/, '/'), { headers: { Accept: 'application/json' }, signal: ctrl.signal });
          clearTimeout(tm);
          const info: any = await r.json().catch(() => null);
          if (!info || !info.cobalt) return json({ ok: false, mode: 'cobalt', error: `Alamat menjawab ${r.status} tetapi bukan server cobalt.` });
          return json({ ok: true, mode: 'cobalt', keySet: !!env('COBALT_API_KEY'), version: String(info.cobalt.version || ''), services: Array.isArray(info.cobalt.services) ? info.cobalt.services.slice(0, 60).map(String) : [] });
        } catch { return json({ ok: false, mode: 'cobalt', error: 'Fungsi terpasang, tetapi server cobalt tidak bisa dihubungi. Pastikan servernya hidup.' }); }
      }
      if (env('PROVIDER_URL')) return json({ ok: true, mode: 'provider' });
      return json({ ok: false, mode: 'none', error: 'Fungsi terpasang, tetapi COBALT_URL belum diisi di Secrets.' });
    }
    const link = String(body.url || '').trim(), platform = String(body.platform || '').toLowerCase(), quality = String(body.quality || '1080').toLowerCase();
    if (!link || link.length > 500 || !hostOk(link, platform)) {
      return json({ ok: false, error: 'Link tidak dikenali. Pakai link TikTok, Instagram, YouTube, atau Pinterest yang sesuai.' }, 400);
    }
    const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || req.headers.get('cf-connecting-ip') || 'x';
    if (!(await allowed(ip))) return json({ ok: false, error: 'Terlalu banyak permintaan. Coba lagi sebentar lagi.' }, 429);

    if (env('COBALT_URL')) return await viaCobalt(link, quality);

    const tpl = env('PROVIDER_URL');
    if (!tpl) return json({ ok: false, error: 'Backend belum dikonfigurasi (isi COBALT_URL atau PROVIDER_URL).' }, 503);
    let headers: Record<string, string> = {};
    try { headers = JSON.parse(env('PROVIDER_HEADERS', '{}')); } catch { return json({ ok: false, error: 'PROVIDER_HEADERS bukan JSON yang benar.' }, 500); }
    const method = env('PROVIDER_METHOD', 'GET').toUpperCase();
    const init: RequestInit = { method, headers };
    if (method === 'POST') {
      headers['content-type'] = headers['content-type'] || 'application/json';
      init.body = env('PROVIDER_BODY', '{"url":"{url}"}').replaceAll('{url}', JSON.stringify(link).slice(1, -1));
    }
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 20000);
    let r: Response;
    try { r = await fetch(tpl.replaceAll('{url}', encodeURIComponent(link)), { ...init, signal: ctrl.signal }); }
    catch { return json({ ok: false, error: 'Penyedia tidak menjawab. Coba lagi.' }, 504); }
    finally { clearTimeout(t); }
    const txt = await r.text();
    if (!r.ok) return json({ ok: false, error: `Penyedia menjawab ${r.status}` }, 502);
    let data: unknown;
    try { data = JSON.parse(txt); } catch { return json({ ok: false, error: 'Jawaban penyedia bukan JSON.' }, 502); }

    const { title, thumb, items } = extract(data);
    if (!items.length) {
      return json({ ok: false, error: 'Tidak ada file yang bisa diunduh dari link ini.', ...(env('DEBUG') === '1' ? { raw: data } : {}) }, 404);
    }
    const base = env('PUBLIC_FN_URL') || `${env('SUPABASE_URL')}/functions/v1/downloader`;
    const exp = Math.floor(Date.now() / 1000) + LINK_TTL;
    const sign = async (url: string, name: string, inline: boolean) => {
      const f = b64u(enc.encode(url)), sig = await hmac(`${f}.${exp}.${name}`);
      return `${base}?f=${f}&e=${exp}&s=${sig}&n=${encodeURIComponent(name)}${inline ? '&i=1' : ''}`;
    };
    const out = [];
    for (const [i, it] of items.entries()) {
      const ext = (() => { try { const m = new URL(it.url).pathname.match(/\.(\w{2,4})$/); return m ? m[1] : ''; } catch { return ''; } })()
        || (it.type === 'video' ? 'mp4' : it.type === 'audio' ? 'mp3' : 'jpg');
      const name = `${platform || 'media'}-${Date.now()}-${i + 1}.${ext}`;
      out.push({ label: it.label, type: it.type, download: await sign(it.url, name, false), watch: it.type === 'video' ? await sign(it.url, name, true) : '' });
    }
    return json({ ok: true, title, thumb: thumb && safeMediaUrl(thumb) ? await sign(thumb, 'thumb.jpg', true) : '', items: out });
  } catch {
    return json({ ok: false, error: 'Terjadi kesalahan di server.' }, 500);
  }
});
