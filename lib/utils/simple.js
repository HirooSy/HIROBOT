import path from 'path'
import { getTmpDir } from './helper.js'
import { fork, execFile, spawn } from 'child_process'
import { EventEmitter } from 'events'
import https from 'https'
import db, { guildPrefix } from './database.js'
import { waToDiscord, chunkText, clip, snowflakeOf } from '../packages/discord/text.js'
import { normalizePayload, normalizeEdit, componentsV2, ephemeralFlag, embedColor, discordEmoji, toAttachment, resolveMedia, buildGallery } from '../packages/discord/payload.js'
import { toRequest } from '../packages/discord/structures.js'
import { ApplicationCommandOptionType } from '../packages/discord/constants.js'
import { toAudio, toPTT, ZipFile as JSZip } from './converter.js'
const COUNTRY_CALLING_CODES = [
    '211','212','213','216','218','220','221','222','223','224','225','226','227','228','229',
    '230','231','232','233','234','235','236','237','238','239','240','241','242','243','244',
    '245','246','247','248','249','250','251','252','253','254','255','256','257','258','260',
    '261','262','263','264','265','266','267','268','269','290','291','297','298','299',
    '350','351','352','353','354','355','356','357','358','359','370','371','372','373','374',
    '375','376','377','378','380','381','382','383','385','386','387','389',
    '420','421','423','500','501','502','503','504','505','506','507','508','509',
    '590','591','592','593','594','595','596','597','598','599',
    '670','672','673','674','675','676','677','678','679','680','681','682','683','685','686',
    '687','688','689','690','691','692',
    '850','852','853','855','856','880','886','960','961','962','963','964','965','966','967',
    '968','970','971','972','973','974','975','976','977','992','993','994','995','996','998',
    '20','27','30','31','32','33','34','36','39','40','41','43','44','45','46','47','48','49',
    '51','52','53','54','55','56','57','58','60','61','62','63','64','65','66','81','82','84',
    '86','90','91','92','93','94','95','98',
    '1','7'
].sort((a, b) => b.length - a.length)
function groupDigits(digits) {
    const groups = []
    for (let i = 0; i < digits.length; i += 4) groups.push(digits.slice(i, i + 4))
    return groups.join('-')
}
function formatIntlNumber(number) {
    const digits = String(number).replace(/\D/g, '')
    if (!digits) return '+' + number
    const code = COUNTRY_CALLING_CODES.find(c => digits.startsWith(c))
    const subscriber = code ? digits.slice(code.length) : ''
    if (!code || subscriber.length < 4) return '+' + digits
    return `+${code} ${groupDigits(subscriber)}`
}
import fs from 'fs'
import util from 'util'
const execFileAsync = util.promisify(execFile)
const FFMPEG_PATH = process.platform === 'win32' ? 'ffmpeg' : '/usr/bin/ffmpeg'
const FFPROBE_PATH = process.platform === 'win32' ? 'ffprobe' : '/usr/bin/ffprobe'
import { jimp } from 'hiro/canvas'
async function toImageBuffer(input) {
    if (Buffer.isBuffer(input)) return input
    if (typeof input === 'string' && /^https?:\/\//i.test(input)) {
        const res = await fetch(input)
        if (!res.ok) throw new Error(`Failed to fetch image: ${res.status} ${res.statusText}`)
        return Buffer.from(await res.arrayBuffer())
    }
    if (typeof input === 'string') return input
    throw new Error('Unsupported input type for image buffer (expected Buffer, URL, or file path)')
}
function parseRiffChunks(buffer) {
    if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WEBP') {
        throw new Error('Not a valid WebP file')
    }
    const chunks = []
    let offset = 12
    while (offset < buffer.length) {
        const fourCC = buffer.toString('ascii', offset, offset + 4)
        const size = buffer.readUInt32LE(offset + 4)
        const dataStart = offset + 8
        const data = buffer.subarray(dataStart, dataStart + size)
        chunks.push({ fourCC, data })
        offset = dataStart + size + (size % 2)
    }
    return chunks
}
function buildWebpFromChunks(chunks) {
    const parts = []
    for (const { fourCC, data } of chunks) {
        const size = data.length
        const header = Buffer.alloc(8)
        header.write(fourCC, 0, 'ascii')
        header.writeUInt32LE(size, 4)
        parts.push(header, data)
        if (size % 2 !== 0) parts.push(Buffer.from([0]))
    }
    const body = Buffer.concat(parts)
    const riffHeader = Buffer.alloc(12)
    riffHeader.write('RIFF', 0, 'ascii')
    riffHeader.writeUInt32LE(body.length + 4, 4)
    riffHeader.write('WEBP', 8, 'ascii')
    return Buffer.concat([riffHeader, body])
}
function setWebpExifChunk(webpBuffer, exifBuffer) {
    const chunks = parseRiffChunks(webpBuffer)
    const filtered = chunks.filter(c => c.fourCC !== 'EXIF')
    filtered.push({ fourCC: 'EXIF', data: exifBuffer })
    const vp8xIndex = filtered.findIndex(c => c.fourCC === 'VP8X')
    if (vp8xIndex !== -1) {
        const vp8x = Buffer.from(filtered[vp8xIndex].data)
        vp8x[0] = vp8x[0] | 0x08
        filtered[vp8xIndex] = { fourCC: 'VP8X', data: vp8x }
    } else {
        const vp8Chunk = filtered.find(c => c.fourCC === 'VP8 ' || c.fourCC === 'VP8L')
        if (vp8Chunk) {
            const { width, height } = getWebpDimensions(vp8Chunk)
            const vp8x = Buffer.alloc(10)
            vp8x[0] = 0x08
            vp8x.writeUIntLE(width - 1, 4, 3)
            vp8x.writeUIntLE(height - 1, 7, 3)
            filtered.unshift({ fourCC: 'VP8X', data: vp8x })
        }
    }
    filtered.sort((a, b) => (a.fourCC === 'VP8X' ? -1 : b.fourCC === 'VP8X' ? 1 : 0))
    return buildWebpFromChunks(filtered)
}
function getWebpExifChunk(webpBuffer) {
    const chunks = parseRiffChunks(webpBuffer)
    const exifChunk = chunks.find(c => c.fourCC === 'EXIF')
    return exifChunk ? Buffer.from(exifChunk.data) : null
}
function getWebpDimensions({ fourCC, data }) {
    if (fourCC === 'VP8 ') {
        const width = data.readUInt16LE(6) & 0x3fff
        const height = data.readUInt16LE(8) & 0x3fff
        return { width, height }
    }
    if (fourCC === 'VP8L') {
        const b = data
        const width = 1 + (((b[2] & 0x3f) << 8) | b[1])
        const height = 1 + (((b[4] & 0x0f) << 10) | (b[3] << 2) | ((b[2] & 0xc0) >> 6))
        return { width, height }
    }
    return { width: 512, height: 512 }
}
import { fileURLToPath } from 'url'
import Connection from './connection.js'
import { Readable, PassThrough } from 'stream'
import crypto from 'crypto'
import Helper from './helper.js'
const { fileTypeFromBuffer, fileTypeStream } = Helper
const __dirname = path.dirname(fileURLToPath(import.meta.url))
async function stickerConvert(img, url, categories = ['']) {
    if (url) {
        let res = await fetch(url)
        if (res.status !== 200) throw await res.text()
        img = Buffer.from(await res.arrayBuffer())
    }
    const type = await fileTypeFromBuffer(img) || {
        mime: 'application/octet-stream',
        ext: 'bin'
    }
    if (type.ext == 'bin') throw new Error('Unsupported file type')
    if (/webp/i.test(type.mime)) return img
    const tmpDir = getTmpDir()
    const tmp = path.join(tmpDir, `${+new Date()}.${type.ext}`)
    const out = `${tmp}.webp`
    await fs.promises.writeFile(tmp, img)
    try {
        const args = ['-y']
        if (/video/i.test(type.mime)) args.push('-f', type.ext)
        args.push(
            '-i', tmp,
            '-vcodec', 'libwebp',
            '-vf', `scale='min(320,iw)':min'(320,ih)':force_original_aspect_ratio=decrease,fps=15, pad=320:320:-1:-1:color=white@0.0, split [a][b]; [a] palettegen=reserve_transparent=on:transparency_color=ffffff [p]; [b][p] paletteuse`,
            out
        )
        await execFileAsync(FFMPEG_PATH, args)
    } catch (err) {
        fs.promises.unlink(tmp).catch(() => {})
        throw err
    }
    fs.promises.unlink(tmp).catch(() => {})
    const webpBuffer = await fs.promises.readFile(out)
    fs.promises.unlink(out).catch(() => {})
    return webpBuffer
}
async function stickerAddExif(webpSticker, packname, author, categories = [''], extra = {}) {
    const stickerPackId = crypto.randomBytes(32).toString('hex')
    const json = { 'sticker-pack-id': stickerPackId, 'sticker-pack-name': packname, 'sticker-pack-publisher': author, 'emojis': categories, ...extra }
    let exifAttr = Buffer.from([0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00])
    let jsonBuffer = Buffer.from(JSON.stringify(json), 'utf8')
    let exif = Buffer.concat([exifAttr, jsonBuffer])
    exif.writeUIntLE(jsonBuffer.length, 14, 4)
    try {
        return setWebpExifChunk(webpSticker, exif)
    } catch {
        return webpSticker
    }
}
const {
    proto,
    downloadContentFromMessage,
    jidDecode,
    areJidsSameUser,
    generateForwardMessageContent,
    generateWAMessageFromContent,
    extractMessageContent,
    getContentType,
    toReadable,
    prepareWAMessageMedia,
    jidNormalizedUser,
    encryptedStream,
    USyncQuery,
    USyncUser,
    getBinaryNodeChild,
    S_WHATSAPP_NET,
    generateMessageIDV2,
    generateWAMessageContent,
} = await import('baileys')
const RELAY_RECORD_MAX = 300
const relayRecords = (globalThis.__crmCache ||= new Map())
const relayNodeRecords = (globalThis.__crmNodesCache ||= new Map())
const rememberRelay = (map, key, value) => {
    map.set(key, value)
    if (map.size > RELAY_RECORD_MAX) map.delete(map.keys().next().value)
}
const copyRelay = value => {
    try {
        return structuredClone(value)
    } catch {
        return value
    }
}
const socketRootOf = conn => conn?.socketRoot ?? conn
const socketClosed = conn => {
    const ws = socketRootOf(conn)?.ws
    if (!ws) return false
    if (typeof ws.isOpen === 'boolean') return !ws.isOpen
    const raw = ws.socket ?? ws
    return typeof raw.OPEN === 'number' && raw.readyState !== raw.OPEN
}
const sendWhenOpen = async (conn, method, args) => {
    const root = socketRootOf(conn)
    const deadline = Date.now() + 20000
    while (socketClosed(root)) {
        if (Date.now() >= deadline) throw new Error('Connection Closed')
        await new Promise(resolve => setTimeout(resolve, 250))
    }
    return root[method](...args)
}
function recordRelay(conn) {
    if (!conn || typeof conn.relayMessage !== 'function' || conn.relayMessage.__crmRecord) return
    const relay = conn.relayMessage
    const recorded = async function (jid, message, opts = {}) {
        const root = socketRootOf(this)
        if (root !== this) return root.relayMessage(jid, message, opts)
        if (socketClosed(this)) return sendWhenOpen(this, 'relayMessage', [jid, message, opts])
        const snapshot = copyRelay(message)
        const nodes = Array.isArray(opts?.additionalNodes) ? copyRelay(opts.additionalNodes) : null
        const id = await relay.call(this, jid, message, opts)
        const key = typeof id === 'string' ? id : opts?.messageId
        if (key) {
            rememberRelay(relayRecords, key, snapshot)
            if (nodes) rememberRelay(relayNodeRecords, key, nodes)
        }
        return id
    }
    recorded.__crmRecord = true
    conn.relayMessage = recorded
}
const hiddenOptionKeys = ['onlyShowTo', 'dontShowTo']

const isHiddenSource = value => !!value && typeof value === 'object' && hiddenOptionKeys.some(key => value[key] !== undefined)

const pickHidden = value => (isHiddenSource(value)
    ? Object.fromEntries(hiddenOptionKeys.filter(key => value[key] !== undefined).map(key => [key, value[key]]))
    : {})

const omitHidden = value => {
    if (!value || typeof value !== 'object') return value
    const { onlyShowTo, dontShowTo, ...rest } = value
    return rest
}

function isGroupTarget(jid) {
    return typeof jid === 'string' && jid.endsWith('@g.us')
}

const hiddenRelayOptions = value => {
    const { onlyShowTo, dontShowTo, quoted, ...rest } = value || {}
    return rest
}

const toJidList = value => (value === undefined || value === null ? [] : [].concat(value))
    .filter(Boolean)
    .map(String)

const storedIdsOf = jid => global.getidstore?.(jid) || []

const lastStoredIdOf = jid => storedIdsOf(jid).at(-1) || null

const resolveHiddenAnchors = source => {
    if (source.onlyShowTo === undefined) throw new Error('dontShowTo requires onlyShowTo')
    const onlyShowTo = toJidList(source.onlyShowTo)
    const dontShowTo = toJidList(source.dontShowTo)
    const blocked = new Set(dontShowTo.flatMap(storedIdsOf))
    const anchors = []
    const missing = []
    for (const jid of onlyShowTo) {
        if (dontShowTo.includes(jid)) continue
        const id = lastStoredIdOf(jid)
        if (!id) missing.push(jid)
        else if (!blocked.has(id)) anchors.push(id)
    }
    if (missing.length) throw new Error(`No stored message for: ${missing.join(', ')}`)
    const unique = [...new Set(anchors)]
    if (!unique.length) throw new Error('No recipients left to show the message to')
    return unique
}

const sendHiddenCopies = async (conn, relay, jid, message, anchors, options) => {
    const ids = []
    for (const anchor of anchors) {
        const sent = await relay.call(conn, jid, message, { ...options, messageId: anchor })
        if (sent !== anchor) {
            if (typeof sent === 'string') await conn.sendMessage(jid, { delete: { remoteJid: jid, fromMe: true, id: sent } }).catch(() => {})
            throw new Error('Hidden delivery failed: message id mismatch')
        }
        ids.push(anchor)
    }
    return ids
}

function installHiddenDelivery(conn) {
    if (!conn || conn.hiddenDeliveryInstalled) return
    const relay = conn.relayMessage
    const send = conn.sendMessage
    conn.relayMessage = async function (jid, message, options = {}) {
        if (!isHiddenSource(options)) return relay.call(this, jid, message, options)
        if (!isGroupTarget(jid)) return relay.call(this, jid, message, omitHidden(options))
        const anchors = resolveHiddenAnchors(options)
        const ids = await sendHiddenCopies(conn, relay, jid, { viewOnceMessage: { message } }, anchors, hiddenRelayOptions(options))
        return ids[0]
    }
    conn.sendMessage = async function (jid, content, options = {}) {
        const root = socketRootOf(this)
        if (root !== this) return root.sendMessage(jid, content, options)
        if (socketClosed(this)) return sendWhenOpen(this, 'sendMessage', [jid, content, options])
        const source = isHiddenSource(options) ? options : content
        if (!isHiddenSource(source)) return send.call(this, jid, content, options)
        if (!isGroupTarget(jid)) return send.call(this, jid, omitHidden(content), omitHidden(options))
        const anchors = resolveHiddenAnchors(source)
        const built = await generateWAMessageContent(omitHidden(content), { upload: conn.waUploadToServer })
        const ids = await sendHiddenCopies(conn, relay, jid, { viewOnceMessage: { message: built } }, anchors, hiddenRelayOptions(options))
        return { key: { remoteJid: jid, fromMe: true, id: ids[0] }, message: built, hiddenIds: ids }
    }
    conn.hiddenDeliveryInstalled = true
}

