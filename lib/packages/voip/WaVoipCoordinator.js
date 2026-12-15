import { WA_MESSAGE_TAGS } from './shim/protocol.js';
import { WaCallManager } from './call/WaCallManager.js';
import { routeCallAck, routeCallReceipt, routeCallStanza } from './signaling/bridge.js';
export class WaVoipCoordinator {
    manager;
    deps;
    logger;
    unregisterHandlers = [];
    ctx;
    constructor(ctx, options = {}) {
        this.ctx = ctx;
        this.deps = ctx.deps;
        this.logger = ctx.logger.child({ scope: 'voip' }, { level: options.logLevel });
        this.manager = new WaCallManager({
            deps: ctx.deps,
            stores: ctx.stores,
            logger: this.logger,
            maxConcurrentCalls: options.maxConcurrentCalls
        });
        this.registerIncomingHandlers(ctx);
        this.wireClientEvents(ctx);
    }
    async startCall(options) {
        return this.manager.startCall(options);
    }
    async startGroupCall(options) {
        return this.manager.startGroupCall(options);
    }
    async createCallLink(options) {
        return this.manager.createCallLink(options);
    }
    async queryCallLink(tokenOrUrl, options) {
        return this.manager.queryCallLink(tokenOrUrl, options);
    }
    async joinCallLink(tokenOrUrl, options) {
        return this.manager.joinCallLink(tokenOrUrl, options);
    }
    async addGroupParticipant(callId, target) {
        return this.manager.addGroupParticipant(callId, target);
    }
    async ringGroupParticipant(callId, target) {
        return this.manager.ringGroupParticipant(callId, target);
    }
    async setApprovalRequired(callId, enabled) {
        return this.manager.setApprovalRequired(callId, enabled);
    }
    async admitParticipant(callId, jid) {
        return this.manager.admitParticipant(callId, jid);
    }
    async denyParticipant(callId, jid) {
        return this.manager.denyParticipant(callId, jid);
    }
    async getCallLink(callId) {
        return this.manager.getCallLink(callId);
    }
    getParticipants(callId) {
        return this.manager.getParticipants(callId);
    }
    async acceptCall(callId) {
        return this.manager.acceptCall(callId);
    }
    async rejectCall(callId, reason) {
        return this.manager.rejectCall(callId, reason);
    }
    async endCall(callId, reason) {
        return this.manager.endCall(callId, reason);
    }
    async loadAudio(callId, audioPath) {
        return this.manager.loadAudio(callId, audioPath);
    }
    async loadVideo(callId, videoPath, options) {
        return this.manager.loadVideo(callId, videoPath, options);
    }
    async prefetchAudio(callId, audioPath) {
        return this.manager.prefetchAudio(callId, audioPath);
    }
    async startVideo(callId) {
        return this.manager.startVideo(callId);
    }
    async enableVideoMidCall(callId) {
        return this.manager.enableVideoMidCall(callId);
    }
    async disableVideoMidCall(callId, options) {
        return this.manager.disableVideoMidCall(callId, options);
    }
    async startVideoMidCall(callId) {
        return this.manager.startVideoMidCall(callId);
    }
    async stopVideoMidCall(callId, options) {
        return this.manager.stopVideoMidCall(callId, options);
    }
    async swapVideoSource(callId, videoPath, options) {
        return this.manager.swapVideoSource(callId, videoPath, options);
    }
    setMute(callId, muted) {
        this.manager.setMute(callId, muted);
    }
    async setHandRaised(callId, raised) {
        return this.manager.setHandRaised(callId, raised);
    }
    async setScreenShare(callId, sharing) {
        return this.manager.setScreenShare(callId, sharing);
    }
    sendReaction(callId, reaction) {
        return this.manager.sendReaction(callId, reaction);
    }
    setExternalAudioMode(callId, enabled) {
        this.manager.setExternalAudioMode(callId, enabled);
    }
    feedLiveAudio(callId, data) {
        return this.manager.feedLiveAudio(callId, data);
    }
    getLiveBufferMs(callId) {
        return this.manager.getLiveBufferMs(callId);
    }
    getFeedWatermarksMs() {
        return this.manager.getFeedWatermarksMs();
    }
    getCall(callId) {
        return this.manager.getCall(callId);
    }
    getCalls() {
        return this.manager.getCalls();
    }
    on(event, listener) {
        this.manager.on(event, listener);
        return this;
    }
    off(event, listener) {
        this.manager.off(event, listener);
        return this;
    }
    once(event, listener) {
        this.manager.once(event, listener);
        return this;
    }
    dispose() {
        this.suspendIncoming();
        this.manager.destroy();
    }
    suspendIncoming() {
        for (const unregister of this.unregisterHandlers.splice(0)) {
            unregister();
        }
    }
    resumeIncoming() {
        this.registerIncomingHandlers(this.ctx);
    }
    notifyReconnecting() {
        this.manager.notifyReconnecting();
    }
    notifyReconnected() {
        this.manager.notifyReconnected();
    }
    registerIncomingHandlers(ctx) {
        this.unregisterHandlers.push(ctx.registerIncomingHandler({
            tag: 'call',
            prepend: true,
            handler: async (node) => {
                const tag = await routeCallStanza(this.manager, this.deps, node, this.logger);
                return tag !== null;
            }
        }), ctx.registerIncomingHandler({
            tag: WA_MESSAGE_TAGS.ACK,
            prepend: true,
            handler: async (node) => {
                if (node.attrs.class !== 'call') {
                    return false;
                }
                await routeCallAck(this.manager, node);
                return true;
            }
        }), ctx.registerIncomingHandler({
            tag: WA_MESSAGE_TAGS.RECEIPT,
            prepend: true,
            handler: async (node) => routeCallReceipt(this.deps, node)
        }));
    }
    wireClientEvents(ctx) {
        this.manager.on('call_state', (call) => {
            ctx.emit('voip_call_state', call);
        });
        this.manager.on('call_incoming', (call) => {
            ctx.emit('voip_call_incoming', call);
        });
        this.manager.on('call_ended', (call) => {
            ctx.emit('voip_call_ended', call);
        });
        this.manager.on('call_inbound_audio', (call, pcm) => {
            ctx.emit('voip_call_inbound_audio', { call, pcm });
        });
        this.manager.on('call_outbound_audio_finished', (call) => {
            ctx.emit('voip_call_outbound_audio_finished', call);
        });
        this.manager.on('call_peer_mute', (call, muted) => {
            ctx.emit('voip_call_peer_mute', { call, muted });
        });
        this.manager.on('call_hand_raise', (call, participantJid, raised) => {
            ctx.emit('voip_call_hand_raise', { call, participantJid, raised });
        });
        this.manager.on('call_reaction', (call, reaction) => {
            ctx.emit('voip_call_reaction', { call, reaction });
        });
        this.manager.on('call_screen_share', (call, share) => {
            ctx.emit('voip_call_screen_share', { call, share });
        });
        this.manager.on('call_group_state', (call, state) => {
            ctx.emit('voip_call_group_state', { call, state });
        });
        this.manager.on('call_waiting_room', (call, room) => {
            ctx.emit('voip_call_waiting_room', { call, room });
        });
        this.manager.on('call_participant_audio', (call, participantJid, pcm) => {
            ctx.emit('voip_call_participant_audio', { call, participantJid, pcm });
        });
        this.manager.on('call_error', (error) => {
            ctx.emit('voip_call_error', error);
        });
    }
}
