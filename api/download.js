export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const { url, videoQuality = '720', downloadMode = 'auto' } = req.body || {};
    const endpoints = [
      'https://api.cobalt.tools/',
      'https://cobalt-api.kwiatekmiki.com/',
      'https://cobalt.canine.tools/'
    ];
    for (const ep of endpoints) {
      try {
        const r = await fetch(ep, {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ url, videoQuality, downloadMode })
        });
        if (!r.ok) continue;
        const data = await r.json();
        if (data.url || (data.status === 'picker' && data.picker?.length)) {
          return res.status(200).json(data);
        }
      } catch {}
    }
    return res.status(502).json({ error: 'Semua server publik sedang sibuk' });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}
