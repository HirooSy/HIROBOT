import {
    getBinaryNodeChild,
    getBinaryNodeChildren,
    S_WHATSAPP_NET,
    prepareWAMessageMedia,
    generateMessageIDV2,
    proto,
    downloadContentFromMessage,
} from 'baileys'
import { writeFileSync, readFileSync, unlinkSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { randomBytes } from 'crypto'

const execFileAsync = promisify(execFile)

function readVarint(buf, pos) {
    let val = 0
    let shift = 0
    while (pos < buf.length) {
        const b = buf[pos++]
        val |= (b & 0x7f) << shift
        if ((b & 0x80) === 0) return [val >>> 0, pos]
        shift += 7
    }
    return [val >>> 0, pos]
}

function extractLengthDelimitedField(buf, targetTag) {
    let pos = 0
    while (pos < buf.length) {
        const [tag, afterTag] = readVarint(buf, pos)
        pos = afterTag
        const wire = tag & 7
        if (wire === 0) {
            [, pos] = readVarint(buf, pos)
        } else if (wire === 1) {
            pos += 8
        } else if (wire === 2) {
            const [len, afterLen] = readVarint(buf, pos)
            const end = afterLen + len
            if (tag === targetTag && end <= buf.length) {
                return buf.subarray(afterLen, end)
            }
            pos = end
        } else if (wire === 5) {
            pos += 4
        } else {
            break
        }
    }
    return null
}

function ensureAudioStickerPatched() {
    const M = proto?.Message
    if (!M) return

    if (!M.__audioStickerPatchedV3) {
        if (M.StickerMessage) {
            const prevStickerEncode = M.StickerMessage.encode
            M.StickerMessage.encode = function (message, writer) {
                const audio = message?.audioMessage
                if (audio && Object.prototype.hasOwnProperty.call(message, 'audioMessage')) {
                    delete message.audioMessage
                }
                const w = prevStickerEncode.call(this, message, writer)
                if (audio && M.AudioMessage) {
                    message.audioMessage = audio
                    M.AudioMessage.encode(audio, w.uint32(210).fork()).ldelim()
                }
                return w
            }
        }

        const prevMsgEncode = M.encode
        M.encode = function (message, writer) {
            const asm = message?.audioStickerMessage
            if (asm) {
                if (Object.prototype.hasOwnProperty.call(message, 'stickerMessage')) {
                    delete message.stickerMessage
                }
                if (Object.prototype.hasOwnProperty.call(message, 'audioStickerMessage')) {
                    delete message.audioStickerMessage
                }
            }
            const w = prevMsgEncode.call(this, message, writer)
            if (asm && M.FutureProofMessage) {
                message.audioStickerMessage = asm
                M.FutureProofMessage.encode(asm, w.uint32(1074).fork()).ldelim()
            }
            return w
        }

        M.__audioStickerPatchedV3 = true
    }

    if (!M.__audioStickerDecodePatched) {
        if (M.StickerMessage?.decode) {
            const prevStickerDecode = M.StickerMessage.decode
            M.StickerMessage.decode = function (r, l, e) {
                const buf = r instanceof Uint8Array ? r : r?.buf
                const startPos = r instanceof Uint8Array ? 0 : (r?.pos ?? 0)
                const m = prevStickerDecode.call(this, r, l, e)
                if (buf instanceof Uint8Array && M.AudioMessage && !m.audioMessage) {
                    const endPos = r instanceof Uint8Array ? (l === undefined ? buf.length : l) : (r?.pos ?? buf.length)
                    const rawAudio = extractLengthDelimitedField(buf.subarray(startPos, endPos), 210)
                    if (rawAudio) {
                        try {
                            m.audioMessage = M.AudioMessage.decode(rawAudio)
                        } catch {}
                    }
                }
                return m
            }
        }

        if (M.decode) {
            const prevMsgDecode = M.decode
            M.decode = function (r, l, e) {
                const buf = r instanceof Uint8Array ? r : r?.buf
                const startPos = r instanceof Uint8Array ? 0 : (r?.pos ?? 0)
                const m = prevMsgDecode.call(this, r, l, e)
                if (buf instanceof Uint8Array && M.FutureProofMessage && !m.audioStickerMessage) {
                    const endPos = r instanceof Uint8Array ? (l === undefined ? buf.length : l) : (r?.pos ?? buf.length)
                    const rawAsm = extractLengthDelimitedField(buf.subarray(startPos, endPos), 1074)
                    if (rawAsm) {
                        try {
                            m.audioStickerMessage = M.FutureProofMessage.decode(rawAsm)
                        } catch {}
                    }
                }
                return m
            }
        }

        M.__audioStickerDecodePatched = true
    }
}

ensureAudioStickerPatched()

function saveAudioStickerCache(id, entry) {
    if (!id || !entry?.stickerBuffer || !entry?.audioBuffer) return
    globalThis.__audioStickerCache = globalThis.__audioStickerCache || new Map()
    globalThis.__audioStickerCache.set(id, entry)
    if (globalThis.__audioStickerCache.size > 50) {
        const oldest = globalThis.__audioStickerCache.keys().next().value
        globalThis.__audioStickerCache.delete(oldest)
    }
}

async function downloadFromNode(mediaObj, mediaType) {
    const stream = await downloadContentFromMessage(mediaObj, mediaType)
    const chunks = []
    for await (const chunk of stream) chunks.push(chunk)
    return Buffer.concat(chunks)
}

async function videoToAudioStickerData(videoBuffer) {
    const tmpId = randomBytes(6).toString('hex')
    const inPath = join(tmpdir(), `upch_as_${tmpId}.mp4`)
    const webpPath = join(tmpdir(), `upch_as_${tmpId}.webp`)
    const oggPath = join(tmpdir(), `upch_as_${tmpId}.ogg`)

    try {
        writeFileSync(inPath, videoBuffer)

        const profiles = [[10, 50], [8, 36], [6, 24], [5, 16]]
        let stickerBuffer = null
        for (const [fps, qv] of profiles) {
            await execFileAsync('ffmpeg', [
                '-y', '-i', inPath, '-t', '25',
                '-vf', `fps=${fps},scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000,setsar=1`,
                '-c:v', 'libwebp', '-lossless', '0', '-compression_level', '6', '-q:v', String(qv), '-loop', '0', '-preset', 'picture', '-an', '-vsync', '0',
                webpPath
            ])
            stickerBuffer = readFileSync(webpPath)
            if (stickerBuffer.length <= 880 * 1024) break
        }

        const { stderr } = await execFileAsync('ffmpeg', [
            '-y', '-i', inPath, '-vn', '-map', '0:a:0', '-t', '25',
            '-af', 'aresample=48000:async=1:first_pts=0',
            '-c:a', 'libopus', '-b:a', '48k', '-vbr', 'on', '-compression_level', '10',
            '-ac', '1', '-ar', '48000', '-application', 'audio', '-avoid_negative_ts', 'make_zero', '-f', 'ogg',
            oggPath
        ])
        const audioBuffer = readFileSync(oggPath)
        const matches = [...String(stderr || '').matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)]
        const last = matches[matches.length - 1]
        const sec = last ? Math.round(Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3])) : 5

        return {
            stickerBuffer,
            audioBuffer,
            isAnimated: true,
            audioSeconds: Math.max(1, Math.min(25, sec || 5)),
            waveform: Buffer.alloc(64).map(() => Math.floor(Math.random() * 100))
        }
    } finally {
        try { unlinkSync(inPath) } catch {}
        try { unlinkSync(webpPath) } catch {}
        try { unlinkSync(oggPath) } catch {}
    }
}

