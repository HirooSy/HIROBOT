import * as fs from 'fs';
const { twitter, gifToMp4, fixVideoMetadata, isLink } = global.scraper.x;

const sendOut = (conn, m, payload) => m.platform === 'discord'
    ? conn.discord(m.chat, payload)
    : conn.sendMessage(m.chat, payload, { quoted: m });

if (!global.xDownloadState) global.xDownloadState = {};

const STATE_TTL = 5 * 60 * 1000;

function setState(sender, data) {
    global.xDownloadState[sender] = { ...data, timestamp: Date.now() };
}

function getState(sender) {
    const s = global.xDownloadState[sender];
    if (!s) return null;
    if (Date.now() - s.timestamp > STATE_TTL) {
        delete global.xDownloadState[sender];
        return null;
    }
    return s;
}

function clearState(sender) {
    delete global.xDownloadState[sender];
}

function labelOf(item) {
    if (item.kind === 'photo') return 'Photo';
    if (item.kind === 'gif') return 'GIF';
    if (item.kind === 'audio') return 'Audio';
    return item.quality && item.quality !== 'Unknown' ? `Video ${item.quality}` : 'Video';
}

function iconOf(item) {
    if (item.kind === 'photo') return '▢';
    if (item.kind === 'audio') return '♪';
    return '▶︎';
}

function buildMenu(items) {
    return [
        `━━━━━━━━━━━━━━━━━━━━`,
        `*Select the item you want to download:*`,
        ...items.map(item => `${item.index}. ${labelOf(item)} (${iconOf(item)})`),
        `${items.length + 1}. Download All`,
        `━━━━━━━━━━━━━━━━━━━━`,
        `> *Option valid for 5 minutes*, type the number directly or reply to this message`
    ].join('\n');
}

async function sendItem(conn, m, item, caption) {
    if (item.kind === 'photo') {
        return sendOut(conn, m, { image: { url: item.url }, caption });
    }
    if (item.kind === 'audio') {
        return sendOut(conn, m, { audio: { url: item.url }, mimetype: 'audio/mpeg' });
    }
    const isGif = item.kind === 'gif';
    const tmpPath = isGif ? await gifToMp4(item.url) : await fixVideoMetadata(item.url);
    try {
        await sendOut(conn, m, { video: fs.readFileSync(tmpPath), ...(isGif ? { gifPlayback: true } : {}), caption });
    } finally {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    }
}

async function sendItems(conn, m, items, caption) {
    let failed = 0;
    for (const item of items) {
        try {
            await sendItem(conn, m, item, caption);
        } catch {
            failed += 1;
        }
    }
    return failed;
}

async function sendDiscordAll(conn, m, items, caption) {
    let failed = 0;
    const photos = items.filter(item => item.kind === 'photo');
    const rest = items.filter(item => item.kind !== 'photo');
    if (photos.length) {
        try {
            await conn.discord(m.chat, { image: photos.map(item => item.url), caption });
        } catch {
            failed += photos.length;
        }
    }
    return failed + await sendItems(conn, m, rest, caption);
}

async function deliver(conn, m, items, caption) {
    const failed = m.platform === 'discord'
        ? await sendDiscordAll(conn, m, items, caption)
        : await sendItems(conn, m, items, caption);
    if (failed) await m.reply(`${failed} of ${items.length} item(s) failed to download.`);
    return failed < items.length;
}

let handler = async (m, { conn, text, usedPrefix, command, platform }) => {
    if (!text) return await m.reply(`Input Twitter/X URL!\nExample: ${usedPrefix + command} https://x.com/username/status/123456789`);

    const txt = isLink(text);
    if (!txt) return await m.reply('Invalid URL!');

    await m.react('⬇️');

    try {
        const data = await twitter(txt[0]);
        const caption = data.description || '';
        const items = (data.media || []).map((item, i) => ({ ...item, index: i + 1 }));

        if (!items.length) return await m.reply('Content not found.');

        if (items.length === 1) {
            await sendItem(conn, m, items[0], caption);
            await m.react('✅');
            return;
        }

        if (platform === 'discord') {
            if (await deliver(conn, m, items, caption)) await m.react('✅');
            return;
        }

        await conn.reply(m.chat, buildMenu(items), m);
        setState(m.sender, { items, caption });
    } catch (err) {
        await m.reply(`Error: ${err.message}`);
    }
};

handler.before = async (m, { conn }) => {
    const text = (m.text || '').trim();
    if (!/^\d+$/.test(text)) return;

    const state = getState(m.sender);
    if (!state) return;

    const choice = parseInt(text, 10);
    const maxChoice = state.items.length + 1;

    if (choice < 1 || choice > maxChoice) {
        await m.reply(`> *Invalid choice*, enter number 1—${maxChoice}.`);
        return true;
    }

    clearState(m.sender);

    try {
        if (choice === maxChoice) {
            if (await deliver(conn, m, state.items, state.caption)) await m.react('✅');
        } else {
            await sendItem(conn, m, state.items[choice - 1], state.caption);
            await m.react('✅');
        }
    } catch (err) {
        await m.reply(`Error: ${err.message}`);
    }

    return true;
};

handler.help = [
    ...['twitter', 'x'].map(v => v + ' <url>'),
    { command: 'twitter', name: 'text', description: 'Twitter/X post URL', type: 'string', required: true }
];
handler.tags = ['downloader'];
handler.command = ['twitter', 'x'];
handler.description = 'Download media from a Twitter/X post';
handler.limit = 1;
handler.ai = { risk: "low", description: "download twitter/x post" }

handler.platform = { whatsapp: true, discord: true }

export default handler;
