export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();

  const url = req.method === 'POST' ? req.body?.url : req.query?.url;
  const quality = req.method === 'POST' ? (req.body?.quality || '720') : (req.query?.quality || '720');
  const isAudio = req.method === 'POST' ? req.body?.isAudio : req.query?.isAudio === 'true';

  if (!url) {
    return res.status(400).json({ error: 'Parameter url wajib diisi.' });
  }

  try {
    // 1. TikTok via TikWM (gratis, tanpa API key / JWT)
    if (/tiktok\.com|vt\.tiktok\.com/i.test(url)) {
      const tikRes = await fetch(`https://www.tikwm.com/api/?url=${encodeURIComponent(url)}`);
      const tikData = await tikRes.json();

      if (tikData.code === 0 && tikData.data) {
        return res.status(200).json({
          platform: 'tiktok',
          title: tikData.data.title || 'TikTok Video',
          cover: tikData.data.cover,
          downloadUrl: isAudio ? tikData.data.music : (tikData.data.hdplay || tikData.data.play),
          audioUrl: tikData.data.music
        });
      }
      return res.status(400).json({
        error: 'Link TikTok tidak valid atau video bersifat privat.'
      });
    }

    // 2. Instagram, YouTube, Pinterest via daftar instance Cobalt (fallback otomatis)
    const instances = [
      process.env.COBALT_INSTANCE_URL, // Opsional jika kamu punya instance sendiri di Vercel Env
      'https://api.cobalt.tools'
    ].filter(Boolean);

    let lastError = null;
    for (const base of instances) {
      try {
        const headers = {
          'Accept': 'application/json',
          'Content-Type': 'application/json'
        };
        if (process.env.COBALT_API_KEY) {
          headers['Authorization'] = `Api-Key ${process.env.COBALT_API_KEY}`;
        }

        const cobaltRes = await fetch(`${base.replace(/\/$/, '')}/`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            url,
            videoQuality: String(quality).replace('p', ''),
            downloadMode: isAudio ? 'audio' : 'auto'
          })
        });

        const data = await cobaltRes.json();
        if (cobaltRes.ok && data.status !== 'error') {
          return res.status(200).json({
            platform: 'cobalt',
            status: data.status,
            downloadUrl: data.url || (data.picker?.[0]?.url ?? null),
            picker: data.picker || null,
            filename: data.filename || 'raga-download'
          });
        }
        lastError = data?.error?.code || 'Server menolak permintaan.';
      } catch (e) {
        lastError = e.message;
      }
    }

    // Jika server Cobalt publik tetap meminta JWT
    return res.status(502).json({
      error: lastError === 'error.api.auth.jwt.missing'
        ? 'Server pengunduh IG/YouTube/Pinterest meminta API Key atau instance Cobalt sendiri.'
        : (lastError || 'Server sedang sibuk.')
    });
  } catch (err) {
    return res.status(500).json({
      error: 'Gagal memproses permintaan di server Vercel.',
      message: err.message
    });
  }
}
