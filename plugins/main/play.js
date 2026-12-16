import fs from 'fs'
import path from 'path'
import os from 'os'
import { Readable, Transform } from 'stream'
import { pipeline } from 'stream/promises'
import { spawnSync } from 'child_process'
import { createHash } from 'crypto'
import { decryptPollVote, jidNormalizedUser } from 'baileys'
import chalk from '../../lib/utils/color.js'
import { ButtonStyle, ComponentType } from '../../lib/packages/discord/constants.js'

const embedColor = 0x5865f2
const maxQueue = 100
const waVideoMaxQuality = 480
const idleLeaveMs = 2 * 60 * 1000
const aloneLeaveMs = 60 * 1000
const controlsTtlMs = 6 * 60 * 60 * 1000
const defaultVolume = 100
const minVolume = 1
const maxVolume = 200
const historyLimit = 50
const pastLimit = 50
const restartThresholdMs = 3000
const autoplayCandidates = 10
const autoplayMinSeconds = 30
const autoplayMaxSeconds = 15 * 60
const autoplayMaxFailures = 3
const probeTimeoutMs = 15000
const statusSendTimeoutMs = 15000
const ephemeralFlag = 64
const prevLabel = '\u25C0\uFE0E'
const nextLabel = '\u25B6\uFE0E'
const loopLabel = '\u27F3'
const youtubeId = /(?:youtu\.be\/|youtube\.com\/(?:embed\/|live\/|shorts\/)|[?&]v=)([a-zA-Z0-9_-]{11})/

const tmpDir = path.join(os.tmpdir(), 'hirobot-music')
const maxTrackBytes = 80 * 1024 * 1024
const userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:152.0) Gecko/20100101 Firefox/152.0'
const sessions = (global.discordMusicSessions ||= new Map())
const videoMeta = new Map()
const soundcloudNoise = new Set(['official', 'video', 'audio', 'lyrics', 'lyric', 'mv', 'hd', 'hq', '4k', 'visualizer'])
let ffmpegOk = null

if (!global.discordMusicReady) {
  global.discordMusicReady = true
  fs.rmSync(tmpDir, { recursive: true, force: true })
}

class MusicError extends Error {}

function hasFfmpeg() {
  if (ffmpegOk === null) {
    try {
      ffmpegOk = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0
    } catch {
      ffmpegOk = false
    }
  }
  return ffmpegOk
}

function trackLine(track) {
  const title = String(track.title || 'Unknown').replace(/[[\]]/g, '')
  const label = title.length > 70 ? `${title.slice(0, 69)}…` : title
  return track.direct || !track.url ? label : `[${label}](${track.url})`
}

function embed(data) {
  return { color: embedColor, ...data }
}

function footerOf(session) {
  return { text: `Volume ${Math.round(session.volume * 100)}% • Loop ${session.loop} • Autoplay ${session.autoplay ? 'on' : 'off'}` }
}

function tempFile(extension = 'mp3') {
  fs.mkdirSync(tmpDir, { recursive: true })
  return path.join(tmpDir, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extension}`)
}

async function downloadToFile(url, file) {
  const res = await fetch(url, { headers: { 'User-Agent': userAgent, Accept: '*/*' }, redirect: 'follow' })
  if (!res.ok || !res.body) throw new MusicError(`Audio source returned ${res.status}`)

  let size = 0
  const counter = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length
      if (size > maxTrackBytes) return callback(new MusicError('Track is too large'))
      callback(null, chunk)
    }
  })
  await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(file))
}

async function probeStream(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': userAgent, Range: 'bytes=0-1' },
    redirect: 'follow',
    signal: AbortSignal.timeout(probeTimeoutMs)
  })
  try {
    await res.body?.cancel()
  } catch {}
  return res.ok
}

async function saveUrl(url) {
  const file = tempFile()
  try {
    await downloadToFile(url, file)
    return { file }
  } catch (err) {
    await fs.promises.unlink(file).catch(() => {})
    throw err
  }
}

function clockSeconds(text) {
  return String(text || '').split(':').reduce((total, part) => total * 60 + (Number(part) || 0), 0)
}

async function videoMetaOf(videoId, hint = {}) {
  const known = videoMeta.get(videoId) || {}
  const title = [hint.title, known.title].find(text => text && !/^https?:\/\//i.test(text))
  let meta = null
  if (title) {
    meta = {
      title,
      author: hint.author || known.author || '',
      seconds: known.seconds || clockSeconds(hint.duration)
    }
  } else {
    const search = global.scraper?.youtube?.search
    const found = typeof search === 'function' ? await search({ videoId }).catch(() => null) : null
    if (found?.title) meta = { title: found.title, author: found.author?.name || '', seconds: Number(found.seconds) || 0 }
  }
  if (!meta) return null
  return { ...meta, author: String(meta.author || '').replace(/\s*-\s*Topic$/i, '').trim() }
}

function titleWords(text) {
  return String(text || '').toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean)
}

function plainTitle(text) {
  const original = String(text || '').trim()
  return original.replace(/[(\[{][^)\]}]*[)\]}]/g, ' ').replace(/\s+/g, ' ').trim() || original
}

async function fetchBuffer(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': userAgent, Accept: '*/*' },
    redirect: 'follow',
    signal: AbortSignal.timeout(120000)
  })
  if (!res.ok) throw new MusicError(`Audio source returned ${res.status}`)
  if (Number(res.headers.get('content-length')) > maxTrackBytes) throw new MusicError('Track is too large')
  return Buffer.from(await res.arrayBuffer())
}

function soundcloudCandidates(results, meta) {
  const wanted = [...new Set(titleWords(plainTitle(meta.title)))].filter(word => !soundcloudNoise.has(word))
  if (!wanted.length) return []
  return (results || [])
    .map(track => {
      const have = new Set(titleWords(`${track.title} ${track.artist}`))
      const score = wanted.filter(word => have.has(word)).length / wanted.length
      const gap = meta.seconds && track.duration_sec ? Math.abs(track.duration_sec - meta.seconds) : 0
      const closeEnough = !meta.seconds || !track.duration_sec || gap <= Math.max(20, meta.seconds * 0.15)
      return { track, score, gap, closeEnough }
    })
    .filter(item => item.track.permalink_url && item.score >= 0.6 && item.closeEnough)
    .sort((a, b) => b.score - a.score || a.gap - b.gap)
    .slice(0, 3)
    .map(item => item.track)
}

async function soundcloudFallback(meta) {
  const soundcloud = global.scraper?.soundcloud
  if (typeof soundcloud?.search !== 'function' || typeof soundcloud?.get !== 'function') return null
  const title = plainTitle(meta.title)
  const query = meta.author && !title.toLowerCase().includes(meta.author.toLowerCase()) ? `${title} ${meta.author}` : title
  const candidates = soundcloudCandidates(await soundcloud.search(query), meta)
  for (const track of candidates) {
    try {
      const data = await soundcloud.get(track.permalink_url)
      const source = data?.kind === 'track' ? data.download : null
      if (!source) continue
      const hls = /\.m3u8/i.test(source)
      if (hls && (typeof soundcloud.hlsToMp3 !== 'function' || !hasFfmpeg())) continue
      const buffer = hls ? await soundcloud.hlsToMp3(source) : await fetchBuffer(source)
      if (!buffer?.length || buffer.length > maxTrackBytes) continue
      if (meta.seconds && buffer.length < meta.seconds * 8000) continue
      return { title: data.title || meta.title, duration: '', buffer }
    } catch {}
  }
  return null
}

async function spotifyFallback(input, meta) {
  const spotify = global.scraper?.spotify
  if (typeof spotify?.spotifyDownloadByTrack !== 'function') return null
  const result = meta
    ? await spotify.spotifyDownloadByTrack(meta.title, meta.author)
    : await spotify.spotifyDownloadByUrl(input)
  const buffer = result?.links?.mp3
  if (!buffer?.length) return null
  return { title: result.metadata?.name, duration: '', buffer }
}

async function audioFallback(input, hint) {
  if (/open\.spotify\.com/i.test(input)) return spotifyFallback(input)
  const videoId = youtubeId.exec(input)?.[1]
  if (!videoId) return null
  const meta = await videoMetaOf(videoId, hint)
  if (!meta) return null
  return (await spotifyFallback(input, meta).catch(() => null)) || (await soundcloudFallback(meta).catch(() => null))
}

async function fetchYoutube(track) {
  const scraper = global.scraper?.youtube
  if (!scraper) throw new MusicError('YouTube downloader is not available.')

  let lastError = null
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (typeof scraper.ytdlUrl === 'function') {
        const info = await scraper.ytdlUrl('audio', track.url)
        const saved = await saveUrl(info.url).catch(() => null)
        if (saved) return saved
        if (await probeStream(info.url).catch(() => false)) return { url: info.url }
        throw new MusicError('Audio source is unavailable')
      }
      const data = await scraper.ytdl('audio', track.url)
      if (!data?.buffer?.length) throw new Error('empty audio')
      const file = tempFile()
      await fs.promises.writeFile(file, data.buffer)
      return { file }
    } catch (err) {
      lastError = err
    }
  }
  const fallback = await audioFallback(track.url, track).catch(() => null)
  if (fallback) {
    const file = tempFile()
    await fs.promises.writeFile(file, fallback.buffer)
    return { file }
  }
  throw new MusicError(lastError?.message || 'Failed to load the audio')
}

function makeTrack(info, requestedBy, { autoplay = false } = {}) {
  const track = {
    title: info.title,
    url: info.url,
    duration: info.duration || '',
    thumbnail: info.thumbnail || null,
    author: info.author || '',
    direct: !!info.direct,
    autoplay,
    requestedBy,
    data: null,
    pending: null,
    load() {
      if (track.data) return Promise.resolve(track.data)
      if (!track.pending) {
        const pending = (track.direct ? Promise.resolve({ url: track.url }) : fetchYoutube(track))
          .then(data => {
            if (track.pending === pending) track.data = data
            return data
          })
          .catch(err => {
            if (track.pending === pending) track.pending = null
            throw err
          })
        track.pending = pending
      }
      return track.pending
    },
    release() {
      const pending = track.pending
      const file = track.data?.file
      track.data = null
      track.pending = null
      if (file) fs.promises.unlink(file).catch(() => {})
      else if (pending) pending.then(data => data?.file && fs.promises.unlink(data.file)).catch(() => {})
    }
  }
  return track
}

function toVideo(song) {
  const video = {
    videoId: song.videoId,
    url: `https://www.youtube.com/watch?v=${song.videoId}`,
    title: song.title,
    author: song.subtitle?.split(/\s*•\s*/)[0] || '',
    thumbnail: song.thumbnail,
    timestamp: song.duration || '',
    seconds: clockSeconds(song.duration)
  }
  videoMeta.set(video.videoId, { title: video.title, author: video.author, seconds: video.seconds })
  if (videoMeta.size > 500) videoMeta.delete(videoMeta.keys().next().value)
  return video
}

