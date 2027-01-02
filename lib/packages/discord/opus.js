import { run } from 'hiro/ffmpeg'

const DEFAULT_BITRATE = 128000
const OUTPUT_RATE = 48000
const OUTPUT_CHANNELS = 2
const HEADER_PACKETS = 2

function* oggPackets(buffer) {
  let pos = 0
  let parts = []
  while (pos + 27 <= buffer.length) {
    if (buffer.toString('latin1', pos, pos + 4) !== 'OggS') throw new Error('Invalid Ogg data from encoder')
    const segments = buffer[pos + 26]
    const headerEnd = pos + 27 + segments
    let size = 0
    for (let i = 0; i < segments; i++) size += buffer[pos + 27 + i]
    if (headerEnd + size > buffer.length) throw new Error('Truncated Ogg data from encoder')
    let offset = headerEnd
    for (let i = 0; i < segments; i++) {
      const length = buffer[pos + 27 + i]
      parts.push(buffer.subarray(offset, offset + length))
      offset += length
      if (length < 255) {
        yield parts.length === 1 ? parts[0] : Buffer.concat(parts)
        parts = []
      }
    }
    pos = offset
  }
}

export function openOpus(input, { volume = 1, seekMs = 0, userAgent = null } = {}) {
  const state = { stopped: false }

  async function* packets() {
    if (state.stopped) return
    const result = await run({
      input,
      output: { format: 'ogg' },
      codec: 'libopus',
      bitrate: DEFAULT_BITRATE,
      sampleRate: OUTPUT_RATE,
      channels: OUTPUT_CHANNELS,
      volume,
      start: seekMs > 0 ? seekMs / 1000 : undefined,
      net: userAgent ? { userAgent: String(userAgent) } : undefined,
    })
    if (state.stopped) return
    let index = 0
    for (const packet of oggPackets(result.output)) {
      if (index++ < HEADER_PACKETS) continue
      if (state.stopped) return
      yield packet
    }
  }

  return {
    packets: packets(),
    kill() {
      state.stopped = true
    },
  }
}