const StickerMessage = proto.Message.StickerMessage
if (!StickerMessage.encode.withAudio && !('audioMessage' in StickerMessage.prototype)) {
    const encodeSticker = StickerMessage.encode
    StickerMessage.encode = (m, w) => {
        const out = encodeSticker(m, w)
        if (m.audioMessage != null) proto.Message.AudioMessage.encode(m.audioMessage, out.uint32(210).fork()).ldelim()
        return out
    }
    StickerMessage.encode.withAudio = true
}
export async function audioToOpus(buffer) {
    try {
        const converted = await toPTT(buffer, 'mp3')
        const opus = await converted.toBuffer()
        await converted.clear()
        return opus
    } catch {
        return null
    }
}
const stickerAudioPath = id => path.join(getTmpDir(), `stickeraudio-${id}.ogg`)
const decodeSticker = StickerMessage.decode
if (!decodeSticker.withAudio) {
    StickerMessage.decode = (r, l, e) => {
        if (typeof r?.skipType !== 'function') return decodeSticker(r, l, e)
        const start = r.pos
        const end = l === undefined ? r.len : r.pos + l
        let audio = null
        while (r.pos < end) {
            const tag = r.uint32()
            if (tag === 210) audio = r.bytes()
            else r.skipType(tag & 7)
        }
        r.pos = start
        const out = decodeSticker(r, l, e)
        if (audio) out.audioMessage = proto.Message.AudioMessage.decode(audio)
        return out
    }
    StickerMessage.decode.withAudio = true
}
export async function quotedAudioOpus(conn, quoted) {
    const sticker = quoted?.mediaMessage?.stickerMessage
    if (sticker?.audioMessage) return conn.downloadM(sticker.audioMessage, 'audio', {})
    const id = quoted?.id
    return /^[\w-]+$/.test(id || '') ? fs.promises.readFile(stickerAudioPath(id)).catch(() => null) : null
}
export function HelperConnection(conn, { store, logger }) {
    const botUser = conn.user || {}
    recordRelay(conn)
    installHiddenDelivery(conn)
function nfNormalizeRow(row = {}) {
    return {
        header: String(row.header || ''),
        title: String(row.title || row.id || ''),
        description: String(row.description || ''),
        id: String(row.id || row.rowId || row.title || '')
    }
}
function nfNormalizeSections(sections = []) {
    return (sections || []).map(section => ({
        title: String(section.title || ''),
        ...(section.highlight_label ? { highlight_label: String(section.highlight_label) } : {}),
        rows: (section.rows || []).map(nfNormalizeRow)
    }))
}
function nfBuildPaymentButton(item = {}) {
    const p = item.payment || {}
    const amount = {
        value: Number(p.value ?? p.amount ?? 0),
        offset: Number(p.offset ?? 100)
    }
    const itemName = String(p.itemName || p.item_name || item.text || 'Payment')
    const order = p.order || {
        status: 'pending',
        subtotal: amount,
        order_type: 'ORDER',
        items: [{
            name: itemName,
            amount,
            quantity: Number(p.quantity || 1),
            sale_amount: amount
        }]
    }
    const paymentSettings = p.paymentSettings || p.payment_settings || [{
        type: 'payment_key',
        payment_key: {
            type: String(p.accountType || p.institutionType || 'IDPAYMENTACCOUNT'),
            key: String(p.accountKey || p.key || ''),
            name: String(p.accountName || p.name || ''),
            institution_name: String(p.institution || p.institution_name || ''),
            full_name_on_account: String(p.fullName || p.full_name_on_account || '')
        }
    }]
    return {
        name: 'payment_key_info',
        buttonParamsJson: JSON.stringify({
            currency: String(p.currency || 'IDR'),
            total_amount: amount,
            reference_id: String(p.referenceId || p.reference_id || `INV-${Date.now()}`),
            type: String(p.type || 'physical-goods'),
            order,
            payment_settings: paymentSettings,
            share_payment_status: !!p.sharePaymentStatus,
            is_soft_deleted: false,
            referral: String(p.referral || 'chat_attachment')
        })
    }
}
function nfBuildButton(item = {}) {
    if (item.payment) {
        return nfBuildPaymentButton(item)
    }
    if (item.sections) {
        return {
            name: 'single_select',
            buttonParamsJson: JSON.stringify({
                title: String(item.text || ''),
                sections: nfNormalizeSections(item.sections)
            })
        }
    }
    if (item.call) {
        return {
            name: 'cta_call',
            buttonParamsJson: JSON.stringify({
                display_text: String(item.text || ''),
                phone_number: String(item.call)
            })
        }
    }
    if (item.copy) {
        return {
            name: 'cta_copy',
            buttonParamsJson: JSON.stringify({
                display_text: String(item.text || ''),
                copy_code: String(item.copy)
            })
        }
    }
    if (item.url) {
        return {
            name: 'cta_url',
            buttonParamsJson: JSON.stringify({
                display_text: String(item.text || ''),
                url: String(item.url),
                merchant_url: String(item.url),
                webview_interaction: !!item.useWebview
            })
        }
    }
    return {
        name: 'quick_reply',
        buttonParamsJson: JSON.stringify({
            display_text: String(item.text || ''),
            id: String(item.id || item.text || '')
        })
    }
}
function nfBuildButtons(nativeFlow = [], { optionText, optionTitle } = {}) {
    const list = (Array.isArray(nativeFlow) ? nativeFlow : [nativeFlow])
        .filter(item => item && typeof item === 'object' && (item.text || item.id || item.call || item.copy || item.url || item.sections || item.payment))
    if (!list.length) return []
    const built = list.map(nfBuildButton)
    if (optionTitle && optionText) {
        return built
    }
    return [{}, ...built]
}
function nfBuildMessageParams(buttons = [], { optionText, optionTitle, couponText, couponUrl, couponCode, couponExpiration } = {}) {
    const params = {}
    if (optionTitle || optionText) {
        const listTitle = String(optionText || optionTitle || 'Select')
        const buttonTitle = String(optionTitle || optionText || 'Select')
        const namedIndices = (buttons || [])
            .map((b, i) => (b && b.name) ? i : -1)
            .filter(i => i >= 0)
        const dividerIndices = namedIndices.length ? namedIndices : [0]
        params.bottom_sheet = {
            in_thread_buttons_limit: 1,
            divider_indices: dividerIndices,
            list_title: listTitle,
            button_title: buttonTitle
        }
    }
    if (couponText || couponUrl || couponCode) {
        params.limited_time_offer = {
            text: String(couponText || ''),
            ...(couponUrl ? { url: String(couponUrl) } : {}),
            ...(couponCode ? { copy_code: String(couponCode) } : {}),
            ...(couponExpiration ? { expiration_time: Number(couponExpiration) } : {})
        }
    }
    return Object.keys(params).length ? JSON.stringify(params) : undefined
}
function nfBuildOffer({ offerText, offerCode, offerUrl, offerExpiration } = {}) {
    if (!offerText && !offerCode && !offerUrl) return null
    return {
        text: String(offerText || ''),
        ...(offerCode ? { code: String(offerCode) } : {}),
        ...(offerUrl ? { url: String(offerUrl) } : {}),
        ...(offerExpiration ? { expiration: Number(offerExpiration) } : {})
    }
}
const LOCATION_THUMB_WIDTH = 300
const LOCATION_THUMB_HEIGHT = 173
const TEMPLATE_BUTTON_MAX = 3

async function nfBuildHeader({ image, video, document, location, product, title = '', subtitle = '', mimetype, fileName, fileLength, jpegThumbnail } = {}) {
    const readSource = async (source) => {
        if (Buffer.isBuffer(source)) return source
        if (source && typeof source === 'object' && source.url) source = source.url
        if (typeof source === 'string') {
            if (/^https?:\/\//i.test(source)) return Buffer.from(await (await fetch(source)).arrayBuffer())
            return fs.readFileSync(source)
        }
        return null
    }
    const resolveThumb = async (thumb) => {
        if (!thumb) return null
        if (Buffer.isBuffer(thumb)) return thumb.toString('base64')
        if (typeof thumb === 'string') return thumb
        return null
    }
    if (location) {
        const {
            buffer, image: locImage,
            latitude = 0, longitude = 0,
            name: locName = '', address = '', url: locUrl = ''
        } = typeof location === 'object' ? location : {}
        const rawSource = buffer ?? locImage
        let thumb = null
        if (rawSource) {
            const raw = typeof rawSource === 'string'
                ? Buffer.from(await (await fetch(rawSource)).arrayBuffer())
                : rawSource
            thumb = (await conn.resize(raw, LOCATION_THUMB_WIDTH, LOCATION_THUMB_HEIGHT, { fit: 'cover' })).toString('base64')
        }
        return {
            title, subtitle, hasMediaAttachment: true,
            locationMessage: {
                degreesLatitude: latitude,
                degreesLongitude: longitude,
                name: locName,
                address,
                url: locUrl,
                ...(thumb && { jpegThumbnail: thumb })
            }
        }
    }
    if (image) {
        const buf = await readSource(image)
        const media = await prepareWAMessageMedia({ image: buf }, { upload: conn.waUploadToServer })
        if (mimetype && media.imageMessage) media.imageMessage.mimetype = mimetype
        return { title, subtitle, hasMediaAttachment: true, ...media }
    }
    if (video) {
        const buf = await readSource(video)
        const media = await prepareWAMessageMedia({ video: buf }, { upload: conn.waUploadToServer })
        if (mimetype && media.videoMessage) media.videoMessage.mimetype = mimetype
        return { title, subtitle, hasMediaAttachment: true, ...media }
    }
    if (document) {
        const source = typeof document === 'object' && !Buffer.isBuffer(document) ? document : { url: document }
        const buf = await readSource(source)
        const media = await prepareWAMessageMedia({
            document: buf,
            mimetype: mimetype || source.mimetype || 'application/octet-stream',
            fileName: fileName || source.fileName || source.filename || 'file'
        }, { upload: conn.waUploadToServer })
        const thumb = await resolveThumb(jpegThumbnail || source.jpegThumbnail || source.thumbnail)
        if (media.documentMessage) {
            if (thumb) media.documentMessage.jpegThumbnail = thumb
            if (fileLength) media.documentMessage.fileLength = String(fileLength)
            if (fileName) media.documentMessage.fileName = fileName
            if (mimetype) media.documentMessage.mimetype = mimetype
        }
        return { title, subtitle, hasMediaAttachment: true, ...media }
    }
    if (product) {
        const {
            image: productImage,
            title: productTitle = '',
            description: productDescription = '',
            url: productUrl = '',
            currencyCode = '',
            retailerId = '',
            businessOwnerJid = '0@s.whatsapp.net'
        } = typeof product === 'object' ? product : {}
        const buf = await readSource(productImage)
        const { imageMessage } = await prepareWAMessageMedia({ image: buf }, { upload: conn.waUploadToServer })
        return {
            title,
            subtitle,
            hasMediaAttachment: true,
            productMessage: {
                product: {
                    productImage: imageMessage,
                    title: productTitle,
                    description: productDescription,
                    currencyCode,
                    retailerId,
                    url: productUrl,
                    productImageCount: 1
                },
                businessOwnerJid
            }
        }
    }
    return { title, subtitle, hasMediaAttachment: false }
}
async function nfBuildInteractive(opts = {}) {
    const {
        image, video, document, location, product,
        caption = '', text = '', body = '',
        footer = '',
        optionText, optionTitle,
        offerText, offerCode, offerUrl, offerExpiration,
        couponText, couponUrl, couponCode, couponExpiration,
        mimetype, fileName, fileLength, jpegThumbnail,
        mentions,
        nativeFlow = []
    } = opts
    const header = await nfBuildHeader({ image, video, document, location, product, mimetype, fileName, fileLength, jpegThumbnail })
    const buttons = nfBuildButtons(nativeFlow, { optionText, optionTitle })
    const messageParamsJson = nfBuildMessageParams(buttons, { optionText, optionTitle, couponText, couponUrl, couponCode, couponExpiration })
    const offer = nfBuildOffer({ offerText, offerCode, offerUrl, offerExpiration })
    return {
        header,
        body: { text: String(caption || text || body || '') },
        footer: { text: String(footer || '') },
        nativeFlowMessage: {
            buttons,
            ...(messageParamsJson ? { messageParamsJson } : {})
        },
        ...(mentions ? { contextInfo: { mentionedJid: mentions } } : {}),
        ...(offer ? {
            contextInfo: {
                ...(mentions ? { mentionedJid: mentions } : {}),
                externalAdReply: {
                    title: offer.text,
                    body: offer.code || '',
                    thumbnailUrl: offer.url,
                    mediaType: 1,
                    renderLargerThumbnail: false
                }
            }
        } : {}),
    }
}
async function sendButtonTemplate(conn, jid, opts = {}, quoted, options) {
    const { head = '', text = '', body = '', caption = '', footer = '', template = [], image = null, document = null, mimetype = null, fileName = null, jpegThumbnail = null, location = null, mentions = [] } = opts
    if (!Array.isArray(template)) throw new Error('sendButton template must be an array of buttons.')
    if (!template.length) throw new Error('sendButton template needs at least one button.')
    if (template.length > TEMPLATE_BUTTON_MAX) throw new Error(`sendButton template allows up to ${TEMPLATE_BUTTON_MAX} buttons.`)
    for (const item of template) {
        if (!item || typeof item !== 'object' || !item.text || !item.id) throw new Error('sendButton template buttons need text and id.')
        if (['url', 'call', 'copy', 'sections', 'payment'].some(key => key in item)) throw new Error('sendButton template only supports quick reply buttons.')
    }
    const templateBlockedKey = ['product', 'widget', 'nativeFlow', 'cards', 'video', 'optionText', 'optionTitle', 'couponText', 'couponUrl', 'couponCode', 'couponExpiration', 'offerText', 'offerCode', 'offerUrl', 'offerExpiration'].find(key => opts[key] !== undefined && opts[key] !== null)
    if (templateBlockedKey) throw new Error(`sendButton template does not support "${templateBlockedKey}", send without template instead.`)
    const readMedia = async (source) => {
        if (source && typeof source === 'object' && !Buffer.isBuffer(source) && source.url) source = source.url
        if (typeof source !== 'string') return source
        return /^https?:\/\//i.test(source) ? Buffer.from(await (await fetch(source)).arrayBuffer()) : fs.readFileSync(source)
    }
    const thumbToBase64 = (thumb) => {
        if (Buffer.isBuffer(thumb)) return thumb.toString('base64')
        return typeof thumb === 'string' && thumb ? thumb : null
    }
    let header = { headerType: 1 }
    if (location) {
        const loc = Buffer.isBuffer(location) || typeof location === 'string' ? { buffer: location } : location
        const source = loc.buffer ?? loc.url ?? null
        const thumb = source ? await conn.resize(await readMedia(source), LOCATION_THUMB_WIDTH, LOCATION_THUMB_HEIGHT, { fit: 'cover' }) : null
        header = {
            headerType: 6,
            locationMessage: {
                degreesLatitude: loc.latitude ?? 0,
                degreesLongitude: loc.longitude ?? 0,
                name: loc.name ?? '',
                address: loc.address ?? '',
                ...(thumb && { jpegThumbnail: thumb.toString('base64') })
            }
        }
    } else if (document) {
        const buffer = await readMedia(document)
        const media = await prepareWAMessageMedia({
            document: buffer,
            mimetype: mimetype || 'application/octet-stream',
            fileName: fileName || 'file'
        }, { upload: conn.waUploadToServer })
        let thumb = thumbToBase64(jpegThumbnail)
        if (!thumb) thumb = await conn.resize(buffer, 100, 100).then(b => b.toString('base64')).catch(() => null)
        header = {
            headerType: 3,
            documentMessage: {
                ...media.documentMessage,
                mimetype: mimetype || 'application/octet-stream',
                fileName: fileName || 'file',
                ...(thumb && { jpegThumbnail: thumb })
            }
        }
    } else if (image) {
        const media = await prepareWAMessageMedia({ image: await readMedia(image) }, { upload: conn.waUploadToServer })
        header = { headerType: 4, imageMessage: media.imageMessage }
    } else if (head) {
        header = { headerType: 2, text: String(head) }
    }
    const contextInfo = {
        mentionedJid: Array.isArray(mentions) ? mentions : [],
        groupMentions: [],
        statusAttributions: []
    }
    if (quoted && quoted.message) {
        contextInfo.stanzaId = quoted.key?.id || 'BAE5' + crypto.randomBytes(8).toString('hex').toUpperCase()
        contextInfo.participant = jidNormalizedUser(quoted.key?.participant || quoted.key?.remoteJid || jid)
        contextInfo.quotedMessage = quoted.message
    }
    const content = {
        buttonsMessage: {
            buttons: template.map(item => ({
                buttonId: String(item.id),
                buttonText: { displayText: String(item.text) },
                type: 1
            })),
            ...header,
            contentText: String(text || body || caption || ''),
            footerText: String(footer || ''),
            contextInfo
        }
    }
    const messageId = options?.messageId || 'BAE5' + crypto.randomBytes(8).toString('hex').toUpperCase()
    const additionalNodes = [{
        tag: 'biz',
        attrs: {},
        content: [{
            tag: 'interactive',
            attrs: { type: 'native_flow', v: '1' },
            content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }]
        }]
    }]
    try {
        await conn.relayMessage(jid, content, { messageId, additionalNodes, ...(options || {}) })
    } catch (e) {
        throw new Error(`sendButton (template) relayMessage failed: ${e?.message || e?.toString?.() || JSON.stringify(e) || 'unknown error'}`)
    }
    return { key: { remoteJid: jid, fromMe: true, id: messageId }, message: content }
}
const ICON_ASCII_MAP = {
    accountCircle: '[user]', add: '[+]', arrowBack: '[<]', arrowForward: '[>]', attachFile: '[attach]',
    calendarToday: '[date]', call: '[call]', camera: '[camera]', check: '[ok]', close: '[x]', delete: '[delete]',
    download: '[download]', edit: '[edit]', event: '[event]', error: '[!]', fastForward: '[>>]', favorite: '[fav]',
    favoriteOff: '[fav]', folder: '[folder]', help: '[?]', home: '[home]', info: '[i]', locationOn: '[location]',
    lock: '[lock]', lockOpen: '[unlock]', mail: '[mail]', menu: '[menu]', moreVert: '[more]', moreHoriz: '[more]',
    notificationsOff: '[muted]', notifications: '[alert]', pause: '[pause]', payment: '[pay]', person: '[user]',
    phone: '[phone]', photo: '[photo]', play: '[play]', print: '[print]', refresh: '[refresh]', rewind: '[<<]',
    search: '[search]', send: '[send]', settings: '[settings]', share: '[share]', shoppingCart: '[cart]',
    skipNext: '[next]', skipPrevious: '[prev]', star: '[star]', starHalf: '[star]', starOff: '[star]',
    stop: '[stop]', upload: '[upload]', visibility: '[show]', visibilityOff: '[hide]', volumeDown: '[vol-]',
    volumeMute: '[mute]', volumeOff: '[mute]', volumeUp: '[vol+]', warning: '[!]'
}
const ICON_SYMBOL_MAP = {
    accountCircle: '☺', add: '+', arrowBack: '<', arrowForward: '>', attachFile: '@',
    calendarToday: '#', call: '☎', camera: '◉', check: '✓', close: '✕', delete: '✕',
    download: '↓', edit: '✎', event: '#', error: '!', fastForward: '»', favorite: '♥',
    favoriteOff: '♡', folder: '▤', help: '?', home: '⌂', info: 'i', locationOn: '⚑',
    lock: '⚿', lockOpen: '⚿', mail: '✉', menu: '≡', moreVert: '⋮', moreHoriz: '…',
    notificationsOff: '⌇', notifications: '☏', pause: '‖', payment: '$', person: '☺',
    phone: '☎', photo: '▨', play: '▶', print: '⎙', refresh: '↻', rewind: '«',
    search: '⚲', send: '➤', settings: '⚙', share: '⤴', shoppingCart: '⛁',
    skipNext: '»', skipPrevious: '«', star: '★', starHalf: '★', starOff: '☆',
    stop: '■', upload: '↑', visibility: '◉', visibilityOff: '◎', volumeDown: '◑',
    volumeMute: '◌', volumeOff: '◌', volumeUp: '◕', warning: '!'
}