async function musicSearch(query) {
  const search = global.scraper?.['yt-music']?.ytmSearch
  if (typeof search !== 'function') throw new MusicError('Music search is not available.')
  const songs = await search(query)
  return songs.map(toVideo)
}

async function relatedSongs(videoId) {
  const radio = global.scraper?.['yt-music']?.ytmRadio
  if (typeof radio !== 'function') return []
  const songs = await radio(videoId).catch(() => [])
  return songs.map(toVideo)
}

async function resolveTrack(query, requestedBy) {
  const yts = global.scraper?.youtube?.search
  if (typeof yts !== 'function') throw new MusicError('YouTube search is not available.')
  const link = /https?:\/\/\S+/i.exec(query)?.[0]

  if (link) {
    const id = youtubeId.exec(link)?.[1]
    if (!id) {
      const name = decodeURIComponent(path.basename(new URL(link).pathname)) || link
      return makeTrack({ title: name, url: link, direct: true }, requestedBy)
    }
    const meta = await yts({ videoId: id }).catch(() => null)
    return makeTrack({
      title: meta?.title || link,
      url: `https://www.youtube.com/watch?v=${id}`,
      duration: meta?.duration?.timestamp || meta?.timestamp,
      thumbnail: meta?.thumbnail,
      author: meta?.author?.name
    }, requestedBy)
  }

  const song = (await musicSearch(query).catch(() => []))[0]
  if (!song) throw new MusicError('No results found.')
  return makeTrack({
    title: song.title,
    url: song.url,
    duration: song.timestamp,
    thumbnail: song.thumbnail,
    author: song.author
  }, requestedBy)
}

function trackId(track) {
  return youtubeId.exec(track.url || '')?.[1] || track.url || ''
}

function rememberTrack(session, track) {
  const id = trackId(track)
  if (!id) return
  session.history.push(id)
  if (session.history.length > historyLimit) session.history.shift()
}

function rememberPast(session, track) {
  session.past.push(track)
  if (session.past.length > pastLimit) session.past.shift()
}

