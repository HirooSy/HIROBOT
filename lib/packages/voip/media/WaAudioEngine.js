import { execFile, spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { setPriority } from 'node:os';
import { createNoopLogger } from '../shim/core.js';
import { TEXT_DECODER } from '../bytes.js';
import { DEFAULT_AUDIO_CONFIG } from '../types.js';
import { decodePcm16 } from 'hiro/ffmpeg';
const FFMPEG_BIN = 'ffmpeg';
const MAX_DECODE_BYTES = 128 * 1024 * 1024;
const MAX_STDERR_CHARS = 16 * 1024;
const MAX_CAPTURE_BURST = 3;
function probeBinary(bin) {
    return new Promise((resolve) => {
        execFile(bin, ['-version'], { timeout: 5_000 }, (err) => resolve(!err));
    });
}
function createSelfCorrectingInterval(callback, intervalMs) {
    let expected = performance.now() + intervalMs;
    let timer = null;
    let stopped = false;
    function tick() {
        if (stopped) return;
        if (performance.now() - expected > intervalMs * 3) {
            expected = performance.now();
        }
        callback();
        expected += intervalMs;
        timer = setTimeout(tick, Math.max(0, expected - performance.now()));
    }
    timer = setTimeout(tick, intervalMs);
    return {
        clear() {
            stopped = true;
            if (timer) clearTimeout(timer);
        }
    };
}
function createPacedLoop(onFrame, onLate, intervalMs) {
    const origin = performance.now();
    let produced = 0;
    let timer = null;
    let stopped = false;
    function run() {
        timer = null;
        if (stopped) return;
        let due = Math.floor((performance.now() - origin + 1) / intervalMs) - produced;
        if (due > MAX_CAPTURE_BURST) {
            const late = due - MAX_CAPTURE_BURST;
            produced += late;
            due = MAX_CAPTURE_BURST;
            onLate(late);
        }
        for (let i = 0; i < due && !stopped; i++) {
            produced++;
            onFrame();
        }
        if (stopped) return;
        timer = setTimeout(run, Math.max(1, origin + (produced + 1) * intervalMs - performance.now()));
    }
    timer = setTimeout(run, intervalMs);
    return {
        clear() {
            stopped = true;
            if (timer) clearTimeout(timer);
            timer = null;
        }
    };
}
export class WaAudioEngine {
    logger;
    audioSender = null;
    audioBuffer = null;
    audioScale = 1;
    audioPosition = 0;
    audioFinished = false;
    onAudioFinished = null;
    playbackInterval = null;
    captureInterval = null;
    circularBuffer;
    bufferWritePos = 0;
    bufferReadPos = 0;
    bufferLength = 0;
    sampleRate;
    captureChunkSize;
    maxBuffer;
    outputSize;
    intervalMs;
    silenceMode = false;
    externalMode = false;
    loopMode = false;
    liveWritePos = 0;
    extStarted = false;
    extPreBufferSize;
    extTargetBuffer;
    extHighWater;
    extMaxBuffer;
    streamPreBufferSize;
    streamResumeSize;
    streamHighWater;
    captureChunkBuffer;
    silenceChunkBuffer;
    playbackOutputBuffer;
    streamProc = null;
    streamMode = false;
    streamRebuffering = false;
    streamEnded = false;
    streamPaused = false;
    streamToken = 0;
    streamQueue = [];
    streamCarry = Buffer.alloc(0);
    holdUntil = 0;
    loadToken = 0;
    prepared = null;
    constructor(config = {}) {
        const c = { ...DEFAULT_AUDIO_CONFIG, ...config };
        this.logger = config.logger ?? createNoopLogger();
        this.sampleRate = c.sampleRate;
        this.captureChunkSize = c.captureChunkSize;
        this.maxBuffer = c.maxBufferSize;
        this.outputSize = c.playbackOutputSize;
        this.intervalMs = c.intervalMs;
        this.circularBuffer = new Float32Array(this.maxBuffer);
        this.captureChunkBuffer = new Float32Array(this.captureChunkSize);
        this.silenceChunkBuffer = new Float32Array(this.captureChunkSize);
        this.playbackOutputBuffer = new Float32Array(this.outputSize);
        this.extPreBufferSize = Math.floor(this.sampleRate * 0.06);
        this.extTargetBuffer = Math.floor(this.sampleRate * 0.06);
        this.extHighWater = Math.floor(this.sampleRate * 0.2);
        this.extMaxBuffer = Math.floor(this.sampleRate * 5);
        this.streamPreBufferSize = Math.floor(this.sampleRate * 1.5);
        this.streamResumeSize = Math.floor(this.sampleRate * 0.75);
        this.streamHighWater = Math.floor(this.sampleRate * 4);
        this.streamMaxBacklog = Math.floor(this.sampleRate * 6);
    }
    setAudioSender(sender) {
        this.audioSender = sender;
    }
    setLoopMode(enabled) {
        this.loopMode = enabled;
    }
    setOnAudioFinished(callback) {
        this.onAudioFinished = callback;
    }
    holdStart(maxMs) {
        this.holdUntil = performance.now() + maxMs;
    }
    releaseStart() {
        this.holdUntil = 0;
    }
    isHeld() {
        if (this.holdUntil === 0) return false;
        if (performance.now() >= this.holdUntil) {
            this.holdUntil = 0;
            return false;
        }
        return true;
    }
    setExternalMode(enabled) {
        this.loadToken++;
        this.holdUntil = 0;
        this.stopStream();
        this.externalMode = enabled;
        this.extStarted = false;
        if (enabled) {
            this.audioBuffer = new Float32Array(this.extMaxBuffer);
            this.audioScale = 1;
            this.audioPosition = 0;
            this.liveWritePos = 0;
            this.audioFinished = false;
        }
    }
    isExternalMode() {
        return this.externalMode;
    }
    setExternalBuffer(ms) {
        const samples = Math.floor((this.sampleRate * ms) / 1000);
        this.extPreBufferSize = samples;
        this.extTargetBuffer = samples;
        this.extHighWater = samples + Math.floor(this.sampleRate * 0.2);
    }
    canHoldForVideo() {
        return !this.externalMode || this.streamMode;
    }
    feedExternalAudio(data) {
        if (!this.externalMode || !this.audioBuffer)
            return 0;
        let incoming = data;
        if (incoming.length > this.extMaxBuffer) {
            incoming = incoming.subarray(incoming.length - this.extMaxBuffer);
        }
        if (this.liveWritePos + incoming.length > this.audioBuffer.length) {
            const unconsumed = this.liveWritePos - this.audioPosition;
            if (unconsumed > 0 && this.audioPosition > 0) {
                this.audioBuffer.copyWithin(0, this.audioPosition, this.liveWritePos);
            }
            this.liveWritePos = Math.max(0, unconsumed);
            this.audioPosition = 0;
        }
        const overflow = this.liveWritePos + incoming.length - this.extMaxBuffer;
        if (overflow > 0) {
            const drop = Math.min(overflow, this.liveWritePos);
            if (drop > 0) {
                this.audioBuffer.copyWithin(0, drop, this.liveWritePos);
                this.liveWritePos -= drop;
            }
        }
        this.audioBuffer.set(incoming, this.liveWritePos);
        this.liveWritePos += incoming.length;
        return ((this.liveWritePos - this.audioPosition) / this.sampleRate) * 1000;
    }
    getLiveBufferMs() {
        if (!this.externalMode || !this.audioBuffer)
            return 0;
        return ((this.liveWritePos - this.audioPosition) / this.sampleRate) * 1000;
    }
    static feedWatermarksMs() {
        return {
            pauseMs: 120,
            resumeMs: 60
        };
    }
    isAudioFinished() {
        return this.audioFinished;
    }
    async loadSource(source) {
        if (WaAudioEngine.isRemoteSource(source)) {
            this.startStream(source);
            return;
        }
        await this.loadAudioFile(source);
    }
    static isRemoteSource(source) {
        return /^https?:\/\//i.test(String(source));
    }
    async loadAudioFile(audioPath) {
        this.setExternalMode(false);
        try {
            await access(audioPath);
        }
        catch {
            throw new Error(`File not found: ${audioPath}`);
        }
        const token = ++this.loadToken;
        this.audioBuffer = null;
        const prepared = this.prepared && this.prepared.path === audioPath ? this.prepared : null;
        this.prepared = null;
        let decoded = null;
        if (prepared) {
            try {
                decoded = await prepared.promise;
            }
            catch {
                decoded = null;
            }
        }
        if (!decoded) {
            decoded = await this.decodeFile(audioPath, false);
        }
        if (token !== this.loadToken) return;
        this.audioBuffer = decoded;
        this.audioScale = 1 / 32768;
        this.audioPosition = 0;
        this.audioFinished = false;
    }
    prepareAudio(audioPath) {
        if (typeof audioPath !== 'string' || WaAudioEngine.isRemoteSource(audioPath)) {
            return Promise.resolve(null);
        }
        if (this.prepared && this.prepared.path === audioPath) {
            return this.prepared.promise;
        }
        const promise = this.decodeFile(audioPath, true);
        promise.catch(() => { });
        this.prepared = { path: audioPath, promise };
        return promise;
    }
    async decodeFile(audioPath, lowPriority) {
        try {
            await access(audioPath);
        }
        catch {
            throw new Error(`File not found: ${audioPath}`);
        }
        let failure = null;
        if (await probeBinary(FFMPEG_BIN)) {
            try {
                return await this.decodeWithFFmpeg(audioPath, lowPriority);
            }
            catch (err) {
                failure = err;
            }
        }
        const native = await decodePcm16(audioPath, { sampleRate: this.sampleRate, channels: 1, maxBytes: MAX_DECODE_BYTES });
        if (native) {
            return native;
        }
        throw failure || new Error('ffmpeg not found on PATH (install ffmpeg to load audio files)');
    }
    async decodeWithFFmpeg(inputPath, lowPriority = false) {
        return new Promise((resolve, reject) => {
            const proc = spawn(FFMPEG_BIN, [
                '-hide_banner',
                '-loglevel',
                'error',
                '-threads',
                '1',
                '-i',
                inputPath,
                '-ac',
                '1',
                '-ar',
                String(this.sampleRate),
                '-acodec',
                'pcm_s16le',
                '-f',
                's16le',
                'pipe:1'
            ], { stdio: ['ignore', 'pipe', 'pipe'] });
            if (lowPriority) {
                try {
                    setPriority(proc.pid, 10);
                }
                catch { }
            }
            let pcm = Buffer.allocUnsafeSlow(1 << 20);
            let decodedBytes = 0;
            let stderr = '';
            let aborted = false;
            proc.stdout?.on('data', (chunk) => {
                if (aborted)
                    return;
                decodedBytes += chunk.length;
                if (decodedBytes > MAX_DECODE_BYTES) {
                    aborted = true;
                    proc.kill('SIGKILL');
                    reject(new Error(`ffmpeg output exceeded ${MAX_DECODE_BYTES} bytes: ${inputPath}`));
                    return;
                }
                if (decodedBytes > pcm.length) {
                    const grown = Buffer.allocUnsafeSlow(Math.max(pcm.length * 2, decodedBytes));
                    pcm.copy(grown, 0, 0, decodedBytes - chunk.length);
                    pcm = grown;
                }
                chunk.copy(pcm, decodedBytes - chunk.length);
            });
            proc.stderr?.on('data', (chunk) => {
                stderr = (stderr + TEXT_DECODER.decode(chunk)).slice(0, MAX_STDERR_CHARS);
            });
            proc.on('error', (err) => reject(new Error(`ffmpeg not available (install ffmpeg on PATH): ${err.message}`)));
            proc.on('close', (code) => {
                if (aborted)
                    return;
                if (code !== 0) {
                    reject(new Error(`ffmpeg exited with code ${code}: ${stderr.trim()}`));
                    return;
                }
                const exact = pcm.length - decodedBytes > 1048576 ? Buffer.from(pcm.subarray(0, decodedBytes - (decodedBytes % 2))) : pcm;
                resolve(new Int16Array(exact.buffer, exact.byteOffset, (exact === pcm ? decodedBytes : exact.length) >> 1));
                pcm = null;
            });
        });
    }
    generateTestTone(frequency = 440, duration = 3, amplitude = 0.3) {
        this.loadToken++;
        const samples = this.sampleRate * duration;
        this.audioBuffer = new Float32Array(samples);
        this.audioScale = 1;
        this.audioPosition = 0;
        this.audioFinished = false;
        for (let i = 0; i < samples; i++) {
            const t = i / this.sampleRate;
            this.audioBuffer[i] = Math.sin(2 * Math.PI * frequency * t) * amplitude;
        }
    }
    startStream(source) {
        this.setExternalMode(true);
        this.streamMode = true;
        const token = this.streamToken;
        const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
        if (WaAudioEngine.isRemoteSource(source)) {
            args.push('-user_agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:152.0) Gecko/20100101 Firefox/152.0', '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5');
        }
        if (/\.m3u8/i.test(source))
            args.push('-live_start_index', '-1');
        args.push('-threads', '1', '-i', source, '-vn', '-map', '0:a:0', '-ac', '1', '-ar', String(this.sampleRate), '-acodec', 'pcm_s16le', '-f', 's16le', 'pipe:1');
        const proc = spawn(FFMPEG_BIN, args, { stdio: ['ignore', 'pipe', 'ignore'] });
        this.streamProc = proc;
        const markEnded = () => {
            if (token === this.streamToken) {
                this.streamEnded = true;
            }
        };
        proc.stdout.on('data', (chunk) => {
            if (token !== this.streamToken) {
                return;
            }
            this.streamQueue.push(this.toStreamSamples(chunk));
            this.pumpStream();
        });
        proc.on('error', markEnded);
        proc.on('close', markEnded);
    }
    stopStream() {
        this.streamToken++;
        if (this.streamProc) {
            this.streamProc.kill('SIGKILL');
            this.streamProc = null;
        }
        this.streamMode = false;
        this.streamEnded = false;
        this.streamPaused = false;
        this.streamRebuffering = false;
        this.streamQueue = [];
        this.streamCarry = Buffer.alloc(0);
    }
    toStreamSamples(chunk) {
        const bytes = this.streamCarry.length > 0 ? Buffer.concat([this.streamCarry, chunk]) : chunk;
        const usable = bytes.length - (bytes.length % 2);
        const samples = new Float32Array(usable / 2);
        for (let i = 0; i < samples.length; i++) {
            samples[i] = bytes.readInt16LE(i * 2) / 32768;
        }
        this.streamCarry = Buffer.from(bytes.subarray(usable));
        return samples;
    }
    pumpStream() {
        const proc = this.streamProc;
        if (!proc) {
            return;
        }
        while (this.streamQueue.length > 0) {
            const room = this.streamHighWater - (this.liveWritePos - this.audioPosition);
            if (room <= 0) {
                break;
            }
            const head = this.streamQueue[0];
            const take = Math.min(head.length, room);
            this.feedExternalAudio(head.subarray(0, take));
            if (take < head.length) {
                this.streamQueue[0] = head.subarray(take);
            }
            else {
                this.streamQueue.shift();
            }
        }
        let queued = 0;
        for (const chunk of this.streamQueue)
            queued += chunk.length;
        if (queued > this.streamMaxBacklog) {
            proc.stdout?.pause();
        }
        else {
            proc.stdout?.resume();
        }
    }
    isStreamFinished() {
        if (this.audioFinished) {
            return true;
        }
        if (!this.streamEnded || this.streamQueue.length > 0 || this.audioPosition < this.liveWritePos) {
            return false;
        }
        this.audioFinished = true;
        const token = this.streamToken;
        setTimeout(() => {
            if (token === this.streamToken && this.onAudioFinished) {
                this.onAudioFinished();
            }
        }, 0);
        return true;
    }
    startPlayback() {
        if (this.playbackInterval) {
            return;
        }
        this.resetBuffer();
        this.playbackInterval = createSelfCorrectingInterval(() => {
            this.readFromBuffer(this.outputSize);
        }, this.intervalMs);
    }
    stopPlayback() {
        if (this.playbackInterval) {
            this.playbackInterval.clear();
            this.playbackInterval = null;
        }
    }
    onPlaybackData(audioData) {
        this.writeToBuffer(audioData);
    }
    startSilenceCapture() {
        if (this.captureInterval) {
            return;
        }
        this.silenceMode = true;
        this.captureInterval = createPacedLoop(() => {
            if (this.audioSender) {
                try {
                    this.audioSender.sendCapturedAudio(this.silenceChunkBuffer);
                }
                catch { }
            }
        }, () => { }, this.intervalMs);
    }
    startCapture() {
        if (this.captureInterval && this.silenceMode) {
            this.captureInterval.clear();
            this.captureInterval = null;
        }
        if (this.captureInterval) {
            return;
        }
        this.silenceMode = false;
        if (this.streamMode) {
            this.extStarted = this.liveWritePos - this.audioPosition >= this.streamPreBufferSize;
        }
        else if (this.externalMode) {
            this.audioPosition = Math.max(0, this.liveWritePos - this.extPreBufferSize);
            const available = this.liveWritePos - this.audioPosition;
            this.extStarted = available >= this.extPreBufferSize;
        }
        else {
            this.audioPosition = 0;
        }
        this.captureInterval = createPacedLoop(() => {
            const chunk = this.getNextChunk();
            if (this.audioSender) {
                try {
                    this.audioSender.sendCapturedAudio(chunk);
                }
                catch { }
            }
        }, (late) => this.skipLateFrames(late), this.intervalMs);
    }
    skipLateFrames(count) {
        if (this.externalMode || this.streamMode || !this.audioBuffer || this.isHeld()) {
            return;
        }
        const target = this.audioPosition + count * this.captureChunkSize;
        this.audioPosition = this.loopMode ? target % this.audioBuffer.length : Math.min(target, this.audioBuffer.length);
    }
    stopCapture() {
        if (this.captureInterval) {
            this.captureInterval.clear();
            this.captureInterval = null;
        }
    }
    stop() {
        this.stopPlayback();
        this.stopCapture();
        this.stopStream();
    }
    release() {
        this.stop();
        this.loadToken++;
        this.prepared = null;
        this.holdUntil = 0;
        this.audioBuffer = null;
        this.audioPosition = 0;
        this.liveWritePos = 0;
        this.resetBuffer();
    }
    hasAudio() {
        return this.audioBuffer !== null && this.audioBuffer.length > 0;
    }
    resetBuffer() {
        this.bufferWritePos = 0;
        this.bufferReadPos = 0;
        this.bufferLength = 0;
    }
    writeToBuffer(data) {
        for (let i = 0; i < data.length && this.bufferLength < this.maxBuffer; i++) {
            this.circularBuffer[this.bufferWritePos] = data[i];
            this.bufferWritePos = (this.bufferWritePos + 1) % this.maxBuffer;
            this.bufferLength++;
        }
    }
    readFromBuffer(count) {
        this.playbackOutputBuffer.fill(0);
        for (let i = 0; i < count; i++) {
            if (this.bufferLength > 0) {
                this.playbackOutputBuffer[i] = this.circularBuffer[this.bufferReadPos];
                this.bufferReadPos = (this.bufferReadPos + 1) % this.maxBuffer;
                this.bufferLength--;
            }
        }
        return this.playbackOutputBuffer;
    }
    getNextChunk() {
        if (!this.audioBuffer || this.isHeld()) {
            return this.silenceChunkBuffer;
        }
        if (this.streamMode) {
            this.pumpStream();
            if (this.isStreamFinished()) {
                return this.silenceChunkBuffer;
            }
        }
        const endPos = this.externalMode ? this.liveWritePos : this.audioBuffer.length;
        if (endPos === 0 || (this.audioFinished && !this.externalMode)) {
            return this.silenceChunkBuffer;
        }
        if (this.externalMode) {
            const available = endPos - this.audioPosition;
            const preBuffer = this.streamMode
                ? (this.streamRebuffering ? this.streamResumeSize : this.streamPreBufferSize)
                : this.extPreBufferSize;
            if (!this.extStarted) {
                if (available < preBuffer && !this.streamEnded) {
                    return this.silenceChunkBuffer;
                }
                this.extStarted = true;
                this.streamRebuffering = false;
            }
            if (this.streamMode) {
                if (available < this.captureChunkSize && !this.streamEnded) {
                    this.extStarted = false;
                    this.streamRebuffering = true;
                    return this.silenceChunkBuffer;
                }
            }
            else if (available > this.extHighWater) {
                this.audioPosition = endPos - this.extTargetBuffer;
            }
            if (this.audioPosition >= endPos) {
                return this.silenceChunkBuffer;
            }
        }
        this.captureChunkBuffer.fill(0);
        for (let i = 0; i < this.captureChunkSize; i++) {
            if (this.audioPosition >= endPos) {
                if (this.loopMode && !this.externalMode && endPos > 0) {
                    this.audioPosition = 0;
                    if (this.audioPosition >= endPos) break;
                    continue;
                }
                if (!this.externalMode && !this.audioFinished) {
                    this.audioFinished = true;
                    this.audioBuffer = null;
                    if (this.onAudioFinished) {
                        const cb = this.onAudioFinished;
                        setTimeout(() => cb(), 0);
                    }
                }
                break;
            }
            this.captureChunkBuffer[i] = this.audioBuffer[this.audioPosition] * this.audioScale;
            this.audioPosition++;
        }
        return this.captureChunkBuffer;
    }
}