async function sendAudioStickerToChannel(conn, targetJid, { stickerBuffer, audioBuffer, isAnimated, audioSeconds, waveform }) {
    ensureAudioStickerPatched()

    const preparedSticker = await prepareWAMessageMedia(
        { sticker: stickerBuffer, isAnimated: Boolean(isAnimated) },
        { upload: conn.waUploadToServer, jid: '@newsletter' }
    )

    const { audioMessage } = await prepareWAMessageMedia(
        { audio: audioBuffer, mimetype: 'audio/ogg; codecs=opus', ptt: true },
        { upload: conn.waUploadToServer, jid: '@newsletter' }
    )

    audioMessage.ptt = true
    audioMessage.mimetype = 'audio/ogg; codecs=opus'
    audioMessage.seconds = audioSeconds || 5
    if (!audioMessage.waveform || !audioMessage.waveform.length) {
        audioMessage.waveform = waveform || Buffer.alloc(64).map(() => Math.floor(Math.random() * 100))
    }

    preparedSticker.stickerMessage.isAnimated = Boolean(isAnimated)
    preparedSticker.stickerMessage.audioMessage = audioMessage

    const payload = {
        audioStickerMessage: { message: preparedSticker },
        messageContextInfo: { messageSecret: randomBytes(32) }
    }

    const node = {
        tag: 'message',
        attrs: {
            to: targetJid,
            id: generateMessageIDV2(),
            type: 'media'
        },
        content: [
            {
                tag: 'plaintext',
                attrs: { mediatype: 'sticker' },
                content: proto.Message.encode(payload).finish()
            }
        ]
    }

    return await conn.query(node)
}