function nfBuildWidgetItem(item = {}, id, components) {
    if (item.image) {
        components.push({ id, component: 'Image', url: item.image, variant: item.variant || 'header', fit: item.fit || 'cover', ...(item.description ? { description: String(item.description) } : {}) })
    } else if (item.text) {
        components.push({ id, component: 'Text', text: String(item.text), variant: item.variant || 'body' })
    } else if (item.icon || item.name) {
        const iconName = item.icon || item.name
        if (item.native) {
            components.push({ id, component: 'Icon', name: iconName })
        } else {
            const map = item.style === 'symbol' ? ICON_SYMBOL_MAP : ICON_ASCII_MAP
            const fallback = item.style === 'symbol' ? '•' : `[${iconName}]`
            components.push({ id, component: 'Text', text: map[iconName] || fallback, variant: item.variant || 'body' })
        }
    } else if (item.video) {
        components.push({ id, component: 'Video', url: item.video })
    } else if (item.audio) {
        components.push({ id, component: 'AudioPlayer', url: item.audio, ...(item.description ? { description: String(item.description) } : {}) })
    } else if (item.divider) {
        components.push({ id, component: 'Divider', axis: typeof item.divider === 'string' ? item.divider : 'horizontal' })
    } else if (item.button) {
        const textId = `${id}_text`
        components.push(
            { id, component: 'Button', child: textId, variant: item.variant || 'primary', action: { call: 'openUrl', args: { url: String(item.url || '') } } },
            { id: textId, component: 'Text', text: String(item.button), variant: 'body' }
        )
    } else if (item.input) {
        components.push({
            id, component: 'TextField',
            label: String(item.label || item.input),
            ...(item.value !== undefined ? { value: String(item.value) } : {}),
            variant: item.variant || 'shortText',
            ...(item.validationRegexp ? { validationRegexp: item.validationRegexp } : {})
        })
    } else if (item.checkbox) {
        components.push({ id, component: 'CheckBox', label: String(item.checkbox), value: !!item.value })
    } else if (item.choice) {
        components.push({
            id, component: 'ChoicePicker',
            ...(item.label ? { label: String(item.label) } : {}),
            options: item.choice.map(o => typeof o === 'string' ? { label: o, value: o } : { label: String(o.label), value: String(o.value) }),
            value: item.value ? (Array.isArray(item.value) ? item.value.map(String) : [String(item.value)]) : [],
            variant: item.variant || 'mutuallyExclusive',
            ...(item.displayStyle ? { displayStyle: item.displayStyle } : {}),
            ...(item.filterable !== undefined ? { filterable: !!item.filterable } : {})
        })
    } else if (item.slider !== undefined) {
        components.push({
            id, component: 'Slider',
            ...(item.label ? { label: String(item.label) } : {}),
            min: item.min ?? 0,
            max: item.slider,
            value: item.value ?? item.min ?? 0
        })
    } else if (item.datetime) {
        components.push({
            id, component: 'DateTimeInput',
            value: item.value !== undefined ? String(item.value) : '',
            enableDate: item.enableDate !== undefined ? !!item.enableDate : true,
            enableTime: !!item.enableTime,
            ...(item.min ? { min: String(item.min) } : {}),
            ...(item.max ? { max: String(item.max) } : {}),
            ...(item.label ? { label: String(item.label) } : {})
        })
    } else if (item.row) {
        const childIds = item.row.map((sub, j) => nfBuildWidgetItem(sub, `${id}_${j}`, components)).filter(Boolean)
        components.push({ id, component: 'Row', children: childIds, justify: item.justify || 'start', align: item.align || 'stretch' })
    } else if (item.column) {
        const childIds = item.column.map((sub, j) => nfBuildWidgetItem(sub, `${id}_${j}`, components)).filter(Boolean)
        components.push({ id, component: 'Column', children: childIds, justify: item.justify || 'start', align: item.align || 'stretch' })
    } else if (item.list) {
        const childIds = item.list.map((sub, j) => nfBuildWidgetItem(sub, `${id}_${j}`, components)).filter(Boolean)
        components.push({ id, component: 'List', children: childIds, direction: item.direction || 'vertical', align: item.align || 'stretch' })
    } else {
        return null
    }
    return id
}
function nfWidgetItemFallback(item = {}) {
    if (item.image) return '[photo]'
    if (item.text) return String(item.text)
    if (item.icon || item.name) return ICON_ASCII_MAP[item.icon || item.name] || `[${item.icon || item.name}]`
    if (item.video) return '[video]'
    if (item.audio) return '[audio]'
    if (item.button) return `${item.button}: ${item.url || ''}`
    if (item.input) return `${item.label || item.input}: ${item.value ?? ''}`
    if (item.checkbox) return `[ ] ${item.checkbox}`
    if (item.choice) return `${item.label || ''} ${(Array.isArray(item.value) ? item.value : [item.value]).filter(Boolean).join(', ')}`.trim()
    if (item.slider !== undefined) return `${item.label || 'slider'}: ${item.value ?? item.min ?? 0}/${item.slider}`
    if (item.datetime) return `${item.label || 'date'}: ${item.value || ''}`
    if (item.row) return item.row.map(nfWidgetItemFallback).filter(Boolean).join(' | ')
    if (item.column || item.list) return (item.column || item.list).map(nfWidgetItemFallback).filter(Boolean).join('\n')
    return ''
}
function nfBuildBloksWidget(widget = {}) {
    const {
        align = 'center',
        items = [],
        fallback
    } = widget
    const uuid = crypto.randomUUID()
    const components = []
    const children = items
        .map((item, i) => nfBuildWidgetItem(item, `item_${i}`, components))
        .filter(Boolean)
    components.unshift({ id: 'root', component: 'Column', justify: 'center', align, children })
    const data = JSON.stringify({
        version: 'v0.9',
        createSurface: {
            surfaceId: uuid,
            catalogId: 'https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json',
            components
        }
    })
    const autoFallback = items.map(nfWidgetItemFallback).filter(Boolean).join('\n')
    return {
        uuid,
        data,
        type: 'im_a2ui',
        fallback: fallback || autoFallback || 'Cannot load Widget A2UI'
    }
}
    let sock = Object.defineProperties(conn, {
        decodeJid: {
            value(jid) {
                if (!jid || typeof jid !== 'string') return (!nullish(jid) && jid) || null
                jid = jid.trim()
                if (jid.endsWith('@lid')) return jid
                try {
                    const decoded = jidDecode(jid)
                    if (decoded?.user && decoded?.server) {
                        jid = `${decoded.user}@${decoded.server}`
                    }
                } catch {}
                try {
                    jid = jidNormalizedUser(jid) || jid
                } catch {}
                return jid
            }
        },
        logger: {
            value: {
                ...logger,
                info: logger.info?.bind(logger),
                error: logger.error?.bind(logger),
                warn: logger.warn?.bind(logger),
                fatal: logger.fatal?.bind(logger),
                debug: logger.debug?.bind(logger),
                trace: logger.trace?.bind(logger)
            },
            enumerable: true,
            writable: true
        },
        getFile: {
            async value(PATH, saveToFile = false) {
                let res,
                    filename,
                    data
                if (Buffer.isBuffer(PATH) || Helper.isReadableStream(PATH)) data = PATH
                else if (PATH instanceof ArrayBuffer) data = PATH.toBuffer()
                else if (/^data:.*?\/.*?;base64,/i.test(PATH)) data = Buffer.from(PATH.split`,`[1], 'base64')
                else if (/^https?:\/\//.test(PATH)) {
                    res = await fetch(PATH)
                    if (!res.ok) throw new Error(`Failed to fetch ${PATH}: ${res.status} ${res.statusText}`)
                    data = Readable.fromWeb(res.body)
                } else if (fs.existsSync(PATH)) {
                    filename = PATH
                    data = fs.createReadStream(PATH)
                } else data = Buffer.alloc(0)
                let isStream = Helper.isReadableStream(data)
                if (!isStream || Buffer.isBuffer(data)) {
                    if (!Buffer.isBuffer(data)) throw new TypeError('Converting buffer to stream, but data have type' + typeof data, data)
                    data = toReadable(data)
                    isStream = true
                }
                const detected = await fileTypeStream(data)
                const streamWithType = detected || data
                const fileMime = detected?.fileType?.mime || 'application/octet-stream'
                const fileExt = detected?.fileType?.ext || 'bin'
                if (data && saveToFile && !filename) {
                    filename = path.join(getTmpDir(), `${Date.now()}.${fileExt}`)
                    await Helper.saveStreamToFile(data, filename)
                }
                return {
                    res,
                    filename,
                    mime: fileMime,
                    ext: fileExt,
                    data: streamWithType,
                    async toBuffer() {
                        const buffers = []
                        for await (const chunk of streamWithType) buffers.push(chunk)
                        return Buffer.concat(buffers)
                    },
                    async clear() {
                        streamWithType.destroy()
                        if (filename) await fs.promises.unlink(filename)
                    }
                }
            },
            enumerable: true,
            writable: true,
        },
        sendFile: {
            async value(jid, path, filename = '', caption = '', quoted, ptt = false, options = {}) {
                const file = await conn.getFile(path)
                let mtype = '',
                    stream = file.data,
                    mimetype = options.mimetype || file.mime,
                    convert
                const opt = {}
                if (quoted) opt.quoted = quoted
                if (!file.ext === '.bin') options.asDocument = true
                if (/webp/.test(file.mime) || (/image/.test(file.mime) && options.asSticker)) mtype = 'sticker'
                else if (/image/.test(file.mime) || (/webp/.test(file.mime) && options.asImage)) mtype = 'image'
                else if (/video/.test(file.mime)) mtype = 'video'
                else if (/audio/.test(file.mime)) (
                    convert = await toAudio(stream, file.ext),
                    stream = convert.data,
                    mtype = 'audio',
                    mimetype = options.mimetype || 'audio/ogg; codecs=opus'
                )
                else mtype = 'document'
                if (options.asDocument) mtype = 'document'
                delete options.asSticker
                delete options.asLocation
                delete options.asVideo
                delete options.asDocument
                delete options.asImage
                let message = {
                    ...options,
                    caption,
                    ptt,
                    [mtype]: { stream },
                    mimetype,
                    fileName: filename || ''
                }
                let error = false
                let retryFile
                try {
                    return await conn.sendMessage(jid, message, { ...opt, ...options })
                } catch {
                    try {
                        retryFile = await conn.getFile(path)
                        let retryStream = retryFile.data
                        if (mtype === 'audio') {
                            const retryConvert = await toAudio(retryStream, retryFile.ext)
                            retryStream = retryConvert.data
                            convert = retryConvert
                        }
                        return await conn.sendMessage(jid, { ...message, [mtype]: { stream: retryStream } }, { ...opt, ...options })
                    } catch (e2) {
                        error = e2
                    }
                } finally {
                    file.clear()
                    if (retryFile) retryFile.clear()
                    if (convert) convert.clear()
                    if (error) throw error
                }
            },
            enumerable: true,
            writable: true,
        },
        sendProduct: {
            async value(jid, media, title = '', description = '', quoted, options = {}) {
                const {
                    businessOwnerJid = this.user?.jid || conn.user?.jid,
                    productId = String(Date.now()),
                    currencyCode,
                    priceAmount1000,
                    retailerId,
                    url,
                    salePriceAmount1000,
                    ...rest
                } = options || {}
                const items = Array.isArray(media) ? media : [media]
                if (!items.length) throw new TypeError('conn.sendProduct requires at least one media item')
                const productImageCount = items.length
                const results = []
                for (const item of items) {
                    const file = await conn.getFile(item)
                    let buffer
                    try {
                        buffer = await file.toBuffer()
                        const { imageMessage } = await prepareWAMessageMedia(
                            { image: buffer },
                            { upload: conn.waUploadToServer }
                        )
                        const content = {
                            productMessage: {
                                product: {
                                    productImage: imageMessage,
                                    productId: String(productId),
                                    title,
                                    description,
                                    productImageCount,
                                    ...(currencyCode ? { currencyCode } : {}),
                                    ...(priceAmount1000 != null ? { priceAmount1000: String(priceAmount1000) } : {}),
                                    ...(retailerId ? { retailerId } : {}),
                                    ...(url ? { url } : {}),
                                    ...(salePriceAmount1000 != null ? { salePriceAmount1000: String(salePriceAmount1000) } : {}),
                                },
                                businessOwnerJid,
                                ...rest,
                            }
                        }
                        results.push(await conn.relayMessage(jid, content, { ...(quoted ? { quoted } : {}), ...pickHidden(options) }))
                    } finally {
                        file.clear()
                    }
                }
                return Array.isArray(media) ? results : results[0]
            },
            enumerable: true,
            writable: true,
        },
        sendSticker: {
            async value(jid, img, options = {}, quoted, { sound } = {}) {
                const isOptions = options && typeof options === 'object' && !Buffer.isBuffer(options)
                const {
                    packname = '',
                    author = '',
                    categories = [''],
                    extra = {},
                    url = false,
                    ...rest
                } = isOptions ? options : {}
                const opt = isOptions ? rest : {}
                if (sound && Buffer.isBuffer(img)) {
                    let opus = null
                    if (typeof sound === 'string') {
                        try {
                            const res = await fetch(sound, { signal: AbortSignal.timeout(25000) })
                            if (res.ok) opus = await audioToOpus(Buffer.from(await res.arrayBuffer()))
                        } catch {}
                    } else if (Buffer.isBuffer(sound)) {
                        opus = sound
                    }
                    if (opus) {
                        try {
                            const webp = await stickerAddExif(await stickerConvert(img), packname, author)
                            const isAnimated = webp.subarray(12, 16).toString() === 'VP8X' && (webp[20] & 0x02) !== 0
                            const [stickerMedia, audioMedia] = await Promise.all([
                                prepareWAMessageMedia({ sticker: webp }, { upload: conn.waUploadToServer }),
                                prepareWAMessageMedia({ audio: opus, mimetype: 'audio/ogg; codecs=opus', ptt: true }, { upload: conn.waUploadToServer })
                            ])
                            const stickerMsg = stickerMedia.stickerMessage
                            stickerMsg.isAnimated = isAnimated
                            stickerMsg.stickerSentTs = Date.now()
                            stickerMsg.audioMessage = audioMedia.audioMessage
                            const msg = generateWAMessageFromContent(jid, { stickerMessage: stickerMsg }, { quoted, userJid: conn.user.id })
                            await fs.promises.mkdir(getTmpDir(), { recursive: true })
                            await fs.promises.writeFile(stickerAudioPath(msg.key.id), opus)
                            return await conn.relayMessage(jid, msg.message, { messageId: msg.key.id })
                        } catch {}
                    }
                }
                const webpBuffer = await stickerConvert(img, url, categories)
                const sticker = await stickerAddExif(webpBuffer, packname, author, categories, extra)
                return await conn.sendMessage(jid, { sticker, ...opt }, { quoted, ...opt })
            },
            enumerable: true,
            writable: true,
        },
        stickerSoundUrl: {
            async value(media, quoted) {
                const fromQuoted = quoted ? await quotedAudioOpus(conn, quoted).catch(() => null) : null
                const opus = fromQuoted || (Buffer.isBuffer(media) ? await audioToOpus(media) : null)
                if (!opus) return null
                const upload = global.scraper?.upload?.default
                if (typeof upload !== 'function') return null
                const url = await upload(opus, 'sound.ogg').catch(() => null)
                return typeof url === 'string' && url ? url : null
            },
            enumerable: true,
            writable: true,
        },
        resize: {
            async value(buffer, width, height, options = {}) {
                return jimp.resize(await toImageBuffer(buffer), width, height, { out: 'png', ...options })
            },
        },
        crop: {
            async value(buffer, left, top, width, height) {
                return jimp.extract(await toImageBuffer(buffer), { left, top, width, height }, 'jpeg')
            },
        },
        sendContact: {
            async value(jid, data, quoted, options) {
                if (!Array.isArray(data[0]) && typeof data[0] === 'string') data = [data]
                let contacts = []
                for (let [number, name] of data) {
                    number = number.replace(/[^0-9]/g, '')
                    let njid = number + '@s.whatsapp.net'
                    let biz = await conn.getBusinessProfile(njid) || {}
                    let vcard = `
BEGIN:VCARD
VERSION:3.0
N:;${name.replace(/\n/g, '\\n')};;;
FN:${name.replace(/\n/g, '\\n')}
ORG:
item1.TEL;waid=${number}:${formatIntlNumber(number)}
item1.X-ABLabel:Mobile${biz.description ? `
item2.EMAIL;type=INTERNET:${(biz.email || '').replace(/\n/g, '\\n')}
item2.X-ABLabel:Email
PHOTO;BASE64:${(await conn.getFile(await conn.profilePictureUrl(njid)).catch(_ => ({})) || {}).number?.toString('base64')}
X-WA-BIZ-NAME:${(Connection.store.getContact(njid)?.vname || conn.getName(njid) || name).replace(/\n/, '\\n')}
X-WA-BIZ-DESCRIPTION:${biz.description.replace(/\n/g, '\\n')}
` : ''}
END:VCARD
        `.trim()
                    contacts.push({ vcard, displayName: name })
                }
                return await conn.sendMessage(jid, {
                    ...options,
                    contacts: {
                        ...options,
                        displayName: (contacts.length >= 2 ? `${contacts.length} contacts` : contacts[0].displayName) || null,
                        contacts,
                    }
                }, { quoted, ...options })
            },
            enumerable: true,
            writable: true,
        },
        sendArrayContact: { async value(jid, data, quoted, options) {
        let contacts = []
        for (let [number, , phone, email] of data) {
            number = number.replace(/[^0-9]/g, '')
            let njid = number + '@s.whatsapp.net'
            let name = db.data.users[njid] ? db.data.users[njid].name : conn.getName(njid)
            let biz = await conn.getBusinessProfile(njid) || {}
            let vcard = `
BEGIN:VCARD
VERSION:3.0
FN:${name.replace(/\n/g, '\\n')}
ORG:
item1.TEL;waid=${number}:${formatIntlNumber(number)}
item1.X-ABLabel:📌 ${phone}
item2.EMAIL;type=INTERNET:${email}
item2.X-ABLabel:✉️ Email
X-WA-BIZ-DESCRIPTION:${(biz.description || '').replace(/\n/g, '\\n')}
X-WA-BIZ-NAME:${name.replace(/\n/g, '\\n')}
END:VCARD
`.trim()
            contacts.push({ vcard, displayName: name })
        }
        return await conn.sendMessage(jid, {
            contacts: {
                 ...options,
                displayName: (contacts.length > 1 ? `${contacts.length} contacts` : contacts[0].displayName) || null,
                contacts,
            },
        }, { quoted, ...options, ephemeralExpiration: global.ephemeral })
    }
    },
        reply: {
            value(jid, text = '', quoted, options) {
                return Buffer.isBuffer(text) ? conn.sendFile(jid, text, 'file', '', quoted, false, options) : conn.sendMessage(jid, { ...options, text, mentions: conn.parseMention(text) }, { quoted, ...options })
            },
            writable: true,
        },
        react: {
            async value(jid, text = '', key) {
                const sticker = Buffer.isBuffer(text)
                    ? text
                    : text && typeof text === 'object' && text.sticker !== undefined && text.sticker !== null
                        ? text.sticker
                        : null
                if (sticker === null) return conn.sendMessage(jid, { react: { text, key } })
                if (!key) throw new Error('react: message key is required')
                const webp = await ensureStickerIsWebp(await resolveStickerToBuffer(sticker))
                const media = await prepareWAMessageMedia({ sticker: webp }, { upload: conn.waUploadToServer })
                return conn.relayMessage(jid, {
                    ...media,
                    messageContextInfo: {
                        messageSecret: crypto.randomBytes(32),
                        messageAssociation: {
                            associationType: 11,
                            parentMessageKey: key,
                        },
                    },
                }, { additionalAttributes: {} })
            },
        },
        sendLocation: {
            async value(jid, buffer, title = '', address = '', quoted, options) {
                let jpegThumbnail = null
                if (buffer) {
                    const raw = typeof buffer === 'string'
                        ? Buffer.from(await fetch(buffer).then(r => r.arrayBuffer()))
                        : buffer
                    jpegThumbnail = (await conn.resize(raw, 300, 300)).toString('base64')
                }
                return conn.relayMessage(jid, {
                    locationMessage: {
                        degreesLatitude: 0,
                        degreesLongitude: 0,
                        name: title,
                        address,
                        ...(jpegThumbnail && { jpegThumbnail }),
                    },
                }, { quoted, ...options })
            },
            enumerable: true,
            writable: true,
        },
       sendFooter: {
       	value(jid, text, footer, options) {
           return conn.relayMessage(jid, { interactiveMessage:{
                body : { text: text },
                footer : { text : footer },
                nativeFlowMessage : { messageParamsJson : ""},
                contextInfo: {
                groupMentions: [],
                    businessMessageForwardInfo: {
                    businessOwnerJid:conn.user.jid
                },
            }
        }
        }, pickHidden(options))
 }
},
        sendUrlPreview: {
        async value(jid, image, text, title, description, preview = 0, quoted, options = {}) {
            const normalizePreviewType = (v) => {
                if (typeof v === 'string') {
                    const upper = v.trim().toUpperCase()
                    return upper || undefined
                }
                if (typeof v === 'number' && !Number.isNaN(v)) {
                    return v
                }
                return undefined
            }
            let previewType = 0
            let highQuality = false
            if (typeof preview === 'string' || typeof preview === 'number') {
                previewType = normalizePreviewType(preview) ?? previewType
            } else if (typeof preview === 'boolean') {
                highQuality = preview
            } else if (Array.isArray(preview)) {
                for (const v of preview) {
                    if (typeof v === 'string' || typeof v === 'number') {
                        const normalized = normalizePreviewType(v)
                        if (normalized !== undefined) previewType = normalized
                    } else if (typeof v === 'boolean') {
                        highQuality = v
                    }
                }
            } else if (preview && typeof preview === 'object') {
                if (typeof preview.type === 'string' || typeof preview.type === 'number') {
                    const normalized = normalizePreviewType(preview.type)
                    if (normalized !== undefined) previewType = normalized
                }
                if (typeof preview.highQuality === 'boolean') highQuality = preview.highQuality
            }
            const urlRegex = /(https?:\/\/[^\s]+)/i
            const matchedText = options.matchedText || (text.match(urlRegex)?.[0]) || text
            let imageSource
            if (Buffer.isBuffer(image)) {
                imageSource = image
            } else if (typeof image === 'string') {
                if (/^https?:\/\//i.test(image)) {
                    const res = await fetch(image)
                    imageSource = Buffer.from(await res.arrayBuffer())
                } else {
                    imageSource = fs.readFileSync(image)
                }
            } else {
                imageSource = image
            }
            let jpegThumbnail
            let thumbWidth, thumbHeight
            try {
                const img = await jimp.read(imageSource)
                thumbWidth = img.width
                thumbHeight = img.height
                const thumb = img.clone().resize(32, Math.round(32 * img.height / img.width))
                jpegThumbnail = await thumb.getBuffer('image/jpeg', { quality: 50 })
            } catch {}
            const { imageMessage } = await prepareWAMessageMedia({
                image: imageSource,
                ...(jpegThumbnail && { jpegThumbnail }),
                ...(thumbWidth && thumbHeight && { width: thumbWidth, height: thumbHeight })
            }, {
                upload: conn.waUploadToServer,
                mediaTypeOverride: 'thumbnail-link'
            })
            return conn.sendMessage(jid, {
                text,
                linkPreview: {
                    'matched-text': matchedText,
                    title,
                    description,
                    previewType,
                    jpegThumbnail: imageMessage?.jpegThumbnail,
                    ...(highQuality ? { highQualityThumbnail: imageMessage } : {}),
                    ...options
                },
                contextInfo: {
                    ...(options.contextInfo || {})
                }
            }, { quoted })
        }
},
        sendPoll: {
            async value(jid, title, choices, quoted, options = {}) {
                const name = String(title || '').trim()
                if (!name) throw new Error('sendPoll needs a poll title as the second argument')
                const list = Array.isArray(choices) ? choices : []
                const withImages = list.length > 0 && list.every(choice => Array.isArray(choice))
                const textOnly = list.length > 0 && list.every(choice => typeof choice === 'string')
                if (!withImages && !textOnly) throw new Error('sendPoll choices must be all strings or all [label, image] pairs')
                if (list.length < 2 || list.length > 12) throw new Error('a poll needs between 2 and 12 choices')
                const labels = withImages ? list.map(choice => String(choice[0] ?? '')) : list.map(choice => String(choice))
                if (labels.some(label => !label.trim())) throw new Error('every poll choice needs a label')
                const quiz = options.quiz === true
                const correct = quiz ? (typeof options.correctAnswer === 'number' ? labels[options.correctAnswer] : String(options.correctAnswer ?? '')) : null
                if (quiz && !labels.includes(correct)) throw new Error('quiz polls need options.correctAnswer set to one of the choice labels or its index')
                const selectable = quiz ? 1 : Math.min(Math.max(Number(options.selectableCount ?? 1) || 0, 0), labels.length)
                const readImage = async source => {
                    if (Buffer.isBuffer(source)) return source
                    const file = await conn.getFile(source)
                    const parts = []
                    for await (const chunk of file.data) parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
                    const buffer = Buffer.concat(parts)
                    if (!buffer.length) throw new Error(`could not read the poll image: ${String(source).slice(0, 120)}`)
                    return buffer
                }
                const images = withImages ? await Promise.all(list.map(choice => readImage(choice[1]))) : null
                const hashes = images ? images.map(image => crypto.createHash('sha256').update(image).digest()) : null
                const poll = await conn.sendMessage(jid, {
                    poll: {
                        name,
                        values: labels,
                        selectableCount: selectable,
                        ...(options.hideVoter === true ? { hideVoter: true } : {}),
                        ...(quiz ? { pollType: 1, correctAnswer: correct } : {}),
                        ...(options.addOptions === true ? { addOptions: true } : {}),
                        ...(options.endTime !== undefined && options.endTime !== null ? { endTime: options.endTime } : {}),
                        ...(withImages ? { contentType: 'IMAGE', optionImageHashes: hashes } : {})
                    }
                }, { quoted, onlyShowTo: options.onlyShowTo })
                if (withImages) {
                    for (let i = 0; i < images.length; i++) {
                        await conn.sendMessage(jid, { image: images[i], caption: labels[i], association: { type: 'MEDIA_POLL', parent: poll } })
                    }
                }
                return poll
            },
        },
        sendButton: {
        async value (jid, opts = {}, quoted, options) {
        if (opts.template !== undefined && opts.template !== null) return sendButtonTemplate(conn, jid, opts, quoted, options)
        if (opts.nativeFlow || opts.cards || opts.image || opts.video || opts.document || opts.location || opts.caption || (opts.text && !opts.body && !opts.buttons)) {
            const buildAdditionalNodes = () => [{
                tag: 'biz',
                attrs: {},
                content: [{
                    tag: 'interactive',
                    attrs: { type: 'native_flow', v: '1' },
                    content: [{ tag: 'native_flow', attrs: { name: 'mixed', v: '9' } }]
                }]
            }]
            const safeQuoted = (quoted && quoted.message)
                ? { ...quoted, key: { fromMe: false, id: quoted.key?.id || 'BAE5' + Math.random().toString(16).slice(2, 10).toUpperCase(), ...(quoted.key || {}) } }
                : undefined
            const buildContextInfo = (base = {}) => {
                const ctx = {
                    mentionedJid: opts.mentions || [],
                    groupMentions: [],
                    statusAttributions: [],
                    ...base
                }
                if (safeQuoted) {
                    ctx.stanzaId = safeQuoted.key.id
                    ctx.participant = jidNormalizedUser(safeQuoted.key.participant || safeQuoted.key.remoteJid || jid)
                    ctx.quotedMessage = safeQuoted.message
                }
                return ctx
            }
            const genMessageId = () => options?.messageId || 'BAE5' + crypto.randomBytes(8).toString('hex').toUpperCase()
            if (Array.isArray(opts.cards) && opts.cards.length) {
                const cards = []
                for (const card of opts.cards) {
                    const interactive = await nfBuildInteractive(card)
                    cards.push({ ...interactive, footer: { text: String(card.footer || opts.footer || '') } })
                }
                const content = {
                    interactiveMessage: {
                        body: { text: String(opts.text || opts.caption || opts.body || '') },
                        footer: { text: String(opts.footer || '') },
                        carouselMessage: { cards },
                        contextInfo: buildContextInfo()
                    }
                }
                const additionalNodes = buildAdditionalNodes()
                const messageId = genMessageId()
                await conn.relayMessage(jid, content, { messageId, additionalNodes, ...(options || {}) })
                return { key: { remoteJid: jid, fromMe: true, id: messageId }, message: content }
            }
            const interactive = await nfBuildInteractive(opts)
            const content = {
                interactiveMessage: {
                    ...interactive,
                    contextInfo: buildContextInfo(interactive.contextInfo || {}),
                    ...(opts.interactiveAsTemplate ? { interactiveAsTemplate: true } : {}),
                    ...(opts.widget ? { bloksWidget: nfBuildBloksWidget(opts.widget) } : {})
                }
            }
            const additionalNodes = buildAdditionalNodes()
            const messageId = genMessageId()
            try {
                await conn.relayMessage(jid, content, { messageId, additionalNodes, ...(options || {}) })
            } catch (e) {
                throw new Error(`sendButton (native flow) relayMessage failed: ${e?.message || e?.toString?.() || JSON.stringify(e) || 'unknown error'}`)
            }
            return { key: { remoteJid: jid, fromMe: true, id: messageId }, message: content }
        }
        const { head = '', body = '', footer = '', buttons = [], sections = [], copy = [], url = [], order = ['list', 'button', 'copy', 'url'], attachment = null, type = null } = opts
        const hasButtons    = buttons.length > 0
        const hasSections   = sections.length > 0
        const hasCopy       = copy.length > 0
        const hasUrl        = url.length > 0
        const hasAttachment = !!attachment
        const isMultiSections = hasSections && Array.isArray(sections[0]) && (
        typeof sections[0][0] === 'string' || Array.isArray(sections[0][0])
        )
        let parsedButtons = []
        if (isMultiSections) {
        parsedButtons = sections.map((item) => {
            let title = ' '
            let sectionList = []
            if (typeof item[0] === 'string') {
                title = item[0]
                sectionList = item[1]
            } else {
                sectionList = item
            }
            return {
                name: 'single_select',
                buttonParamsJson: JSON.stringify({ title, sections: sectionList })
            }
        })
        } else if (hasSections) {
        let parsedSections = []
        let selectTitle = ' '
        if (typeof sections[0] === 'string') {
            selectTitle = sections[0]
            parsedSections = sections[1]
        } else {
            parsedSections = sections
        }
        parsedButtons = [{
            name: 'single_select',
            buttonParamsJson: JSON.stringify({ title: selectTitle, sections: parsedSections })
        }]
        }
        const quickButtons = hasButtons
        ? buttons.map(([display_text, id]) => ({
            name: 'quick_reply',
            buttonParamsJson: JSON.stringify({ display_text, id })
        }))
        : []
        const copyButtons = hasCopy
        ? copy.map(([display_text, copy_code]) => ({
            name: 'cta_copy',
            buttonParamsJson: JSON.stringify({ display_text, copy_code })
        }))
        : []
        const urlButtons = hasUrl
        ? url.map(([display_text, url_link, merchant_url]) => ({
            name: 'cta_url',
            buttonParamsJson: JSON.stringify({
                display_text,
                url: url_link,
                merchant_url: merchant_url ?? url_link
            })
        }))
        : []
        const buttonGroups = {
        list:   parsedButtons,
        button: quickButtons,
        copy:   copyButtons,
        url:    urlButtons
        }
        const mappedButtons = order
        .filter(key => key in buttonGroups)
        .flatMap(key => buttonGroups[key])
        const additionalNodes = [{
        tag: 'biz',
        attrs: {},
        content: [{
            tag: 'interactive',
            attrs: { type: 'native_flow', v: '1' },
            content: [{ tag: 'native_flow', attrs: { name: 'mixed', v: '9' } }]
        }]
        }]
        let typeKey   = null
        let typeExtra = null
        if (Array.isArray(type)) {
        typeKey   = type[0]
        typeExtra = Array.isArray(type[1]) ? type[1] : null
        } else if (typeof type === 'string') {
        typeKey = type
        }
        const isLocation = typeKey === 'location'
        const isDocument = typeKey === 'document'
        let header = {}
        if (isLocation) {
        const locName    = typeExtra?.[0] ?? ''
        const locAddress = typeExtra?.[1] ?? ''
        const thumb = hasAttachment
            ? await conn.resize(
                Buffer.isBuffer(attachment) ? attachment : await fetch(attachment).then(r => r.arrayBuffer()).then(Buffer.from),
                LOCATION_THUMB_WIDTH, LOCATION_THUMB_HEIGHT, { fit: 'cover' }
            )
            : null
        header = {
            hasMediaAttachment: true,
            locationMessage: {
                degreesLatitude: 0,
                degreesLongitude: 0,
                name: locName,
                address: locAddress,
                ...(thumb && { jpegThumbnail: thumb.toString('base64') })
            }
        }
        } else if (hasAttachment) {
        if (isDocument) {
            const fileName = typeExtra?.[0] ?? ''
            let   mimetype = typeExtra?.[1] ?? null
            const buffer = Buffer.isBuffer(attachment)
                ? attachment
                : await fetch(attachment).then(r => r.arrayBuffer()).then(Buffer.from)
            if (!mimetype) {
                try {
                    const meta = jimp.metadata(buffer)
                    mimetype = meta.format ? `image/${meta.format}` : 'application/octet-stream'
                } catch {
                    mimetype = 'application/octet-stream'
                }
            }
            const thumb = await conn.resize(buffer, 300, 300)
            const media = await prepareWAMessageMedia(
                { document: buffer },
                { upload: conn.waUploadToServer }
            )
            header = {
                title: head,
                hasMediaAttachment: true,
                documentMessage: {
                    ...media.documentMessage,
                    mimetype,
                    jpegThumbnail: thumb.toString('base64'),
                    fileLength: '99999999999999',
                    ...(fileName && { fileName })
                }
            }
        } else {
            let resolvedType = typeKey
            if (!resolvedType) {
                try {
                    const buffer = Buffer.isBuffer(attachment)
                        ? attachment
                        : await fetch(attachment).then(r => r.arrayBuffer()).then(Buffer.from)
                    const hex = buffer.slice(0, 12).toString('hex')
                    const isVideo = (hex.startsWith('000000') && (hex.includes('66747970') || hex.includes('6d6f6f76') || hex.includes('6d646174')))
                        || buffer.slice(0, 4).toString() === 'RIFF'
                        || buffer.slice(0, 4).toString('hex') === '1a45dfa3'
                    if (isVideo) {
                        resolvedType = 'video'
                    } else {
                        jimp.metadata(buffer)
                        resolvedType = 'image'
                    }
                } catch {
                    const url = typeof attachment === 'string' ? attachment : ''
                    const videoExt = /\.(mp4|mkv|avi|mov|webm)$/i
                    resolvedType = videoExt.test(url) ? 'video' : 'document'
                }
            }
            const media = await prepareWAMessageMedia(
                { [resolvedType]: Buffer.isBuffer(attachment) ? attachment : { url: attachment } },
                { upload: conn.waUploadToServer }
            )
            header = { title: head, hasMediaAttachment: true, ...media }
        }
        } else {
        header = { title: head, subtitle: head, hasMediaAttachment: false }
        }
        return conn.relayMessage(jid, {
        interactiveMessage: {
            header,
            body:   { text: body },
            footer: { text: footer },
            nativeFlowMessage: { buttons: mappedButtons },
            contextInfo: {
                mentionedJid: [],
                groupMentions: [],
                statusAttributions: []
            }
        }
        }, { quoted, additionalNodes, ...pickHidden(options) })
}
},
        aiRich: {
            value() {
                const state = {
                    title: '',
                    subtitle: '',
                    body: '',
                    footer: '',
                    contextInfo: {},
                    extraPayload: {},
                    submessages: [],
                    sections: [],
                    richResponseSources: [],
                    embeddedScreens: [],
                    lastMessageKey: undefined,
                }
                function extractIE(text, { extract = true, hyperlink = true, citation = true, latex = true } = {}) {
                    if (!extract) {
                        return {
                            text,
                            ie: [],
                            inline_entities: [],
                        }
                    }
                    const createIE = (type, ie) => {
                        if (type == 'hyperlink') {
                            return {
                                key: ie.key,
                                metadata: {
                                    display_name: ie.text,
                                    is_trusted: ie.is_trusted,
                                    url: ie.url,
                                    __typename: 'GenAIInlineLinkItem',
                                },
                            }
                        }
                        if (type == 'citation') {
                            return {
                                key: ie.key,
                                metadata: {
                                    reference_id: ie.reference_id,
                                    reference_url: ie.url,
                                    reference_title: ie.url,
                                    reference_display_name: ie.url,
                                    sources: [],
                                    __typename: 'GenAISearchCitationItem',
                                },
                            }
                        }
                        if (type == 'latex') {
                            return {
                                key: ie.key,
                                metadata: {
                                    latex_expression: ie.text,
                                    latex_image: {
                                        url: ie.url,
                                        width: Number(ie.width) || 100,
                                        height: Number(ie.height) || 100,
                                    },
                                    font_height: Number(ie.font_height) || 83.333333333333,
                                    padding: Number(ie.padding) || 15,
                                    __typename: 'GenAILatexItem',
                                },
                            }
                        }
                    }
                    let ie = []
                    let inline_entities = []
                    let result = ''
                    let last = 0
                    let citation_index = 1
                    let hyperlink_index = 0
                    let latex_index = 0
                    let stack = []
                    for (let i = 0; i < text.length; i++) {
                        if (text[i] == '[' && text[i - 1] != '\\') {
                            stack.push(i)
                        } else if (text[i] == ']' && (text[i + 1] == '(' || text[i + 1] == '<')) {
                            let start = stack.pop()
                            if (start == null) continue
                            let open = text[i + 1]
                            let close = open == '(' ? ')' : '>'
                            let type = open == '(' ? 'link' : 'latex'
                            let end = i + 2
                            let depth = 1
                            while (end < text.length && depth) {
                                if (text[end] == open && text[end - 1] != '\\') depth++
                                else if (text[end] == close && text[end - 1] != '\\') depth--
                                end++
                            }
                            if (depth) continue
                            let raw = text.slice(start + 1, i).trim()
                            let url = text.slice(i + 2, end - 1).trim()
                            let key
                            let tag
                            let data
                            if (type == 'latex') {
                                if (!latex) continue
                                let [txt = '', width = null, height = null, font_height = null, padding = null] = raw.split('|')
                                key = `_LATEX_${latex_index++}`
                                tag = `{{${key}}}${txt || 'image'}{{/${key}}}`
                                data = {
                                    type: 'latex',
                                    ie: {
                                        key,
                                        text: txt,
                                        url,
                                        width,
                                        height,
                                        font_height,
                                        padding,
                                    },
                                }
                            } else if (raw) {
                                if (!hyperlink) continue
                                const trusted = !url.startsWith('!')
                                if (!trusted) {
                                    url = url.slice(1)
                                }
                                key = `_HYPERLINK_${hyperlink_index++}`
                                tag = `{{${key}}}${url}{{/${key}}}`
                                data = {
                                    type: 'hyperlink',
                                    ie: {
                                        key,
                                        text: raw,
                                        url,
                                        is_trusted: trusted,
                                    },
                                }
                            } else {
                                if (!citation) continue
                                key = `_CITATION_${citation_index - 1}`
                                tag = `{{${key}}}${url}{{/${key}}}`
                                data = {
                                    type: 'citation',
                                    ie: {
                                        reference_id: citation_index++,
                                        key,
                                        text: '',
                                        url,
                                    },
                                }
                            }
                            result += text.slice(last, start) + tag
                            last = end
                            ie.push(data)
                            const entity = createIE(data.type, data.ie)
                            if (entity) {
                                inline_entities.push(entity)
                            }
                            i = end - 1
                        }
                    }
                    result += text.slice(last)
                    return {
                        text: result,
                        ie,
                        inline_entities,
                    }
                }
                async function waitAllPromises(input) {
                    const isPromise = (v) => v && typeof v.then === 'function'
                    const isObject = (v) => v && typeof v === 'object'
                    const deep = async (v) => {
                        if (isPromise(v)) return deep(await v)
                        if (Array.isArray(v)) return Promise.all(v.map(deep))
                        if (isObject(v)) {
                            const entries = await Promise.all(Object.entries(v).map(async ([k, val]) => [k, await deep(val)]))
                            return Object.fromEntries(entries)
                        }
                        return v
                    }
                    return deep(await input)
                }
                async function fetchBuffer(url, options = {}, { silent = true } = {}) {
                    try {
                        let response = await fetch(url, options)
                        if (!response.ok) throw Error(`HTTP ${response.status}`)
                        return Buffer.from(await response.arrayBuffer())
                    } catch (error) {
                        if (silent) return Buffer.alloc(0)
                        throw error
                    }
                }
                async function toUrl(path, mediaType = 'document') {
                    if (!path) throw new Error('Url or buffer needed')
                    const media = await prepareWAMessageMedia(
                        {
                            [mediaType]: Buffer.isBuffer(path) ? path : { url: path },
                        },
                        {
                            upload: conn.waUploadToServer,
                            jid: '@newsletter',
                        }
                    )
                    return Object.values(media)[0]?.url
                }
                async function resolveMedia(media, mediaType = 'image', { resolveUrl = false, resolveWAUrl = false, result = 'url', resize = false, width = 300, height = 300 } = {}) {
                    const isUrl = (str) => /^https?:\/\/.+/i.test(str)
                    const isWAUrl = (str) => /^https?:\/\/[^/]*\.whatsapp\.net\//i.test(str)
                    if (Array.isArray(media)) {
                        return Promise.all(
                            media.map((item) =>
                                resolveMedia(item, mediaType, {
                                    resolveUrl,
                                    resolveWAUrl,
                                    result,
                                    resize,
                                    width,
                                    height,
                                })
                            )
                        )
                    }
                    if (typeof media === 'string' && isUrl(media)) {
                        if (isWAUrl(media) ? resolveWAUrl : resolveUrl) {
                            media = await fetchBuffer(media, {}, { silent: true })
                        } else if (!resolveUrl) {
                            if (result === 'url') return media
                            media = await fetchBuffer(media, {}, { silent: true })
                        }
                    }
                    if (typeof media === 'string' && !isUrl(media)) {
                        media = Buffer.from(media, 'base64')
                    }
                    if (!Buffer.isBuffer(media) || !media.length) {
                        return
                    }
                    if (resize && Buffer.isBuffer(media)) {
                        media = await jimp.resize(media, width, height, { fit: 'cover', position: 'center', background: { r: 0, g: 0, b: 0, alpha: 0 }, out: 'png' })
                    }
                    if (result === 'buffer') {
                        return media
                    }
                    if (result === 'base64') {
                        return media.toString('base64')
                    }
                    return toUrl(media, mediaType)
                }
                function getMp4Duration(buffer, { silent = true } = {}) {
                    try {
                        if (!Buffer.isBuffer(buffer) || buffer.length < 8) {
                            if (silent) return 0
                            throw new Error('Invalid buffer')
                        }
                        let offset = 0
                        while (offset < buffer.length - 8) {
                            const size = buffer.readUInt32BE(offset)
                            if (size < 8 || offset + size > buffer.length) {
                                if (silent) return 0
                                throw new Error('Invalid atom size')
                            }
                            const type = buffer.toString('ascii', offset + 4, offset + 8)
                            if (type === 'moov') {
                                let moovOffset = offset + 8
                                const moovEnd = offset + size
                                while (moovOffset < moovEnd - 8) {
                                    const childSize = buffer.readUInt32BE(moovOffset)
                                    if (childSize < 8 || moovOffset + childSize > moovEnd) {
                                        if (silent) return 0
                                        throw new Error('Invalid child atom size')
                                    }
                                    const childType = buffer.toString('ascii', moovOffset + 4, moovOffset + 8)
                                    if (childType === 'mvhd') {
                                        const version = buffer.readUInt8(moovOffset + 8)
                                        if (version === 0) {
                                            const timescale = buffer.readUInt32BE(moovOffset + 20)
                                            const duration = buffer.readUInt32BE(moovOffset + 24)
                                            if (!timescale) {
                                                if (silent) return 0
                                                throw new Error('Invalid timescale')
                                            }
                                            return duration / timescale
                                        }
                                        if (version === 1) {
                                            const timescale = buffer.readUInt32BE(moovOffset + 32)
                                            const duration = Number(buffer.readBigUInt64BE(moovOffset + 36))
                                            if (!timescale) {
                                                if (silent) return 0
                                                throw new Error('Invalid timescale')
                                            }
                                            return duration / timescale
                                        }
                                    }
                                    moovOffset += childSize
                                }
                            }
                            offset += size
                        }
                        if (silent) return 0
                        throw new Error('No mvhd found!')
                    } catch (err) {
                        if (silent) return 0
                        throw err
                    }
                }
                function getMp4Preview(videoBuffer, { time, result = 'buffer', resize = true, width = 300, height = 300, silent = true } = {}) {
                    return new Promise((resolve, reject) => {
                        const fail = (err) => {
                            if (silent) {
                                return resolve(result === 'base64' ? '' : Buffer.alloc(0))
                            }
                            return reject(err)
                        }
                        ;(async () => {
                            try {
                                if (!Buffer.isBuffer(videoBuffer) || !videoBuffer.length) {
                                    return fail(new Error('videoBuffer is invalid or empty'))
                                }
                                if (path.isAbsolute(FFMPEG_PATH) && !fs.existsSync(FFMPEG_PATH)) {
                                    return fail(new Error(`ffmpeg is not available (video preview feature is unavailable): Binary not found at ${FFMPEG_PATH}`))
                                }
                                time ??= Math.min(getMp4Duration(videoBuffer) * 0.2, 10)
                                const chunks = []
                                const stderrChunks = []
                                const proc = spawn(FFMPEG_PATH, ['-i', 'pipe:0', '-ss', String(time), '-vframes', '1', '-vcodec', 'png', '-f', 'image2pipe', 'pipe:1'])
                                proc.stdout.on('data', (chunk) => chunks.push(chunk))
                                proc.stderr.on('data', (chunk) => stderrChunks.push(chunk))
                                proc.on('error', (err) => fail(new Error(`ffmpeg error: ${err.message}`)))
                                proc.on('close', async (code) => {
                                    try {
                                        if (code !== 0) {
                                            return fail(new Error(`ffmpeg exited with code ${code}: ${Buffer.concat(stderrChunks).toString()}`))
                                        }
                                        let output = Buffer.concat(chunks)
                                        if (!output.length) {
                                            return fail(new Error('Output is empty — check the video format or timestamp'))
                                        }
                                        if (resize) {
                                            output = await jimp.resize(output, width, height, { fit: 'cover', position: 'center', background: { r: 0, g: 0, b: 0, alpha: 0 }, out: 'png' })
                                        }
                                        return resolve(result === 'base64' ? output.toString('base64') : output)
                                    } catch (err) {
                                        return fail(err)
                                    }
                                })
                                proc.stdin.on('error', () => {})
                                proc.stdin.write(videoBuffer)
                                proc.stdin.end()
                            } catch (err) {
                                return fail(err)
                            }
                        })()
                    })
                }
                function tokenizer(code, lang = 'javascript') {
                    const keywordsMap = {
                        javascript: new Set(
                            'break case catch continue debugger delete do else finally for function if in instanceof new return switch this throw typeof var void while with true false null undefined class const let super extends export import yield static constructor async await get set'.split(
                                ' '
                            )
                        ),
                        typescript: new Set(
                            'abstract any as asserts bigint boolean declare enum implements infer interface is keyof module namespace never readonly require number object override private protected public satisfies string symbol type unknown using from break case catch continue do else finally for function if new return switch this throw try var void while class const let extends import export async await'.split(
                                ' '
                            )
                        ),
                        python: new Set(
                            'False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield'.split(
                                ' '
                            )
                        ),
                        java: new Set(
                            'abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while'.split(
                                ' '
                            )
                        ),
                        golang: new Set('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var'.split(' ')),
                        c: new Set(
                            'auto break case char const continue default do double else enum extern float for goto if int long register return short signed sizeof static struct switch typedef union unsigned void volatile while'.split(
                                ' '
                            )
                        ),
                        cpp: new Set(
                            'alignas alignof and auto bool break case catch class const constexpr continue delete do double else enum explicit export extern false float for friend if inline int long mutable namespace new noexcept nullptr operator private protected public return short signed sizeof static struct switch template this throw true try typedef typename union unsigned using virtual void while'.split(
                                ' '
                            )
                        ),
                        php: new Set(
                            'abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile extends final finally fn for foreach function global goto if implements include include_once instanceof interface match namespace new null or private protected public require require_once return static switch throw trait try use var while yield'.split(
                                ' '
                            )
                        ),
                        rust: new Set(
                            'as break const continue crate else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while'.split(
                                ' '
                            )
                        ),
                        html: new Set('html head body div span p a img video audio script style link meta form input button table tr td th ul ol li section article header footer nav main'.split(' ')),
                        bash: new Set('if then else elif fi for while do done case esac function in select until break continue return export readonly local declare'.split(' ')),
                        markdown: new Set('# ## ### #### ##### ######'.split(' ')),
                    }
                    if (!lang || lang === 'txt' || lang === 'text' || lang === 'plaintext') {
                        return {
                            codeBlock: [
                                {
                                    codeContent: code,
                                    highlightType: 0,
                                },
                            ],
                            unified_codeBlock: [
                                {
                                    content: code,
                                    type: 'DEFAULT',
                                },
                            ],
                        }
                    }
                    const TYPE_MAP = {
                        0: 'DEFAULT',
                        1: 'KEYWORD',
                        2: 'METHOD',
                        3: 'STR',
                        4: 'NUMBER',
                        5: 'COMMENT',
                    }
                    const keywords = keywordsMap[lang.toLowerCase()] || new Set()
                    const tokens = []
                    let i = 0
                    const push = (content, type) => {
                        if (!content) return
                        const last = tokens[tokens.length - 1]
                        if (last && last.highlightType === type) {
                            last.codeContent += content
                        } else {
                            tokens.push({
                                codeContent: content,
                                highlightType: type,
                            })
                        }
                    }
                    const isIdentifier = (char) => {
                        switch (lang.toLowerCase()) {
                            case 'css':
                                return /[a-zA-Z0-9_$-]/.test(char)
                            case 'html':
                                return /[a-zA-Z0-9_$:-]/.test(char)
                            default:
                                return /[a-zA-Z0-9_$]/.test(char)
                        }
                    }
                    while (i < code.length) {
                        const c = code[i]
                        if (/\s/.test(c)) {
                            let s = i
                            while (i < code.length && /\s/.test(code[i])) {
                                i++
                            }
                            push(code.slice(s, i), 0)
                            continue
                        }
                        if ((c === '/' && code[i + 1] === '/') || (c === '#' && ['python', 'bash'].includes(lang))) {
                            let s = i
                            while (i < code.length && code[i] !== '\n') {
                                i++
                            }
                            push(code.slice(s, i), 5)
                            continue
                        }
                        if (c === '"' || c === "'" || c === '`') {
                            let s = i
                            const q = c
                            i++
                            while (i < code.length) {
                                if (code[i] === '\\' && i + 1 < code.length) {
                                    i += 2
                                } else if (code[i] === q) {
                                    i++
                                    break
                                } else {
                                    i++
                                }
                            }
                            push(code.slice(s, i), 3)
                            continue
                        }
                        if (/[0-9]/.test(c)) {
                            let s = i
                            while (i < code.length && /[0-9._]/.test(code[i])) {
                                i++
                            }
                            push(code.slice(s, i), 4)
                            continue
                        }
                        if (/[a-zA-Z_$]/.test(c)) {
                            let s = i
                            while (i < code.length && isIdentifier(code[i])) {
                                i++
                            }
                            const word = code.slice(s, i)
                            let type = 0
                            if (keywords.has(word)) {
                                type = 1
                            } else if (lang === 'css') {
                                let j = i
                                while (j < code.length && /\s/.test(code[j])) {
                                    j++
                                }
                                if (code[j] === ':') {
                                    type = 1
                                }
                            } else if (lang === 'html') {
                                let p = s - 1
                                while (p >= 0 && /\s/.test(code[p])) {
                                    p--
                                }
                                if (code[p] === '<' || (code[p] === '/' && code[p - 1] === '<')) {
                                    type = 1
                                }
                            }
                            if (type === 0) {
                                let j = i
                                while (j < code.length && /\s/.test(code[j])) {
                                    j++
                                }
                                if (code[j] === '(') {
                                    type = 2
                                }
                            }
                            push(word, type)
                            continue
                        }
                        push(c, 0)
                        i++
                    }
                    return {
                        codeBlock: tokens,
                        unified_codeBlock: tokens.map((t) => ({
                            content: t.codeContent,
                            type: TYPE_MAP[t.highlightType],
                        })),
                    }
                }
                function toTableMetadata(arr, { hyperlink = true, citation = true, latex = true } = {}) {
                    if (!Array.isArray(arr) || !arr.every((row) => Array.isArray(row) && row.every((cell) => typeof cell === 'string'))) {
                        throw new TypeError('Table must be a nested array of strings')
                    }
                    const [header, ...rows] = arr
                    const maxLen = Math.max(header.length, ...rows.map((r) => r.length))
                    const normalize = (r) => [...r, ...Array(maxLen - r.length).fill('')]
                    const unified_rows = [
                        {
                            is_header: true,
                            cells: normalize(header),
                        },
                        ...rows.map((r) => ({
                            is_header: false,
                            cells: normalize(r),
                        })),
                    ].map((row) => {
                        const markdown_cells = row.cells.map((cell) => {
                            const extracted = extractIE(cell, { hyperlink, citation, latex })
                            return {
                                text: extracted.text,
                                ...(extracted.inline_entities.length ? { inline_entities: extracted.inline_entities } : {}),
                            }
                        })
                        return {
                            ...row,
                            ...(markdown_cells.some((c) => c.inline_entities?.length) ? { markdown_cells } : {}),
                        }
                    })
                    const rowsMeta = unified_rows.map((r) => ({
                        items: r.cells,
                        ...(r.is_header ? { isHeading: true } : {}),
                    }))
                    return {
                        title: '',
                        rows: rowsMeta,
                        unified_rows,
                    }
                }
                function newLayout(name, data, extra = {}) {
                    return {
                        ...extra,
                        view_model: {
                            [Array.isArray(data) ? 'primitives' : 'primitive']: data,
                            __typename: `GenAI${name}LayoutViewModel`,
                        },
                    }
                }
                const rich = {
                    setTitle(title) {
                        if (typeof title !== 'string') {
                            throw new TypeError('Title must be a string')
                        }
                        state.title = title
                        return rich
                    },
                    setSubtitle(subtitle) {
                        if (typeof subtitle !== 'string') {
                            throw new TypeError('Subtitle must be a string')
                        }
                        state.subtitle = subtitle
                        return rich
                    },
                    setBody(body) {
                        if (typeof body !== 'string') {
                            throw new TypeError('Body must be a string')
                        }
                        state.body = body
                        return rich
                    },
                    setFooter(footer) {
                        if (typeof footer !== 'string') {
                            throw new TypeError('Footer must be a string')
                        }
                        state.footer = footer
                        return rich
                    },
                    setContextInfo(obj) {
                        if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
                            throw new TypeError('ContextInfo must be a plain object')
                        }
                        state.contextInfo = obj
                        return rich
                    },
                    addPayload(obj) {
                        if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
                            throw new TypeError('Payload must be a plain object')
                        }
                        Object.assign(state.extraPayload, obj)
                        return rich
                    },
                    addSubmessage(submessage) {
                        const items = Array.isArray(submessage) ? submessage : [submessage]
                        for (const item of items) {
                            if (typeof item !== 'object' || item === null || Array.isArray(item)) {
                                throw new TypeError('Submessage must be a plain object or array of plain objects')
                            }
                            state.submessages.push(item)
                        }
                        return rich
                    },
                    addSection(section) {
                        const items = Array.isArray(section) ? section : [section]
                        for (const item of items) {
                            if (typeof item !== 'object' || item === null || Array.isArray(item)) {
                                throw new TypeError('Section must be a plain object or array of plain objects')
                            }
                            state.sections.push(item)
                        }
                        return rich
                    },
                    addText(text, { hyperlink = true, citation = true, latex = true } = {}) {
                        if (typeof text != 'string') {
                            throw new TypeError('Text must be a string')
                        }
                        const { text: extractedText, inline_entities } = extractIE(text, {
                            hyperlink,
                            citation,
                            latex,
                        })
                        state.submessages.push({
                            messageType: 2,
                            messageText: extractedText,
                        })
                        state.sections.push(
                            newLayout('Single', {
                                text: extractedText,
                                ...(inline_entities.length && {
                                    inline_entities,
                                }),
                                __typename: 'GenAIMarkdownTextUXPrimitive',
                            })
                        )
                        return rich
                    },
                    addCode(language, code) {
                        if (typeof language !== 'string' || typeof code !== 'string') {
                            throw new TypeError('Language and code must be a string')
                        }
                        const meta = tokenizer(code, language)
                        state.submessages.push({
                            messageType: 5,
                            codeMetadata: {
                                codeLanguage: language,
                                codeBlocks: meta.codeBlock,
                            },
                        })
                        state.sections.push(
                            newLayout('Single', {
                                language,
                                code_blocks: meta.unified_codeBlock,
                                __typename: 'GenAICodeUXPrimitive',
                            })
                        )
                        return rich
                    },
                    addTable(table, { hyperlink = true, citation = true, latex = true } = {}) {
                        if (!Array.isArray(table)) {
                            throw new TypeError('Table must be an array')
                        }
                        const meta = toTableMetadata(table, { hyperlink, citation, latex })
                        state.submessages.push({
                            messageType: 4,
                            tableMetadata: {
                                title: meta.title,
                                rows: meta.rows,
                            },
                        })
                        state.sections.push(
                            newLayout('Single', {
                                rows: meta.unified_rows,
                                __typename: 'GenATableUXPrimitive',
                            })
                        )
                        return rich
                    },
                    addHtml(...args) {
                        let options = {}
                        if (args.length && typeof args[args.length - 1] === 'object' && !Array.isArray(args[args.length - 1])) {
                            options = args.pop()
                        }
                        const defaultServer = typeof global.opts?.server === 'string' ? global.opts.server : ''
                        const url = options.url ?? defaultServer
                        const trustedSources = options.trustedSources ?? (defaultServer ? [defaultServer.replace(/^https?:\/\//, '')] : [])
                        const items = args
                        if (items.length === 1 && typeof items[0] === 'string') {
                            const payload = items[0]
                            state.submessages.push({
                                messageType: 2,
                                messageText: '[ CANNOT_LOAD_HTML ]',
                            })
                            state.sections.push(
                                newLayout('Single', {
                                    payload,
                                    url,
                                    trusted_sources: trustedSources,
                                    __typename: 'GenAIaeacdsnwHtmlPrimitive',
                                })
                            )
                            return rich
                        }
                        if (!items.every((item) => Array.isArray(item) && typeof item[0] === 'string')) {
                            throw new TypeError('addHtml() expects either a single HTML string, or one or more [html, title] pairs, with an optional trailing options object')
                        }
                        if (!state.embeddedScreens.length) {
                            state.embeddedScreens.push({
                                title: 'Preview',
                                content: [
                                    {
                                        __typename: 'FOAIDNixelButtonSheets',
                                        tabs: [],
                                    },
                                ],
                            })
                        }
                        const tabs = state.embeddedScreens[0].content[0].tabs
                        state.submessages.push({
                            messageType: 2,
                            messageText: '[ CANNOT_LOAD_HTML ]',
                        })
                        for (const [payload, title] of items) {
                            tabs.push({
                                id: `tab_${tabs.length}`,
                                tab_header: title ?? `Tab ${tabs.length + 1}`,
                                sections: [
                                    newLayout(
                                        'Single',
                                        {
                                            payload,
                                            url,
                                            trusted_sources: trustedSources,
                                            __typename: 'GenAIaeacdsnwHtmlPrimitive',
                                        },
                                        { __typename: 'GenAIUnifiedResponseSection' }
                                    ),
                                ],
                                step_entries: [],
                            })
                        }
                        return rich
                    },
                    addProcess(title) {
                        if (typeof title !== 'string') {
                            throw new TypeError('Process title must be a string')
                        }
                        state.submessages.push({
                            messageType: 2,
                            messageText: title,
                        })
                        state.sections.push(
                            newLayout('Single', {
                                icon: null,
                                is_in_progress: true,
                                meta_search_apps: null,
                                target_secondary_screen_id: null,
                                target_secondary_screen_tab_id: null,
                                title,
                                __typename: 'GenAIBotProgressStatusPrimitive',
                            })
                        )
                        return rich
                    },
                    addSource(sources = []) {
                        if (!(Array.isArray(sources) && (sources.every((item) => typeof item === 'string') || sources.every((item) => Array.isArray(item) && item.every((v) => typeof v === 'string'))))) {
                            throw new TypeError('Sources must be a string array or an array of string arrays')
                        }
                        if (sources.every((item) => typeof item === 'string')) {
                            sources = [sources]
                        }
                        const source = sources.map(([icon, url, text]) => ({
                            source_type: 'THIRD_PARTY',
                            source_display_name: text ?? '',
                            source_subtitle: 'AI',
                            source_url: url ?? '',
                            favicon: {
                                url: resolveMedia(icon ?? '', 'image'),
                                mime_type: 'image/jpeg',
                                width: 16,
                                height: 16,
                            },
                        }))
                        state.sections.push(
                            newLayout('Single', {
                                sources: source,
                                __typename: 'GenAISearchResultPrimitive',
                            })
                        )
                        return rich
                    },
                    addReels(reelsItems = []) {
                        if (!(
                            (reelsItems && typeof reelsItems === 'object' && !Array.isArray(reelsItems)) ||
                            (Array.isArray(reelsItems) && reelsItems.every((item) => item && typeof item === 'object' && !Array.isArray(item)))
                        )) {
                            throw new TypeError('Reels items must be an object or an array of objects')
                        }
                        if (!Array.isArray(reelsItems)) {
                            reelsItems = [reelsItems]
                        }
                        const reels = reelsItems.map((item) => ({
                            ...item,
                            _avatar: resolveMedia(item.profileIconUrl ?? item.profile_url ?? item.profile ?? '', 'image'),
                            _thumbnail: resolveMedia(item.thumbnailUrl ?? item.thumbnail ?? '', 'image'),
                        }))
                        state.submessages.push({
                            messageType: 9,
                            contentItemsMetadata: {
                                contentType: 1,
                                itemsMetadata: reels.map((item) => ({
                                    reelItem: {
                                        title: item.username ?? '',
                                        profileIconUrl: item._avatar,
                                        thumbnailUrl: item._thumbnail,
                                        videoUrl: item.videoUrl ?? item.url ?? '',
                                    },
                                })),
                            },
                        })
                        reels.forEach((item, idx) => {
                            state.richResponseSources.push({
                                provider: '',
                                thumbnailCdnUrl: item._thumbnail,
                                sourceProviderUrl: item.videoUrl ?? item.url ?? '',
                                sourceQuery: '',
                                faviconCdnUrl: item._avatar,
                                citationNumber: idx + 1,
                                sourceTitle: item.username ?? '',
                            })
                        })
                        state.sections.push(
                            newLayout(
                                'HScroll',
                                reels.map((item) => ({
                                    reels_url: item.videoUrl ?? item.url ?? '',
                                    thumbnail_url: item._thumbnail,
                                    creator: item.username ?? item.title ?? '',
                                    avatar_url: item._avatar,
                                    reels_title: item.reels_title ?? item.title ?? '',
                                    likes_count: item.likes_count ?? item.like ?? 0,
                                    shares_count: item.shares_count ?? item.share ?? 0,
                                    view_count: item.view_count ?? item.view ?? 0,
                                    reel_source: item.reel_source ?? item.source ?? 'IG',
                                    is_verified: !!(item.is_verified || item.verified),
                                    __typename: 'GenAIReelPrimitive',
                                }))
                            )
                        )
                        return rich
                    },
                    addImage(imageUrl, { resolveUrl = false } = {}) {
                        if (!(typeof imageUrl === 'string' || Buffer.isBuffer(imageUrl) || (Array.isArray(imageUrl) && imageUrl.every((v) => typeof v === 'string' || Buffer.isBuffer(v))))) {
                            throw new TypeError('imageUrl must be string | buffer | array of string/buffer')
                        }
                        const list = Array.isArray(imageUrl)
                            ? imageUrl.map((v) => {
                                  const url = resolveMedia(v, 'image', { resolveUrl })
                                  return {
                                      imagePreviewUrl: url,
                                      imageHighResUrl: url,
                                      sourceUrl: url,
                                  }
                              })
                            : (() => {
                                  const url = resolveMedia(imageUrl, 'image', { resolveUrl })
                                  return [
                                      {
                                          imagePreviewUrl: url,
                                          imageHighResUrl: url,
                                          sourceUrl: url,
                                      },
                                  ]
                              })()
                        state.submessages.push({
                            messageType: 1,
                            gridImageMetadata: {
                                gridImageUrl: {
                                    imagePreviewUrl: list[0]?.imagePreviewUrl,
                                },
                                imageUrls: list,
                            },
                        })
                        list.forEach(({ imagePreviewUrl }) => {
                            state.sections.push(
                                newLayout('Single', {
                                    media: {
                                        url: imagePreviewUrl,
                                        mime_type: 'image/png',
                                    },
                                    imagine_type: 'IMAGE',
                                    status: { status: 'READY' },
                                    __typename: 'GenAIImaginePrimitive',
                                })
                            )
                        })
                        return rich
                    },
                    addVideo(videoUrl, { autoFill = true } = {}) {
                        const isObjectVideo = (v) => v && typeof v === 'object' && v.url
                        const isValidPrimitive =
                            typeof videoUrl === 'string' ||
                            Buffer.isBuffer(videoUrl) ||
                            isObjectVideo(videoUrl) ||
                            (Array.isArray(videoUrl) && videoUrl.every((v) => typeof v === 'string' || Buffer.isBuffer(v) || isObjectVideo(v)))
                        if (!isValidPrimitive) {
                            throw new TypeError('videoUrl must be string | buffer | object | array')
                        }
                        const items = Array.isArray(videoUrl) ? videoUrl : [videoUrl]
                        state.submessages.push({
                            messageType: 2,
                            messageText: '[ CANNOT_LOAD_VIDEO ]',
                        })
                        items.forEach((item) => {
                            const isObject = isObjectVideo(item)
                            const url = isObject ? resolveMedia(item.url ?? '', 'video') : resolveMedia(item, 'video')
                            const bufferPromise = autoFill ? Promise.resolve(url).then((u) => fetchBuffer(u)) : null
                            const file_length = isObject && item.file_length != null ? item.file_length : autoFill ? bufferPromise.then((b) => b?.length ?? 0) : 0
                            const duration =
                                isObject && item.duration != null
                                    ? item.duration
                                    : autoFill
                                      ? bufferPromise.then((b) =>
                                            getMp4Duration(b, {
                                                silent: true,
                                            })
                                        )
                                      : 0
                            const thumbnail =
                                isObject && item.thumbnail
                                    ? resolveMedia(item.thumbnail, 'image', {
                                          result: 'base64',
                                          resize: true,
                                          width: 300,
                                          height: 300,
                                      })
                                    : autoFill
                                      ? bufferPromise
                                          ? bufferPromise.then((b) =>
                                                getMp4Preview(b, {
                                                    time: 0,
                                                    result: 'base64',
                                                })
                                            )
                                          : null
                                      : null
                            state.sections.push(
                                newLayout('Single', {
                                    media: {
                                        url,
                                        mime_type: isObject ? (item.mime_type ?? 'video/mp4') : 'video/mp4',
                                        file_length,
                                        duration,
                                    },
                                    imagine_type: 'ANIMATE',
                                    status: { status: 'READY' },
                                    thumbnail: {
                                        raw_media: thumbnail,
                                    },
                                    __typename: 'GenAIImaginePrimitive',
                                })
                            )
                        })
                        return rich
                    },
                    addProduct(data = {}) {
                        if (!((data && typeof data === 'object' && !Array.isArray(data)) || (Array.isArray(data) && data.every((item) => item && typeof item === 'object' && !Array.isArray(item))))) {
                            throw new TypeError('Product items must be an object or an array of objects')
                        }
                        state.submessages.push({
                            messageType: 2,
                            messageText: '[ CANNOT_LOAD_PRODUCT ]',
                        })
                        const items = Array.isArray(data) ? data : [data]
                        const product = items.map((item) => ({
                            title: item.title,
                            brand: item.brand,
                            price: item.price,
                            sale_price: item.sale_price,
                            product_url: item.product_url ?? item.url,
                            image: {
                                url: resolveMedia(item.image_url ?? item.image, 'image'),
                            },
                            additional_images: [
                                {
                                    url: resolveMedia(item.icon_url ?? item.icon, 'image'),
                                },
                            ],
                            __typename: 'GenAIProductItemCardPrimitive',
                        }))
                        state.sections.push(newLayout(Array.isArray(data) ? 'HScroll' : 'Single', Array.isArray(data) ? product : product[0]))
                        return rich
                    },
                    addPost(data = {}) {
                        if (!((data && typeof data === 'object' && !Array.isArray(data)) || (Array.isArray(data) && data.every((item) => item && typeof item === 'object' && !Array.isArray(item))))) {
                            throw new TypeError('Post items must be an object or an array of objects')
                        }
                        const posts = Array.isArray(data) ? data : [data]
                        state.submessages.push({
                            messageType: 2,
                            messageText: '[ CANNOT_LOAD_POST ]',
                        })
                        const primitives = posts.map((p) => ({
                            title: p.title ?? '',
                            subtitle: p.subtitle ?? '',
                            username: p.username ?? '',
                            profile_picture_url: resolveMedia(p.profile_picture_url ?? p.profile_url ?? p.profile ?? '', 'image'),
                            is_verified: !!(p.is_verified || p.verified),
                            thumbnail_url: resolveMedia(p.thumbnail_url ?? p.thumbnail ?? '', 'image'),
                            post_caption: p.post_caption ?? p.caption ?? '',
                            likes_count: p.likes_count ?? p.like ?? 0,
                            comments_count: p.comments_count ?? p.comment ?? 0,
                            shares_count: p.shares_count ?? p.share ?? 0,
                            post_url: p.post_url ?? p.url ?? '',
                            post_deeplink: p.post_deeplink ?? p.deeplink ?? '',
                            source_app: p.source_app || p.source || 'INSTAGRAM',
                            footer_label: p.footer_label ?? p.footer ?? '',
                            footer_icon: resolveMedia(p.footer_icon ?? p.icon ?? '', 'image'),
                            is_carousel: posts.length > 1,
                            orientation: p.orientation ?? 'LANDSCAPE',
                            post_type: p.post_type ?? 'VIDEO',
                            __typename: 'GenAIPostPrimitive',
                        }))
                        state.sections.push(newLayout('HScroll', primitives))
                        return rich
                    },
                    addTip(text) {
                        state.submessages.push({
                            messageType: 2,
                            messageText: text,
                        })
                        state.sections.push(
                            newLayout('Single', {
                                text,
                                __typename: 'GenAIMetadataTextPrimitive',
                            })
                        )
                        return rich
                    },
                    addSuggest(suggestion, { scroll = true, layout } = {}) {
                        if (!(typeof suggestion === 'string' || (Array.isArray(suggestion) && suggestion.every((v) => typeof v === 'string')))) {
                            throw new TypeError('Suggestion must be a string or array of strings')
                        }
                        const suggest = Array.isArray(suggestion)
                            ? suggestion.map((text) => ({
                                  prompt_text: text,
                                  prompt_type: 'SUGGESTED_PROMPT',
                                  __typename: 'GenAIFollowUpSuggestionPillPrimitive',
                              }))
                            : [
                                  {
                                      prompt_text: suggestion,
                                      prompt_type: 'SUGGESTED_PROMPT',
                                      __typename: 'GenAIFollowUpSuggestionPillPrimitive',
                                  },
                              ]
                        const type = layout ?? (suggest.length === 1 ? 'Single' : scroll ? 'HScroll' : 'ActionRow')
                        state.sections.push(newLayout(type, type === 'Single' ? suggest[0] : suggest, { __typename: 'GenAIUnifiedResponseSection' }))
                        return rich
                    },
                    async build({ forwarded = true, notification = false, includesUnifiedResponse = true, includesSubmessages = true, quoted, quotedParticipant, ...options } = {}) {
                        const forward = forwarded
                            ? {
                                  forwardingScore: 1,
                                  isForwarded: true,
                                  forwardedAiBotMessageInfo: { botJid: '0@bot' },
                                  forwardOrigin: 4,
                              }
                            : {}
                        const notif = notification
                            ? {
                                  sessionTransparencyMetadata: {
                                      disclaimerText: '~ Ahmad tumbuh kembang',
                                      hcaId: `hca_${Date.now()}`,
                                      sessionTransparencyType: 1,
                                  },
                              }
                            : {}
                        const qObj = quoted
                            ? {
                                  stanzaId: quoted?.key?.id || quoted?.id,
                                  participant: quotedParticipant || quoted?.key?.participant || quoted?.key?.remoteJid,
                                  quotedType: 0,
                                  quotedMessage: typeof quoted === 'object' && quoted !== null ? (quoted.message ?? quoted) : undefined,
                              }
                            : {}
                        const sections = state.footer
                            ? [
                                  ...(await waitAllPromises(state.sections)),
                                  newLayout('Single', {
                                      text: state.footer,
                                      __typename: 'GenAIMetadataTextPrimitive',
                                  }),
                              ]
                            : [...(await waitAllPromises(state.sections))]
                        const responseData = { response_id: crypto.randomUUID(), sections }
                        if (state.embeddedScreens.length) {
                            responseData.embedded_screens = state.embeddedScreens
                        }
                        const hasRenderableContent = sections.length > 0 || state.embeddedScreens.length > 0
                        const richResponseMessage = {
                            messageType: 1,
                            submessages: includesSubmessages ? await waitAllPromises(state.submessages) : [],
                            contextInfo: {
                                ...forward,
                                ...qObj,
                                ...state.contextInfo,
                            },
                        }
                        if (includesUnifiedResponse && hasRenderableContent) {
                            richResponseMessage.unifiedResponse = {
                                data: Buffer.from(JSON.stringify(responseData)).toString('base64'),
                            }
                        }
                        return {
                            messageContextInfo: {
                                deviceListMetadata: {},
                                deviceListMetadataVersion: 2,
                                botMetadata: {
                                    messageDisclaimerText: state.title,
                                    richResponseSourcesMetadata: { sources: state.richResponseSources },
                                    ...notif,
                                },
                            },
                            ...state.extraPayload,
                            botForwardedMessage: {
                                message: {
                                    richResponseMessage,
                                },
                            },
                        }
                    },
                    async buildEdit(targetJid, targetId, { msg, messageId, ...options } = {}) {
                        if (!msg) {
                            msg = (await rich.build(targetJid, { forwardWrapper: true, ...options })).botForwardedMessage?.message
                        }
                        const editedMessage = msg
                        if (!editedMessage) throw new Error('buildEdit: msg does not contain a rich response')
                        const protocolMessage = {
                            key: {
                                remoteJid: targetJid,
                                fromMe: true,
                                id: targetId,
                            },
                            type: 14,
                            editedMessage,
                        }
                        return generateWAMessageFromContent(targetJid, { botForwardedMessage: { message: { protocolMessage } } }, { messageId: messageId || generateMessageIDV2(), ...options })
                    },
                    async sendEdit(jid, id, { msg, messageId, additionalNodes = [], ...options } = {}) {
                        jid = jid ?? state.lastMessageKey?.remoteJid
                        id = id ?? state.lastMessageKey?.id
                        if (!jid) throw new Error('JID is required')
                        if (!id) throw new Error('Message id is required')
                        const msgEdit = await rich.buildEdit(jid, id, {
                            msg,
                            messageId: messageId || generateMessageIDV2(),
                            ...options,
                        })
                        await conn.relayMessage(jid, msgEdit.message, {
                            messageId: msgEdit.key.id,
                            additionalNodes,
                        })
                        return msgEdit
                    },
                    async send(jid, { forwarded, notification, includesUnifiedResponse = true, includesSubmessages, messageId, additionalNodes = [], ...options } = {}) {
                        const msg = await rich.build({ forwarded, notification, includesUnifiedResponse, includesSubmessages, ...options })
                        const relayed = await conn.relayMessage(jid, msg, { messageId, additionalNodes, ...options })
                        state.lastMessageKey = { remoteJid: jid, id: messageId || relayed }
                        if (includesUnifiedResponse) {
                            try {
                                await rich.sendEdit(jid, state.lastMessageKey.id, { msg })
                            } catch (e) {
                                e.relayedKey = state.lastMessageKey
                                throw e
                            }
                        }
                        return relayed
                    },
                }
                return rich
            },
        },
        cMod: {
            value(jid, message, text = '', sender = conn.user.jid, options = {}) {
                if (options.mentions && !Array.isArray(options.mentions)) options.mentions = [options.mentions]
                let copy = message.toJSON()
                delete copy.message.messageContextInfo
                delete copy.message.senderKeyDistributionMessage
                let mtype = Object.keys(copy.message)[0]
                let msg = copy.message
                let content = msg[mtype]
                if (!content) throw new Error('The quoted message has no editable content (e.g. a poll, reaction, or system message)')
                if (typeof content === 'string') msg[mtype] = text || content
                else if (content.caption) content.caption = text || content.caption
                else if (content.text) content.text = text || content.text
                if (typeof content !== 'string') {
                    msg[mtype] = { ...content, ...options }
                    msg[mtype].contextInfo = {
                        ...(content.contextInfo || {}),
                        mentionedJid: options.mentions || content.contextInfo?.mentionedJid || []
                    }
                }
                if (copy.participant) sender = copy.participant = sender || copy.participant
                else if (copy.key.participant) sender = copy.key.participant = sender || copy.key.participant
                if (copy.key.remoteJid.includes('@s.whatsapp.net')) sender = sender || copy.key.remoteJid
                else if (copy.key.remoteJid.includes('@broadcast')) sender = sender || copy.key.remoteJid
                copy.key.remoteJid = jid
                copy.key.fromMe = areJidsSameUser(sender, conn.user.id) || false
                return proto.WebMessageInfo.fromObject(copy)
            },
            enumerable: true,
            writable: true,
        },
        copyNForward: {
            async value(jid, message, forwardingScore = true, options = {}) {
                let vtype
                if (options.readViewOnce && message.message.viewOnceMessage?.message) {
                    vtype = Object.keys(message.message.viewOnceMessage.message)[0]
                    delete message.message.viewOnceMessage.message[vtype].viewOnce
                    message.message = proto.Message.fromObject(
                        JSON.parse(JSON.stringify(message.message.viewOnceMessage.message))
                    )
                    message.message[vtype].contextInfo = message.message.viewOnceMessage.contextInfo
                }
                let mtype = getContentType(message.message)
                let m = generateForwardMessageContent(message, !!forwardingScore)
                let ctype = getContentType(m)
                if (forwardingScore && typeof forwardingScore === 'number' && forwardingScore > 1) m[ctype].contextInfo.forwardingScore += forwardingScore
                m[ctype].contextInfo = {
                    ...(message.message[mtype].contextInfo || {}),
                    ...(m[ctype].contextInfo || {})
                }
                m = generateWAMessageFromContent(jid, m, {
                    ...options,
                    userJid: conn.user.jid
                })
                await conn.relayMessage(jid, m.message, { ...pickHidden(options), messageId: m.key.id, additionalAttributes: omitHidden(options) })
                return m
            },
            enumerable: true,
            writable: true,
        },
        downloadM: {
            async value(m, type, opts) {
                let filename
                if (!m || !(m.url || m.directPath)) return Buffer.alloc(0)
                const stream = await downloadContentFromMessage(m, type)
                if (opts.asStream) {
                }
                let buffers = []
                for await (const chunk of stream) buffers.push(chunk)
                buffers = Buffer.concat(buffers)
                stream.destroy()
                if (opts.saveToFile) ({ filename } = await conn.getFile(buffers, true))
                return opts.saveToFile && fs.existsSync(filename) ? filename : buffers
            },
            enumerable: true,
            writable: true,
        },
        parseMention: {
            value(text = '') {
                return [...text.matchAll(/@([0-9]{5,16}|0)/g)].map(v => v[1] + '@s.whatsapp.net')
            },
            enumerable: true,
            writable: true,
        },
        getName: {
            value(jid = '', withoutContact = false) {
                jid = conn.decodeJid(jid)
                withoutContact = conn.withoutContact || withoutContact
                let v
                if (jid.endsWith('@g.us')) return (async () => {
                    v = await store.fetchGroupMetadata(jid, conn.groupMetadata) || {}
                    return (v.name || v.subject || formatIntlNumber(jid.replace('@s.whatsapp.net', '')))
                })()
                else v = jid === '0@s.whatsapp.net' ? {
                    jid,
                    vname: 'WhatsApp'
                } : areJidsSameUser(jid, conn.user?.id || '') ?
                    conn.user :
                    {
                        ...store.getContact(store.getLidFromNumber(jid) || db.data?.users?.[jid]?.lid),
                        ...store.getContact(jid)
                    }
                return (withoutContact ? '' : v.name) || v.subject || v.vname || v.notify || v.verifiedName || formatIntlNumber(jid.replace('@s.whatsapp.net', ''))
            },
            enumerable: true,
            writable: true,
        },
        loadMessage: {
            value(jid, id) {
                if (!jid && !id) return null
                if (jid && !id) [id, jid] = [jid, null]
                const found = jid && id ? store.loadMessage(jid, id) : store.loadMessage(id)
                return found || globalThis.__viewOnceCache?.get(id) || null
            },
            enumerable: true,
            writable: true,
        },
        loadAlbum: {
            value(jid, parentId) {
                if (jid && !parentId) [parentId, jid] = [jid, null]
                return store.loadAlbum?.(jid, parentId) || []
            },
            enumerable: true,
            writable: true,
        },
        sendGroupV4Invite: {
            async value(jid, participant, inviteCode, inviteExpiration, groupName = 'unknown subject', caption = 'Invitation to join my WhatsApp group', jpegThumbnail, options = {}) {
                const msg = proto.Message.fromObject({
                    groupInviteMessage: proto.GroupInviteMessage.fromObject({
                        inviteCode,
                        inviteExpiration: parseInt(inviteExpiration) || + new Date(new Date + (3 * 86400000)),
                        groupJid: jid,
                        groupName: (groupName ? groupName : await conn.getName(jid)) || null,
                        jpegThumbnail: Buffer.isBuffer(jpegThumbnail) ? jpegThumbnail.toString('base64') : null,
                        caption
                    })
                })
                const message = generateWAMessageFromContent(participant, msg, options)
                await conn.relayMessage(participant, message.message, { ...pickHidden(options), messageId: message.key.id, additionalAttributes: omitHidden(options) })
                return message
            },
            enumerable: true,
            writable: true,
        },
        serializeM: {
            value(m) {
                return smsg(conn, m)
            },
            writable: true,
        },
        user: {
            get() {
                Object.assign(botUser, conn.authState.creds.me || {})
                return {
                    ...botUser,
                    jid: botUser.id?.decodeJid?.() || botUser.id,
                }
            },
            set(value) {
                Object.assign(botUser, value)
            },
            enumerable: true,
            configurable: true,
        }
    })
    installSendStickerPack(sock)
    return sock
}
export function decodeJid(jid) {
    if (!jid) return jid
    if (/:\d+@/gi.test(jid)) {
        const decoded = jidDecode(jid) || {}
        return decoded.user && decoded.server ? `${decoded.user}@${decoded.server}` : jid
    }
    try {
        return jidNormalizedUser(jid)
    } catch {
        return jid
    }
}
function isLidJid(jid) {
    return typeof jid === 'string' && decodeJid(jid)?.endsWith('@lid')
}
function isPhoneJid(jid) {
    return typeof jid === 'string' && decodeJid(jid)?.endsWith('@s.whatsapp.net')
}
function normalizeParticipant(participant) {
    if (!participant) return { lid: null, number: null }
    let lid = null
    let number = null
    const rawId = participant.id
    if (rawId && typeof rawId === 'object') {
        const inner = rawId
        const innerId = decodeJid(inner.id || inner.jid || '')
        if (isLidJid(innerId)) lid = innerId
        const innerPn = inner.phoneNumber || inner.pn || inner.phone_number || ''
        if (isPhoneJid(innerPn)) number = decodeJid(innerPn)
        else if (innerPn) {
            const cleaned = String(innerPn).replace(/\D/g, '')
            if (cleaned.length >= 7) number = cleaned + '@s.whatsapp.net'
        }
    } else if (typeof rawId === 'string') {
        const decoded = decodeJid(rawId)
        if (isLidJid(decoded)) lid = decoded
        else if (isPhoneJid(decoded)) number = decoded
    }
    const pn = participant.phoneNumber || participant.pn || participant.phone_number
    if (pn) {
        if (isPhoneJid(pn)) number = decodeJid(pn)
        else {
            const cleaned = String(pn).replace(/\D/g, '')
            if (cleaned.length >= 7) number = cleaned + '@s.whatsapp.net'
        }
    }
    if (isLidJid(participant.lid)) lid = decodeJid(participant.lid)
    return { lid, number }
}
function participantMatchesLid(participant, lidNumber) {
    const lidNum = lidNumber.split('@')[0]
    const { lid } = normalizeParticipant(participant)
    if (lid === lidNumber) return true
    if (lid?.split('@')[0] === lidNum) return true
    const rawId = participant.id
    if (rawId && typeof rawId === 'object') {
        const innerId = String(rawId.id || rawId.jid || '')
        if (innerId === lidNumber || innerId.split('@')[0] === lidNum) return true
    }
    return false
}
export function matchParticipant(conn, p, targetJid) {
    if (!p || !targetJid) return false
    const decoded = decodeJid(p.id) || conn?.decodeJid?.(p.id)
    if (decoded === targetJid) return true
    const pn = p.phoneNumber || p.pn || p.phone_number || ''
    if (pn && pn === targetJid) return true
    const { number, lid } = normalizeParticipant(p)
    if (number && number === targetJid) return true
    if (lid && lid === targetJid) return true
    const targetNum = targetJid.split('@')[0]
    if (number && number.split('@')[0] === targetNum) return true
    if (pn && pn.split('@')[0] === targetNum) return true
    return false
}
async function resolveFromGroup(lidNumber, groupJid, conn) {
    const tryMetadata = (metadata) => {
        if (!metadata?.participants) return null
        for (const p of metadata.participants) {
            if (!participantMatchesLid(p, lidNumber)) continue
            const { number } = normalizeParticipant(p)
            if (number) return number
        }
        return null
    }
    try {
        const cached = await Connection.store.fetchGroupMetadata(groupJid, conn.groupMetadata)
        const found = tryMetadata(cached)
        if (found) return found
    } catch {}
    try {
        const fresh = await conn.groupMetadata(groupJid)
        const found = tryMetadata(fresh)
        if (found) return found
    } catch {}
    return null
}
async function resolveFromAllGroups(lidNumber, conn) {
    const knownGroups = Object.keys(Connection.store?.chats ?? {}).filter(j => j.endsWith('@g.us'))
    for (const groupJid of knownGroups) {
        try {
            const cached = Connection.store?.chats?.[groupJid]?.metadata
            if (cached?.participants) {
                for (const p of cached.participants) {
                    if (!participantMatchesLid(p, lidNumber)) continue
                    const { number } = normalizeParticipant(p)
                    if (number) return number
                }
            }
        } catch (e) {}
    }
    return null
}
async function resolveLidViaUSync(lidNumber, conn) {
    if (typeof conn?.query !== 'function') return null
    if (!USyncQuery || !USyncUser || !getBinaryNodeChild) return null
    try {
        const usyncQuery = new USyncQuery()
            .withContext('interactive')
            .withMode('query')
            .withLIDProtocol()
            .withUser(new USyncUser().withLid(lidNumber))
        const userNodes = usyncQuery.users
            .map(user => ({
                tag: 'user',
                attrs: { jid: user.lid },
                content: usyncQuery.protocols.map(p => p.getUserElement(user)).filter(Boolean)
            }))
            .filter(node => node.content.length > 0)
        if (userNodes.length === 0) return null
        const tag = typeof conn.generateMessageTag === 'function'
            ? conn.generateMessageTag()
            : `${Date.now()}.${Math.floor(Math.random() * 1000)}`
        const iq = {
            tag: 'iq',
            attrs: {
                to: S_WHATSAPP_NET || '@s.whatsapp.net',
                type: 'get',
                xmlns: 'usync'
            },
            content: [
                {
                    tag: 'usync',
                    attrs: {
                        context: usyncQuery.context,
                        mode: usyncQuery.mode,
                        sid: tag,
                        last: 'true',
                        index: '0'
                    },
                    content: [
                        {
                            tag: 'query',
                            attrs: {},
                            content: usyncQuery.protocols.map(p => p.getQueryElement())
                        },
                        {
                            tag: 'list',
                            attrs: {},
                            content: userNodes
                        }
                    ]
                }
            ]
        }
        const result = await conn.query(iq)
        const parsed = usyncQuery.parseUSyncQueryResult(result)
        const entry = parsed?.list?.find(item => item.lid || item.id === lidNumber)
        const rawPn = entry?.lid
        if (!rawPn) return null
        const normalizedPn = rawPn.includes('@') ? decodeJid(rawPn) : decodeJid(`${rawPn}@s.whatsapp.net`)
        if (!normalizedPn.endsWith('@s.whatsapp.net')) return null
        try {
            await conn?.signalRepository?.lidMapping?.storeLIDPNMappings?.([{ lid: lidNumber, pn: normalizedPn }])
        } catch {}
        return normalizedPn
    } catch {
        return null
    }
}
async function resolveLidViaUsername(lidNumber, username, conn) {
    if (!username || typeof conn?.resolveUsername !== 'function') return null
    try {
        const result = await conn.resolveUsername(username)
        if (result?.status !== 'ok' || !result.jid) return null
        const pn = decodeJid(result.jid)
        if (!pn.endsWith('@s.whatsapp.net')) return null
        const lidMapping = conn.signalRepository?.lidMapping
        const lidForPn = await lidMapping?.getLIDForPN?.(pn)
        const userOf = jid => String(jid || '').split('@')[0].split(':')[0]
        if (!lidForPn || userOf(lidForPn) !== userOf(lidNumber)) return null
        await lidMapping?.storeLIDPNMappings?.([{ lid: lidNumber, pn }])
        return pn
    } catch (e) {
        return null
    }
}
export async function resolveLidToNumber(lidNumber, conn, chatId, username) {
    if (!lidNumber || !lidNumber.endsWith('@lid')) return null
    try {
        const lidStore = conn?.signalRepository?.lidMapping
        if (typeof lidStore?.getPNForLID === 'function') {
            const pnResult = await lidStore.getPNForLID(lidNumber)
            const rawPn = typeof pnResult === 'string' ? pnResult : (pnResult?.pn || pnResult?.phoneNumber || null)
            if (rawPn) {
                const normalizedPn = rawPn.includes('@') ? decodeJid(rawPn) : decodeJid(`${rawPn}@s.whatsapp.net`)
                if (normalizedPn.endsWith('@s.whatsapp.net')) return normalizedPn
            }
        }
    } catch {}
    try {
        if (typeof conn.findUserId === 'function') {
            const result = await conn.findUserId(lidNumber)
            const pn = result?.phoneNumber
            if (pn?.endsWith('@s.whatsapp.net')) return pn
        }
    } catch {}
    const fromUSync = await resolveLidViaUSync(lidNumber, conn)
    if (fromUSync) return fromUSync
    if (chatId?.endsWith('@g.us')) {
        const found = await resolveFromGroup(lidNumber, chatId, conn)
        if (found) return found
    }
    const fromAllGroups = await resolveFromAllGroups(lidNumber, conn)
    if (fromAllGroups) return fromAllGroups
    const fromUsername = await resolveLidViaUsername(lidNumber, username, conn)
    if (fromUsername) return fromUsername
    return null
}
export async function updateUserMapping(senderJid, actualNumber, lidNumber) {
    if (!senderJid) return senderJid
    const primaryKey = actualNumber?.endsWith('@s.whatsapp.net') ? actualNumber
        : senderJid.endsWith('@s.whatsapp.net') ? senderJid
        : null
    const workingKey = primaryKey || senderJid
    if (!db.data.users[workingKey] || typeof db.data.users[workingKey] !== 'object') {
        db.data.users[workingKey] = {}
    }
    const user = db.data.users[workingKey]
    let changed = false
    if (actualNumber?.endsWith('@s.whatsapp.net') && user.number !== actualNumber) {
        user.number = actualNumber
        changed = true
    }
    if (lidNumber?.endsWith('@lid') && user.lid !== lidNumber) {
        user.lid = lidNumber
        changed = true
    }
    if (workingKey.endsWith('@lid') && primaryKey && primaryKey !== workingKey) {
        if (!db.data.users[primaryKey] || typeof db.data.users[primaryKey] !== 'object') {
            db.data.users[primaryKey] = {}
        }
        for (const [k, v] of Object.entries(user)) {
            if (db.data.users[primaryKey][k] === undefined || db.data.users[primaryKey][k] === null) {
                db.data.users[primaryKey][k] = v
            }
        }
        db.data.users[primaryKey].number = primaryKey
        db.data.users[primaryKey].lid = lidNumber || workingKey
        delete db.data.users[workingKey]
        changed = true
    }
    if (primaryKey && lidNumber && db.data.users[lidNumber] && primaryKey !== lidNumber) {
        const lidEntry = db.data.users[lidNumber]
        const target = db.data.users[primaryKey] || {}
        for (const [k, v] of Object.entries(lidEntry)) {
            if (target[k] === undefined || target[k] === null) {
                target[k] = v
            }
        }
        db.data.users[primaryKey] = target
        delete db.data.users[lidNumber]
        changed = true
    }
    if (changed) {
        await db.write().catch(() => {})
    }
    return primaryKey || workingKey
}
export async function autoMergeLidUsers() {
    try {
        if (!db.data || !db.data.users) return 0
        let merged = 0
        const toDelete = []
        for (const [key, user] of Object.entries(db.data.users).filter(([k]) => !k.startsWith('bf:'))) {
            if (key.endsWith('@lid') && user.number && user.number.endsWith('@s.whatsapp.net')) {
                const targetKey = user.number
                if (!db.data.users[targetKey]) {
                    db.data.users[targetKey] = {}
                }
                const target = db.data.users[targetKey]
                const source = user
                let changed = false
                for (const [field, value] of Object.entries(source)) {
                    if (field === 'number' || field === 'lid') continue
                    if (target[field] === undefined || target[field] === null || target[field] === '') {
                        target[field] = value
                        changed = true
                    } else if (typeof value === 'number' && !isNaN(value)) {
                        if (field === 'exp') {
                            target[field] = (target[field] || 0) + value
                            changed = true
                        } else if (field === 'limit' || field === 'level' || field === 'warn') {
                            if (value > (target[field] || 0)) {
                                target[field] = value
                                changed = true
                            }
                        } else if (field === 'regTime' && value !== -1) {
                            if (target[field] === -1 || value < (target[field] || 0)) {
                                target[field] = value
                                changed = true
                            }
                        } else if ((field === 'daily' || field === 'premiumTime') && value > (target[field] || 0)) {
                            target[field] = value
                            changed = true
                        }
                    } else if (typeof value === 'boolean') {
                        if (value === true && target[field] !== true) {
                            target[field] = true
                            changed = true
                        }
                    } else if (typeof value === 'string' && value && (!target[field] || target[field] === '')) {
                        target[field] = value
                        changed = true
                    }
                }
                target.number = targetKey
                if (source.lid && !target.lid) target.lid = source.lid
                if (changed) merged++
                toDelete.push(key)
            }
        }
        for (const key of toDelete) delete db.data.users[key]
        if (toDelete.length > 0) await db.write()
        return toDelete.length
    } catch {
        return 0
    }
}
export function smsg(conn, m, hasParent) {
    if (!m) return m
    let M = proto.WebMessageInfo
    m = M.fromObject(m)
    Object.defineProperty(m, 'conn', { enumerable: false, writable: true, value: conn })
    let protocolMessageKey
    if (m.message) {
        if (m.mtype == 'protocolMessage' && m.msg.key) {
            protocolMessageKey = m.msg.key
            if (protocolMessageKey == 'status@broadcast') protocolMessageKey.remoteJid = m.chat
            if (!protocolMessageKey.participant || protocolMessageKey.participant == 'status_me') protocolMessageKey.participant = m.sender
            protocolMessageKey.fromMe = areJidsSameUser(protocolMessageKey.participant, conn.user.id)
            if (!protocolMessageKey.fromMe && areJidsSameUser(protocolMessageKey.remoteJid, conn.user.id)) protocolMessageKey.remoteJid = m.sender
        }
    }
    if (!m.mediaMessage) delete m.download
    try {
        if (protocolMessageKey && m.mtype == 'protocolMessage') conn.ev.emit('messages.delete', { keys: [protocolMessageKey] })
    } catch {}
    return m
}
const MediaType = ['imageMessage', 'videoMessage', 'audioMessage', 'stickerMessage', 'documentMessage']
export function serialize() {
    if (proto.WebMessageInfo.prototype.__serialized) return proto.WebMessageInfo.prototype
    return Object.defineProperties(proto.WebMessageInfo.prototype, {
        __serialized: {
            value: true,
            enumerable: false,
            configurable: true
        },
        conn: {
            value: Connection.conn,
            enumerable: false,
            writable: true
        },
        id: {
            get() {
                return this.key?.id
            }
        },
        isBaileys: {
            get() {
                return this.id?.startsWith('BAE5') || false
            }
        },
        chat: {
            get() {
                const senderKeyDistributionMessage = this.message?.senderKeyDistributionMessage?.groupId
                return (
                    this.key?.remoteJid ||
                    (senderKeyDistributionMessage &&
                        senderKeyDistributionMessage !== 'status@broadcast'
                    ) || ''
                ).decodeJid()
            }
        },
        isGroup: {
            get() {
                return this.chat.endsWith('@g.us')
            },
            enumerable: true
        },
        sender: {
            get() {
                if (this.chat?.endsWith('@newsletter')) {
                    const p = this.key?.participant || this.participant
                    if (!p || p === this.chat) {
                        return this.conn?.decodeJid(this.conn?.user?.id) || this.chat
                    }
                    return this.conn?.decodeJid(p) || p
                }
                if (this.key?.participantPn) {
                    return decodeJid(this.key.participantPn + '@s.whatsapp.net')
                }
                if (this.key?.senderPn) {
                    return decodeJid(this.key.senderPn + '@s.whatsapp.net')
                }
                const rawSender = this.conn?.decodeJid(
                    this.key?.fromMe && this.conn?.user.id ||
                    this.participant ||
                    this.key.participant ||
                    this.chat || ''
                )
                if (rawSender?.endsWith?.('@lid')) {
                    if (db.data?.users) {
                        for (const [jid, u] of Object.entries(db.data.users).filter(([k]) => !k.startsWith('bf:'))) {
                            if (jid.endsWith('@s.whatsapp.net') && u?.lid === rawSender) {
                                return jid
                            }
                        }
                        const lidUser = db.data.users[rawSender]
                        if (lidUser?.number?.endsWith?.('@s.whatsapp.net')) {
                            return lidUser.number
                        }
                    }
                    return rawSender
                }
                return rawSender
            },
            enumerable: true
        },
        fromMe: {
            get() {
                return this.key?.fromMe || areJidsSameUser(this.conn?.user.id, this.sender) || false
            }
        },
        mtype: {
            get() {
                if (!this.message) return undefined
                return getContentType(this.message)
            },
            enumerable: true
        },
        msg: {
            get() {
                if (!this.message) return null
                return this.message[this.mtype]
            }
        },
        mediaMessage: {
            get() {
                if (!this.message) return null
                const Message = ((this.msg?.url || this.msg?.directPath) ? { ...this.message } : extractMessageContent(this.message)) || null
                if (!Message) return null
                const mtype = Object.keys(Message)[0]
                return MediaType.includes(mtype) ? Message : null
            },
            enumerable: true
        },
        mediaType: {
            get() {
                let message
                if (!(message = this.mediaMessage)) return null
                return Object.keys(message)[0]
            },
            enumerable: true,
        },
        quoted: {
            get() {
                const self = this
                const msg = self.msg
                const contextInfo = msg?.contextInfo
                let quoted = contextInfo?.quotedMessage
                if (!quoted && contextInfo?.stanzaId) {
                    const pollMsg = Connection.store?.loadMessage?.(contextInfo.stanzaId)
                    const pollType = pollMsg && (
                        pollMsg.message?.pollCreationMessage ? 'pollCreationMessage' :
                        pollMsg.message?.pollCreationMessageV2 ? 'pollCreationMessageV2' :
                        pollMsg.message?.pollCreationMessageV3 ? 'pollCreationMessageV3' : null
                    )
                    const voterJid = (contextInfo.participant || '').decodeJid?.() || contextInfo.participant
                    if (pollMsg && pollType) {
                        const update = (pollMsg.pollUpdates || []).find(u => {
                            const v = (u.voter || '').decodeJid?.() || u.voter
                            return v === voterJid
                        })
                        const pollName = pollMsg.message[pollType]?.name || ''
                        const voteText = update?.selectedOptions?.length
                            ? update.selectedOptions.join(', ')
                            : null
                        return Object.defineProperties({
                            text: voteText || '',
                            pollName,
                            selectedOptions: update?.selectedOptions || []
                        }, {
                            mtype: { get() { return 'pollUpdateMessage' }, enumerable: true },
                            mediaMessage: { get() { return null }, enumerable: true },
                            mediaType: { get() { return null }, enumerable: true },
                            id: { get() { return contextInfo.stanzaId }, enumerable: true },
                            chat: { get() { return contextInfo.remoteJid || self.chat }, enumerable: true },
                            isBaileys: { get() { return this.id?.startsWith('BAE5') || false }, enumerable: true },
                            sender: { get() { return voterJid }, enumerable: true },
                            fromMe: { get() { return areJidsSameUser(voterJid, self.conn?.user.jid) }, enumerable: true },
                            vM: {
                                get() {
                                    return proto.WebMessageInfo.fromObject({
                                        key: { fromMe: this.fromMe, remoteJid: this.chat, id: this.id },
                                        message: pollMsg.message,
                                        ...(self.isGroup ? { participant: this.sender } : {})
                                    })
                                }
                            }
                        })
                    }
                    if (contextInfo?.stanzaId) {
                        return Object.defineProperties({}, {
                            text: { get() { return '' }, enumerable: true },
                            mtype: { get() { return 'pollUpdateMessage' }, enumerable: true },
                            mediaMessage: { get() { return null }, enumerable: true },
                            mediaType: { get() { return null }, enumerable: true },
                            id: { get() { return contextInfo.stanzaId }, enumerable: true },
                            chat: { get() { return contextInfo.remoteJid || self.chat }, enumerable: true },
                            isBaileys: { get() { return this.id?.startsWith('BAE5') || false }, enumerable: true },
                            sender: { get() { return voterJid }, enumerable: true },
                            fromMe: { get() { return areJidsSameUser(voterJid, self.conn?.user.jid) }, enumerable: true },
                            vM: {
                                get() {
                                    return proto.WebMessageInfo.fromObject({
                                        key: { fromMe: this.fromMe, remoteJid: this.chat, id: this.id },
                                        message: { pollUpdateMessage: {} },
                                        ...(self.isGroup ? { participant: this.sender } : {})
                                    })
                                }
                            }
                        })
                    }
                }
                if (!msg || !contextInfo || !quoted) return null
                for (let i = 0; i < 5; i++) {
                    const inner = quoted?.ephemeralMessage ||
                        quoted?.viewOnceMessage ||
                        quoted?.documentWithCaptionMessage ||
                        quoted?.viewOnceMessageV2 ||
                        quoted?.viewOnceMessageV2Extension ||
                        quoted?.editedMessage ||
                        quoted?.associatedChildMessage ||
                        quoted?.groupStatusMessage ||
                        quoted?.groupStatusMessageV2
                    if (!inner) break
                    quoted = inner.message
                }
                if (!quoted) return null
                const type = Object.keys(quoted)[0]
                let q = quoted[type]
                if (!q) q = {}
                const qPlain = JSON.parse(JSON.stringify(typeof q === 'string' ? { text: q } : q))
                const qRaw = JSON.parse(JSON.stringify(typeof q === 'string' ? { text: q } : q))
                const text = typeof q === 'string' ? q : (q.text || '')
                return Object.defineProperties(qPlain, {
                    mtype: {
                        get() {
                            return type
                        },
                        enumerable: true
                    },
                    mediaMessage: {
                        get() {
                            const Message = ((q.url || q.directPath) ? { ...quoted } : extractMessageContent(quoted)) || null
                            if (!Message) return null
                            const mtype = Object.keys(Message)[0]
                            return MediaType.includes(mtype) ? Message : null
                        },
                        enumerable: true
                    },
                    mediaType: {
                        get() {
                            let message
                            if (!(message = this.mediaMessage)) return null
                            return Object.keys(message)[0]
                        },
                        enumerable: true,
                    },
                    id: {
                        get() {
                            return contextInfo.stanzaId
                        },
                        enumerable: true
                    },
                    chat: {
                        get() {
                            return contextInfo.remoteJid || self.chat
                        },
                        enumerable: true
                    },
                    isBaileys: {
                        get() {
                            return this.id?.startsWith('BAE5') || false
                        },
                        enumerable: true
                    },
                    sender: {
                        get() {
                            if (contextInfo?.quotedParticipantPn) {
                                return decodeJid(contextInfo.quotedParticipantPn + '@s.whatsapp.net')
                            }
                            const raw = (contextInfo.participant || this.chat || '').decodeJid()
                            if (raw?.endsWith?.('@lid')) {
                                if (db.data?.users) {
                                    for (const [jid, u] of Object.entries(db.data.users).filter(([k]) => !k.startsWith('bf:'))) {
                                        if (jid.endsWith('@s.whatsapp.net') && u?.lid === raw) {
                                            return jid
                                        }
                                    }
                                    const lidUser = db.data.users[raw]
                                    if (lidUser?.number?.endsWith?.('@s.whatsapp.net')) {
                                        return lidUser.number
                                    }
                                }
                                return raw
                            }
                            return raw
                        },
                        enumerable: true
                    },
                    fromMe: {
                        get() {
                            return areJidsSameUser(this.sender, self.conn?.user.jid)
                        },
                        enumerable: true,
                    },
                    text: {
                        get() {
                            return text || this.caption || this.contentText || this.selectedDisplayText || ''
                        },
                        enumerable: true
                    },
                    mentionedJid: {
                        get() {
                            const jids = q.contextInfo?.mentionedJid || self.getQuotedObj()?.mentionedJid || []
                            return jids.map(jid => {
                                if (!jid?.endsWith?.('@lid')) return jid
                                if (db.data?.users?.[jid]?.number) return db.data.users[jid].number
                                const contact = Connection.store?.contacts?.[jid]
                                if (contact?.pn) return contact.pn + '@s.whatsapp.net'
                                const lidNum = jid.split('@')[0]
                                const gmd = self.conn?.groupMetadata?.get?.(self.chat) || self.conn?.groupMetadata?.[self.chat]
                                if (gmd?.participants) {
                                    const p = gmd.participants.find(p => p.id?.split('@')[0] === lidNum || p.lid?.split('@')[0] === lidNum)
                                    if (p?.id?.endsWith?.('@s.whatsapp.net')) return p.id
                                }
                                return jid
                            })
                        },
                        enumerable: true
                    },
                    pollName: {
                        get() {
                            return qRaw.name || ''
                        },
                        enumerable: true
                    },
                    name: {
                        get() {
                            const sender = this.sender
                            return sender ? self.conn?.getName(sender) : null
                        },
                        enumerable: true
                    },
                    album: {
                        get() {
                            if (type !== 'albumMessage') return []
                            return (self.conn?.loadAlbum?.(this.chat, this.id) || [])
                                .filter(c => c.message?.imageMessage || c.message?.videoMessage)
                                .sort((a, b) => Number(a.messageTimestamp?.toString() || 0) - Number(b.messageTimestamp?.toString() || 0))
                        },
                        enumerable: true
                    },
                    downloadAlbum: {
                        async value() {
                            const out = []
                            for (const c of this.album) {
                                const mtype = c.message.imageMessage ? 'imageMessage' : 'videoMessage'
                                const media = c.message[mtype]
                                const buffer = await self.conn?.downloadM(media, mtype.replace(/message/i, ''), {})
                                out.push({ type: mtype.replace(/message/i, ''), buffer, caption: media.caption || '', message: c })
                            }
                            return out
                        },
                        enumerable: true
                    },
                    vM: {
                        get() {
                            const children = type === 'albumMessage' ? this.album : []
                            const raw = type === 'albumMessage' && children.length
                                ? {
                                    ...qRaw,
                                    expectedImageCount: qRaw.expectedImageCount || children.filter(c => c.message.imageMessage).length,
                                    expectedVideoCount: qRaw.expectedVideoCount || children.filter(c => c.message.videoMessage).length
                                }
                                : qRaw
                            const vm = proto.WebMessageInfo.fromObject({
                                key: {
                                    fromMe: this.fromMe,
                                    remoteJid: this.chat,
                                    id: this.id
                                },
                                message: { [type]: raw },
                                ...(self.isGroup ? { participant: this.sender } : {})
                            })
                            if (children.length) vm.message.albumMessage.medias = children.map(c => c.message)
                            return vm
                        }
                    },
                    fakeObj: {
                        get() {
                            return this.vM
                        }
                    },
                    download: {
                        value(saveToFile = false) {
                            if (type === 'albumMessage') {
                                return Promise.all(this.album.map(c => {
                                    const mtype = c.message.imageMessage ? 'imageMessage' : 'videoMessage'
                                    return self.conn?.downloadM(c.message[mtype], mtype.replace(/message/i, ''), { saveToFile })
                                }))
                            }
                            const mtype = this.mediaType
                            if (!mtype || !this.mediaMessage) throw new Error('Quoted message is not a media message, cannot download.')
                            return self.conn?.downloadM(this.mediaMessage[mtype], mtype.replace(/message/i, ''), { saveToFile })
                        },
                        enumerable: true,
                        configurable: true,
                    },
                    reply: {
                        value(text, chatId, options) {
                            return self.conn?.reply(chatId ? chatId : this.chat, text, this.vM, options)
                        },
                        enumerable: true,
                    },
                    copy: {
                        value() {
                            const M = proto.WebMessageInfo
                            return smsg(conn, M.fromObject(M.toObject(this.vM)))
                        },
                        enumerable: true,
                    },
                    forward: {
                        value(jid, force = false, options) {
                            return self.conn?.sendMessage(jid, {
                                forward: this.vM, force, ...options
                            }, { ...options })
                        },
                        enumerable: true,
                    },
                    copyNForward: {
                        value(jid, forceForward = false, options) {
                            return self.conn?.copyNForward(jid, this.vM, forceForward, options)
                        },
                        enumerable: true,
                    },
                    cMod: {
                        value(jid, text = '', sender = this.sender, options = {}) {
                            return self.conn?.cMod(jid, this.vM, text, sender, options)
                        },
                        enumerable: true,
                    },
                    delete: {
                        value() {
                            return self.conn?.sendMessage(this.chat, { delete: this.vM.key })
                        },
                        enumerable: true,
                    },
                    react: {
                        value(payload) {
                            return self.conn ? self.conn.react(this.chat, payload, this.vM.key) : null
                        },
                        enumerable: true,
                    }
                })
            },
            enumerable: true
        },
        _text: {
            value: null,
            writable: true,
        },
        text: {
            get() {
                const msg = this.msg
                const text = (typeof msg === 'string' ? msg : msg?.text) || msg?.caption || msg?.contentText || ''
                return typeof this._text === 'string' ? this._text : '' || (typeof text === 'string' ? text : (
                    text?.selectedDisplayText ||
                    text?.hydratedTemplate?.hydratedContentText ||
                    text
                )) || ''
            },
            set(str) {
                return this._text = str
            },
            enumerable: true
        },
        mentionedJid: {
            get() {
                const jids = this.msg?.contextInfo?.mentionedJid?.length && this.msg.contextInfo.mentionedJid || []
                return jids.map(jid => {
                    if (!jid?.endsWith?.('@lid')) return jid
                    if (db.data?.users?.[jid]?.number) return db.data.users[jid].number
                    const contact = Connection.store?.contacts?.[jid]
                    if (contact?.pn) return contact.pn + '@s.whatsapp.net'
                    const lidNum = jid.split('@')[0]
                    const gmd = this.conn?.groupMetadata?.get?.(this.chat) || this.conn?.groupMetadata?.[this.chat]
                    if (gmd?.participants) {
                        const p = gmd.participants.find(p => p.id?.split('@')[0] === lidNum || p.lid?.split('@')[0] === lidNum)
                        if (p?.id?.endsWith?.('@s.whatsapp.net')) return p.id
                    }
                    return jid
                })
            },
            enumerable: true
        },
        name: {
            get() {
                return !nullish(this.pushName) && this.pushName || this.conn?.getName(this.sender)
            },
            enumerable: true
        },
        download: {
            value(saveToFile = false) {
                const mtype = this.mediaType
                return this.conn?.downloadM(this.mediaMessage[mtype], mtype.replace(/message/i, ''), { saveToFile })
            },
            enumerable: true,
            configurable: true
        },
        reply: {
            value(text, chatId, options) {
                return this.conn?.reply(chatId ? chatId : this.chat, text, this, options)
            }
        },
        copy: {
            value() {
                const M = proto.WebMessageInfo
                return smsg(this.conn, M.fromObject(M.toObject(this)))
            },
            enumerable: true
        },
        forward: {
            value(jid, force = false, options = {}) {
                return this.conn?.sendMessage(jid, {
                    forward: this, force, ...options
                }, { ...options })
            },
            enumerable: true
        },
        copyNForward: {
            value(jid, forceForward = false, options = {}) {
                return this.conn?.copyNForward(jid, this, forceForward, options)
            },
            enumerable: true
        },
        cMod: {
            value(jid, text = '', sender = this.sender, options = {}) {
                return this.conn?.cMod(jid, this, text, sender, options)
            },
            enumerable: true
        },
        getQuotedObj: {
            value() {
                if (!this.quoted.id) return null
                const q = proto.WebMessageInfo.fromObject(this.conn?.loadMessage(this.quoted.sender, this.quoted.id) || this.conn?.loadMessage(this.quoted.id) || this.quoted.vM)
                return smsg(this.conn, q)
            },
            enumerable: true
        },
        getQuotedMessage: {
            get() {
                return this.getQuotedObj
            }
        },
        delete: {
            value() {
                return this.conn?.sendMessage(this.chat, { delete: this.key })
            },
            enumerable: true
        },
        react: {
            value(payload) {
                return this.conn ? this.conn.react(this.chat, payload, this.key) : null
            },
            enumerable: true
        }
    })
}
export function logic(check, inp, out) {
    if (inp.length !== out.length) throw new Error('Input and Output must have same length')
    for (let i in inp) if (util.isDeepStrictEqual(check, inp[i])) return out[i]
    return null
}
export function protoType() {
    Buffer.prototype.toArrayBuffer = function toArrayBufferV2() {
        const ab = new ArrayBuffer(this.length)
        const view = new Uint8Array(ab)
        for (let i = 0; i < this.length; ++i) {
            view[i] = this[i]
        }
        return ab;
    }
    Buffer.prototype.toArrayBufferV2 = function toArrayBuffer() {
        return this.buffer.slice(this.byteOffset, this.byteOffset + this.byteLength)
    }
    ArrayBuffer.prototype.toBuffer = function toBuffer() {
        const buf = Buffer.alloc(this.byteLength)
        const view = new Uint8Array(this)
        for (let i = 0; i < buf.length; ++i) {
            buf[i] = view[i]
        }
        return buf;
    }
    Uint8Array.prototype.getFileType =
        ArrayBuffer.prototype.getFileType =
        Buffer.prototype.getFileType = function getFileType() {
            return fileTypeFromBuffer(this)
        }
    String.prototype.isNumber =
        Number.prototype.isNumber = function isNumber() {
            const int = parseInt(this)
            return typeof int === 'number' && !isNaN(int)
        }
    String.prototype.capitalize = function capitalize() {
        return this.charAt(0).toUpperCase() + this.slice(1, this.length)
    }
    String.prototype.sensorText = function sensorText() {
  var str = this.toString()
  var firstChar = str.charAt(0);
  var lastChar = str.charAt(str.length - 1);
  var middleChars = str.slice(1, -1);
  var regex = new RegExp("[a-zA-Z0-9]", "g");
  var hiddenText = middleChars.replace(regex, "*");
  var finalText = firstChar + hiddenText + lastChar;
return finalText;
    }
    String.prototype.capitalizeV2 = function capitalizeV2() {
        const str = this.split(' ')
        return str.map(v => v.capitalize()).join(' ')
    }
    String.prototype.decodeJid = function decodeJid() {
        if (/:\d+@/gi.test(this)) {
            const decode = jidDecode(this) || {}
            return (decode.user && decode.server && decode.user + '@' + decode.server || this).trim()
        } else return this.trim()
    }
    Number.prototype.toTimeString = function toTimeString() {
        const seconds = Math.floor((this / 1000) % 60)
        const minutes = Math.floor((this / (60 * 1000)) % 60)
        const hours = Math.floor((this / (60 * 60 * 1000)) % 24)
        const days = Math.floor((this / (24 * 60 * 60 * 1000)))
        return (
            (days ? `${days} day(s) ` : '') +
            (hours ? `${hours} hour(s) ` : '') +
            (minutes ? `${minutes} minute(s) ` : '') +
            (seconds ? `${seconds} second(s)` : '')
        ).trim()
    }
    Number.prototype.toSimpleNumber = function toSimpleNumber() {
  let number = this.toString()
  let result = ''
  const suffixes = ["", "K", "M", "B", "T", "Qr", "Qt", "Sx"];
  let suffixIndex = 0;
  if (this >= 1000) {
  while (number >= 1000 && suffixIndex < suffixes.length - 1) {
    number /= 1000;
    suffixIndex++;
  }
  result = number.toFixed(2) + suffixes[suffixIndex];
  } else if(this < 1000) { result = number }
  return result
}
    Number.prototype.getRandom =
        String.prototype.getRandom =
        Array.prototype.getRandom = function getRandom() {
            if (Array.isArray(this) || this instanceof String) return this[Math.floor(Math.random() * this.length)]
            return Math.floor(Math.random() * this)
        }
}
function nullish(args) {
    return !(args !== null && args !== undefined)
}
function stickerToB64Url(buffer) {
    return Buffer.from(buffer)
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/g, '')
}
function stickerIsWebP(buffer) {
    return buffer.length >= 12 &&
        buffer.toString('ascii', 0, 4) === 'RIFF' &&
        buffer.toString('ascii', 8, 12) === 'WEBP'
}
function stickerIsAnimatedWebP(buffer) {
    if (!stickerIsWebP(buffer)) return false
    let offset = 12
    while (offset < buffer.length - 8) {
        const chunk = buffer.toString('ascii', offset, offset + 4)
        const size = buffer.readUInt32LE(offset + 4)
        if (chunk === 'VP8X' && (buffer[offset + 8] & 0x02)) return true
        if (chunk === 'ANIM' || chunk === 'ANMF') return true
        offset += 8 + size + (size % 2)
    }
    return false
}
function classifyStickerPackItem(buffer, stickerMessage) {
    if (stickerMessage?.isLottie) {
        return { ext: 'json', mimetype: 'application/json', isAnimated: true, isLottie: true }
    }
    return { ext: 'webp', mimetype: 'image/webp', isAnimated: stickerIsAnimatedWebP(buffer), isLottie: false }
}
const STICKER_ANIM_MAX_BYTES = 480 * 1024
const STICKER_ANIM_PROFILES = [
    { fps: 12, quality: 50 },
    { fps: 10, quality: 35 },
    { fps: 8, quality: 25 },
]
const STICKER_NICE_PATH = fs.existsSync('/usr/bin/nice') ? '/usr/bin/nice' : null
async function runStickerFfmpeg(args) {
    const bin = STICKER_NICE_PATH || FFMPEG_PATH
    const pre = STICKER_NICE_PATH ? ['-n', '10', FFMPEG_PATH] : []
    await execFileAsync(bin, [...pre, '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-threads', '1', '-filter_threads', '1', ...args], { maxBuffer: 1024 * 1024 * 16 })
}
async function withStickerTmp(buffer, ext, fn) {
    const tmpDir = getTmpDir()
    const base = path.join(tmpDir, `stk_${Date.now()}_${Math.random().toString(36).slice(2)}`)
    const input = `${base}.${ext || 'bin'}`
    const cleanup = [input]
    try {
        await fs.promises.writeFile(input, buffer)
        return await fn(input, (suffix) => {
            const f = `${base}${suffix}`
            cleanup.push(f)
            return f
        })
    } finally {
        for (const f of cleanup) fs.promises.unlink(f).catch(() => {})
    }
}
async function convertToAnimatedWebp(buffer, ext) {
    const isWebm = ext === 'webm' || ext === 'mkv'
    return await withStickerTmp(buffer, ext, async (input, tmpName) => {
        const out = tmpName('.webp')
        let best = null
        for (const { fps, quality } of STICKER_ANIM_PROFILES) {
            const vf = [
                `fps=${fps}`,
                'scale=512:512:force_original_aspect_ratio=decrease:flags=bilinear',
                'format=rgba',
                'pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0',
                'setsar=1',
            ].join(',')
            const encode = ['-vf', vf, '-vcodec', 'libwebp_anim', '-lossless', '0', '-q:v', String(quality), '-compression_level', '0', '-loop', '0', '-an', '-vsync', '0', out]
            if (isWebm) {
                try {
                    await runStickerFfmpeg(['-t', '10', '-c:v', 'libvpx-vp9', '-i', input, ...encode])
                } catch {
                    await runStickerFfmpeg(['-t', '10', '-i', input, ...encode])
                }
            } else {
                await runStickerFfmpeg(['-t', '10', '-i', input, ...encode])
            }
            best = await fs.promises.readFile(out)
            if (best.length <= STICKER_ANIM_MAX_BYTES) break
        }
        return best
    })
}
async function stickerFirstFramePng(buffer, ext) {
    const isWebm = ext === 'webm' || ext === 'mkv'
    return await withStickerTmp(buffer, ext, async (input, tmpName) => {
        const out = tmpName('.png')
        const tail = ['-frames:v', '1', out]
        if (isWebm) {
            try {
                await runStickerFfmpeg(['-c:v', 'libvpx-vp9', '-i', input, ...tail])
            } catch {
                await runStickerFfmpeg(['-i', input, ...tail])
            }
        } else {
            await runStickerFfmpeg(['-i', input, ...tail])
        }
        return await fs.promises.readFile(out)
    })
}
async function makeStickerTrayFromAny(buffer) {
    try {
        const type = await fileTypeFromBuffer(buffer).catch(() => null)
        const isVideo = type && (/video/i.test(type.mime) || type.ext === 'gif' || type.ext === 'webm')
        const source = isVideo ? await stickerFirstFramePng(buffer, type.ext) : buffer
        return await jimp.resize(source, 252, 252, { fit: 'cover', out: 'webp' })
    } catch {
        return null
    }
}
async function ensureStickerIsWebp(buffer, stickerMessage) {
    if (stickerMessage?.isLottie) return buffer
    if (stickerIsWebP(buffer)) return buffer
    const type = await fileTypeFromBuffer(buffer).catch(() => null)
    if (type && (/video/i.test(type.mime) || type.ext === 'gif')) {
        return await convertToAnimatedWebp(buffer, type.ext)
    }
    return await jimp.resize(buffer, 512, 512, {
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 },
        out: 'webp',
    })
}
async function resolveStickerToBuffer(input) {
    if (!input) throw new Error('Media is empty')
    if (Buffer.isBuffer(input)) return input
    if (typeof input === 'string') return resolveStickerToBuffer({ url: input })
    if (input.buffer && Buffer.isBuffer(input.buffer)) return input.buffer
    if (input.url) {
        const url = input.url
        if (typeof url !== 'string') throw new Error('invalid url')
        if (/^data:/i.test(url)) {
            const base64 = url.split(',')[1] ?? ''
            return Buffer.from(base64, 'base64')
        }
        if (/^https?:\/\//i.test(url)) {
            const res = await fetch(url)
            if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`)
            return Buffer.from(await res.arrayBuffer())
        }
        return await fs.promises.readFile(url)
    }
    throw new Error('Unrecognized media format (requires url/buffer)')
}
async function uploadStickerToServer(conn, buffer, { hkdf, mediaPath, mediaKey = crypto.randomBytes(32) }) {
    const expanded = Buffer.from(
        crypto.hkdfSync('sha256', mediaKey, Buffer.alloc(32), Buffer.from(hkdf), 112),
    )
    const iv = expanded.subarray(0, 16)
    const cipherKey = expanded.subarray(16, 48)
    const macKey = expanded.subarray(48, 80)
    const cipher = crypto.createCipheriv('aes-256-cbc', cipherKey, iv)
    const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()])
    const mac = crypto
        .createHmac('sha256', macKey)
        .update(iv)
        .update(encrypted)
        .digest()
        .subarray(0, 10)
    const encBuffer = Buffer.concat([encrypted, mac])
    const fileSha256 = crypto.createHash('sha256').update(buffer).digest()
    const fileEncSha256 = crypto.createHash('sha256').update(encBuffer).digest()
    const iq = await conn.query({
        tag: 'iq',
        attrs: {
            id: conn.generateMessageTag?.() ?? Date.now().toString(),
            to: 's.whatsapp.net',
            type: 'set',
            xmlns: 'w:m',
        },
        content: [{ tag: 'media_conn', attrs: {} }],
    })
    const mediaConn = iq.content?.find(v => v.tag === 'media_conn')
    if (!mediaConn) throw new Error('media_conn not found')
    const auth = mediaConn.attrs?.auth
    if (!auth) throw new Error('auth media_conn not found')
    const hosts = (mediaConn.content || [])
        .filter(v => v.tag === 'host')
        .map(v => v.attrs?.hostname)
        .filter(Boolean)
    if (!hosts.length) throw new Error('upload host not found')
    const token = encodeURIComponent(
        fileEncSha256.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, ''),
    )
    let lastError
    for (const host of hosts) {
        try {
            const json = await new Promise((resolve, reject) => {
                const url = new URL(
                    `https://${host}${mediaPath}/${token}?auth=${encodeURIComponent(auth)}&token=${token}`,
                )
                const req = https.request(
                    {
                        hostname: url.hostname,
                        port: 443,
                        path: url.pathname + url.search,
                        method: 'POST',
                        headers: {
                            Origin: 'https://web.whatsapp.com',
                            Referer: 'https://web.whatsapp.com/',
                            'Content-Type': 'application/octet-stream',
                            'Content-Length': encBuffer.length,
                        },
                    },
                    (res) => {
                        let body = ''
                        res.on('data', c => body += c)
                        res.on('end', () => {
                            if (res.statusCode < 200 || res.statusCode >= 300) {
                                return reject(new Error(`Upload failed with status ${res.statusCode}: ${body}`))
                            }
                            try {
                                resolve(JSON.parse(body))
                            } catch {
                                reject(new Error(`Response is not JSON: ${body}`))
                            }
                        })
                    },
                )
                req.on('error', reject)
                req.write(encBuffer)
                req.end()
            })
            const directPath = json.direct_path ?? json.directPath ?? json.url ?? json.path
            if (!directPath) throw new Error('directPath not found')
            return {
                mediaKey,
                fileLength: buffer.length,
                fileSha256,
                fileEncSha256,
                directPath,
                ...json,
            }
        } catch (e) {
            lastError = e
        }
    }
    throw lastError ?? new Error('All upload hosts failed')
}
async function buildStickerPackMessage(conn, items, { trayBuffer, name, publisher, description } = {}) {
    if (!items?.length) throw new Error('Pack cannot be empty')
    const zip = new JSZip()
    const stickersMetadata = []
    for (const item of items) {
        const stampedBuffer = (!item.isLottie && item.mimetype === 'image/webp')
            ? await stickerAddExif(item.buffer, name || 'Sticker Pack', publisher || '')
            : item.buffer
        const fileName = `${stickerToB64Url(crypto.createHash('sha256').update(stampedBuffer).digest())}.${item.ext}`
        zip.file(fileName, stampedBuffer)
        stickersMetadata.push({
            fileName,
            isAnimated: item.isAnimated,
            emojis: [''],
            accessibilityLabel: '',
            isLottie: item.isLottie,
            mimetype: item.mimetype,
        })
    }
    const trayIconFileName = 'tray_icon.webp'
    let resolvedTray = trayBuffer ? await makeStickerTrayFromAny(trayBuffer) : null
    if (!resolvedTray) {
        for (const it of items) {
            if (it.isLottie) continue
            resolvedTray = await makeStickerTrayFromAny(it.source || it.buffer)
            if (resolvedTray) break
        }
    }
    if (!resolvedTray) resolvedTray = await jimp.create(252, 252, 0x00000000).getBuffer('image/webp')
    zip.file(trayIconFileName, resolvedTray)
    const archive = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' })
    const packUpload = await uploadStickerToServer(conn, archive, {
        hkdf: 'WhatsApp Sticker Pack Keys',
        mediaPath: '/mms/sticker-pack',
    })
    const thumbnailBuffer = await jimp.resize(resolvedTray, 252, 252, { fit: 'cover', out: 'jpeg' })
    const thumbUpload = await uploadStickerToServer(conn, thumbnailBuffer, {
        hkdf: 'WhatsApp Sticker Pack Thumbnail Keys',
        mediaPath: '/mms/thumbnail-sticker-pack',
        mediaKey: packUpload.mediaKey,
    })
    return {
        messageContextInfo: {
            messageSecret: crypto.randomBytes(32),
        },
        stickerPackMessage: {
            stickerPackId: 'Pack_' + crypto.randomBytes(8).toString('hex'),
            name: name || 'Sticker Pack',
            publisher: publisher || '',
            packDescription: description || '',
            stickers: stickersMetadata,
            fileLength: packUpload.fileLength,
            fileSha256: packUpload.fileSha256,
            fileEncSha256: packUpload.fileEncSha256,
            mediaKey: packUpload.mediaKey,
            directPath: packUpload.directPath,
            mediaKeyTimestamp: Math.floor(Date.now() / 1000),
            stickerPackSize: packUpload.fileLength,
            stickerPackOrigin: 2,
            trayIconFileName,
            thumbnailDirectPath: thumbUpload.directPath,
            thumbnailSha256: thumbUpload.fileSha256,
            thumbnailEncSha256: thumbUpload.fileEncSha256,
            thumbnailHeight: 252,
            thumbnailWidth: 252,
            imageDataHash: thumbUpload.fileSha256.toString('base64'),
        },
    }
}
export function installSendStickerPack(conn) {
    conn.sendStickerPack = async (jid, options = {}, quoted) => {
        const { cover, stickers, name, publisher, description, concurrency = 1 } = options
        if (!stickers?.length) throw new Error('stickers cannot be empty')
        const results = new Array(stickers.length).fill(null)
        let cursor = 0
        const worker = async () => {
            while (cursor < stickers.length) {
                const i = cursor++
                const s = stickers[i]
                const descriptor = s?.data ?? s
                try {
                    const source = await resolveStickerToBuffer(descriptor)
                    const buffer = await ensureStickerIsWebp(source, s)
                    const type = classifyStickerPackItem(buffer, s)
                    results[i] = { buffer, source: (i < 3 && buffer !== source) ? source : undefined, ...type }
                } catch {}
            }
        }
        await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, stickers.length)) }, worker))
        const items = results.filter(Boolean)
        if (!items.length) throw new Error('All stickers failed to process')
        let trayBuffer
        if (cover) {
            try {
                const first = stickers[0]?.data ?? stickers[0]
                trayBuffer = (cover.url && first?.url === cover.url && results[0])
                    ? (results[0].source ?? results[0].buffer)
                    : await resolveStickerToBuffer(cover)
            } catch {}
        }
        const message = await buildStickerPackMessage(conn, items, {
            trayBuffer,
            name,
            publisher,
            description,
        })
        return conn.relayMessage(jid, message, { ...(quoted ? { quoted } : {}), ...pickHidden(options) })
    }
    return conn
}