function cleanSeed(text) {
  return String(text || '')
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\b(official|lyrics?|audio|video|music|mv|hd|4k|visualizer|remaster(?:ed)?)\b/gi, ' ')
    .replace(/[^\p{L}\p{N}\s'&-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function freshVideos(session, videos) {
  return videos
    .filter(video => video.videoId
      && !session.history.includes(video.videoId)
      && (!video.seconds || (video.seconds >= autoplayMinSeconds && video.seconds <= autoplayMaxSeconds)))
    .slice(0, autoplayCandidates)
}

function pickRandom(pool) {
  return pool[Math.floor(Math.random() * pool.length)]
}

async function seedArtist(seed) {
  if (seed.author) return seed.author
  const videoId = youtubeId.exec(seed.url || '')?.[1]
  const search = global.scraper?.youtube?.search
  if (!videoId || typeof search !== 'function') return ''
  const meta = await search({ videoId }).catch(() => null)
  return meta?.author?.name || ''
}

function shuffledCopy(items) {
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

async function autoplayPool(session, seed) {
  const videoId = youtubeId.exec(seed.url || '')?.[1]
  if (videoId) {
    const related = freshVideos(session, await relatedSongs(videoId))
    if (related.length) return related
  }
  const artist = cleanSeed(String(await seedArtist(seed)).replace(/\s*-?\s*(VEVO|Topic)$/i, ''))
  if (!artist) return []
  return freshVideos(session, await musicSearch(`${artist} songs`).catch(() => []))
}

async function findAutoplayVideo(session, seed) {
  const pool = await autoplayPool(session, seed)
  return pool.length ? pickRandom(pool) : null
}

async function autoplayNext(session, seed) {
  if (!session.autoplay || seed.direct || session.autoplayFailures >= autoplayMaxFailures) return null
  const video = await findAutoplayVideo(session, seed).catch(() => null)
  if (!video) return null
  return makeTrack({
    title: video.title,
    url: video.url,
    duration: video.timestamp,
    thumbnail: video.thumbnail || video.image,
    author: video.author
  }, null, { autoplay: true })
}

function dropPendingAuto(session) {
  const pending = session.pendingAuto
  session.pendingAuto = null
  pending?.then(track => track?.release())
}

function prefetchNext(session) {
  const upcoming = session.queue[0]
  if (upcoming) {
    if (!upcoming.direct) upcoming.load().catch(() => {})
    return
  }
  const seed = session.lastTrack
  if (!session.autoplay || !seed || seed.direct || session.pendingAuto) return
  session.pendingAuto = autoplayNext(session, seed)
    .then(track => {
      if (track && !track.direct) track.load().catch(() => {})
      return track
    })
    .catch(() => null)
}

function notify(session, payload) {
  const channel = session.textChannel
  if (!channel?.send) return
  channel.send({ allowedMentions: { parse: [] }, ...payload }).catch(() => {})
}

const isButton = ctx => ctx.interaction?.isButton?.() === true

async function acknowledge(ctx) {
  const interaction = ctx.interaction
  if (!interaction || interaction.deferred || interaction.replied) return
  await interaction.deferUpdate().catch(() => {})
}

function say(ctx, content) {
  if (isButton(ctx)) return null
  return ctx.reply(content)
}

function renderNowPlaying(session, track, { title = 'Now playing', create = true } = {}) {
  const run = async () => {
    if (sessions.get(session.guildId) !== session || !track) return
    const payload = nowPlayingPayload(session, track, title)
    if (session.nowMessage) {
      const edited = await session.nowMessage.edit(payload).then(() => true, () => false)
      if (edited) return
      session.nowMessage = null
    }
    if (!create || !session.textChannel?.send) return
    session.nowMessage = await session.textChannel.send({ allowedMentions: { parse: [] }, ...payload }).catch(() => null)
  }
  session.renderChain = (session.renderChain || Promise.resolve()).then(run).catch(() => {})
  return session.renderChain
}

function refreshNowPlaying(session) {
  if (session.current) renderNowPlaying(session, session.current, { create: false })
}

function closeNowPlaying(session) {
  const message = session.nowMessage
  session.nowMessage = null
  if (!message?.edit) return
  const last = session.current || session.lastTrack
  message.edit({
    content: null,
    embeds: [embed({
      title: 'Stopped',
      description: last ? trackLine(last) : 'Nothing is playing',
      footer: footerOf(session)
    })],
    components: []
  }).catch(() => {})
}

function nowPlayingEmbed(session, track, title = 'Now playing') {
  const fields = []
  if (track.duration) fields.push({ name: 'Duration', value: String(track.duration), inline: true })
  if (track.author) fields.push({ name: 'Channel', value: String(track.author), inline: true })
  fields.push({ name: 'Requested by', value: track.requestedBy ? `<@${track.requestedBy.id}>` : 'Autoplay', inline: true })
  return embed({
    title,
    description: trackLine(track),
    ...(track.thumbnail ? { thumbnail: { url: track.thumbnail } } : {}),
    fields,
    footer: footerOf(session)
  })
}

function controlsRows(session) {
  const button = (label, text, style = ButtonStyle.Secondary) => ({
    type: ComponentType.Button,
    style,
    label,
    custom_id: `hb:b:${session.registerAction(text, { shared: true, ttl: controlsTtlMs })}`
  })
  return [{
    type: ComponentType.ActionRow,
    components: [
      button(prevLabel, '.previous'),
      button('Pause', '.toggle'),
      button(nextLabel, '.skip'),
      button(loopLabel, '.loop'),
      button('Stop', '.stop', ButtonStyle.Danger)
    ]
  }]
}

function nowPlayingPayload(session, track, title) {
  return { content: null, embeds: [nowPlayingEmbed(session, track, title)], components: controlsRows(session) }
}

function clearIdle(session) {
  if (session.idleTimer) clearTimeout(session.idleTimer)
  session.idleTimer = null
}

function scheduleLeave(session, ms, reason) {
  clearIdle(session)
  session.idleTimer = setTimeout(() => {
    notify(session, { content: reason })
    destroySession(session.guildId)
  }, ms)
  session.idleTimer.unref?.()
}

function destroySession(guildId) {
  const session = sessions.get(guildId)
  if (!session) return
  sessions.delete(guildId)
  clearIdle(session)
  if (session.aloneTimer) clearTimeout(session.aloneTimer)
  session.aloneTimer = null
  session.stopping = true
  session.jumpTo = null
  dropPendingAuto(session)
  closeNowPlaying(session)
  for (const queued of session.queue) queued.release()
  session.queue.length = 0
  session.current?.release()
  session.current = null
  try {
    session.player.stop(true)
  } catch {}
  try {
    session.connection.destroy()
  } catch {}
}

async function playTrack(session, track, { silent = false, rethrow = false } = {}) {
  session.current = track
  clearIdle(session)

  try {
    const data = await track.load()
    if (session.current !== track || sessions.get(session.guildId) !== session) return false
    session.player.play(data.file || data.url, { volume: session.volume, userAgent: data.file ? null : userAgent })
    session.lastTrack = track
    rememberTrack(session, track)
    if (track.autoplay) session.autoplayFailures = 0
    if (!silent) renderNowPlaying(session, track)
    dropPendingAuto(session)
    prefetchNext(session)
    return true
  } catch (err) {
    track.release()
    rememberTrack(session, track)
    if (track.autoplay) session.autoplayFailures += 1
    session.current = null
    if (rethrow) throw err
    notify(session, { content: `Failed to play **${track.title}**: ${err?.message || err}` })
    await advance(session, { forceNext: true })
    return false
  }
}

async function advance(session, { forceNext = false } = {}) {
  if (session.stopping || sessions.get(session.guildId) !== session) return
  const finished = session.current
  const skipped = session.skipping || forceNext
  session.skipping = false

  if (session.jumpTo) {
    const target = session.jumpTo
    session.jumpTo = null
    finished?.release()
    await playTrack(session, target)
    return
  }

  let next = null
  if (finished && session.loop === 'track' && !skipped) {
    next = finished
  } else {
    finished?.release()
    if (finished) rememberPast(session, finished)
    if (finished && session.loop === 'queue') session.queue.push(finished)
    next = session.queue.shift() || null
  }

  if (!next && session.autoplay && session.lastTrack) {
    const pending = session.pendingAuto
    session.pendingAuto = null
    const fresh = pending ? await pending : await autoplayNext(session, session.lastTrack).catch(() => null)
    if (session.stopping || sessions.get(session.guildId) !== session) {
      fresh?.release()
      return
    }
    if (session.queue.length) {
      fresh?.release()
      next = session.queue.shift()
    } else {
      next = fresh
    }
  }

  if (!next) {
    session.current = null
    scheduleLeave(session, idleLeaveMs, 'Left the voice channel because the queue has been empty for a while.')
    return
  }
  await playTrack(session, next, { silent: next === finished })
}

async function createSession(ctx, voiceChannel) {
  if (!hasFfmpeg()) throw new MusicError('ffmpeg is not installed on this host, music cannot be played.')
  const guild = voiceChannel.guild
  let connection
  try {
    connection = await ctx.client.voice.join({ guildId: guild.id, channelId: voiceChannel.id, selfDeaf: true, timeout: 20000 })
  } catch (err) {
    console.error(chalk.red('Discord') + chalk.gray(` voice join failed: ${err?.message || err}`))
    throw new MusicError(`I could not join the voice channel (${err?.message || 'unknown error'}).`)
  }

  const session = {
    guildId: guild.id,
    channelId: voiceChannel.id,
    connection,
    player: connection.player,
    queue: [],
    current: null,
    lastTrack: null,
    past: [],
    jumpTo: null,
    pendingAuto: null,
    history: [],
    volume: defaultVolume / 100,
    loop: 'off',
    autoplay: true,
    autoplayFailures: 0,
    textChannel: ctx.channel,
    registerAction: ctx.registerAction,
    idleTimer: null,
    stopping: false,
    skipping: false,
    aloneTimer: null,
    nowMessage: null,
    renderChain: null
  }

  session.player.on('idle', () => {
    advance(session).catch(err => console.error(chalk.red('Discord') + chalk.gray(' music error:'), err))
  })
  session.player.on('error', err => {
    notify(session, { content: `Playback error: ${err?.message || err}` })
  })
  connection.on('destroyed', () => {
    if (sessions.get(session.guildId) === session) destroySession(session.guildId)
  })

  sessions.set(guild.id, session)
  return session
}

function userVoice(ctx) {
  return ctx.member?.voice?.channel || null
}

function checkVoicePermissions(ctx, channel) {
  const me = ctx.guild?.members?.me
  const perms = me ? channel.permissionsFor(me) : null
  if (perms && !(perms.has('Connect') && perms.has('Speak') && perms.has('ViewChannel'))) {
    throw new MusicError('I need the View Channel, Connect and Speak permissions in that voice channel.')
  }
}

function requireSession(ctx) {
  const session = sessions.get(ctx.guild?.id)
  if (!session) throw new MusicError('Nothing is playing right now.')
  const channel = userVoice(ctx)
  if (!ctx.isOwner && channel?.id !== session.channelId) {
    throw new MusicError(`Join <#${session.channelId}> to control the music.`)
  }
  return session
}

async function guard(ctx, fn) {
  if (isButton(ctx)) await acknowledge(ctx)
  try {
    return await fn()
  } catch (err) {
    if (err instanceof MusicError) {
      if (isButton(ctx)) await ctx.interaction.followUp({ content: err.message, flags: ephemeralFlag }).catch(() => {})
      else await ctx.reply({ ephemeral: true, content: err.message }).catch(() => {})
      ctx.failed = true
      return null
    }
    throw err
  }
}

function play(ctx, query) {
  return guard(ctx, async () => {
    const text = String(query || '').trim()
    if (!text) throw new MusicError('Tell me what to play: a song name or a YouTube link.')
    const channel = userVoice(ctx)
    if (!channel) throw new MusicError('Join a voice channel first.')
    checkVoicePermissions(ctx, channel)

    await ctx.defer()
    const existing = sessions.get(ctx.guild.id)
    if (existing && existing.channelId !== channel.id && (existing.current || existing.queue.length)) {
      throw new MusicError(`I am already playing in <#${existing.channelId}>.`)
    }
    if (existing && existing.queue.length >= maxQueue) throw new MusicError(`The queue is full (${maxQueue} tracks).`)

    const track = await resolveTrack(text, ctx.discordUser)
    if (!existing?.current) track.load().catch(() => {})

    let session = existing
    if (session && session.channelId !== channel.id) {
      destroySession(ctx.guild.id)
      session = null
    }
    if (!session) {
      try {
        session = await createSession(ctx, channel)
      } catch (err) {
        track.release()
        throw err
      }
    }
    session.textChannel = ctx.channel
    session.stopping = false
    session.autoplayFailures = 0

    if (!session.current) {
      const hadMessage = !!session.nowMessage
      try {
        await playTrack(session, track, { silent: true, rethrow: true })
      } catch (err) {
        if (!session.queue.length) destroySession(ctx.guild.id)
        throw new MusicError(`Failed to play **${track.title}**: ${err?.message || err}`)
      }
      if (hadMessage) {
        renderNowPlaying(session, track)
        await ctx.reply({ ephemeral: true, content: `Playing **${track.title}**.` })
        return
      }
      const sent = await ctx.reply(nowPlayingPayload(session, track))
      session.nowMessage = sent?.edit ? sent : null
      return
    }

    session.queue.push(track)
    if (session.queue.length === 1 && !track.direct) track.load().catch(() => {})
    await ctx.reply({
      embeds: [embed({
        title: 'Added to queue',
        description: trackLine(track),
        ...(track.thumbnail ? { thumbnail: { url: track.thumbnail } } : {}),
        fields: [
          { name: 'Position', value: String(session.queue.length), inline: true },
          ...(track.duration ? [{ name: 'Duration', value: String(track.duration), inline: true }] : [])
        ]
      })]
    })
  })
}

function previous(ctx) {
  return guard(ctx, async () => {
    const session = requireSession(ctx)
    const current = session.current
    if (!current || !session.player.playing) throw new MusicError('Nothing is playing right now.')
    const restart = session.player.position > restartThresholdMs || !session.past.length
    const prev = restart ? null : session.past.pop()
    if (!prev) {
      await playTrack(session, current, { silent: true })
      await say(ctx, 'Restarted the song.')
      return
    }
    session.queue.unshift(current)
    session.jumpTo = prev
    session.player.stop()
    await say(ctx, 'Playing the previous song.')
  })
}

function skip(ctx) {
  return guard(ctx, async () => {
    const session = requireSession(ctx)
    if (!session.player.playing) throw new MusicError('Nothing is playing right now.')
    const title = session.current?.title || 'the current song'
    session.skipping = true
    session.player.stop()
    await say(ctx, `Skipped **${title}**.`)
  })
}

function stop(ctx) {
  return guard(ctx, async () => {
    const session = requireSession(ctx)
    destroySession(session.guildId)
    await say(ctx, 'Stopped the music and left the voice channel.')
  })
}

function toggle(ctx) {
  return guard(ctx, async () => {
    const session = requireSession(ctx)
    if (!session.player.playing) throw new MusicError('Nothing is playing right now.')
    if (session.player.paused) {
      session.player.unpause()
      await say(ctx, 'Resumed.')
      return
    }
    session.player.pause()
    await say(ctx, 'Paused.')
  })
}

function pause(ctx) {
  return guard(ctx, async () => {
    const session = requireSession(ctx)
    if (!session.player.playing) throw new MusicError('Nothing is playing right now.')
    session.player.pause()
    await say(ctx, 'Paused.')
  })
}

function resume(ctx) {
  return guard(ctx, async () => {
    const session = requireSession(ctx)
    if (!session.player.playing) throw new MusicError('Nothing is playing right now.')
    session.player.unpause()
    await say(ctx, 'Resumed.')
  })
}

function nowPlaying(ctx) {
  return guard(ctx, async () => {
    const session = sessions.get(ctx.guild?.id)
    if (!session?.current) throw new MusicError('Nothing is playing right now.')
    await ctx.reply(nowPlayingPayload(session, session.current))
  })
}

function queue(ctx) {
  return guard(ctx, async () => {
    const session = sessions.get(ctx.guild?.id)
    if (!session?.current && !session?.queue.length) throw new MusicError('The queue is empty.')

    const lines = session.queue.slice(0, 10).map((t, i) => `${i + 1}. ${trackLine(t)}${t.duration ? ` \`${t.duration}\`` : ''}`)
    const more = session.queue.length > 10 ? `\n…and ${session.queue.length - 10} more` : ''
    const upNext = lines.length
      ? `**Up next**\n${lines.join('\n')}${more}`
      : session.autoplay ? 'Autoplay will pick the next song.' : 'Nothing queued after this.'
    await ctx.reply({
      embeds: [embed({
        title: 'Queue',
        description: [
          session.current ? `**Now playing**\n${trackLine(session.current)}` : '',
          upNext
        ].filter(Boolean).join('\n\n'),
        footer: footerOf(session)
      })]
    })
  })
}

function setVolume(ctx, value) {
  return guard(ctx, async () => {
    const session = requireSession(ctx)
    if (value === undefined || value === null || value === '') {
      return say(ctx, `Volume is ${Math.round(session.volume * 100)}%.`)
    }
    const percent = Number(value)
    if (!Number.isFinite(percent) || percent < minVolume || percent > maxVolume) {
      throw new MusicError(`Volume must be between ${minVolume} and ${maxVolume}.`)
    }
    session.volume = Math.round(percent) / 100
    session.player.setVolume(session.volume)
    refreshNowPlaying(session)
    await say(ctx, `Volume set to ${Math.round(percent)}%.`)
  })
}

function setLoop(ctx, mode) {
  return guard(ctx, async () => {
    const session = requireSession(ctx)
    const value = String(mode || '').toLowerCase()
    const next = ['off', 'track', 'queue'].includes(value) ? value : session.loop === 'off' ? 'track' : session.loop === 'track' ? 'queue' : 'off'
    session.loop = next
    refreshNowPlaying(session)
    await say(ctx, `Loop is now **${next}**.`)
  })
}

function setAutoplay(ctx, mode) {
  return guard(ctx, async () => {
    const session = requireSession(ctx)
    const value = String(mode || '').toLowerCase()
    if (['on', 'true', 'yes', '1'].includes(value)) session.autoplay = true
    else if (['off', 'false', 'no', '0'].includes(value)) session.autoplay = false
    else session.autoplay = !session.autoplay
    if (session.autoplay) session.autoplayFailures = 0
    if (!session.autoplay) dropPendingAuto(session)
    refreshNowPlaying(session)
    await say(ctx, `Autoplay is now **${session.autoplay ? 'on' : 'off'}**.`)
  })
}

function shuffle(ctx) {
  return guard(ctx, async () => {
    const session = requireSession(ctx)
    if (session.queue.length < 2) throw new MusicError('Not enough tracks in the queue to shuffle.')
    for (let i = session.queue.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[session.queue[i], session.queue[j]] = [session.queue[j], session.queue[i]]
    }
    await say(ctx, 'Queue shuffled.')
  })
}

function remove(ctx, position) {
  return guard(ctx, async () => {
    const session = requireSession(ctx)
    const index = Number(position)
    if (!Number.isInteger(index) || index < 1 || index > session.queue.length) {
      throw new MusicError(`Pick a position between 1 and ${session.queue.length || 1}.`)
    }
    const [removed] = session.queue.splice(index - 1, 1)
    removed.release()
    await say(ctx, `Removed **${removed.title}** from the queue.`)
  })
}

function join(ctx) {
  return guard(ctx, async () => {
    const channel = userVoice(ctx)
    if (!channel) throw new MusicError('Join a voice channel first.')
    checkVoicePermissions(ctx, channel)
    await ctx.defer()
    const existing = sessions.get(ctx.guild.id)
    if (existing?.channelId === channel.id) return say(ctx, `I am already in <#${channel.id}>.`)
    if (existing && (existing.current || existing.queue.length)) throw new MusicError(`I am already playing in <#${existing.channelId}>.`)
    if (existing) destroySession(ctx.guild.id)
    const session = await createSession(ctx, channel)
    scheduleLeave(session, idleLeaveMs, 'Left the voice channel because nothing was played.')
    await say(ctx, `Joined <#${channel.id}>.`)
  })
}

function leave(ctx) {
  return guard(ctx, async () => {
    const session = requireSession(ctx)
    destroySession(session.guildId)
    await say(ctx, 'Left the voice channel.')
  })
}

function handleVoiceState(oldState, newState) {
  const guildId = newState.guild?.id || oldState.guild?.id
  const session = sessions.get(guildId)
  if (!session) return

  const me = newState.client?.user?.id
  if (newState.id === me && !newState.channelId) {
    destroySession(guildId)
    return
  }

  const channel = newState.guild.channels.cache.get(session.channelId)
  if (!channel?.members) return
  const humans = channel.members.filter(member => !member.user.bot).size
  if (humans === 0) {
    if (!session.aloneTimer) {
      session.aloneTimer = setTimeout(() => {
        session.aloneTimer = null
        const current = newState.guild.channels.cache.get(session.channelId)
        if (sessions.get(guildId) === session && current?.members?.filter(member => !member.user.bot).size === 0) {
          notify(session, { content: 'Left the voice channel because everyone left.' })
          destroySession(guildId)
        }
      }, aloneLeaveMs)
      session.aloneTimer.unref?.()
    }
  } else if (session.aloneTimer) {
    clearTimeout(session.aloneTimer)
    session.aloneTimer = null
  }
}

function stopAllMusic() {
  for (const guildId of [...sessions.keys()]) destroySession(guildId)
}

global.discordMusic = { handleVoiceState, stopAllMusic, getSession: guildId => sessions.get(guildId) || null, destroySession }

const base = { category: 'Music', group: true }

const commands = [
  {
    ...base,
    name: 'play',
    aliases: ['p'],
    description: 'Play a song or add it to the queue',
    help: [{ name: 'query', description: 'Song name or YouTube link', type: 'string', required: true }],
    run: ctx => play(ctx, ctx.args.query)
  },
  { ...base, name: 'previous', aliases: ['prev', 'back'], description: 'Play the previous song, or restart the current one', run: ctx => previous(ctx) },
  { ...base, name: 'skip', aliases: ['next'], description: 'Skip the current song', run: ctx => skip(ctx) },
  { ...base, name: 'stop', description: 'Stop the music and leave the voice channel', run: ctx => stop(ctx) },
  { ...base, name: 'pause', description: 'Pause the music', run: ctx => pause(ctx) },
  { ...base, name: 'resume', aliases: ['unpause'], description: 'Resume the music', run: ctx => resume(ctx) },
  { ...base, name: 'toggle', description: 'Pause or resume the music', hidden: true, prefixOnly: true, run: ctx => toggle(ctx) },
  { ...base, name: 'queue', aliases: ['q'], description: 'Show the music queue', run: ctx => queue(ctx) },
  { ...base, name: 'nowplaying', aliases: ['np'], description: 'Show the song that is playing', run: ctx => nowPlaying(ctx) },
  {
    ...base,
    name: 'volume',
    aliases: ['vol'],
    description: 'Set the music volume (1-200, default 200)',
    help: [{ name: 'percent', description: 'Volume from 1 to 200', type: 'integer', min_value: 1, max_value: 200 }],
    run: ctx => setVolume(ctx, ctx.args.percent)
  },
  {
    ...base,
    name: 'loop',
    aliases: ['repeat'],
    description: 'Set loop mode: off, track or queue',
    help: [{
      name: 'mode',
      description: 'off, track or queue',
      type: 'string',
      choices: [{ name: 'off', value: 'off' }, { name: 'track', value: 'track' }, { name: 'queue', value: 'queue' }]
    }],
    run: ctx => setLoop(ctx, ctx.args.mode)
  },
  {
    ...base,
    name: 'autoplay',
    aliases: ['ap'],
    description: 'Keep playing similar songs when the queue is empty',
    help: [{
      name: 'mode',
      description: 'on or off, toggles when empty',
      type: 'string',
      choices: [{ name: 'on', value: 'on' }, { name: 'off', value: 'off' }]
    }],
    run: ctx => setAutoplay(ctx, ctx.args.mode)
  },
  { ...base, name: 'shuffle', description: 'Shuffle the queue', run: ctx => shuffle(ctx) },
  {
    ...base,
    name: 'remove',
    description: 'Remove a song from the queue',
    help: [{ name: 'position', description: 'Position in the queue', type: 'integer', required: true, min_value: 1 }],
    run: ctx => remove(ctx, ctx.args.position)
  },
  { ...base, name: 'join', aliases: ['summon'], description: 'Join your voice channel', run: ctx => join(ctx) },
  { ...base, name: 'leave', aliases: ['disconnect', 'dc'], description: 'Leave the voice channel', run: ctx => leave(ctx) }
]

const compat = (m, extra) => ({
  reply: m.reply,
  guild: m.guild,
  member: m.member,
  channel: m.channel,
  inGuild: m.isGroup,
  discordUser: m.user,
  interaction: m.interaction,
  client: extra.conn.client,
  args: extra.args,
  text: extra.text,
  prefix: extra.usedPrefix,
  command: extra.command,
  isOwner: extra.isOwner,
  defer: m.defer,
  failed: false,
  registerAction: (text, opts = {}) => extra.conn.registerAction(opts.shared ? null : m.sender, text, opts.ttl)
})

const toHandler = spec => Object.assign(async (m, extra) => spec.run(compat(m, extra)), {
  command: [spec.name, ...(spec.aliases || [])],
  description: spec.description,
  tags: [spec.category || 'Music'],
  permission: { group: !!spec.group },
  platform: { whatsapp: false, discord: true },
  help: spec.help || [],
  hidden: !!spec.hidden,
  prefixOnly: !!spec.prefixOnly
})

const discordHandlers = commands.map(toHandler)
const discordPlay = discordHandlers[0]

const waSessions = (global.waMusicSessions ||= new Map())

async function waVoip(conn) {
  if (!conn.voipInstance) {
    const { default: Voip } = await import('hiro/voip')
    conn.voipInstance ||= new Voip(conn, { voipLogLevel: 'silent' })
  }
  return conn.voipInstance
}

function removeFile(file) {
  if (file) fs.promises.unlink(file).catch(() => {})
}

function waIsConnected(session) {
  return session.phase !== 'waiting'
}


function waRequireConnected(session) {
  if (!waIsConnected(session)) throw 'Wait until someone joins the call.'
}


function waStatusText(session) {
  if (session.phase === 'closed') return `Call ended (${session.endReason})`
  if (session.phase === 'waiting') return 'Waiting for someone to join'
  if (session.phase === 'reconnecting') return session.reconnect?.attempt ? `Reconnecting (${session.reconnect.attempt}/${session.reconnect.max})...` : 'Reconnecting...'
  if (session.phase === 'finished') return 'Queue finished'
  if (session.phase === 'paused') return 'Paused'
  if (session.phase === 'playing') {
    const listeners = session.present.size
    return `Playing (${listeners} ${listeners === 1 ? 'listener' : 'listeners'})`
  }
  return 'Connecting...'
}


function waNumber(jid) {
  return String(jid || '').split('@')[0].split(':')[0]
}

function waIdentitiesOf(m) {
  return [m.sender, m.key?.participant, m.key?.participantAlt, m.key?.senderLid, m.key?.senderPn, m.key?.participantPn]
    .filter(Boolean)
    .map(waNumber)
}

function waLidOf(m) {
  return [m.sender, m.key?.senderLid, m.key?.participant, m.key?.participantAlt, m.key?.remoteJidAlt, global.db?.data?.users?.[m.sender]?.lid]
    .find(jid => typeof jid === 'string' && jid.endsWith('@lid')) || null
}


function waParticipantsOf(session) {
  return (session.call.participants || []).filter(participant => !participant.isSelf && ['connected', 'receipt', 'outgoing', 'creating', 'visible', 'invisible'].includes(participant.state))
}

function waIsRequester(session, identities) {
  return identities.some(id => session.requesterIds.includes(id))
}

function waCanControl(session, m) {
  const identities = waIdentitiesOf(m)
  if (waIsRequester(session, identities)) return !session.requesterLeft
  return session.kind === 'link' && waParticipantsOf(session).some(participant => identities.includes(waNumber(participant.pn)) || identities.includes(waNumber(participant.jid)))
}

function waFindSession(m, id) {
  const sessions = [...waSessions.values()]
  if (id) return sessions.find(session => session.id === id) || null
  const own = sessions.filter(session => session.chat === m.chat && waCanControl(session, m))
  return own.find(session => waIsRequester(session, waIdentitiesOf(m))) || own[0] || null
}

function waAuthorName(value) {
  const name = String(value || '').replace(/\s*-\s*Topic$/i, '').trim()
  return /^unknown$/i.test(name) ? '' : name
}

function waSourceOf(track) {
  const url = String(track?.url || '')
  if (/soundcloud\.com/i.test(url)) return 'SoundCloud'
  if (/spotify\.com/i.test(url)) return 'Spotify'
  if (/youtu\.?be/i.test(url)) return 'Youtube music'
  if (track?.direct || /^https?:\/\//i.test(url)) return 'Direct link'
  return 'Youtube music'
}

function waControlsText(session) {
  const started = session.everJoined
  const track = session.index >= session.firstIndex ? session.tracks[session.index] || null : null
  const lines = []
  if (started && track) {
    const artist = waAuthorName(track.author)
    const title = String(track.title || 'Unknown')
    lines.push(artist ? `\`${artist}\` — ${title}` : title)
    lines.push('────────────────────')
  }
  lines.push(`- *Status :* ${waStatusText(session)}`)
  if (started) {
    if (track) lines.push(`- *Track :* ${session.index - session.firstIndex + 1}/${session.tracks.length - session.firstIndex}`)
    lines.push(`- *Loop :* ${session.loop ? 'ON' : 'OFF'}`)
    if (track) lines.push(`- *Source :* ${waSourceOf(track)}`)
  }
  if (session.link) lines.push(`- *Call link :* ${session.link.replace(/^https?:\/\//i, '')}`)
  return lines.join('\n')
}



const waControlChoices = [
  { label: `${prevLabel} Previous`, action: 'prev' },
  { label: 'Pause / Resume', action: 'pause' },
  { label: `${nextLabel} Next`, action: 'next' },
  { label: `${loopLabel} Loop`, action: 'loop' },
  { label: 'Stop', action: 'stop' }
]
const waControlCooldownMs = 3000
const waControlPollOwners = new Map()

async function waSendControlPoll(session, chat) {
  const target = chat || session.chat
  const sent = await session.conn.sendPoll(target, 'Music controls', waControlChoices.map(choice => choice.label), undefined, { selectableCount: 1 })
  if (sent?.key?.id) {
    waControlPollOwners.set(sent.key.id, { session, chat: target, id: sent.key.id, secret: sent.message?.messageContextInfo?.messageSecret })
    session.controlPolls ||= []
    session.controlPolls.push({ id: sent.key.id, key: sent.key, chat: target })
  }
  return sent
}

async function waRetireControlPolls(session) {
  const polls = session.controlPolls || []
  session.controlPolls = []
  for (const poll of polls) {
    waControlPollOwners.delete(poll.id)
    await session.conn.sendMessage(poll.chat, { delete: poll.key }).catch(() => {})
  }
}

async function waEnsureControlPolls(session) {
  session.controlTargets ||= new Set([session.chat])
  if (session.phase === 'closed') return
  const active = new Set((session.controlPolls || []).map(poll => poll.chat))
  for (const chat of session.controlTargets) {
    if (!active.has(chat)) await waSendControlPoll(session, chat).catch(() => {})
  }
}

function waToBytes(value) {
  if (!value) return Buffer.alloc(0)
  if (value.type === 'Buffer' && Array.isArray(value.data)) return Buffer.from(value.data)
  return Buffer.from(value)
}

function waControlVoteHashes(conn, owner, m, update) {
  const secret = waToBytes(owner.secret || conn.loadMessage?.(owner.chat, owner.id)?.message?.messageContextInfo?.messageSecret)
  if (secret.length !== 32 || !update?.vote) return null
  const creators = [conn.user?.id, conn.user?.lid].filter(Boolean).map(jid => jidNormalizedUser(jid))
  const voters = [m.key?.participant, m.key?.participantAlt, m.key?.remoteJid, m.key?.remoteJidAlt, m.sender]
    .filter(jid => typeof jid === 'string' && jid.includes('@'))
    .map(jid => jidNormalizedUser(jid))
  for (const pollCreatorJid of creators) {
    for (const voterJid of voters) {
      try {
        const vote = decryptPollVote(update.vote, { pollCreatorJid, pollMsgId: owner.id, pollEncKey: secret, voterJid })
        return (vote.selectedOptions || []).map(option => Buffer.from(option).toString('hex'))
      } catch {
      }
    }
  }
  return null
}

function waVoterAllowed(session, m) {
  const ids = [m.sender, m.key?.participant, m.key?.participantAlt, m.key?.remoteJid, m.key?.remoteJidAlt, m.key?.senderPn, m.key?.participantPn, m.key?.senderLid]
    .filter(jid => typeof jid === 'string' && jid.includes('@'))
    .map(waNumber)
  if (waIsRequester(session, ids)) return !session.requesterLeft
  return session.kind === 'link' && waParticipantsOf(session).some(participant => ids.includes(waNumber(participant.pn)) || ids.includes(waNumber(participant.jid)))
}

async function waControlVoteAll(m) {
  const update = m.message?.pollUpdateMessage || m.message?.ephemeralMessage?.message?.pollUpdateMessage
  const pollId = update?.pollCreationMessageKey?.id
  const owner = pollId ? waControlPollOwners.get(pollId) : null
  if (!owner || owner.session.phase === 'closed') return
  const session = owner.session
  const voteId = m.key?.id
  session.handledVotes ||= new Set()
  if (!voteId || session.handledVotes.has(voteId)) return
  session.handledVotes.add(voteId)
  const conn = this ?? session.conn
  const hashes = waControlVoteHashes(conn, owner, m, update)
  const stored = (conn.loadMessage?.(m.chat, pollId)?.pollUpdates || []).find(item => item.pollUpdateMessageKey?.id === voteId)
  if (hashes === null && !stored) return
  const current = hashes
    ? waControlChoices.find(item => hashes.includes(createHash('sha256').update(item.label).digest('hex')))?.label || null
    : stored?.selectedOptions?.[0] || null
  if (!current) return
  const picked = waControlChoices.find(item => item.label === current)
  if (!picked) return
  if (!waVoterAllowed(session, m)) return
  if (Date.now() - (session.lastControlAt || 0) < waControlCooldownMs) return
  session.lastControlAt = Date.now()
  const run = { prev: waPrevious, next: waNext, pause: waPause, loop: waLoop, stop: waStop }[picked.action]
  try {
    await run(session)
  } catch (err) {
    await session.conn.sendMessage(session.chat, { text: String(err?.message || err) }).catch(() => {})
  }
}


async function waSendJoinerControls(session, participant) {
  if (session.isGroup) return
  const direct = participant.pn ? (String(participant.pn).includes('@') ? String(participant.pn) : `${participant.pn}@s.whatsapp.net`) : null
  if (!direct) return
  session.controlTargets ||= new Set([session.chat])
  session.controlTargets.add(direct)
  await waSendControlPoll(session, direct).catch(() => {})
}


function waRoster(session, state) {
  const present = state.participants.filter(participant => !participant.isSelf && ['connected', 'receipt', 'outgoing', 'creating', 'visible', 'invisible'].includes(participant.state))
  const listenersBefore = session.present.size
  const requesterIn = present.some(participant => session.requesterIds.some(id => id === waNumber(participant.pn) || id === waNumber(participant.jid)))
  for (const participant of present) {
    if (!session.present.has(waNumber(participant.jid)) && !waIsRequester(session, [waNumber(participant.pn), waNumber(participant.jid)])) {
      waSendJoinerControls(session, participant).catch(() => {})
    }
  }
  session.present = new Set(present.map(participant => waNumber(participant.jid)))
  if (session.phase === 'playing' && session.present.size !== listenersBefore) refreshWaStatus(session)
  if (requesterIn) session.requesterSeen = true
  session.requesterLeft = session.requesterSeen && !requesterIn
  if (present.length > 0) {
    session.everJoined = true
    clearTimeout(session.emptyTimer)
    session.emptyTimer = null
    waStartPlayback(session)
  } else if (session.everJoined && !session.emptyTimer) {
    session.emptyTimer = setTimeout(() => {
      session.endReason = 'everyone left'
      session.call.hangup().catch(() => {})
    }, session.emptyLeaveMs)
    session.emptyTimer.unref?.()
  }
}


function waStartPlayback(session) {
  if (session.started) return
  session.started = true
  clearTimeout(session.joinTimer)
  session.joinTimer = null
  session.call.jump(session.firstIndex).then(ok => {
    if (!ok) session.started = false
  }).catch(() => {
    session.started = false
  })
}


function sendWithin(pending, ms) {
  let timer = null
  return Promise.race([
    pending,
    new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('status send timed out')), ms)
      timer.unref?.()
    })
  ]).finally(() => clearTimeout(timer))
}