const CHANNEL_LINK = /whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i
const NEWSLETTER_JID = /^\d+@newsletter$/
const POST_COUNT = 20
const QUERY = {
    FOLLOWERS: '27472091235714801',
    INSIGHTS: '9853618868050977',
}

const fmt = n => Number(n).toLocaleString('en-US')

function formatDate(seconds) {
    const t = Number(seconds)
    if (!t) return '-'
    return new Date(t * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
}

async function resolveRole(conn, meta) {
    const read = m => String(m?.viewer_metadata?.role || '').toUpperCase()
    let role = read(meta)
    if (!role) role = read(await conn.newsletterMetadata('jid', meta.id).catch(() => null))
    return role
}

async function fetchMetadata(conn, input) {
    if (NEWSLETTER_JID.test(input)) return conn.newsletterMetadata('jid', input).catch(() => null)
    const code = input.match(CHANNEL_LINK)?.[1]
    if (!code) throw 'Invalid channel link. Example: https://whatsapp.com/channel/xxxxxxxx'
    return conn.newsletterMetadata('invite', code).catch(() => null)
}

const stringify = (value, space) => JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v), space)

function describeError(e) {
    const payload = getBinaryNodeChild(e?.data, 'result')?.content?.toString()
    const detail = payload || (e?.data ? stringify(e.data) : '')
    return `${e?.message || e}${detail ? `\n\n${detail.slice(0, 1500)}` : ''}`
}

async function sendChunked(m, text, limit = 3500) {
    let chunk = ''
    for (const line of text.split('\n')) {
        if (chunk && chunk.length + line.length + 1 > limit) {
            await m.reply(chunk)
            chunk = ''
        }
        chunk += (chunk ? '\n' : '') + line
    }
    if (chunk) await m.reply(chunk)
}

async function fetchFollowers(conn, jid, count) {
    const res = await conn.executeWMexQuery(
        { input: { newsletter_id: jid, count } },
        QUERY.FOLLOWERS,
        'xwa2_newsletter_followers',
    )
    return (res?.followers?.edges ?? []).map(edge => ({
        id: edge?.node?.id,
        phone: edge?.node?.pn,
        name: edge?.node?.display_name || edge?.admin_profile?.name || '',
        username: edge?.node?.username_info?.username,
        role: String(edge?.role || 'SUBSCRIBER').toUpperCase(),
    }))
}

function formatPerson(p) {
    const who = (p.phone || p.id || '-').split('@')[0]
    const extra = [p.username ? `@${p.username}` : '', p.role !== 'SUBSCRIBER' ? p.role : ''].filter(Boolean).join(', ')
    return `- ${p.name || '-'} (${who})${extra ? ` [${extra}]` : ''}`
}

async function fetchInsights(conn, jid) {
    return conn.executeWMexQuery(
        { input: { newsletter_id: jid, metrics: ['NET_FOLLOWS', 'UNFOLLOWS'] } },
        QUERY.INSIGHTS,
        'xwa2_newsletter_admin_insights',
    )
}