const DISCORD_MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav',
  pdf: 'application/pdf', zip: 'application/zip', txt: 'text/plain', json: 'application/json'
}

function discordMedia(att) {
  if (!att) return null
  const url = att.url
  const name = att.name || att.filename || ''
  const ext = (/\.([a-z0-9]{1,5})(?:\?.*)?$/i.exec(String(name || url)) || [])[1]
  const mimetype = String(att.contentType || att.content_type || '').split(';')[0] || DISCORD_MIME[String(ext || '').toLowerCase()] || ''
  const mediaType = /^image\//.test(mimetype) ? 'imageMessage' : /^video\//.test(mimetype) ? 'videoMessage' : /^audio\//.test(mimetype) ? 'audioMessage' : 'documentMessage'
  return {
    mimetype,
    mediaType,
    fileName: name,
    fileLength: att.size || 0,
    url,
    download: async () => {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`Download failed (${res.status})`)
      return Buffer.from(await res.arrayBuffer())
    }
  }
}

async function discordSendText(src, content) {
  const parts = chunkText(waToDiscord(content))
  let last = null
  for (const part of parts.length ? parts : ['\u200b']) last = await src.reply({ content: part })
  return last
}

export function smsgDiscord(conn, src, attachment = src.attachment) {
  const message = src.message || null
  const interaction = src.interaction || null
  const user = src.user || null
  const referenceId = message?.reference?.messageId || null
  const cached = referenceId ? message?.channel?.messages?.cache?.get?.(referenceId) : null
  const mentioned = message?.mentions?.users?.keys ? [...message.mentions.users.keys()] : []
  const own = discordMedia(attachment)
  const quotedMedia = discordMedia(cached?.attachments?.first?.())
  const chat = src.channel?.id ?? null
  const sender = user?.id ?? null
  const id = (message || interaction)?.id ?? null
  const name = user?.globalName || user?.username || ''
  const fromMe = !!user && user.id === conn.user?.id
  return {
    platform: 'discord',
    id,
    key: { id, remoteJid: chat, fromMe, participant: sender },
    chat,
    sender,
    name,
    pushName: name,
    fromMe,
    isBaileys: false,
    isBot: !!user?.bot,
    isGroup: !!src.guild,
    text: src.raw || '',
    mtype: interaction ? 'interaction' : 'message',
    mediaType: own?.mediaType || null,
    mimetype: own?.mimetype || '',
    fileName: own?.fileName || '',
    fileLength: own?.fileLength || 0,
    msg: own ? { mimetype: own.mimetype, fileName: own.fileName, fileLength: own.fileLength } : {},
    download: own ? own.download : async () => { throw new Error('This message has no attachment') },
    mentionedJid: mentioned,
    quoted: referenceId
      ? {
          id: referenceId,
          chat,
          sender: cached?.author?.id ?? null,
          text: cached?.content ?? '',
          mediaType: quotedMedia?.mediaType || null,
          mimetype: quotedMedia?.mimetype || '',
          fileName: quotedMedia?.fileName || '',
          download: quotedMedia ? quotedMedia.download : async () => { throw new Error('The quoted message has no attachment') }
        }
      : null,
    guild: src.guild ?? null,
    channel: src.channel ?? null,
    member: src.member ?? null,
    user,
    message,
    interaction,
    reply: async content => {
      if (typeof content === 'string') return discordSendText(src, content)
      if (Buffer.isBuffer(content)) return src.reply({ files: [{ attachment: content, name: 'file' }] })
      return src.reply(content)
    },
    edit: async content => src.edit(typeof content === 'string' ? { content } : content),
    react: async emoji => src.react(emoji),
    defer: async () => src.defer(),
    delete: async () => (message ? message.delete() : null)
  }
}

