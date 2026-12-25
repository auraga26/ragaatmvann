// Perantara unduhan: file diambil server lalu dikirim dari domain sendiri, jadi tidak perlu keluar web.
import { lookup } from 'node:dns/promises';

const PRIVATE = /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|::|f[cd]|fe80)/i;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'application/pdf': 'pdf', 'application/zip': 'zip' };
const fail = (status, error) => Response.json({ error }, { status });

async function safeFetch(start) {
    let url = new URL(start);
    for (let i = 0; i < 5; i++) {
        if (url.protocol !== 'https:') throw new Error('Hanya link https');
        const ips = await lookup(url.hostname, { all: true });
        if (ips.some(a => PRIVATE.test(a.address))) throw new Error('Alamat tidak diizinkan');
        const res = await fetch(url, { redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0' } });
        const next = res.status >= 300 && res.status < 400 && res.headers.get('location');
        if (!next) return { res, url };
        url = new URL(next, url);
    }
    throw new Error('Terlalu banyak redirect');
}

export async function GET(request) {
    const params = new URL(request.url).searchParams;
    try {
        const { res, url } = await safeFetch(params.get('url'));
        if (!res.ok) return fail(res.status, 'Sumber menolak permintaan');
        let type = (res.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim().toLowerCase();
        const fromApi = url.hostname === 'api.nexadev.my.id';
        const inline = params.get('inline') === '1' && fromApi;
        if (/html|svg|xml|javascript/.test(type)) {
            if (!inline) return fail(415, 'Link ini halaman web, bukan file');
            type = 'text/plain';
        }
        const headers = { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' };
        if (!inline) headers['Content-Disposition'] = `attachment; filename="unduhan-${Date.now()}.${EXT[type] || 'bin'}"`;
        return new Response(res.body, { headers });
    } catch (e) {
        return fail(502, e.message);
    }
}
 
