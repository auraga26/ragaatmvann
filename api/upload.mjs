// Vercel Function: menerima gambar, meneruskannya ke hosting sementara, lalu mengembalikan link langsung.
const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

const HOSTS = [
    ['https://uguu.se/upload', 'files[]', {}, async r => (await r.json()).files[0].url],
    ['https://litterbox.catbox.moe/resources/internals/api.php', 'fileToUpload', { reqtype: 'fileupload', time: '1h' }, r => r.text()],
    ['https://catbox.moe/user/api.php', 'fileToUpload', { reqtype: 'fileupload' }, r => r.text()]
];

export async function POST(request) {
    const type = request.headers.get('content-type');
    const ext = TYPES[type];
    if (!ext) return Response.json({ error: 'Format harus JPG, PNG, atau WEBP' }, { status: 415 });

    const file = new Blob([await request.arrayBuffer()], { type });

    for (const [url, field, extra, readLink] of HOSTS) {
        try {
            const form = new FormData();
            for (const [k, v] of Object.entries(extra)) form.append(k, v);
            form.append(field, file, `gambar.${ext}`);
            const res = await fetch(url, { method: 'POST', body: form, signal: AbortSignal.timeout(8000) });
            if (!res.ok) continue;
            const link = String(await readLink(res)).trim();
            if (link.startsWith('https://')) return Response.json({ url: link });
        } catch (e) { /* coba host berikutnya */ }
    }
    return Response.json({ error: 'Semua host gagal' }, { status: 502 });
}