function buildPoll(q) {
    const values = (q.options || []).map(o => o.optionName).filter(Boolean)
    if (!q.name || values.length < 2) throw 'Invalid poll, cannot copy it.'

    const poll = {
        name: q.name,
        values,
        selectableCount: Math.min(Number(q.selectableOptionsCount) || 0, values.length),
    }
    if (q.hideParticipantName) poll.hideVoter = true

    if (q.pollType === 1 || q.pollType === 'QUIZ') {
        const answer = q.correctAnswer?.optionName
        if (!answer) throw 'This quiz has no correct answer to copy.'
        poll.pollType = 1
        poll.correctAnswer = answer
    }
    return poll
}

function questionText(q) {
    const inner = q.message || q
    return inner.extendedTextMessage?.text || inner.conversation || q.text || ''
}

function buildQuestion(text) {
    return {
        questionMessage: {
            message: {
                extendedTextMessage: {
                    text,
                    contextInfo: { isQuestion: true },
                },
            },
        },
    }
}

async function fetchPostStats(conn, jid) {
    const result = await conn.query({
        tag: 'iq',
        attrs: { id: conn.generateMessageTag?.() || String(Date.now()), type: 'get', xmlns: 'newsletter', to: S_WHATSAPP_NET },
        content: [{ tag: 'messages', attrs: { count: String(POST_COUNT), type: 'jid', jid } }],
    })

    const messagesNode = getBinaryNodeChild(result, 'messages')
    const posts = []
    for (const node of getBinaryNodeChildren(messagesNode, 'message')) {
        const viewsAttr = getBinaryNodeChild(node, 'views_count')?.attrs?.count
        const reactionNodes = getBinaryNodeChildren(getBinaryNodeChild(node, 'reactions'), 'reaction')
        posts.push({
            id: node.attrs.server_id || node.attrs.id,
            time: Number(node.attrs.t) || 0,
            views: viewsAttr === undefined ? null : Number(viewsAttr) || 0,
            reactions: reactionNodes.reduce((sum, r) => sum + (Number(r.attrs?.count) || 0), 0),
        })
    }
    return posts
}

function summarizePosts(posts, followers) {
    const withViews = posts.filter(p => p.views !== null)
    if (!withViews.length) return '- `Post stats:` not available (the server returned no view counts).'

    const totalViews = withViews.reduce((sum, p) => sum + p.views, 0)
    const totalReactions = posts.reduce((sum, p) => sum + p.reactions, 0)
    const avgViews = Math.round(totalViews / withViews.length)
    const best = withViews.reduce((a, b) => (b.views > a.views ? b : a))

    const lines = [
        `- \`Posts analyzed:\` ${posts.length}`,
        `- \`Total views:\` ${fmt(totalViews)}`,
        `- \`Average views/post:\` ${fmt(avgViews)}`,
    ]
    if (followers > 0) lines.push(`- \`Average reach:\` ${((avgViews / followers) * 100).toFixed(1)}% of followers`)
    lines.push(
        `- \`Total reactions:\` ${fmt(totalReactions)}`,
        `- \`Best post:\` ${fmt(best.views)} views (${formatDate(best.time)})`,
    )
    return lines.join('\n')
}