export const optionTypes = Object.fromEntries(Object.entries(ApplicationCommandOptionType).map(([key, value]) => [key.toLowerCase(), value]))

export const actions = new Map()
const actionMax = 3000

export function randomId(size = 10) {
  return crypto.randomBytes(Math.ceil(size / 2)).toString('hex').slice(0, size)
}

export function registerAction(userId, text, ttl = 30 * 60 * 1000) {
  const now = Date.now()
  if (actions.size >= actionMax) {
    for (const [key, entry] of actions) {
      if (entry.expires < now || actions.size >= actionMax) actions.delete(key)
      if (actions.size < actionMax * 0.8) break
    }
  }
  const key = randomId(12)
  actions.set(key, { text, userId, expires: now + ttl })
  return key
}

export function prefixList() {
  const raw = global.config?.prefix
  const list = Array.isArray(raw) && raw.length ? raw : raw && !Array.isArray(raw) ? [raw] : ['.', '/', '!']
  return list.filter(v => (typeof v === 'string' && v) || v instanceof RegExp)
}

export function primaryPrefix(guildId = null) {
  const custom = guildPrefix(guildId)
  if (custom) return custom
  const first = prefixList().find(v => typeof v === 'string')
  return first || '.'
}

export function prefixesFor(guildId = null) {
  const custom = guildPrefix(guildId)
  return custom ? [custom] : prefixList()
}

