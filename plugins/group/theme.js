import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { canvas } from 'hiro/canvas';
import {
	proto as WAProto,
	downloadContentFromMessage,
	generateMessageIDV2,
	writeRandomPadMax16
} from 'baileys';

class ProtoWriter {
	constructor() {
		this.bufs = [];
		this.stack = [];
	}
	static create() { return new ProtoWriter(); }
	_varint(n) {
		let v = BigInt(n);
		if (v < 0n) v = BigInt.asUintN(64, v);
		while (v > 0x7fn) {
			this.bufs.push(Buffer.from([Number(v & 0x7fn) | 0x80]));
			v >>= 7n;
		}
		this.bufs.push(Buffer.from([Number(v)]));
		return this;
	}
	uint32(v) { return this._varint(v >>> 0); }
	int32(v) { return this._varint(v | 0); }
	int64(v) { return this._varint(v); }
	bool(v) { this.bufs.push(Buffer.from([v ? 1 : 0])); return this; }
	fixed32(v) {
		const b = Buffer.allocUnsafe(4);
		b.writeUInt32LE(v >>> 0, 0);
		this.bufs.push(b);
		return this;
	}
	float(v) {
		const b = Buffer.allocUnsafe(4);
		b.writeFloatLE(v, 0);
		this.bufs.push(b);
		return this;
	}
	bytes(v) {
		const b = Buffer.isBuffer(v) ? v : Buffer.from(v);
		this.uint32(b.length);
		this.bufs.push(b);
		return this;
	}
	string(v) { return this.bytes(Buffer.from(String(v), 'utf8')); }
	fork() {
		this.stack.push(this.bufs);
		this.bufs = [];
		return this;
	}
	ldelim() {
		const inner = Buffer.concat(this.bufs);
		this.bufs = this.stack.pop();
		return this.bytes(inner);
	}
	finish() { return Buffer.concat(this.bufs); }
}

const SWATCHES = Object.freeze({
	pink: 'ff69b4',
	blue: '1e90ff',
	biru: '1e90ff',
	purple: '9b59b6',
	ungu: '9b59b6',
	black: '121212',
	hitam: '121212',
	green: '2ecc71',
	hijau: '2ecc71',
	red: 'e74c3c',
	merah: 'e74c3c',
	yellow: 'f1c40f',
	kuning: 'f1c40f',
	orange: 'e67e22',
	oren: 'e67e22',
	white: 'f5f6fa',
	putih: 'f5f6fa',
	love: 'https://files.catbox.moe/h3mi9a.jpg',
	cozy: 'https://files.catbox.moe/lxz6q7.jpg',
	backrooms: 'https://files.catbox.moe/ay6gia.jpg',
	water: 'https://files.catbox.moe/z21kb7.jpg',
	beach: 'https://files.catbox.moe/5y8ynz.jpg'
});

async function createSolidColorImage(hexCode) {
	const cv = canvas.createCanvas(720, 1280);
	const ctx = cv.getContext('2d');
	ctx.fillStyle = `#${hexCode}`;
	ctx.fillRect(0, 0, 720, 1280);
	return cv.toBuffer('image/png');
}

function scanImagePayload(root) {
	const queue = [{ node: root, hint: '' }];
	const visited = new Set();

	while (queue.length > 0) {
		const { node, hint } = queue.shift();
		if (!node || typeof node !== 'object' || visited.has(node)) continue;
		visited.add(node);

		if (node.mediaKey && (node.directPath || node.url)) {
			const mime = String(node.mimetype || '');
			if (hint === 'image' || /^image\//i.test(mime)) {
				const kind = hint || (mime && !/^image\/(jpeg|jpg|png|webp)$/i.test(mime) ? 'document' : 'image');
				return { node, kind };
			}
		}

		if (node.imageMessage) queue.push({ node: node.imageMessage, hint: 'image' });
		if (node.documentMessage && /^image\//i.test(node.documentMessage.mimetype || '')) {
			queue.push({ node: node.documentMessage, hint: 'document' });
		}

		const wrappers = [
			node.viewOnceMessage?.message,
			node.viewOnceMessageV2?.message,
			node.viewOnceMessageV2Extension?.message,
			node.ephemeralMessage?.message,
			node.documentWithCaptionMessage?.message,
			node.editedMessage?.message,
			node.msg,
			node.message,
			node.fakeObj?.message
		];

		for (const next of wrappers) {
			if (next && typeof next === 'object') {
				const nextHint = /document/i.test(node.mtype || '') ? 'document' : /image/i.test(node.mtype || '') ? 'image' : hint;
				queue.push({ node: next, hint: nextHint });
			}
		}
	}
	return null;
}