async function editWaStatus(session) {
  if (!session.statusKey) return
  const text = waControlsText(session)
  if (text === session.statusText) return
  await sendWithin(session.conn.sendMessage(session.chat, { text, edit: session.statusKey }), statusSendTimeoutMs)
  session.statusText = text
}

function refreshWaStatus(session) {
  session.editChain = session.editChain.then(() => editWaStatus(session)).catch(() => {})
  if (session.phase === 'playing' && session.statusKey && !session.controlsSent) {
    session.controlsSent = true
    session.editChain = session.editChain.then(() => sendWithin(waEnsureControlPolls(session), statusSendTimeoutMs)).catch(() => { session.controlsSent = false })
  }
}

function scheduleWaIdle(session) {
  clearIdle(session)
  session.idleTimer = setTimeout(() => {
    session.endReason = 'queue empty for a while'
    session.call.hangup().catch(() => {})
  }, idleLeaveMs)
  session.idleTimer.unref?.()
}

function finishWaSession(session, reason) {
  if (waSessions.get(session.id) !== session) return
  waSessions.delete(session.id)
  clearIdle(session)
  clearTimeout(session.emptyTimer)
  clearTimeout(session.joinTimer)
  void waRetireControlPolls(session)
  session.phase = 'closed'
  session.endReason = session.endReason || reason || 'ended'
  for (const track of session.tracks) removeFile(track.file)
  dropWaAuto(session)
  refreshWaStatus(session)
}


