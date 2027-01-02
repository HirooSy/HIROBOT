const { scrape } = global.scraper.ig

const sendOut = (conn, m, payload) => m.platform === 'discord'
    ? conn.discord(m.chat, payload)
    : conn.sendMessage(m.chat, payload, { quoted: m });

if (!global.igDownloadState) global.igDownloadState = {};

const STATE_TTL = 5 * 60 * 1000;

function setState(sender, data) {
    global.igDownloadState[sender] = { ...data, timestamp: Date.now() };
}

function getState(sender) {
    const s = global.igDownloadState[sender];
    if (!s) return null;
    if (Date.now() - s.timestamp > STATE_TTL) {
        delete global.igDownloadState[sender];
        return null;
    }
    return s;
}

function clearState(sender) {
    delete global.igDownloadState[sender];
}

function isIgUrl(text) {
    try {
        const u = new URL(text.trim());
        return ['instagram.com', 'www.instagram.com'].includes(u.hostname);
    } catch { return false; }
}

function sendMedia(conn, m, item) {
    return item.type === 'video'
        ? sendOut(conn, m, { video: { url: item.url }, mimetype: 'video/mp4' })
        : sendOut(conn, m, { image: { url: item.url } });
}

function buildCarouselMenu(items) {
    const total = items.length;
    const choice_text = [
        `━━━━━━━━━━━━━━━━━━━━`,
        `*Select the item you want to download:*`,
        ...items.map((item) => {
            const icon = item.type === 'video' ? '▶︎' : '▢';
            return `${item.index}. Slide ${item.index} (${icon})`;
        }),
        `${total + 1}. Download All`,
        `━━━━━━━━━━━━━━━━━━━━`,
        `> *Option valid for 5 minutes*, type the number directly or reply to this message`
    ].join('\n');
    return { choice_text };
}

async function processSelection(conn, m, state, choice) {
    const { items } = state;
    const maxChoice = items.length + 1;

    if (choice < 1 || choice > maxChoice) {
        await m.reply(`> *Invalid choice*, enter number 1—${maxChoice}.`);
        return false;
    }

    try {
        if (choice === maxChoice) {
            let sentAny = false;
            for (const item of items) {
                if (!item.url) continue;
                await sendMedia(conn, m, item);
                sentAny = true;
            }
            if (!sentAny) {
                await m.reply('No valid items found.');
                return false;
            }
        } else {
            const item = items[choice - 1];
            if (!item?.url) {
                await m.reply('Media URL not found.');
                return false;
            }
            await sendMedia(conn, m, item);
        }
        await m.react('✅');
        return true;
    } catch (err) {
        await m.reply(`Failed: ${err.message}`);
        return false;
    }
}

let handler = async (m, { conn, args, usedPrefix: prefix, command, platform }) => {
    const input = platform === 'discord' ? args.url : args[0];
    if (!input) {
        return m.reply(`Where's the URL?\n${prefix + command} https://instagram.com/....`);
    }

    const url = String(input).trim();
    if (!isIgUrl(url)) return m.reply('> Invalid URL, make sure the URL is from Instagram.com');

    await m.react('⬇️');

    try {
        const data = await scrape(url);
        const media = data.media || [];

        if (!media.length) {
            await m.reply('No media found.');
            return;
        }

        if (data.type !== 'carousel') {
            const [item] = media;
            if (!item.url) {
                await m.reply('No media found.');
                return;
            }
            await sendMedia(conn, m, item);
            await m.react('✅');
            return;
        }

        if (platform === 'discord') {
            const images = media.filter(item => item.type !== 'video' && item.url).map(item => item.url);
            const videos = media.filter(item => item.type === 'video' && item.url).map(item => item.url);
            if (images.length) await conn.discord(m.chat, { image: images });
            for (const video of videos) await conn.discord(m.chat, { video: { url: video } });
            await m.react('✅');
            return;
        }

        const items = media.map((item, i) => ({ index: i + 1, type: item.type, url: item.url }));
        const menu = buildCarouselMenu(items);
        await conn.reply(m.chat, menu.choice_text, m);
        setState(m.sender, { items });
    } catch (err) {
        await m.reply(`Error: ${err.message}`);
    }
};

handler.before = async (m, { conn }) => {
    const text = (m.text || '').trim();
    if (!/^\d+$/.test(text)) return;

    const state = getState(m.sender);
    if (!state) return;

    const choice = parseInt(text);

    try {
        const success = await processSelection(conn, m, state, choice);
        if (success) clearState(m.sender);
    } catch (err) {
        await m.reply(`Error: ${err.message}`);
        clearState(m.sender);
    }

    return true;
};

handler.help = [
    ...['ig', 'instagram', 'igdl'].map(v => v + ' <url>'),
    { command: 'ig', name: 'url', description: 'Instagram post, reel or video URL', type: 'string', required: true }
];
handler.tags = ['downloader'];
handler.command = ['ig', 'instagram', 'igdl'];
handler.description = 'Download a post or reel from Instagram';
handler.limit = true;
handler.ai = { risk: "low", description: "download post/reel from Instagram" }

handler.platform = { whatsapp: true, discord: true }

export default handler;