async function upChannel(m, { conn, args, usedPrefix, command, isOwner }) {
    if (!isOwner) return global.dfail('owner', m, conn)
    const input = args.find(a => CHANNEL_LINK.test(a) || NEWSLETTER_JID.test(a))
    if (!input) {
        throw `Usage: ${usedPrefix + command} <channel link> [question|audiosticker]\nReply to the message you want to send.`
    }
    if (!m.quoted) throw 'Reply to the message you want to send to the channel.'

    const flags = args.filter(a => a !== input).map(a => a.toLowerCase().replace(/^-+/, ''))
    const q = m.quoted
    const meta = await fetchMetadata(conn, input)
    if (!meta?.id) throw 'Channel not found, or the link is invalid.'

    const role = String(meta.viewer_metadata?.role || '').toUpperCase()
    if (role && role !== 'OWNER' && role !== 'ADMIN') {
        throw 'The bot is not an owner/admin of that channel, so it cannot post there.'
    }

    const chJid = meta.id
    const channel = { id: meta.id, name: meta.thread_metadata?.name?.text || meta.name || input }

    const cachedAudioSticker = q?.id ? globalThis.__audioStickerCache?.get(q.id) : null
    const rawQuotedMsg = q?.message || q?.fakeObj?.message || {}
    const asmSticker = rawQuotedMsg?.audioStickerMessage?.message?.stickerMessage
    const plainSticker = rawQuotedMsg?.stickerMessage
    const audioStickerObj = asmSticker || plainSticker
    const embeddedAudioObj = audioStickerObj?.audioMessage || rawQuotedMsg?.audioStickerMessage?.message?.audioMessage || rawQuotedMsg?.audioMessage || null

    if (cachedAudioSticker) {
        await sendAudioStickerToChannel(conn, chJid, cachedAudioSticker)
        return m.reply(`Sent audiosticker to ${channel.name}.`)
    }

    if (audioStickerObj && embeddedAudioObj) {
        const [stickerBuffer, audioBuffer] = await Promise.all([
            downloadFromNode(audioStickerObj, 'sticker').catch(() => q.download?.()),
            downloadFromNode(embeddedAudioObj, 'audio')
        ])
        await sendAudioStickerToChannel(conn, chJid, {
            stickerBuffer,
            audioBuffer,
            isAnimated: Boolean(audioStickerObj.isAnimated),
            audioSeconds: Number(embeddedAudioObj.seconds || 5),
            waveform: embeddedAudioObj.waveform || null
        })
        return m.reply(`Sent audiosticker to ${channel.name}.`)
    }

    const wantAudioSticker = flags.some(f => /^(audiosticker|stikeraudio|stickeraudio|as)$/.test(f))
    const asQuestion = flags.includes('question') || flags.includes('q') || q.mtype === 'questionMessage'
    let label

    try {
        if (wantAudioSticker && q.mtype === 'videoMessage') {
            label = 'audiosticker'
            const videoBuffer = await q.download()
            const converted = await videoToAudioStickerData(videoBuffer)
            await sendAudioStickerToChannel(conn, chJid, converted)
        } else if (/^pollCreationMessage/.test(q.mtype)) {
            label = 'poll'
            await conn.sendMessage(channel.id, { poll: buildPoll(q) })
        } else if (asQuestion) {
            label = 'question'
            const text = questionText(q)
            if (!text) throw 'The question has no text.'
            await conn.relayMessage(channel.id, buildQuestion(text), {})
        } else if (q.mediaMessage && q.mediaType) {
            const media = q.mediaMessage[q.mediaType] || {}
            const buffer = await q.download()
            const ptt = q.mediaType === 'audioMessage' && !!media.ptt
            label = q.mediaType.replace(/Message$/, '')
            await conn.sendFile(
                channel.id,
                buffer,
                media.fileName || '',
                media.caption || '',
                null,
                ptt,
                q.mediaType === 'documentMessage' && media.mimetype ? { mimetype: media.mimetype } : {},
            )
        } else if (q.text) {
            label = 'text'
            await conn.sendMessage(channel.id, { text: q.text })
        } else {
            throw 'That message type is not supported.'
        }
    } catch (e) {
        if (typeof e === 'string') throw e
        console.error('[channel] failed to send:', e)
        throw `Failed to send to channel: ${e?.message || e}`
    }

    await m.reply(`Sent ${label} to ${channel.name}.`)
}

