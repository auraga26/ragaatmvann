// api/download.js (Vercel Serverless Function)
export default async function handler(req, res) {
  // 1. Header CORS agar bisa diakses dari WebView APK / domain mana saja
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const { url, filename } = req.query;

  if (!url) {
    return res.status(400).json({ error: 'Parameter url wajib diisi.' });
  }

  try {
    // 2. Fetch video langsung dari server (tidak kena blokir CORS browser/APK)
    const upstream = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
        'Referer': 'https://www.tiktok.com/'
      }
    });

    if (!upstream.ok) {
      return res.status(upstream.status).json({
        error: `Gagal mengambil file dari server sumber (HTTP ${upstream.status})`
      });
    }

    const contentType = upstream.headers.get('content-type') || 'video/mp4';
    const safeName = (filename || 'ragaacitter-video.mp4').replace(/[^a-zA-Z0-9._-]/g, '_');

    // 3. Paksa download sebagai attachment (mencegah navigasi keluar APK)
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);

    const arrayBuffer = await upstream.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    res.setHeader('Content-Length', buffer.length);
    return res.status(200).send(buffer);
  } catch (err) {
    return res.status(500).json({
      error: 'Terjadi kesalahan pada proxy download.',
      detail: err.message
    });
  }
}