async function startWaSession(m, { conn, usedPrefix }, track) {
  let call
  try {
    call = await (await waVoip(conn)).createRoom('silence', undefined, { autoEndCall: false, requireApproval: false, isVideo: !!track.media?.video })
    if (!(await call.append(track.media))) throw new Error('the room has already closed')
  } catch (err) {
    removeFile(track.file)
    throw `Failed to create the music room: ${err?.message || err}`
  }
  const session = {
    id: Math.random().toString(36).slice(2, 8),
    kind: 'link',
    conn,
    chat: m.chat,
    requester: m.sender,
    requesterIds: waIdentitiesOf(m),
    isVideo: !!track.media?.video,
    link: call.link || null,
    requesterSeen: false,
    requesterLeft: false,
    emptyTimer: null,
    emptyLeaveMs: 15000,
    joinTimer: null,
    joinWaitMs: 300000,
    everJoined: false,
    started: false,
    present: new Set(),
    isGroup: !!m.isGroup,
    prefix: usedPrefix,
    call,
    tracks: [{ title: 'Waiting for someone to join', duration: '', file: null, url: null, autoplay: false, media: 'silence', placeholder: true }, track],
    firstIndex: 1,
    index: -1,
    loop: false,
    phase: 'waiting',
    editChain: Promise.resolve(),
    statusKey: null,
    statusText: null,
    controlsSent: false,
    reconnect: null,
    resumePhase: null,
    history: [],
    autoplay: true,
    autoplaying: false,
    autoplayFailures: 0,
    pendingWaAuto: null,
    idleTimer: null,
    endReason: ''
  }
  call.on('connected', () => {
    session.link = call.link || session.link
    refreshWaStatus(session)
    if (session.everJoined) setImmediate(() => waStartPlayback(session))
  })
  call.on('group_state', state => waRoster(session, state))
  call.on('waiting_room', room => {
    for (const user of room?.users ?? []) Promise.resolve(call.admit(user.jid)).catch(() => {})
  })
  call.on('item', ({ index }) => {
    if (index < session.firstIndex) return
    session.index = index
    session.phase = 'playing'
    clearIdle(session)
    rememberTrack(session, session.tracks[index])
    prefetchWaAutoplay(session)
    refreshWaStatus(session)
  })
  call.on('reconnecting', detail => {
    if (session.phase !== 'reconnecting') session.resumePhase = session.phase
    session.phase = 'reconnecting'
    session.reconnect = detail
    refreshWaStatus(session)
  })
  call.on('reconnected', () => {
    if (session.phase !== 'reconnecting') return
    session.phase = session.resumePhase || 'playing'
    session.resumePhase = null
    session.reconnect = null
    refreshWaStatus(session)
  })
  call.on('silent', silenced => {
    session.phase = silenced ? 'paused' : 'playing'
    refreshWaStatus(session)
  })
  call.on('playlist_ended', () => {
    if (session.loop) {
      session.call.jump(session.firstIndex).catch(() => {})
      return
    }
    session.phase = 'finished'
    scheduleWaIdle(session)
    refreshWaStatus(session)
    waAutoplayAppend(session).catch(() => {})
  })
  call.on('ended', reason => finishWaSession(session, reason))
  call.on('error', err => {
    conn.sendMessage(session.chat, { text: `Music error: ${err?.message || err}` }).catch(() => {})
  })
  session.joinTimer = setTimeout(() => {
    if (session.everJoined) return
    session.endReason = 'nobody joined'
    call.hangup().catch(() => {})
  }, session.joinWaitMs)
  session.joinTimer.unref?.()
  waSessions.set(session.id, session)
  try {
    const text = waControlsText(session)
    session.statusKey = (await conn.sendMessage(m.chat, { text }, { quoted: m }))?.key || null
    session.statusText = text
  } catch (err) {
    waSessions.delete(session.id)
    clearTimeout(session.joinTimer)
    call.hangup().catch(() => {})
    removeFile(track.file)
    throw `Failed to send the music status: ${err?.message || err}`
  }
  refreshWaStatus(session)
}