async function resolveImageBytes(client, m, urlText) {
	if (urlText) {
		const resp = await fetch(urlText);
		if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
		const ct = resp.headers.get('content-type') || '';
		if (!/^image\//i.test(ct)) throw new Error('URL is not an image file');
		return { bytes: Buffer.from(await resp.arrayBuffer()), label: 'Wallpaper from URL' };
	}

	const sourceMsg = m.quoted || m;
	const hit = scanImagePayload(sourceMsg);
	if (!hit) return null;

	let bytes = null;
	if (typeof sourceMsg.download === 'function') {
		bytes = await sourceMsg.download().catch(() => null);
	}
	if (!Buffer.isBuffer(bytes) && typeof client.downloadM === 'function') {
		bytes = await client.downloadM(sourceMsg).catch(() => null);
	}
	if (!Buffer.isBuffer(bytes)) {
		const stream = await downloadContentFromMessage(hit.node, hit.kind);
		const chunks = [];
		for await (const c of stream) chunks.push(c);
		bytes = Buffer.concat(chunks);
	}

	return { bytes, label: `Wallpaper (${hit.kind})` };
}

async function prepareWallpaperAsset(client, rawBytes) {
	const key = crypto.randomBytes(32);
	const derived = Buffer.from(
		crypto.hkdfSync('sha256', key, Buffer.alloc(32), Buffer.from('WhatsApp Chat Wallpaper Keys'), 112)
	);
	const cipher = crypto.createCipheriv('aes-256-cbc', derived.subarray(16, 48), derived.subarray(0, 16));
	const body = Buffer.concat([cipher.update(rawBytes), cipher.final()]);
	const mac = crypto.createHmac('sha256', derived.subarray(48, 80)).update(Buffer.concat([derived.subarray(0, 16), body])).digest().subarray(0, 10);
	const encrypted = Buffer.concat([body, mac]);
	const shaPlain = crypto.createHash('sha256').update(rawBytes).digest();
	const shaEnc = crypto.createHash('sha256').update(encrypted).digest();

	const connInfo = (await client.refreshMediaConn?.(false).catch(() => null))
		|| (await client.refreshMediaConn?.(true).catch(() => null));

	if (connInfo?.auth) {
		const token = shaEnc.toString('base64url');
		const servers = connInfo.hosts?.length ? connInfo.hosts : [{ hostname: 'mmg.whatsapp.net' }];
		for (const srv of servers) {
			const endpoint = `https://${srv.hostname || srv}/mms/chat-wallpaper-image/${encodeURIComponent(token)}?auth=${encodeURIComponent(connInfo.auth)}&token=${encodeURIComponent(token)}`;
			try {
				const r = await fetch(endpoint, {
					method: 'POST',
					headers: { 'Content-Type': 'application/octet-stream', Origin: 'https://web.whatsapp.com' },
					body: encrypted
				});
				if (!r.ok) continue;
				const j = await r.json().catch(() => null);
				if (j?.direct_path || j?.directPath) {
					return { directPath: j.direct_path || j.directPath, mediaKey: key, fileEncSha256: shaEnc, fileSha256: shaPlain, dimLevel: 0 };
				}
			} catch {}
		}
	}

	const tmp = path.join(os.tmpdir(), `wp_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.enc`);
	try {
		fs.writeFileSync(tmp, encrypted);
		const cdn = await client.waUploadToServer(tmp, { fileEncSha256B64: shaEnc.toString('base64'), mediaType: 'image' });
		if (!cdn?.directPath) throw new Error('CDN failed to return directPath');
		return { directPath: cdn.directPath, mediaKey: key, fileEncSha256: shaEnc, fileSha256: shaPlain, dimLevel: 0 };
	} finally {
		if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
	}
}

function buildThemeNodeBytes(spec) {
	const ProtoClass = WAProto?.Message?.ChatThemeSetting;
	if (ProtoClass?.encode) return ProtoClass.encode(ProtoClass.create(spec)).finish();

	const w = ProtoWriter.create().uint32(8).int64(spec.settingTimestampMs);
	if (spec.clearTheme) {
		w.uint32(16).bool(true);
	} else if (spec.solidColor) {
		w.uint32(90).fork()
			.uint32(13).fixed32(spec.solidColor.backgroundLightArgb)
			.uint32(21).fixed32(spec.solidColor.backgroundDarkArgb)
			.uint32(24).bool(true)
			.ldelim();
	} else if (spec.customImage) {
		const img = spec.customImage;
		w.uint32(106).fork()
			.uint32(10).string(img.directPath)
			.uint32(18).bytes(img.mediaKey)
			.uint32(26).bytes(img.fileEncSha256)
			.uint32(34).bytes(img.fileSha256)
			.uint32(45).float(0)
			.ldelim();
	}
	return w.finish();
}

const handler = async (m, { conn, text, usedPrefix, command }) => {
	const client = conn;
	const groupMeta = await client.groupMetadata(m.chat).catch(() => null);
	if (!groupMeta) return m.reply('Failed to fetch group metadata.');

	const self = client.authState?.creds?.me || client.user || {};
	const arg = (text || '').trim();
	const preset = SWATCHES[arg.toLowerCase()];
	const isPresetUrl = preset?.startsWith('http');
	const urlMatch = arg.match(/^(https?:\/\/\S+)$/i) || (isPresetUrl ? { 1: preset } : null);
	const hasMedia = Boolean(scanImagePayload(m.quoted || m));

	if (!arg && !hasMedia) {
		return m.reply(
			`*CHANGE GROUP THEME & WALLPAPER*\n\n` +
			`- *Hex Color:* \`${usedPrefix}${command} #ff69b4\`\n` +
			`- *Preset Color:* \`${usedPrefix}${command} pink\`\n` +
			`  _(pink, blue, purple, black, green, red, yellow, orange, white)_\n` +
			`- *Preset Wallpaper:* \`${usedPrefix}${command} love\`\n` +
			`  _(love, cozy, backrooms, water, beach)_\n` +
			`- *Image Wallpaper:* Reply/send an image, image document, or image URL + \`${usedPrefix}${command}\`\n` +
			`- *Reset Default:* \`${usedPrefix}${command} reset\``
		);
	}

	try {
		const spec = { settingTimestampMs: Date.now() };
		const hexCode = !isPresetUrl && !urlMatch ? (SWATCHES[arg.toLowerCase()] || (/^#?[0-9a-f]{6}$/i.test(arg) ? arg.replace('#', '') : null)) : null;
		let summary = '';

		if (/^\d+$/.test(arg) || /^(dark|light)$/i.test(arg)) {
			spec.colorSchemeId = arg.toLowerCase();
			summary = `Color scheme ID: ${spec.colorSchemeId}`;
		} else if (/^(reset|hapus|clear|limpar)$/i.test(arg)) {
			spec.clearTheme = true;
			summary = 'Reset to default theme';
		} else if (hexCode) {
			const bytes = await createSolidColorImage(hexCode);
			spec.customImage = await prepareWallpaperAsset(client, bytes);
			summary = `Color #${hexCode.toUpperCase()}`;
		} else if (hasMedia || urlMatch) {
			const media = await resolveImageBytes(client, m, urlMatch?.[1]);
			if (!media?.bytes?.length) throw new Error('Image buffer is empty or failed to download');
			spec.customImage = await prepareWallpaperAsset(client, media.bytes);
			summary = media.label;
		} else {
			return m.reply(`Unrecognized format. Use hex (\`#ff69b4\`), color (\`pink\`), wallpaper preset (\`love\`), reply to an image, or \`${usedPrefix}${command} reset\`.`);
		}

		const envelope = ProtoWriter.create()
			.uint32(98).fork()
			.uint32(16).int32(34)
			.uint32(242).bytes(buildThemeNodeBytes(spec))
			.ldelim()
			.finish();

		const mode = groupMeta.addressingMode || 'lid';
		const meId = mode === 'lid' && self.lid ? self.lid : self.id;
		const { ciphertext } = await client.signalRepository.encryptGroupMessage({
			group: m.chat,
			data: writeRandomPadMax16(envelope),
			meId
		});

		await client.sendNode({
			tag: 'message',
			attrs: { id: generateMessageIDV2(self.id), to: m.chat, type: 'media', addressing_mode: mode },
			content: [{ tag: 'enc', attrs: { v: '2', type: 'skmsg', mediatype: 'chat_theme' }, content: ciphertext }]
		});

		return m.reply(`Group theme updated.\n*Theme:* ${summary}`);
	} catch (err) {
		return m.reply(`Failed to update group theme:\n${err.message}`);
	}
};

handler.help = ['settheme <color|photo|reset>'];
handler.tags = ['group'];
handler.command = ['settheme', 'theme'];
handler.permission = { admin: true, botAdmin: true, group: true };
handler.platform = { whatsapp: true, discord: false };

export default handler;
