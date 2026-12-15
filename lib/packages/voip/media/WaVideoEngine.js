import { execFile, spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { setPriority } from 'node:os';
import { createNoopLogger } from '../shim/core.js';
import { toBytesView, toError } from '../shim/util.js';
import { TEXT_DECODER } from '../bytes.js';
import { DEFAULT_VIDEO_CONFIG } from '../types.js';
import { auHasIDR } from './h264.js';
const isUrlSource = source => /^[a-z][a-z0-9+.-]+:\/\//i.test(String(source || ''));
const FFMPEG_BIN = 'ffmpeg';
const MAX_STDERR_CHARS = 16 * 1024;

const MAX_PENDING_BYTES = 8 * 1024 * 1024;
function probeBinary(bin) {
    return new Promise((resolve) => {
        execFile(bin, ['-version'], { timeout: 5_000 }, (err) => resolve(!err));
    });
}
function startCodeLen(data, offset) {
    if (offset + 3 < data.length &&
        data[offset] === 0 && data[offset + 1] === 0 && data[offset + 2] === 0 && data[offset + 3] === 1) {
        return 4;
    }
    if (offset + 2 < data.length && data[offset] === 0 && data[offset + 1] === 0 && data[offset + 2] === 1) {
        return 3;
    }
    return 0;
}

function pickH264Level(width, height, frameRate) {
    const mbs = Math.ceil(width / 16) * Math.ceil(height / 16);
    const mbps = mbs * frameRate;
    if (mbs <= 1620 && mbps <= 40500) return '3.0';
    if (mbs <= 3600 && mbps <= 108000) return '3.1';
    if (mbs <= 5120 && mbps <= 216000) return '3.2';
    return '4.0';
}
const align16 = (n) => Math.max(16, Math.ceil(n / 16) * 16);

export class WaVideoEngine {
    logger;
    videoSender = null;
    proc = null;
    width;
    height;
    frameRate;
    frameDurationMs;
    running = false;
    pending = new Uint8Array(0);
    accessUnitsSent = 0;
    videoPath = null;
    waitingForKeyFrame = true;

    sourceKind = null;
    onStartSettled = null;
    embeddedAudio = false;
    audioSink = null;
    audioCarry = null;
    constructor(config = {}) {
        const c = { ...DEFAULT_VIDEO_CONFIG, ...config };
        this.logger = config.logger ?? createNoopLogger();
        this.width = c.width;
        this.height = c.height;
        this.frameRate = c.frameRate;
        this.frameDurationMs = 1000 / this.frameRate;
    }
    setVideoSender(sender) {
        this.videoSender = sender;
    }
    setOnStartSettled(callback) {
        this.onStartSettled = callback;
    }
    setAudioSink(sink) {
        this.audioSink = typeof sink === 'function' ? sink : null;
    }
    settleStart() {
        const callback = this.onStartSettled;
        if (!callback)
            return;
        try {
            callback();
        }
        catch { }
    }
    isRunning() {
        return this.running;
    }
    hasSource() {
        return this.sourceKind !== null;
    }
    isAwaitingFirstFrame() {
        return this.running && this.waitingForKeyFrame;
    }

    async loadVideoFile(videoPath, { embeddedAudio = false } = {}) {
        if (!isUrlSource(videoPath)) {
            try {
                await access(videoPath);
            }
            catch {
                throw new Error(`File not found: ${videoPath}`);
            }
        }
        if (!(await probeBinary(FFMPEG_BIN))) {
            throw new Error('ffmpeg not found on PATH (install ffmpeg to load video files)');
        }
        this.videoPath = videoPath;
        this.sourceKind = 'file';
        this.embeddedAudio = embeddedAudio && isUrlSource(videoPath);
    }

    async loadBlankSource() {
        if (!(await probeBinary(FFMPEG_BIN))) {
            throw new Error('ffmpeg not found on PATH (install ffmpeg for the black-screen video fallback)');
        }
        this.sourceKind = 'blank';
    }

    start() {
        if (!this.sourceKind || this.proc)
            return false;
        const outW = align16(this.width);
        const outH = align16(this.height);
        const scaleFilter = `scale=${outW}:${outH}:force_original_aspect_ratio=decrease,pad=${outW}:${outH}:(ow-iw)/2:(oh-ih)/2,setsar=1`;

        const keyframeIntervalFrames = Math.max(1, Math.round(this.frameRate));
        const kbpsCap = 600;
        const targetBitrateKbps = Math.max(200, Math.min(kbpsCap, Math.round((outW * outH * this.frameRate) / 1000 * 0.08)));
        const bufsizeKbps = Math.max(120, Math.round(targetBitrateKbps * 0.5));
        const level = pickH264Level(outW, outH, this.frameRate);
        const decoderArgs = ['-threads', '1'];
        const inputArgs = this.sourceKind === 'blank'

            ? ['-f', 'lavfi', '-re', '-i', `color=c=black:s=${outW}x${outH}:r=${this.frameRate}`]
            : isUrlSource(this.videoPath)
                ? [...decoderArgs, '-probesize', '1000000', '-analyzeduration', '1500000', '-re', '-i', this.videoPath]
                : [...decoderArgs, '-stream_loop', '-1', '-re', '-i', this.videoPath];

        const embedded = this.embeddedAudio && this.audioSink !== null && this.sourceKind === 'file';
        const audioOutputArgs = embedded
            ? [
                '-map', '0:a:0?', '-vn',
                '-c:a', 'pcm_s16le', '-ac', '1', '-ar', '16000',
                '-flush_packets', '1',
                '-f', 's16le', 'pipe:3'
            ]
            : [];
        const args = [
            '-hide_banner', '-loglevel', 'error',
            ...inputArgs,
            ...(embedded ? ['-map', '0:v:0'] : []),
            '-an',
            '-vf', scaleFilter,
            '-r', String(this.frameRate),
            '-c:v', 'libx264',
            '-threads', '1',
            '-profile:v', 'baseline',
            '-level', level,
            '-preset', 'veryfast',
            '-tune', 'zerolatency',
            '-pix_fmt', 'yuv420p',
            '-bf', '0',
            '-b:v', `${targetBitrateKbps}k`,
            '-maxrate', `${targetBitrateKbps}k`,
            '-bufsize', `${bufsizeKbps}k`,
            '-x264-params', `aud=1:repeat-headers=1:keyint=${keyframeIntervalFrames}:min-keyint=${keyframeIntervalFrames}:scenecut=0:rc-lookahead=0:sync-lookahead=0:open-gop=0:ref=1`,
            '-flush_packets', '1',
            '-f', 'h264',
            'pipe:1',
            ...audioOutputArgs
        ];
        const proc = spawn(FFMPEG_BIN, args, { stdio: embedded ? ['ignore', 'pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe'] });
        this.proc = proc;
        try {
            setPriority(proc.pid, embedded ? 5 : 10);
        }
        catch { }
        this.audioCarry = null;
        if (embedded) {
            proc.stdio[3]?.on('data', (chunk) => {
                if (this.proc === proc)
                    this.onAudioData(chunk);
            });
            proc.stdio[3]?.on('error', () => { });
        }
        this.pending = new Uint8Array(0);
        this.accessUnitsSent = 0;
        this.waitingForKeyFrame = true;
        this.running = true;
        this._deliberateStop = false;
        let stderr = '';
        proc.stdout?.on('data', (chunk) => {
            try {
                this.onData(toBytesView(chunk));
            }
            catch (err) {
                this.logger.error('video stream parse error', { message: toError(err).message });
            }
        });
        proc.stderr?.on('data', (chunk) => {
            stderr = (stderr + TEXT_DECODER.decode(chunk)).slice(-MAX_STDERR_CHARS);
        });
        proc.on('error', (err) => {
            this.logger.error('ffmpeg video process error', { message: err.message });
            if (this.proc === proc)
                this.settleStart();
            this.running = false;
        });
        proc.on('close', (code) => {
            const current = this.proc === proc;
            if (current)
                this.proc = null;
            this.running = false;
            if (current)
                this.settleStart();
            if (code !== 0 && code !== null) {
                this.logger.error('ffmpeg video process exited unexpectedly', { code, stderr: stderr.trim() });
            }
            if (!this._deliberateStop && this.sourceKind) {
                const now = Date.now();
                if (!this._restartWindowStartedAt || now - this._restartWindowStartedAt > 60_000) {
                    this._restartWindowStartedAt = now;
                    this._restartCount = 0;
                }
                this._restartCount = (this._restartCount ?? 0) + 1;
                if (this._restartCount > 5) {
                    this.logger.error('video encoder crash-looped, giving up on auto-restart', {
                        source: this.sourceKind, videoPath: this.videoPath, restartCount: this._restartCount
                    });
                    return;
                }
                this.logger.error('restarting video encoder after unexpected exit', {
                    source: this.sourceKind, videoPath: this.videoPath, restartCount: this._restartCount
                });
                this.start();
            }
        });
        return true;
    }

    onAudioData(chunk) {
        if (this.waitingForKeyFrame || !this.audioSink)
            return;
        const bytes = this.audioCarry ? Buffer.concat([this.audioCarry, chunk]) : chunk;
        const usable = bytes.length - (bytes.length % 2);
        this.audioCarry = usable < bytes.length ? Buffer.from(bytes.subarray(usable)) : null;
        const samples = new Float32Array(usable >> 1);
        for (let i = 0; i < samples.length; i++) {
            samples[i] = bytes.readInt16LE(i * 2) / 32768;
        }
        if (samples.length > 0) {
            try {
                this.audioSink(samples);
            }
            catch { }
        }
    }

    onData(chunk) {
        const merged = new Uint8Array(this.pending.length + chunk.length);
        merged.set(this.pending, 0);
        merged.set(chunk, this.pending.length);
        this.pending = merged;
        if (this.pending.length > MAX_PENDING_BYTES) {
            this.pending = new Uint8Array(0);
            return;
        }
        const audPositions = [];
        let i = 0;
        const data = this.pending;
        while (i < data.length) {
            const sc = startCodeLen(data, i);
            if (sc > 0) {
                const naluStart = i + sc;
                if (naluStart < data.length && (data[naluStart] & 0x1f) === 9) {
                    audPositions.push(i);
                }
                i += sc;
                continue;
            }
            i++;
        }
        if (audPositions.length < 2)
            return;
        for (let k = 0; k < audPositions.length - 1; k++) {
            const au = data.subarray(audPositions[k], audPositions[k + 1]);
            this.emitAccessUnit(au);
        }
        this.pending = data.slice(audPositions[audPositions.length - 1]);
    }

    emitAccessUnit(au) {
        const first = this.waitingForKeyFrame;
        if (first) {
            if (!auHasIDR(au))
                return;
            this.waitingForKeyFrame = false;
        }
        this.accessUnitsSent++;
        if (this.videoSender) {
            try {
                this.videoSender.sendCapturedVideoAU(au, this.frameDurationMs);
            }
            catch { }
        }
        if (first)
            this.settleStart();
    }

    stop({ keepSource = false } = {}) {
        this._deliberateStop = true;
        this.running = false;
        if (this.proc) {
            try {
                this.proc.kill('SIGKILL');
            }
            catch { }
            this.proc = null;
        }
        this.pending = new Uint8Array(0);
        if (!keepSource) {
            this.videoPath = null;
            this.sourceKind = null;
        }
    }
}