async function waFetchMedia(input, isVideo) {
  try {
    return await global.scraper.youtube.ytdl(isVideo ? 'video' : 'audio', input, isVideo ? { maxQuality: waVideoMaxQuality } : undefined)
  } catch (err) {
    if (isVideo) throw err
    const fallback = await audioFallback(input).catch(() => null)
    if (fallback) return fallback
    throw err
  }
}

async function waFileTrack(input, isVideo) {
  const data = await waFetchMedia(input, isVideo)
  const file = tempFile(isVideo ? 'mp4' : 'mp3')
  await fs.promises.writeFile(file, data.buffer)
  return {
    title: String(data.title || 'Unknown'),
    duration: data.duration || '',
    file,
    url: input,
    author: waAuthorName(data.channel),
    autoplay: false,
    media: isVideo ? { video: file, autoAdvance: true } : file
  }
}

async function waStreamTrack(input, { autoplay = false } = {}) {
  const scraper = global.scraper?.youtube
  if (typeof scraper?.ytdlUrl !== 'function') return null
  const info = await scraper.ytdlUrl('audio', input).catch(() => null)
  if (!info?.url) return null
  if (!(await probeStream(info.url).catch(() => false))) return null
  return {
    title: String(info.title || 'Unknown'),
    duration: '',
    file: null,
    url: input,
    author: waAuthorName(videoMeta.get(youtubeId.exec(input)?.[1] || '')?.author),
    autoplay,
    media: { audio: info.url }
  }
}