export function prefixesOf(guildId = null) {
  return prefixesFor(guildId).filter(v => typeof v === 'string')
}

export function matchPrefix(content, list) {
  const sorted = [...list].sort((x, y) => String(y).length - String(x).length)
  for (const item of sorted) {
    if (typeof item === 'string') {
      if (content.startsWith(item)) return item
    } else {
      item.lastIndex = 0
      const found = item.exec(content)
      if (found && found.index === 0 && found[0]) return found[0]
    }
  }
  return null
}

export function parseOptions(options) {
  const args = {}
  const walk = list => {
    for (const opt of list || []) {
      if (opt.type === 1 || opt.type === 2) walk(opt.options)
      else args[opt.name] = opt.user ?? opt.channel ?? opt.role ?? opt.attachment ?? opt.value
    }
  }
  walk(options?.data)
  return args
}

export async function parsePrefixArgs(cmd, src) {
  const args = {}
  const options = (cmd.options || []).filter(opt => !opt.slashOnly)
  if (!options.length) return args

  const typeOf = opt => (typeof opt.type === 'number' ? Object.keys(optionTypes).find(k => optionTypes[k] === opt.type) : String(opt.type || 'string').toLowerCase())
  const lastString = options.map(typeOf).lastIndexOf('string')
  let rest = src.text || ''

  const take = () => {
    const found = /^(\S+)\s*([\s\S]*)$/.exec(rest)
    if (!found) return null
    rest = found[2]
    return found[1]
  }

  for (let i = 0; i < options.length; i++) {
    const opt = options[i]
    const type = typeOf(opt)

    if (type === 'attachment') {
      if (src.attachment) args[opt.name] = src.attachment
      continue
    }

    if (type === 'string' && i === lastString) {
      const value = rest.trim()
      if (value) args[opt.name] = value
      rest = ''
      continue
    }

    const token = take()
    if (token == null) continue

    if (type === 'user') {
      const id = /^<@!?(\d+)>$/.exec(token)?.[1] || (/^\d{15,22}$/.test(token) ? token : null)
      if (id) {
        const found = src.message?.mentions?.users?.get(id) || await global.discord.client.users.fetch(id).catch(() => null)
        if (found) args[opt.name] = found
      } else {
        rest = `${token} ${rest}`
      }
    } else if (type === 'integer' || type === 'number') {
      const num = Number(token)
      if (Number.isFinite(num)) args[opt.name] = type === 'integer' ? Math.trunc(num) : num
      else rest = `${token} ${rest}`
    } else if (type === 'boolean') {
      args[opt.name] = /^(true|yes|on|1|y)$/i.test(token)
    } else {
      args[opt.name] = token
    }
  }
  return args
}

