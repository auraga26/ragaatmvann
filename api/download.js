export default async function handler(req, res) {
  // Header CORS agar bisa dipanggil dari domain Vercel / localhost
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  // Handle preflight request browser
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  // Ambil parameter URL & kualitas dari GET atau POST
  const url = req.method === 'POST' ? req.body?.url : req.query?.url;
  const quality = req.method === 'POST' ? (req.body?.quality || '720') : (req.query?.quality || '720');
  const isAudio = req.method === 'POST' ? req.body?.isAudio : req.query?.isAudio === 'true';

  if (!url) {
    return res.status(400).json({ error: 'Parameter url wajib diisi.' });
  }

  try {
    // 1. Jika TikTok, pakai TikWM API (biasanya paling cepat & stabil)
    if (/tiktok\.com|vt\.tiktok\.com/i.test(url)) {
      const tikRes = await fetch(`https://www.tikwm.com/api/?url=${encodeURIComponent(url)}`);
      const tikData = await tikRes.json();

      if (tikData.code === 0 && tikData.data) {
        return res.status(200).json({
          platform: 'tiktok',
          title: tikData.data.title || 'TikTok Video',
          cover: tikData.data.cover,
          downloadUrl: isAudio ? tikData.data.music : tikData.data.play,
          hdUrl: tikData.data.hdplay || tikData.data.play,
          audioUrl: tikData.data.music
        });
      }
    }

    // 2. Untuk Instagram, YouTube, Pinterest (dan fallback TikTok) via Cobalt API
    const cobaltRes = await fetch('https://api.cobalt.tools/', {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        // Jika nanti kamu punya API key Cobalt / instance sendiri, tambahkan di sini:
        // 'Authorization': `Api-Key ${process.env.COBALT_API_KEY}`
      },
      body: JSON.stringify({
        url: url,
        videoQuality: String(quality).replace('p', ''), // '1080', '720', '360'
        downloadMode: isAudio ? 'audio' : 'auto'
      })
    });

    const data = await cobaltRes.json();

    if (!cobaltRes.ok || data.status === 'error') {
      return res.status(502).json({
        error: data?.error?.code || 'Server downloader menolak permintaan atau sedang sibuk.',
        details: data
      });
    }

    return res.status(200).json({
      platform: 'cobalt',
      status: data.status,
      downloadUrl: data.url || (data.picker?.[0]?.url ?? null),
      picker: data.picker || null,
      filename: data.filename || 'raga-download'
    });

  } catch (err) {
    return res.status(500).json({
      error: 'Gagal menghubungi server pengunduh dari Vercel.',
      message: err.message
    });
  }
}
