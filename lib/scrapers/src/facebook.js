import axios from 'axios';

const SAVEFROM_ENDPOINT = 'https://worker.savefrom.net/savefrom.php';
const SAVEFROM_REFERER = 'https://en.savefrom.net/';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov']);
const NON_VIDEO_EXTENSIONS = new Set(['mp3', 'm4a', 'aac', 'ogg', 'opus', 'wav', 'jpg', 'jpeg', 'png', 'webp', 'gif']);

function isFbUrl(url) {
    try {
        const u = new URL(url);
        return /(^|\.)facebook\.com$|(^|\.)fb\.watch$|(^|\.)fb\.com$/i.test(u.hostname);
    } catch {
        return false;
    }
}

function parsePayload(data) {
    if (data && typeof data === 'object') return data;
    const match = String(data).match(/showResult\((\{[\s\S]*?\})\);/);
    if (!match) return null;
    try {
        return JSON.parse(match[1]);
    } catch {
        return null;
    }
}

function isVideoEntry(entry) {
    const ext = String(entry.ext || '').toLowerCase();
    const type = String(entry.type || '').toLowerCase();
    if (VIDEO_EXTENSIONS.has(ext)) return true;
    if (NON_VIDEO_EXTENSIONS.has(ext) || type === 'audio' || type === 'image') return false;
    return type === 'mp4' || type === 'video';
}

function normalizeQuality(value) {
    const label = value == null ? '' : String(value).trim();
    if (!label) return null;
    return /^\d+$/.test(label) ? `${label}p` : label;
}

function collectVideos(payload) {
    const entries = Array.isArray(payload.url) ? payload.url : [];
    const seen = new Set();
    const videos = [];

    for (const entry of entries) {
        if (!entry || typeof entry !== 'object') continue;
        const url = typeof entry.url === 'string' ? entry.url.replace(/&amp;/g, '&') : '';
        if (!/^https?:\/\//i.test(url) || seen.has(url) || !isVideoEntry(entry)) continue;
        seen.add(url);
        const quality = normalizeQuality(entry.quality);
        videos.push({ url, quality, needsRender: false, height: parseInt(quality, 10) || 0 });
    }

    return videos
        .sort((a, b) => b.height - a.height)
        .map(({ height, ...video }) => video);
}

export async function facebook(url) {
    if (!isFbUrl(url)) {
        return { status: false, error: 'Invalid Facebook URL' };
    }

    try {
        const body = new URLSearchParams({
            sf_url: url,
            sf_submit: '',
            new: '2',
            lang: 'en',
            app: '',
            country: 'id',
            os: 'Windows',
            browser: 'Chrome',
            channel: 'main',
            'sf-nomad': '1',
        });

        const { data } = await axios.post(SAVEFROM_ENDPOINT, body.toString(), {
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                Origin: 'https://en.savefrom.net',
                Referer: SAVEFROM_REFERER,
                'User-Agent': USER_AGENT,
            },
            timeout: 20000,
        });

        const payload = parsePayload(data);
        if (!payload) {
            return { status: false, error: 'Unexpected response from savefrom' };
        }
        if (payload.error) {
            return { status: false, error: String(payload.error) };
        }

        const videos = collectVideos(payload);
        if (!videos.length) {
            return { status: false, error: 'No downloadable video found' };
        }

        return {
            status: true,
            result: {
                metadata: {
                    type: 'video',
                    title: payload.meta?.title || null,
                },
                media: {
                    videos,
                    thumbnail: typeof payload.thumb === 'string' ? payload.thumb : null,
                },
            },
        };
    } catch (err) {
        return { status: false, error: err.message };
    }
}