async function waResolveAudio(input, options = {}) {
  try {
    return await waFileTrack(input, false)
  } catch (err) {
    const stream = await waStreamTrack(input, options)
    if (stream) return stream
    throw err
  }
}

async function waAutoplayTrack(url) {
  const track = await waResolveAudio(url, { autoplay: true }).catch(() => null)
  return track ? { ...track, autoplay: true } : null
}

async function waResolveAutoplay(session, seed) {
  const pool = await autoplayPool(session, seed).catch(() => [])
  let track = null
  for (const video of shuffledCopy(pool).slice(0, 3)) {
    track = await waAutoplayTrack(video.url)
    if (track) break
  }
  return { track, tried: pool.length > 0 }
}

function dropWaAuto(session) {
  const pending = session.pendingWaAuto
  session.pendingWaAuto = null
  pending?.then(result => removeFile(result?.track?.file)).catch(() => {})
}

function prefetchWaAutoplay(session) {
  dropWaAuto(session)
  if (!session.autoplay || session.loop || session.autoplayFailures >= autoplayMaxFailures) return
  if (session.tracks.length > session.index + 1) return
  const seed = session.tracks[Math.max(session.index, 0)]
  if (!seed) return
  session.pendingWaAuto = waResolveAutoplay(session, seed).catch(() => ({ track: null, tried: false }))
}