export function makeInteractionSource(interaction, { raw = '', kindLabel = 'Slash' } = {}) {
  let firstId = null
  let expired = false
  const viaChannel = payload => {
    const body = normalizeEdit(normalizePayload(payload))
    return interaction.channel?.send?.(body)
  }
  const src = {
    raw,
    kindLabel,
    kind: 'interaction',
    interaction,
    message: null,
    user: interaction.user,
    member: interaction.member,
    guild: interaction.guild,
    channel: interaction.channel,
    inGuild: interaction.inGuild(),
    text: null,
    prefix: '/',
    attachment: null,
    async reply(payload) {
      if (expired) return viaChannel(payload)
      const body = normalizePayload(payload, { interaction: true })
      let sent
      try {
        if (interaction.replied) {
          sent = await interaction.followUp(body)
        } else if (interaction.deferred) {
          sent = await interaction.editReply(normalizeEdit(body))
        } else {
          await interaction.reply(body)
          sent = await interaction.fetchReply().catch(() => null)
        }
      } catch (err) {
        if (err?.code !== 10062) throw err
        expired = true
        return viaChannel(payload)
      }
      if (sent?.id && !firstId) firstId = sent.id
      return sent
    },
    async edit(payload) {
      if (expired) return viaChannel(payload)
      return interaction.editReply(normalizeEdit(normalizePayload(payload, { interaction: true })))
    },
    async editById(id, payload) {
      const body = normalizeEdit(normalizePayload(payload, { interaction: true }))
      if (!firstId || id === firstId) return interaction.editReply(body)
      return interaction.webhook.editMessage(id, body)
    },
    async deleteById(id) {
      if (!firstId || id === firstId) return interaction.deleteReply()
      return interaction.webhook.deleteMessage(id)
    },
    async defer(ephemeral = false) {
      if (expired || interaction.deferred || interaction.replied) return
      try {
        await interaction.deferReply(ephemeral ? { flags: ephemeralFlag } : {})
      } catch (err) {
        if (err?.code !== 10062) throw err
        expired = true
      }
    },
    async react() {},
    async getQuoted() {
      return null
    },
    async deny(content) {
      if (expired) return viaChannel({ content })
      const body = { content, flags: ephemeralFlag, allowedMentions: { parse: [] } }
      try {
        if (interaction.replied) return await interaction.followUp(body)
        if (interaction.deferred) return await interaction.editReply({ content, allowedMentions: { parse: [] } })
        return await interaction.reply(body)
      } catch (err) {
        if (err?.code !== 10062) throw err
        expired = true
        return viaChannel({ content })
      }
    }
  }
  return src
}

