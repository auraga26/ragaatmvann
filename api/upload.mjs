// Menyimpan gambar di Vercel Blob lalu mengembalikan link langsungnya.
import { put, list, del } from '@vercel/blob';

const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

export async function POST(request) {
    const type = request.headers.get('content-type');
    const ext = TYPES[type];
    if (!ext) return Response.json({ error: 'Format harus JPG, PNG, atau WEBP' }, { status: 415 });

    try {
        // Hapus foto lama (lebih dari 1 jam) supaya tidak menumpuk
        try {
            const { blobs } = await list({ prefix: 'rmbg/' });
            const old = blobs.filter(b => Date.now() - new Date(b.uploadedAt) > 3600000).map(b => b.url);
            if (old.length) await del(old);
        } catch (e) { console.error(e); }

        const blob = await put(`rmbg/gambar.${ext}`, await request.arrayBuffer(), {
            access: 'public',
            addRandomSuffix: true,
            contentType: type
        });
        return Response.json({ url: blob.url });
    } catch (e) {
        console.error(e);
        return Response.json({ error: e.message }, { status: 500 });
    }
}