async function waAutoplayAppend(session) {
  if (session.autoplaying || !session.autoplay || session.autoplayFailures >= autoplayMaxFailures) return false
  session.autoplaying = true
  try {
    const count = session.tracks.length
    const pending = session.pendingWaAuto
    session.pendingWaAuto = null
    const { track, tried } = pending
      ? await pending
      : await waResolveAutoplay(session, session.tracks[Math.max(session.index, 0)])
    if (!track) {
      if (tried) session.autoplayFailures += 1
      return false
    }
    if (waSessions.get(session.id) !== session || session.tracks.length !== count) {
      removeFile(track.file)
      return false
    }
    session.tracks.push(track)
    const appended = await session.call.append(track.media).catch(() => false)
    if (!appended) {
      session.tracks.pop()
      removeFile(track.file)
      session.autoplayFailures += 1
      return false
    }
    session.autoplayFailures = 0
    return true
  } finally {
    session.autoplaying = false
  }
}

async function waSearchVideo(query) {
  return (await global.scraper.youtube.search(query)).videos[0]?.url
}

async function waSearchSong(query) {
  return (await musicSearch(query))[0]?.url
}

async function waSearchInput(query, isVideo) {
  const [primary, secondary] = isVideo ? [waSearchVideo, waSearchSong] : [waSearchSong, waSearchVideo]
  let failure = null
  for (const search of [primary, secondary]) {
    try {
      const found = await search(query)
      if (found) return found
    } catch (err) {
      failure = failure || err
    }
  }
  if (failure) throw failure
  return undefined
}

async function waPlay(m, { conn, text, usedPrefix, command }) {
  if (!text) throw `- [PlayAudio] ${usedPrefix + command} music\n- [PlayVideo] ${usedPrefix + command} video_name --video`
  const link = String(text).match(/https?:\/\/\S+/i)
  const isVideo = /--video/.test(text)
  const query = String(text).replace(/--video/g, '').trim()
  const candidates = [...waSessions.values()].filter(item => item.chat === m.chat && waCanControl(item, m))
  const session = candidates.find(item => waIsRequester(item, waIdentitiesOf(m))) || candidates[0]
  const input = link ? link[0] : await waSearchInput(query, isVideo)
  if (!input) throw 'No results found.'
  m.react('🎶')

  const track = isVideo ? await waFileTrack(input, true) : await waResolveAudio(input)

  if (session && track.media?.video && !session.isVideo) {
    removeFile(track.file)
    throw 'This music call has no video. Use the Stop control, then play the video again.'
  }
  if (!session) return startWaSession(m, { conn, usedPrefix }, track)
  if (session.tracks.length >= maxQueue) {
    removeFile(track.file)
    throw `The queue is full (${maxQueue} tracks).`
  }
  session.tracks.push(track)
  try {
    await session.call.append(track.media)
  } catch (err) {
    session.tracks.pop()
    removeFile(track.file)
    throw `Failed to queue the song: ${err?.message || err}`
  }
  refreshWaStatus(session)
}

function waControlAction(command, run) {
  return Object.assign(async (m, { args }) => {
    const session = waFindSession(m, args?.[0])
    if (!session) throw 'Nothing is playing right now.'
    if (!waCanControl(session, m)) throw 'Only people in this call can control the music.'
    await run(session)
  }, {
    command: [command],
    tags: ['Music'],
    help: [],
    hidden: true,
    platform: { whatsapp: true, discord: false }
  })
}

function waPrevious(session) {
  waRequireConnected(session)
  return session.call.jump(Math.max(session.firstIndex, session.index - 1))
}


async function waNext(session) {
  waRequireConnected(session)
  const target = session.index + 1 < session.tracks.length ? session.index + 1 : session.loop ? session.firstIndex : -1
  if (target >= 0) return session.call.jump(target)
  const finished = session.phase === 'finished'
  if (!(await waAutoplayAppend(session))) throw 'There is no next song in the queue.'
  if (!finished) await session.call.jump(session.tracks.length - 1)
}


function waPause(session) {
  waRequireConnected(session)
  return session.call.silent()
}

function waLoop(session) {
  session.loop = !session.loop
  session.call.setLoop(false)
  refreshWaStatus(session)
}


function waStop(session) {
  session.endReason = 'stopped'
  return session.call.hangup()
}

const playHandler = Object.assign(async (m, extra) => {
  if (extra.platform === 'discord') {
    if (!m.isGroup) return m.reply('This command only works in a server.')
    return discordPlay(m, extra)
  }
  return waPlay(m, extra)
}, {
  command: discordPlay.command,
  description: discordPlay.description,
  tags: ['Music', 'downloader'],
  help: discordPlay.help,
  ai: { risk: 'low', description: 'play music or video from youtube' },
  platform: { whatsapp: true, discord: true },
  all: waControlVoteAll
})

export default [
  playHandler,
  ...discordHandlers.slice(1),
  waControlAction('prev', waPrevious),
  waControlAction('next', waNext),
  waControlAction('pause', waPause),
  waControlAction('loop', waLoop),
  waControlAction('stop', waStop)
]