export function makeMessageSource(message, { kindLabel = 'Text' } = {}) {
  let last = null
  let reacted = null
  const sentMap = new Map()
  const attachment = message.attachments?.first?.()
  const src = {
    raw: message.content || '',
    kindLabel,
    kind: 'message',
    interaction: null,
    message,
    user: message.author,
    member: message.member,
    guild: message.guild,
    channel: message.channel,
    inGuild: !!message.guild,
    text: '',
    prefix: primaryPrefix(message.guild?.id ?? null),
    attachment: toAttachment(attachment),
    async reply(payload) {
      const body = normalizePayload(payload)
      try {
        last = await message.reply({ ...body, failIfNotExists: false })
      } catch {
        last = await message.channel.send(body)
      }
      if (last?.id) sentMap.set(last.id, last)
      return last
    },
    async editById(id, payload) {
      const target = sentMap.get(id) || await message.channel.messages.fetch(id).catch(() => null)
      return target?.edit(normalizePayload(payload))
    },
    async deleteById(id) {
      const target = sentMap.get(id) || await message.channel.messages.fetch(id).catch(() => null)
      sentMap.delete(id)
      return target?.delete()
    },
    async edit(payload) {
      if (!last) return src.reply(payload)
      last = await last.edit(normalizePayload(payload))
      return last
    },
    async defer() {
      message.channel?.sendTyping?.().catch(() => {})
    },
    async react(emoji) {
      if (typeof emoji !== 'string' || !emoji) return
      try {
        if (reacted && reacted !== emoji) await message.reactions.cache.get(reacted)?.users.remove(message.client.user.id).catch(() => {})
        await message.react(emoji)
        reacted = emoji
      } catch {}
    },
    async getQuoted() {
      const ref = message.reference?.messageId
      if (!ref) return null
      const replied = message.channel.messages.cache.get(ref) || await message.channel.messages.fetch(ref).catch(() => null)
      if (!replied) return null
      return {
        id: replied.id,
        authorId: replied.author?.id,
        text: replied.content || '',
        attachment: toAttachment(replied.attachments?.first?.())
      }
    },
    async deny(content) {
      return src.reply({ content })
    }
  }
  return src
}

function discordButton(ctx, item) {
  if (!item || typeof item !== 'object') return null
  const label = clip(item.label || item.text || '', 80)
  const base = {
    type: 2,
    ...(label ? { label } : {}),
    ...(item.emoji ? { emoji: discordEmoji(item.emoji) } : {}),
    ...(item.disabled ? { disabled: true } : {})
  }
  if (item.url) return { ...base, style: 5, url: item.url }
  const id = item.action ? `hb:b:${ctx.registerAction(String(item.action))}` : item.id
  if (!id) return null
  const style = typeof item.style === 'number' ? item.style : { primary: 1, secondary: 2, success: 3, danger: 4, link: 5 }[item.style] || 2
  return { ...base, style, custom_id: String(id) }
}

function discordButtonRows(ctx, button) {
  const list = [].concat(button)
  const groups = list.some(Array.isArray)
    ? list.map(group => [].concat(group))
    : Array.from({ length: Math.ceil(list.length / 5) }, (_, index) => list.slice(index * 5, index * 5 + 5))
  return groups
    .map(group => ({ type: 1, components: group.map(item => discordButton(ctx, item)).filter(Boolean).slice(0, 5) }))
    .filter(row => row.components.length)
}

function discordSelectRow(ctx, select) {
  const options = (select.options || []).slice(0, 25).map(option => ({
    label: clip(option.label || option.text || '-', 100),
    value: option.action ? ctx.registerAction(String(option.action)) : String(option.value ?? option.label ?? '-'),
    ...(option.description ? { description: clip(option.description, 100) } : {}),
    ...(option.emoji ? { emoji: discordEmoji(option.emoji) } : {}),
    ...(option.default ? { default: true } : {})
  }))
  if (!options.length) return null
  return {
    type: 1,
    components: [{
      type: 3,
      custom_id: select.id || `hb:m:${ctx.randomId()}`,
      placeholder: clip(select.placeholder || 'Select', 150),
      options,
      ...(select.min !== undefined ? { min_values: select.min } : {}),
      ...(select.max !== undefined ? { max_values: select.max } : {})
    }]
  }
}

export async function discordMessage(ctx, chat, payload = {}) {
  const input = await resolveMedia(payload)
  if (input.text !== undefined) {
    input.content = input.text
    delete input.text
  }
  const embeds = [].concat(input.embeds || [], input.embed || [])
  delete input.embed
  if (embeds.length) input.embeds = embeds.slice(0, 10).map(embed => ({ color: embedColor, ...embed }))
  if (input.file) input.files = [].concat(input.files || [], input.file)
  delete input.file
  const rows = [...(input.components || [])]
  if (input.button) rows.push(...discordButtonRows(ctx, input.button))
  for (const select of [].concat(input.select || [])) {
    const row = discordSelectRow(ctx, select)
    if (row) rows.push(row)
  }
  delete input.button
  delete input.select
  if (input.gallery) {
    const gallery = input.gallery
    delete input.gallery
    const built = await buildGallery(gallery.images, [...(input.files || [])])
    const inner = []
    const text = [gallery.text, input.content].filter(Boolean).join('\n')
    if (text) inner.push({ type: 10, content: text.slice(0, 4000) })
    if (built.items.length) inner.push({ type: 12, items: built.items })
    if (rows.length) inner.push({ type: 14, divider: true, spacing: 1 }, ...rows.slice(0, 5))
    input.components = [{ type: 17, accent_color: embedColor, components: inner }]
    input.flags = componentsV2
    if (built.files.length) input.files = built.files
    delete input.content
    delete input.embeds
  } else if (rows.length) {
    input.components = rows.slice(0, 5)
  }
  const target = chat || ctx.channel?.id
  const here = !target || String(target) === String(ctx.channel?.id || '')
  const deliverBody = body => here
    ? ctx.reply(body)
    : ctx.client.rest.post(`/channels/${target}/messages`, toRequest(normalizePayload(body)))
  const parts = input.content ? chunkText(String(input.content)) : []
  if (parts.length > 1) {
    for (const part of parts.slice(0, -1)) await deliverBody({ content: part })
    input.content = parts[parts.length - 1]
  }
  return deliverBody(input)
}

export function withDiscord(conn, ctx) {
  return Object.assign(Object.create(conn), {
    discord: (chat, payload) => discordMessage(ctx, chat, payload)
  })
}

export function isTextChannel(channel) {
  return !!channel && [0, 5, 10, 11, 12, 15].includes(Number(channel.type))
}

export async function resolveChannel(guild, input) {
  const id = snowflakeOf(input)
  if (!id) return null
  const cached = guild.channels.cache.get(id)
  if (cached) return cached
  const data = await guild.client.rest.get(`/channels/${id}`).catch(() => null)
  if (!data || data.guild_id !== guild.id) return null
  return guild.client.resolveChannel(data, guild)
}

export async function resolveMember(guild, input) {
  const id = snowflakeOf(input)
  if (!id) return null
  return guild.members.cache.get(id) || (await guild.members.fetch(id).catch(() => null))
}

export async function fetchRoles(guild) {
  const list = await guild.client.rest.get(`/guilds/${guild.id}/roles`).catch(() => null)
  if (Array.isArray(list)) guild.update({ roles: list })
  return guild.roles.cache
}

export async function resolveRole(guild, input) {
  if (!input) return null
  if (typeof input === 'object' && input.id) return guild.roles.cache.get(input.id) || null
  const id = snowflakeOf(input)
  const find = () => {
    if (id) return guild.roles.cache.get(id) || null
    const name = String(input).trim().toLowerCase()
    return guild.roles.cache.find(role => role.name.toLowerCase() === name) || null
  }
  let role = find()
  if (!role) {
    await fetchRoles(guild)
    role = find()
  }
  return role
}

function topPosition(guild, member) {
  let top = 0
  for (const id of member.roleIds || []) {
    const role = guild.roles.cache.get(id)
    if (role && role.position > top) top = role.position
  }
  return top
}

async function botMember(guild) {
  return guild.members.me || (await guild.members.fetch(guild.client.user.id).catch(() => null))
}

export async function canManage(guild, target) {
  if (target.id === guild.ownerId) return false
  const me = await botMember(guild)
  return !!me && topPosition(guild, me) > topPosition(guild, target)
}

export async function roleAssignable(guild, role) {
  if (role.id === guild.id || role.managed) return false
  const me = await botMember(guild)
  return !!me && topPosition(guild, me) > role.position
}

export function hierarchyError(guild, actor, target) {
  if (target.id === guild.ownerId) return 'I cannot act on the server owner.'
  if (actor.id === guild.ownerId) return null
  if (topPosition(guild, target) >= topPosition(guild, actor)) {
    return 'You cannot act on a member with an equal or higher role.'
  }
  return null
}

export async function roleManageError(guild, actor, role, isOwner = false) {
  if (role.managed) return 'That role is managed by an integration and cannot be changed.'
  if (role.id === guild.id) return 'You cannot manage the @everyone role.'
  if (!(await roleAssignable(guild, role))) return 'I cannot manage that role, check my Manage Roles permission and role position.'
  if (!isOwner && actor.id !== guild.ownerId && role.position >= topPosition(guild, actor)) {
    return 'You cannot manage a role equal to or higher than your own.'
  }
  return null
}

export function addMemberRole(guild, userId, roleId, reason) {
  return guild.client.rest.put(`/guilds/${guild.id}/members/${userId}/roles/${roleId}`, { reason })
}

export function removeMemberRole(guild, userId, roleId, reason) {
  return guild.client.rest.delete(`/guilds/${guild.id}/members/${userId}/roles/${roleId}`, { reason })
}

export function displayNameOf(member) {
  return member.nick || member.user.globalName || member.user.username
}
