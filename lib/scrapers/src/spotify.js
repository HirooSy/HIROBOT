import axios from "hiro/axios";

const browserUa = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36';
const musicfabReferer = 'https://musicfab.io/v1/spotify-to-mp3/';

function parseJson(d) {
    if (typeof d === "string") { try { return JSON.parse(d) } catch (_) { return null } }
    return d
}

function musicfabPost(spotifyUrl) {
    return axios.post('https://musicfab.io/api/spotify/', { url: spotifyUrl }, {
        headers: {
            'Accept': '*/*',
            'Content-Type': 'application/json',
            'Origin': 'https://musicfab.io',
            'Referer': musicfabReferer,
            'User-Agent': browserUa
        },
        timeout: 60000,
        validateStatus: s => s < 600,
        transformResponse: [v => v]
    });
}

async function musicfabSearch(query) {
    const r = await musicfabPost('https://open.spotify.com/search/' + encodeURIComponent(query));
    const tracks = parseJson(r.data)?.data?.collection?.tracks;
    if (r.status >= 400 || !Array.isArray(tracks)) throw new Error('musicfab search: HTTP ' + r.status);
    return tracks;
}

async function musicfabLookup(cleanUrl) {
    const r = await musicfabPost(cleanUrl);
    const json = parseJson(r.data);
    const metadata = json?.data?.metadata ?? json?.metadata;
    if (r.status >= 400 || !metadata?.download) {
        throw new Error('musicfab: ' + (typeof json?.error === 'string' ? json.error : 'Download URL not found'));
    }

    return {
        name: metadata.name,
        artist: metadata.artist,
        album: metadata.album,
        duration: metadata.duration,
        image: metadata.image,
        download: new URL(metadata.download, 'https://musicfab.io/').href,
        referer: musicfabReferer
    };
}

async function myspotyLookup(cleanUrl) {
    const referer = 'https://myspoty.app/';
    const r = await axios.get('https://myspoty.app/api.php', {
        params: { action: 'lookup', u: cleanUrl },
        headers: { 'Accept': 'application/json', 'User-Agent': browserUa },
        timeout: 60000,
        validateStatus: s => s < 600
    });

    const data = parseJson(r.data);
    if (r.status >= 400 || !data || data.error || !data.download) {
        throw new Error('myspoty: Download URL not found');
    }

    return {
        name: data.title,
        artist: data.artist,
        album: null,
        duration: null,
        image: data.cover,
        download: new URL(data.download, referer).href,
        referer
    };
}

const searchCache = new Map();
const pendingSearches = new Map();
const searchCacheTtl = 30_000;
const searchCacheMax = 200;

function pruneSearchCache() {
    const now = Date.now();
    for (const [key, entry] of searchCache) {
        if (now >= entry.expiresAt) searchCache.delete(key);
    }
    while (searchCache.size > searchCacheMax) searchCache.delete(searchCache.keys().next().value);
}

async function searchSpotify(query) {
    const normalizedQuery = String(query || "").trim();

    if (!normalizedQuery) {
        return { success: false, message: "Search query must not be empty" };
    }

    const cacheKey = normalizedQuery.toLowerCase();
    const cached = searchCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) {
        return cached.result;
    }

    if (pendingSearches.has(cacheKey)) {
        return pendingSearches.get(cacheKey);
    }

    const searchPromise = (async () => {
        try {
            const results = (await musicfabSearch(normalizedQuery)).map(t => ({
                id: t.id || null,
                title: t.title || 'Unknown Title',
                artists: t.artist ? [t.artist] : [],
                durationMs: t.durationMs ?? null,
                duration: t.duration || '0:00',
                album: {
                    name: t.album || null,
                    cover: t.cover || null
                }
            })).filter(v => v.title && v.title !== 'Unknown Title');

            const result = {
                success: results.length > 0,
                total: results.length,
                results,
                message: results.length ? undefined : 'No results found'
            };

            pruneSearchCache();
            searchCache.set(cacheKey, {
                result,
                expiresAt: Date.now() + searchCacheTtl
            });

            return result;
        } catch (error) {
            return {
                success: false,
                message: error.message || "Failed to search for songs"
            };
        } finally {
            pendingSearches.delete(cacheKey);
        }
    })();

    pendingSearches.set(cacheKey, searchPromise);
    return searchPromise;
}

async function spotifyDownloadByTrack(title, artist, album, thumbnail, id) {
    const trackId = id || (await musicfabSearch(title + (artist ? ' ' + artist : '')))[0]?.id;
    if (!trackId) throw new Error('No results on Spotify');

    const audio = await spotifyDownloadByUrl('https://open.spotify.com/track/' + trackId);

    return {
        metadata: {
            name: title,
            artist: artist || null,
            album: album || null,
            cover: thumbnail || audio.metadata.cover
        },
        links: {
            mp3: audio.links.mp3,
            cover: thumbnail || audio.links.cover
        }
    };
}

async function spotifyDownloadByUrl(spotifyUrl) {
    const cleanUrl = String(spotifyUrl || '').split('?')[0];

    let metadata;
    try {
        metadata = await Promise.any([musicfabLookup(cleanUrl), myspotyLookup(cleanUrl)]);
    } catch (e) {
        throw new Error(e.errors.reduce((acc, x, i) => i ? acc + ' | ' + x.message : x.message, ''));
    }

    const audio = await axios.get(metadata.download, {
        headers: { 'Accept': '*/*', 'Referer': metadata.referer, 'User-Agent': browserUa },
        responseType: 'arraybuffer',
        timeout: 120000
    });

    const buffer = Buffer.from(audio.data);
    const contentType = String(audio.headers?.['content-type'] || '');
    if (!buffer.length || /^(text\/|application\/(json|xml))/i.test(contentType)) {
        throw new Error('Audio download returned no valid data');
    }

    return {
        metadata: {
            name: metadata.name || 'Unknown Title',
            artist: metadata.artist || null,
            album: metadata.album || null,
            duration: metadata.duration || null,
            cover: metadata.image || null
        },
        links: {
            mp3: buffer,
            cover: metadata.image || null
        }
    };
}

async function downloadCover(url) {
    return axios.get(url, { responseType: 'arraybuffer' })
}

export { searchSpotify, spotifyDownloadByTrack, spotifyDownloadByUrl, downloadCover }