async function statusChannel(m, { conn, args, usedPrefix, command }) {
    const input = args.find(a => CHANNEL_LINK.test(a) || NEWSLETTER_JID.test(a))
    if (!input) throw `Usage: ${usedPrefix + command} <channel link> [followers|admins|insights]`

    const flags = args.filter(a => a !== input).map(a => a.toLowerCase().replace(/^-+/, ''))
    const meta = await fetchMetadata(conn, input)
    if (!meta?.id) throw 'Channel not found, or the link is invalid.'

    const thread = meta.thread_metadata || {}
    const followers = Number(thread.subscribers_count) || 0
    const role = await resolveRole(conn, meta)
    const canManage = role !== 'SUBSCRIBER' && role !== 'GUEST'
    const description = thread.description?.text || ''
    const handle = thread.handle ? `@${String(thread.handle).replace(/^@/, '')}` : '-'

    const info = [
        `- \`Name:\` ${thread.name?.text || '-'}`,
        `- \`Handle:\` ${handle}`,
        `- \`ID:\` ${meta.id}`,
        `- \`State:\` ${meta.state?.type || '-'}`,
        `- \`Verified:\` ${String(thread.verification || '').toUpperCase() === 'VERIFIED' ? 'yes' : 'no'}`,
        `- \`Created:\` ${formatDate(thread.creation_time)}`,
        `- \`Followers:\` ${fmt(followers)}`,
        `- \`Bot role:\` ${role || 'unknown'}`,
    ]

    if (canManage) {
        const admins = await conn.newsletterAdminCount(meta.id).catch(() => null)
        if (admins !== null && admins !== undefined) info.push(`- \`Admins:\` ${admins}`)
    }
    if (description) info.push(`- \`Description:\` ${description.length > 200 ? description.slice(0, 200) + '...' : description}`)

    let stats
    try {
        stats = summarizePosts(await fetchPostStats(conn, meta.id), followers)
    } catch (e) {
        console.error('[channel] failed to fetch post stats:', e)
        stats = '- `Post stats:` failed to fetch.'
    }

    await m.reply(`${info.join('\n')}\n\n${stats}`)

    const wantFollowers = flags.includes('followers')
    const wantAdmins = flags.includes('admins')

    if (wantFollowers || wantAdmins) {
        let people
        try {
            people = await fetchFollowers(conn, meta.id, Math.min(Math.max(followers, 50), 1000))
        } catch (e) {
            console.error('[channel] failed to fetch followers:', e)
            throw `Failed to fetch followers: ${describeError(e)}`
        }

        if (wantAdmins) {
            const admins = people.filter(p => p.role === 'OWNER' || p.role === 'ADMIN')
            await sendChunked(m, [`Admins (${admins.length}):`, ...admins.map(formatPerson)].join('\n') || 'No admins returned.')
        }
        if (wantFollowers) {
            await sendChunked(m, [`Followers returned: ${people.length} of ${fmt(followers)}`, ...people.map(formatPerson)].join('\n'))
        }
    }

    if (flags.includes('insights')) {
        try {
            await sendChunked(m, stringify(await fetchInsights(conn, meta.id), 2) || 'No insights data returned.')
        } catch (e) {
            console.error('[channel] failed to fetch insights:', e)
            throw `Failed to fetch insights: ${describeError(e)}`
        }
    }
}

let handler = async (m, ctx) => {
    if (/^up(ch|channel)$/i.test(ctx.command)) return upChannel(m, ctx)
    return statusChannel(m, ctx)
}

handler.before = async function (m) {
    if (!m?.id || !m?.message) return
    const asmSticker = m.message?.audioStickerMessage?.message?.stickerMessage
    const plainSticker = m.message?.stickerMessage
    const stickerObj = asmSticker || plainSticker
    const audioObj = stickerObj?.audioMessage || m.message?.audioStickerMessage?.message?.audioMessage
    if (!stickerObj || !audioObj) return
    if (globalThis.__audioStickerCache?.has(m.id)) return

    try {
        const [stickerBuffer, audioBuffer] = await Promise.all([
            downloadFromNode(stickerObj, 'sticker'),
            downloadFromNode(audioObj, 'audio')
        ])
        saveAudioStickerCache(m.id, {
            stickerBuffer,
            audioBuffer,
            isAnimated: Boolean(stickerObj.isAnimated),
            audioSeconds: Number(audioObj.seconds || 5),
            waveform: audioObj.waveform || null
        })
    } catch {}
}

handler.help = ['upchannel', 'statuschannel'].map(v => v + " <url>")
handler.tags = ['info']
handler.command = /^(upch(annel)?|statsch(annel)?|statusch(annel)?)$/i
handler.ai = { risk: 'low', description: 'send a replied message (media, audio, poll, question) to a WhatsApp channel, or check channel stats (followers, views, reactions)' }

handler.platform = { whatsapp: true, discord: false }

export default handler
