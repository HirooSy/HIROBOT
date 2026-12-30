import { smsg, matchParticipant, resolveLidToNumber, updateUserMapping, autoMergeLidUsers, decodeJid } from './simple.js';
import { plugins } from './plugins.js';
import { whatsappOwners, noPrefixEnabled } from './helper.js';
import { format } from 'util';
import { fileURLToPath } from 'url';
import path, { join } from 'path';
import chalk from './color.js';
import { printEntry, sizeLabel } from './print.js';
import Connection from './connection.js';
import db, { loadDatabase, ensureUserDefaults, ensureChatDefaults, ensureSettingsDefaults, scheduleAutosave } from './database.js';
global.db = db;
import { handleError as autoHeal } from '../packages/ai/mcp.js';
import EventEmitter from 'events';
const { getContentType, proto, generateWAMessageFromContent, areJidsSameUser } = await import('baileys');
const isNumber = x => typeof x === 'number' && !isNaN(x);
const delay = ms => isNumber(ms) && new Promise(resolve => setTimeout(resolve, ms));


const chatPrefixOf = chatId => {
  const value = global.db?.data?.chats?.[chatId]?.prefix
  return typeof value === 'string' && value ? value : null
}

const COMMAND_EXPANSION_LIMIT = 500;
const COMMAND_PROBE = '\u0000__zzqqxx_nonsense_probe_42__\u0000';

function safeTest(regex, text) {
  if (!(regex instanceof RegExp)) return false;
  try {
    regex.lastIndex = 0;
    const result = regex.test(text);
    regex.lastIndex = 0;
    return result;
  } catch {
    return false;
  }
}

function editDistance(a, b) {
  const d = [];
  for (let i = 0; i <= a.length; i++) {
    d.push(new Array(b.length + 1).fill(0));
    d[i][0] = i;
  }
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

function regexLiterals(source) {
  let i = 0;
  const unsupported = () => { throw new Error('unsupported command regex'); };

  const parseBranches = () => {
    const branches = [parseBranch()];
    while (source[i] === '|') {
      i++;
      branches.push(parseBranch());
    }
    return branches;
  };

  const parseBranch = () => {
    const items = [];
    while (i < source.length && source[i] !== '|' && source[i] !== ')') {
      const ch = source[i];
      if (ch === '^' || ch === '$') {
        i++;
        continue;
      }
      let item;
      if (ch === '(') {
        i++;
        if (source.startsWith('?:', i)) i += 2;
        else if (source[i] === '?') unsupported();
        const branches = parseBranches();
        if (source[i] !== ')') unsupported();
        i++;
        item = { branches };
      } else if (ch === '\\') {
        const next = source[i + 1];
        if (next === undefined || /[0-9bBdDsSwWnrtfvcxu]/.test(next)) unsupported();
        i += 2;
        item = { text: next };
      } else if ('[]{}.*+?)'.includes(ch)) {
        unsupported();
      } else {
        i++;
        item = { text: ch };
      }
      const quantifier = source[i];
      if (quantifier === '?') {
        i++;
        item.optional = true;
      } else if (quantifier === '*' || quantifier === '+' || quantifier === '{') {
        unsupported();
      }
      items.push(item);
    }
    return items;
  };

  const expandBranches = (branches) => {
    const out = new Set();
    for (const items of branches) {
      for (const text of expandItems(items)) out.add(text);
    }
    if (out.size > COMMAND_EXPANSION_LIMIT) unsupported();
    return [...out];
  };

  const expandItems = (items) => {
    let acc = [''];
    for (const item of items) {
      let options = item.text !== undefined ? [item.text] : expandBranches(item.branches);
      if (item.optional) options = [...options, ''];
      const next = new Set();
      for (const prefix of acc) {
        for (const option of options) next.add(prefix + option);
      }
      if (next.size > COMMAND_EXPANSION_LIMIT) unsupported();
      acc = [...next];
    }
    return acc;
  };

  try {
    const branches = parseBranches();
    if (i !== source.length) return null;
    return expandBranches(branches).map(text => text.toLowerCase());
  } catch {
    return null;
  }
}

const commandNameCache = new WeakMap();

function commandNamesOf(plugin) {
  if (commandNameCache.has(plugin)) return commandNameCache.get(plugin);
  const names = new Set();
  const commands = Array.isArray(plugin.command) ? plugin.command : [plugin.command];
  for (const cmd of commands) {
    if (typeof cmd === 'string') names.add(cmd.toLowerCase());
    else if (cmd instanceof RegExp) {
      for (const name of regexLiterals(cmd.source) || []) names.add(name);
    }
  }
  for (const name of helpToNames(plugin.help)) names.add(name);
  const list = [...names].filter(name => /^[a-z0-9_-]+$/.test(name));
  commandNameCache.set(plugin, list);
  return list;
}

function commandPool(plugins) {
  const pool = new Set();
  for (const plugin of plugins) {
    for (const name of commandNamesOf(plugin)) pool.add(name);
  }
  return [...pool];
}

function commandDispatches(plugin, command) {
  const cmd = plugin.command;
  const matchOne = (item) => {
    if (item instanceof RegExp) return !safeTest(item, COMMAND_PROBE) && safeTest(item, command);
    return item === command;
  };
  if (Array.isArray(cmd)) return cmd.some(matchOne);
  if (cmd instanceof RegExp || typeof cmd === 'string') return matchOne(cmd);
  return false;
}

function suggestCommand(word, pool, isDispatchable) {
  if (!word || word.length < 3) return null;
  const maxDistance = word.length >= 7 ? 2 : 1;
  const ranked = [];
  for (const name of pool) {
    if (name.length < 3 || name === word) continue;
    const lengthGap = Math.abs(name.length - word.length);
    if (lengthGap > maxDistance) continue;
    const distance = editDistance(word, name);
    if (distance === 0 || distance > maxDistance) continue;
    ranked.push({ name, distance, lengthGap, sameStart: name[0] === word[0] ? 0 : 1 });
  }
  ranked.sort((a, b) => a.distance - b.distance
    || a.sameStart - b.sameStart
    || a.lengthGap - b.lengthGap
    || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const hit = ranked.find(candidate => isDispatchable(candidate.name));
  return hit ? hit.name : null;
}

function helpToNames(help) {
  if (!Array.isArray(help)) return [];
  return help
    .map(h => String(h).trim().split(/\s+/)[0]?.toLowerCase())
    .filter(s => s && /^[a-z0-9_-]+$/i.test(s));
}


async function eventSystemBefore(m, { match, groupMetaData, command, isAdmin, isBotAdmin } = {}) {

  const db_users = db.data.users
  const db_chats = db.data.chats
  const setting  = db.data.settings[this.user?.jid || '']
  const user     = db_users[m.sender]
  const chat     = db_chats[m.chat]

  global.img = {
    profile: {
      bot: await this.profilePictureUrl(this.user.jid, 'image').catch(_ => 'https://telegra.ph/file/6193ccec6606cf0cc8b70.jpg'),
      sender: await this.profilePictureUrl(m.sender, 'image').catch(_ => 'https://telegra.ph/file/6193ccec6606cf0cc8b70.jpg'),
    }
  }

  if (!user || !chat || !setting) return

  if (user.premium && user.premiumTime && Date.now() >= user.premiumTime) {
    user.premium     = false
    user.premiumTime = 0
  }

  if (global.config.bot.whatsapp.autoblocknumber.some(p => m.sender?.startsWith(p))) {
    return this.updateBlockStatus(m.sender, 'block')
  }

  const usedPrefix = (match?.[0] || '')[0]
  if (usedPrefix) {
    const typed = (m.text?.slice(usedPrefix.length).trim() || '').split(/\s+/)[0].toLowerCase()
    const allPlugins = Object.values(plugins).filter(v => v && !v.disabled)
    const isDispatchable = (word) => allPlugins.some(v => commandDispatches(v, word))

    const matchesCustomPrefix = allPlugins.some(v => {
      if (!v.customPrefix) return false
      const re = v.customPrefix instanceof RegExp ? v.customPrefix : new RegExp(v.customPrefix)
      return re.test(m.text)
    })

    if (typed && !isDispatchable(typed) && !matchesCustomPrefix) {
      const globalPrefixPlugins = allPlugins.filter(v => !v.customPrefix)
      const mean = suggestCommand(typed, commandPool(globalPrefixPlugins), word => globalPrefixPlugins.some(v => commandDispatches(v, word)))
      if (mean && !chat.isBanned && global.config.bot.didyoumean && !(m.id).startsWith("3EB0")) { this.reply(m.chat, `Did You Mean: \`${usedPrefix + mean}\`?`, m) }
    }
  }

  const skipTypes = ['protocolMessage', 'pollUpdateMessage', 'reactionMessage']
  if (
    m.isBaileys ||
    skipTypes.includes(m.mtype) ||
    !m.msg || !m.message ||
    m.key.remoteJid !== m.chat ||
    user.banned ||
    chat.isBanned
  ) return

  const isGroupLink = /chat.whatsapp.com\/(?:invite\/)?([0-9A-Za-z]{20,24})/i.exec(m.text)
  if (chat.antiLink && isGroupLink && !isAdmin) {
    if (isBotAdmin) {
      const linkThisGroup = `https://chat.whatsapp.com/${await this.groupInviteCode(m.chat)}`
      if (m.text.includes(linkThisGroup)) return !0
      await this.sendMessage(m.chat, { delete: m.key })
    }
  }

}


async function eventButtonResponseAll(m, chatUpdate) {
    if (m.isBaileys) return
    if (!m.message) return

    const isInteractive = m.mtype === "interactiveResponseMessage"
    const isNativeFlow = !!m.message.nativeFlowResponseMessage
    const isButtons = !!m.message.buttonsResponseMessage
    const isTemplate = !!m.message.templateButtonReplyMessage
    const isList = !!m.message.listResponseMessage

    if (!(isInteractive || isNativeFlow || isButtons || isTemplate || isList)) return

    let id
    if (isButtons) {
        id = m.message.buttonsResponseMessage.selectedButtonId
    } else if (isTemplate) {
        id = m.message.templateButtonReplyMessage.selectedId
    } else if (isList) {
        id = m.message.listResponseMessage.singleSelectReply?.selectedRowId
    } else if (isInteractive || isNativeFlow) {
        try {
            const nativeFlow = m.message.interactiveResponseMessage?.nativeFlowResponseMessage
                ?? m.message.nativeFlowResponseMessage
            id = JSON.parse(nativeFlow?.paramsJson || '{}')?.id
        } catch (e) {
            id = null
        }
    }

    let text = m.message.buttonsResponseMessage?.selectedDisplayText
        || m.message.templateButtonReplyMessage?.selectedDisplayText
        || m.message.listResponseMessage?.title
        || id

    if (!id && !text) return

    let isIdMessage = false, usedPrefix

    for (let name in plugins) {
        let plugin = plugins[name]
        if (!plugin) continue
        if (plugin.disabled) continue
        if (typeof plugin !== 'function') continue
        if (!plugin.command) continue

        const str2Regex = str => '^' + str.replace(/[|\\{}()[\]^$+*?.]/g, '\\$&')
        let _prefix = plugin.customPrefix ? plugin.customPrefix : this.prefix ? this.prefix : global.prefix
        let match = (
            _prefix instanceof RegExp ?
                [[_prefix.exec(id), _prefix]] :
            Array.isArray(_prefix) ?
                _prefix.map(p => {
                    let re = p instanceof RegExp ? p : new RegExp(str2Regex(p))
                    return [re.exec(id), re]
                }) :
            typeof _prefix === 'string' ?
                [[new RegExp(str2Regex(_prefix)).exec(id), new RegExp(str2Regex(_prefix))]] :
                [[null, null]]
        ).find(p => p[0]) || [null, null]

        if ((usedPrefix = (match[0] || '')[0])) {
            let noPrefix = id.replace(usedPrefix, '')
            let [command] = noPrefix.trim().split` `.filter(v => v)
            command = (command || '').toLowerCase()

            let isId = plugin.command instanceof RegExp ?
                plugin.command.test(command) :
            Array.isArray(plugin.command) ?
                plugin.command.some(cmd => cmd instanceof RegExp ? cmd.test(command) : cmd === command) :
            typeof plugin.command === 'string' ?
                plugin.command === command :
                false

            if (!isId) continue
            isIdMessage = true
        }
    }

    const finalText = isIdMessage ? id : (text || id || '')
    if (!finalText) return

    let quotedObj = null
    if (m.quoted) {
        try {
            const fakeObj = m.quoted.fakeObj
            if (fakeObj && typeof fakeObj === 'object') {
                const msgContent = fakeObj.message ? { ...fakeObj.message } : {}
                const msgType = Object.keys(msgContent)[0]

                if (msgType && msgContent[msgType] && typeof msgContent[msgType] === 'object') {

                    if (!msgContent[msgType].contextInfo) {
                        msgContent[msgType] = {
                            ...msgContent[msgType],
                            contextInfo: {}
                        }
                    }
                    quotedObj = { ...fakeObj, message: msgContent }
                }
            }
        } catch (e) {
            console.error('Failed to build quotedObj:', e)
            quotedObj = null
        }
    }

    const messageOptions = {
        userJid: this.user.id,
        ...(quotedObj ? { quoted: quotedObj } : {})
    }

    const contentObj = {
        extendedTextMessage: {
            text: finalText,
            ...(m.mentionedJid?.length
                ? { contextInfo: { mentionedJid: m.mentionedJid } }
                : {}
            )
        }
    }

    let messages = await generateWAMessageFromContent(m.chat, contentObj, messageOptions)

    messages.key.fromMe = areJidsSameUser(m.sender, this.user.id)
    messages.key.id = m.key.id
    messages.pushName = m.name
    if (m.isGroup)
        messages.key.participant = messages.participant = m.sender

    let msg = {
        ...chatUpdate,
        messages: [proto.WebMessageInfo.fromObject(messages)].map(v => (v.conn = this, v)),
        type: 'append'
    }
    this.ev.emit('messages.upsert', msg)
}


class Queue extends EventEmitter {
    _queue = new Set();
    constructor() { super(); }
    add(item) { this._queue.add(item); }
    has(item) { return this._queue.has(item); }
    delete(item) { this._queue.delete(item); }
    first() { return [...this._queue].shift(); }
    isFirst(item) { return this.first() === item; }
    last() { return [...this._queue].pop(); }
    isLast(item) { return this.last() === item; }
    getIndex(item) { return [...this._queue].indexOf(item); }
    getSize() { return this._queue.size; }
    isEmpty() { return this.getSize() === 0; }
    unqueue(item) {
        let queue;
        if (item) {
            if (this.has(item)) {
                queue = item;
                const isFirst = this.isFirst(item);
                if (!isFirst) {
                    throw new Error('Item is not first in queue');
                }
            }
        }
        else {
            queue = this.first();
        }
        if (queue) {
            this.delete(queue);
            this.emit(queue);
        }
    }
    waitQueue(item, timeoutMs = 60 * 1000) {
        return new Promise((resolve, reject) => {
            if (this.has(item)) {
                let timer = null;
                const cleanup = () => {
                    if (timer)
                        clearTimeout(timer);
                    this.off(item, solve);
                };
                const solve = async (removeQueue = false) => {
                    cleanup();
                    await delay(5 * 1000);
                    if (removeQueue)
                        this.unqueue(item);
                    if (!this.isEmpty())
                        this.unqueue();
                    resolve();
                };
                if (this.isFirst(item)) {
                    solve(true);
                }
                else {
                    this.once(item, solve);
                    timer = setTimeout(() => {
                        cleanup();
                        this.delete(item);
                        reject(new Error(`waitQueue timeout after ${timeoutMs}ms for item`));
                    }, timeoutMs);
                }
            }
            else {
                reject(new Error('item not found'));
            }
        });
    }
}
async function printMessage(m, conn = { user: {} }) {
    try {
        let senderJid = m.sender;
        if (m.chat?.endsWith?.('@newsletter')) {
            const nlParticipant = m.key?.participant || m.participant;
            if (!nlParticipant || nlParticipant === m.chat)
                senderJid = m.chat;
        }
        let name = await conn.getName(senderJid).catch?.(() => '') || '';
        let senderLabel = name
            ? `${chalk.gray('(' + name + ')')} ${chalk.gray(senderJid)}`
            : chalk.gray(senderJid || 'unknown');
        let mtype = m.mtype
            ? m.mtype.replace(/message$/i, '').replace('audio', m.msg?.ptt ? 'PTT' : 'Audio').replace(/^./, v => v.toUpperCase())
            : '-';
        let typeLabel = m.isCommand
            ? `${chalk.gray(mtype)} ${chalk.greenBright('(Command)')}`
            : chalk.gray(mtype);
        let filesize = m.msg?.fileLength?.low || m.msg?.fileLength || m.text?.length || 0;
        let raw = typeof m.text === 'string' && m.text ? m.text : '-';
        let msgText = raw.length > 60 ? raw.slice(0, 60) + '...' : raw;
        printEntry({
            sender: senderLabel,
            type: typeLabel,
            size: sizeLabel(filesize),
            message: msgText,
            error: !!m.error,
        });
        conn.printHook?.({ name, jid: senderJid, type: mtype, isCommand: !!m.isCommand, size: filesize, text: msgText, error: !!m.error });
    }
    catch (e) {
        console.error('print.js >', e.message);
    }
}
setInterval(autoMergeLidUsers, 30 * 60 * 1000);
setTimeout(autoMergeLidUsers, 5000);
export async function handler(chatUpdate) {
    this.msgqueue = this.msgqueue || new Queue();
    if (!chatUpdate)
        return;
    let m = chatUpdate.messages[chatUpdate.messages.length - 1];
    if (!m)
        return;
    if (db.data == null)
        await loadDatabase();
    try {
        const rawKey = m.key || {};
        const rawParticipant = m.participant || rawKey.participant || '';
        const rawPnFromKey = rawKey.participantPn || rawKey.senderPn || null;
        
        
        
        
        
        
        
        const protoPN = rawPnFromKey
            ? decodeJid(rawPnFromKey + '@s.whatsapp.net')
            : null;
        m = smsg(this, m) || m;
        if (!m)
            return;
        let candidates = [
            protoPN,
            m.key?.participantPn ? decodeJid(m.key.participantPn + '@s.whatsapp.net') : null,
            m.key?.senderPn ? decodeJid(m.key.senderPn + '@s.whatsapp.net') : null,
            m.key?.participantAlt,
            m.key?.participant,
            m.key?.remoteJidAlt,
            m.key?.senderLid,
            m.sender,
        ].filter(Boolean);
        let actualNumber = candidates.find(jid => typeof jid === 'string' && jid.endsWith('@s.whatsapp.net'));
        let lidNumber = candidates.find(jid => typeof jid === 'string' && jid.endsWith('@lid'));
        if (!lidNumber && rawParticipant?.endsWith?.('@lid'))
            lidNumber = rawParticipant;
        if (lidNumber && !actualNumber) {
            actualNumber = await resolveLidToNumber(lidNumber, this, m.chat, m.key?.participantUsername || m.key?.remoteJidUsername);
        }
        const isValidSender = m.sender &&
            (!m.sender.endsWith('@newsletter') || m.fromMe) &&
            !m.sender.endsWith('@broadcast') &&
            !m.sender.endsWith('@g.us');
        let resolvedUserKey = m.sender;
        if (isValidSender && (actualNumber || lidNumber)) {
            resolvedUserKey = await updateUserMapping(m.sender, actualNumber, lidNumber);
        }
        const quotedRawSender = m.quoted?.sender;
        if (quotedRawSender?.endsWith?.('@lid') && !db.data.users?.[quotedRawSender]?.number) {
            const quotedActualNumber = await resolveLidToNumber(quotedRawSender, this, m.chat);
            if (quotedActualNumber) {
                await updateUserMapping(quotedActualNumber, quotedActualNumber, quotedRawSender);
            }
        }
        m.exp = 0;
        m.limit = false;
        try {
            ensureChatDefaults(m.chat);
        }
        catch (e) {
            if (e)
                console.error(e);
        }
        try {
            if (!isValidSender)
                throw null;
            const userKey = resolvedUserKey || m.sender;
            let user = ensureUserDefaults(userKey, { name: m.name });
            if (actualNumber && !user.number)
                user.number = actualNumber;
            if (lidNumber && !user.lid)
                user.lid = lidNumber;
        }
        catch (e) {
            if (e)
                console.error(e);
        }
        try {
            ensureSettingsDefaults(this.user.jid);
        }
        catch (e) {
            if (e)
                console.error(e);
        }
        const isNewsletter = m.chat?.endsWith('@newsletter');
        if (m.chat === 'status@broadcast' && !m.fromMe) {
            const reactCfg = global.config.bot.whatsapp?.autoReactStatus;
            if (Array.isArray(reactCfg) && reactCfg[0] && Array.isArray(reactCfg[1]) && reactCfg[1].length) {
                const emoji = reactCfg[1][Math.floor(Math.random() * reactCfg[1].length)];
                this.sendMessage('status@broadcast', { react: { text: emoji, key: m.key } }, { statusJidList: [m.sender] }).catch(() => {});
            }
        }
        if (global.opts['nyimak'])
            return;
        if (!([this.decodeJid(Connection.conn.user.id), ...global.config.owner].map(v => v?.replace(/[^0-9]/g, '') + '@s.whatsapp.net').includes(m.sender)) && !m.fromMe && global.opts['self'])
            return;
        if (global.opts['pconly'] && m.chat.endsWith('g.us') && !isNewsletter)
            return;
        if (global.opts['gconly'] && !m.chat.endsWith('g.us') && !isNewsletter)
            return;
        if (global.opts['swonly'] && m.chat !== 'status@broadcast')
            return;
        if (typeof m.text !== 'string')
            m.text = '';
        const isROwner = [this.decodeJid(Connection.conn.user.id), ...global.config.owner].map(v => v?.replace(/[^0-9]/g, '') + '@s.whatsapp.net').includes(m.sender);
        const isOwner = isROwner || m.fromMe;
        const isMods = isOwner || global.config.mods.map(v => v.replace(/[^0-9]/g, '') + '@s.whatsapp.net').includes(m.sender);
        const isPrems = isROwner || db.data.users[m.sender]?.premiumTime > 1 || false;
        if (global.opts['queue'] && m.text && !m.fromMe && !(isMods || isPrems)) {
            const id = m.id;
            this.msgqueue.add(id);
            await this.msgqueue.waitQueue(id);
        }
        if (m.isBaileys && !isNewsletter)
            return;
        if ((m.id || '').startsWith('3EB0') && !isNewsletter)
            return;
        m.exp += Math.ceil(Math.random() * 20);
        if (isNewsletter) {
            const _pref = this.prefix ?? global.prefix;
            const prefixRe = _pref instanceof RegExp ? _pref
                : Array.isArray(_pref) ? new RegExp('^[' + _pref.map(p => p.replace(/[\\^$*+?.()|[\]{}]/g, '\\$&')).join('') + ']')
                    : new RegExp('^' + String(_pref).replace(/[\\^$*+?.()|[\]{}]/g, '\\$&'));
            const hasCustomPrefix = Object.values(plugins).some(p => {
                if (!p?.customPrefix)
                    return false;
                const re = p.customPrefix instanceof RegExp ? p.customPrefix : new RegExp(p.customPrefix);
                return re.test(m.text);
            });
            if (!prefixRe.test(m.text) && !hasCustomPrefix)
                return;
        }
        let usedPrefix;
        let _user = db.data?.users?.[resolvedUserKey] || {
            exp: 0, limit: 10, registered: false, banned: false,
            warn: 0, level: 0, role: 'user', premium: false, premiumTime: 0
        };
        let groupMetadata = (m.isGroup ? await Connection.store.fetchGroupMetadata(m.chat, this.groupMetadata) : {}) || {};
        let participants = (m.isGroup ? groupMetadata.participants : []) || [];
        let senderNumberJid = actualNumber;
        if (!senderNumberJid) {
            if (m.sender?.endsWith?.('@s.whatsapp.net')) {
                senderNumberJid = m.sender;
            } else if (m.sender?.endsWith?.('@lid')) {
                senderNumberJid = await resolveLidToNumber(m.sender, this, m.chat).catch(() => null);
            }
        }
        const senderLookup = senderNumberJid || m.sender;
        const botJid = this.decodeJid(this.user.jid);
        let botNumberJid = botJid?.endsWith?.('@s.whatsapp.net') ? botJid : null;
        if (!botNumberJid && botJid?.endsWith?.('@lid')) {
            botNumberJid = await resolveLidToNumber(botJid, this, m.chat).catch(() => null);
        }
        const botLid = this.decodeJid(this.user?.lid || this.authState?.creds?.me?.lid || '');
        const lidMapping = this.signalRepository?.lidMapping;
        const attempt = async fn => {
            try {
                return await fn();
            }
            catch {
                return null;
            }
        };
        const mappedBotLid = botNumberJid ? await attempt(() => lidMapping?.getLIDForPN?.(botNumberJid)) : null;
        const botIds = [...new Set([
            botJid,
            botLid,
            botNumberJid,
            typeof mappedBotLid === 'string' ? this.decodeJid(mappedBotLid) : null,
            this.decodeJid(this.authState?.creds?.me?.id || ''),
            this.decodeJid(Connection.conn?.user?.id || '')
        ].filter(Boolean))];
        let user, bot, isRAdmin, isAdmin, isBotAdmin;
        const locateRoles = async () => {
            user = (m.isGroup ? participants.find(p => {
                const pn = p.phoneNumber || p.pn || p.phone_number || '';
                return matchParticipant(this, p, senderLookup) ||
                    (pn && senderLookup && pn.split('@')[0] === senderLookup.split('@')[0]);
            }) : {}) || {};
            const botEntries = m.isGroup ? participants.filter(p => {
                const pn = p.phoneNumber || p.pn || p.phone_number || '';
                return botIds.some(id => matchParticipant(this, p, id)) ||
                    (pn && botNumberJid && pn.split('@')[0] === botNumberJid.split('@')[0]);
            }) : [];
            bot = botEntries.find(p => p.admin) || botEntries[0] || null;
            if (m.isGroup && !bot && botNumberJid) {
                for (const p of participants) {
                    const id = typeof p.id === 'string' ? p.id : p.id?.id;
                    if (!id?.endsWith?.('@lid'))
                        continue;
                    const mapped = await attempt(() => lidMapping?.getPNForLID?.(id));
                    const mappedNumber = String(typeof mapped === 'string' ? mapped : mapped?.pn || mapped?.phoneNumber || '').split('@')[0].split(':')[0];
                    if (mappedNumber && mappedNumber === botNumberJid.split('@')[0]) {
                        bot = p;
                        break;
                    }
                }
            }
            bot = bot || {};
            isRAdmin = user?.admin == 'superadmin' || false;
            isAdmin = isRAdmin || user?.admin == 'admin' || false;
            isBotAdmin = bot?.admin === 'superadmin' || bot?.admin === 'admin' || false;
        };
        await locateRoles();
        let rolesRefreshed = false;
        const refreshRoles = async () => {
            rolesRefreshed = true;
            const cached = Connection.store?.chats?.[m.chat];
            const fresh = await this.groupMetadata(m.chat).catch(() => null);
            if (!fresh?.participants)
                return;
            if (cached)
                Object.assign(cached, { subject: fresh.subject, lastfetch: Date.now(), metadata: fresh });
            groupMetadata = fresh;
            participants = fresh.participants;
            await locateRoles();
        };
        const ___dirname = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../plugins');
        const ___rootdir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../');

        
        try {
            await eventButtonResponseAll.call(this, m, chatUpdate);
        }
        catch (e) {
            console.error(e);
            for (let jid of whatsappOwners()) {
                let data = (await this.onWhatsApp(jid))[0] || {};
                if (data.exists)
                    m.reply(`*Plugin:* plugins/_event/buttonResponse.js\n*Sender:* ${m.sender}\n*Chat:* ${m.chat}\n*Command:* ${m.text}\n\n\`\`\`${format(e)}\`\`\``.trim(), data.jid);
            }
        }

        
        {
            const str2Regex = str => '^' + str.replace(/[|\\{}()[\]^$+*?.]/g, '\\$&');
            let _defPrefix = chatPrefixOf(m.chat) || (this.prefix ? this.prefix : global.prefix);
            let _defMatch = (_defPrefix instanceof RegExp ?
                [[_defPrefix.exec(m.text), _defPrefix]] :
                Array.isArray(_defPrefix) ?
                    _defPrefix.map(p => {
                        let re = p instanceof RegExp ? p : new RegExp(str2Regex(p));
                        return [re.exec(m.text), re];
                    }) :
                    typeof _defPrefix === 'string' ?
                        [[new RegExp(str2Regex(_defPrefix)).exec(m.text), new RegExp(str2Regex(_defPrefix))]] :
                        [[null, null]]).find(p => p[0]) || [null, null];
            try {
                await eventSystemBefore.call(this, m, { match: _defMatch, isAdmin, isBotAdmin });
            }
            catch (e) {
                console.error(`[plugin.before] error in 'plugins/_event/system.js':`, e);
            }
        }

        const activePlugins = this.customPlugins ? { ...plugins, ...this.customPlugins } : plugins;
        for (let name in activePlugins) {
            let plugin = activePlugins[name];
            if (!plugin)
                continue;
            if (plugin.disabled)
                continue;
            const __filename = join(___rootdir, name);
            if (typeof plugin.all === 'function') {
                try {
                    await plugin.all.call(this, m, {
                        chatUpdate,
                        __dirname: ___dirname,
                        __filename
                    });
                }
                catch (e) {
                    console.error(e);
                    for (let jid of whatsappOwners()) {
                        let data = (await this.onWhatsApp(jid))[0] || {};
                        if (data.exists)
                            m.reply(`*Plugin:* ${name}\n*Sender:* ${m.sender}\n*Chat:* ${m.chat}\n*Command:* ${m.text}\n\n\`\`\`${format(e)}\`\`\``.trim(), data.jid);
                    }
                }
            }
            if (!global.opts['restrict'])
                if (plugin.tags && plugin.tags.includes('admin')) {
                    continue;
                }
            const str2Regex = str => '^' + str.replace(/[|\\{}()[\]^$+*?.]/g, '\\$&');
            const _chatPrefix = chatPrefixOf(m.chat);
            let _prefix = plugin.customPrefix ? plugin.customPrefix
                : _chatPrefix ? (plugin.anyPrefix ? [_chatPrefix, ...[].concat(this.prefix ? this.prefix : global.prefix)] : _chatPrefix)
                : this.prefix ? this.prefix : global.prefix;
            let match = (_prefix instanceof RegExp ?
                [[_prefix.exec(m.text), _prefix]] :
                Array.isArray(_prefix) ?
                    _prefix.map(p => {
                        let re = p instanceof RegExp ? p : new RegExp(str2Regex(p));
                        return [re.exec(m.text), re];
                    }) :
                    typeof _prefix === 'string' ?
                        [[new RegExp(str2Regex(_prefix)).exec(m.text), new RegExp(str2Regex(_prefix))]] :
                        [[null, null]]).find(p => p[0]) || [null, null];
            if (typeof plugin.before === 'function') {
                let beforeResult;
                try {
                    beforeResult = await plugin.before.call(this, m, {
                        match,
                        conn: this,
                        platform: 'whatsapp',
                        participants,
                        groupMetadata,
                        user,
                        bot,
                        isROwner,
                        isOwner,
                        isRAdmin,
                        isAdmin,
                        isBotAdmin,
                        isPrems,
                        chatUpdate,
                        __dirname: ___dirname,
                        __filename
                    });
                }
                catch (e) {
                    console.error(`[plugin.before] error in '${name}':`, e);
                    continue;
                }
                if (beforeResult)
                    continue;
            }
            if (typeof plugin !== 'function')
                continue;
            usedPrefix = (match[0] || '')[0];
            const noPrefixMode = noPrefixEnabled();
            if (usedPrefix || noPrefixMode) {
                usedPrefix = usedPrefix || '';
                let noPrefix = usedPrefix ? m.text.replace(usedPrefix, '') : m.text;
                let [command, ...args] = noPrefix.trim().split ` `.filter(v => v);
                args = args || [];
                let _args = noPrefix.trim().split ` `.slice(1);
                let text = _args.join ` `;
                command = (command || '').toLowerCase();
                let fail = plugin.fail || global.dfail;
                let isAccept = plugin.command instanceof RegExp ?
                    plugin.command.test(command) :
                    Array.isArray(plugin.command) ?
                        plugin.command.some(cmd => cmd instanceof RegExp ? cmd.test(command) : cmd === command) :
                        typeof plugin.command === 'string' ?
                            plugin.command === command :
                            false;
                if (!isAccept)
                    continue;
                m.plugin = name;
                if (m.chat in db.data.chats || m.sender in db.data.users) {
                    let chat = db.data.chats[m.chat];
                    let user = db.data.users[m.sender];
                    if (!name.includes('tag') && !name.includes('banchat') && !name.includes('exec') && !name.includes('eval') && chat?.isBanned && !isOwner)
                        return;
                    if (!name.includes('unbanuser') && user?.banned && !isOwner)
                        return;
                }
                if (plugin.rowner && plugin.owner && !(isROwner || isOwner)) {
                    fail('owner', m, this);
                    continue;
                }
                if (plugin.rowner && !isROwner) {
                    fail('rowner', m, this);
                    continue;
                }
                if (plugin.owner && !isOwner) {
                    fail('owner', m, this);
                    continue;
                }
                if (plugin.mods && !isMods) {
                    fail('mods', m, this);
                    continue;
                }
                if (plugin.premium && !isPrems) {
                    fail('premium', m, this);
                    continue;
                }
                if (m.isGroup && !rolesRefreshed && ((plugin.botAdmin && !isBotAdmin) || (plugin.admin && !isAdmin))) {
                    await refreshRoles();
                }
                if (plugin.group && !m.isGroup) {
                    fail('group', m, this);
                    continue;
                }
                else if (plugin.botAdmin && !isBotAdmin) {
                    fail('botAdmin', m, this);
                    continue;
                }
                else if (plugin.admin && !isAdmin) {
                    fail('admin', m, this);
                    continue;
                }
                if (plugin.private && m.isGroup) {
                    fail('private', m, this);
                    continue;
                }
                if (plugin.register == true && _user.registered == false) {
                    fail('unreg', m, this);
                    continue;
                }
                const cooldownMs = global.config.bot.cooldown || 0;
                if (cooldownMs > 0 && !isOwner && m.sender == this.user.jid && (m.id).startsWith("3EB0")) {
                    if (!_user.cooldown || typeof _user.cooldown !== 'object') _user.cooldown = {};
                    const lastUsed = _user.cooldown[command] || 0;
                    const elapsed = Date.now() - lastUsed;
                    if (elapsed < cooldownMs) {
                        this.reply(m.chat, `Please wait ${Math.ceil((cooldownMs - elapsed) / 1000)}s before using *${usedPrefix + command}* again.`, m);
                        continue;
                    }
                    _user.cooldown[command] = Date.now();
                }
                m.isCommand = true;
                let xp = 'exp' in plugin ? parseInt(plugin.exp) : 1;
                if (xp > 200)
                    Promise.resolve(m.react('')).catch(() => {});
                else
                    m.exp += xp;
                if (!isPrems && plugin.limit && db.data.users[resolvedUserKey]?.limit < plugin.limit * 1) {
                    if (db.data.users[resolvedUserKey].registered == true) {
                        this.reply(m.chat, "Please wait a few moments for the system to refill your limit.", m);
                        continue;
                    }
                    else {
                        let quoted = { key: { remoteJid: "0@s.whatsapp.net" }, message: { orderMessage: { orderId: '780642630945098', thumbnail: await this.resize(global.config.website.icon, 500, 500), itemCount: 666, status: 1, surface: 1, message: "", orderTitle: 'Channel.', sellerJid: '6283143393763@s.whatsapp.net', token: 'AR6pyJ/fz5vRFxggGxURL7EA/vCtjKrhcJSNhHqX1iJh8A==', totalAmount1000: "0", totalCurrencyCode: "IDR" } } };
                        try {
                            await this.sendButton(m.chat, {
                                text: `Start registering to get more limits.`,
                                nativeFlow: [{
                                        text: 'Register',
                                        url: global.getServerUrl()
                                    }]
                            }, quoted);
                        }
                        catch (error) {
                            console.error("[LIMIT CHECK] sendButton failed:", error);
                        }
                        continue;
                    }
                }
                if (plugin.level > _user.level) {
                    let quoted = { key: { remoteJid: "0@s.whatsapp.net" }, message: { orderMessage: { orderId: '780642630945098', thumbnail: await this.resize(global.config.website.icon, 500, 500), itemCount: 666, status: 1, surface: 1, message: "", orderTitle: 'Channel.', sellerJid: '6283143393763@s.whatsapp.net', token: 'AR6pyJ/fz5vRFxggGxURL7EA/vCtjKrhcJSNhHqX1iJh8A==', totalAmount1000: "0", totalCurrencyCode: "IDR" } } };
                    try {
                        await this.sendButton(m.chat, {
                            text: `Tier ${global.config.tier[plugin.level]?.name} required\nPlease upgrade your tier on our website`,
                            nativeFlow: [{
                                    text: 'Upgrade',
                                    url: global.getServerUrl()
                                }]
                        }, quoted);
                    }
                    catch (error) {
                        console.error("[LEVEL CHECK] sendButton failed:", error);
                    }
                    continue;
                }
                let extra = {
                    match,
                    usedPrefix,
                    noPrefix,
                    _args,
                    args,
                    command,
                    text,
                    conn: this,
                    platform: 'whatsapp',
                    participants,
                    groupMetadata,
                    user,
                    bot,
                    isROwner,
                    isOwner,
                    isRAdmin,
                    isAdmin,
                    isBotAdmin,
                    isPrems,
                    chatUpdate,
                    __dirname: ___dirname,
                    __filename
                };
                if (this.subbotOptions ? this.subbotOptions.autoTyping : global.config.bot.whatsapp?.autoTyping) {
                    this.sendPresenceUpdate('composing', m.chat).catch(() => {});
                }
                try {
                    await plugin.call(this, m, extra);
                    if (!isPrems)
                        m.limit = m.limit || plugin.limit || false;
                }
                catch (e) {
                    m.error = e;
                    console.error(e);
                    if (!(e instanceof Error)) {
                        if (e)
                            m.reply(String(e));
                    }
                    else {
                        let text = format(e);
                        m.reply(text);
                        if (global.config?.ai?.autoheal) {
                            try {
                                await autoHeal(this, m, e, m.plugin || command || 'unknown');
                            }
                            catch (healErr) {
                                console.error('[ AutoHeal ] Failed:', healErr.message);
                            }
                        }
                    }
                }
                finally {
                    if (this.subbotOptions ? this.subbotOptions.autoTyping : global.config.bot.whatsapp?.autoTyping) {
                        this.sendPresenceUpdate('paused', m.chat).catch(() => {});
                    }
                    if (typeof plugin.after === 'function') {
                        try {
                            await plugin.after.call(this, m, extra);
                        }
                        catch (e) {
                            console.error(e);
                        }
                    }
                    if (m.limit)
                        this.reply(m.chat, ((db.data.users[resolvedUserKey].limit) - 1) + " Limit(s) remaining", { key: { participant: m.sender }, message: { newsletterAdminInviteMessage: { newsletterJid: '120363280758084443@newsletter', newsletterName: '.', caption: "       -" + (+m.limit) + " Limit" } } });
                }
                break;
            }
        }
    }
    catch (e) {
        console.error(e);
    }
    finally {
        if (global.opts['queue'] && m.text) {
            const id = m.id;
            this.msgqueue.unqueue(id);
        }
        let user, stats = db.data.stats;
        if (m) {
            if (m.sender && !m.sender.endsWith('@g.us') && (user = db.data.users[m.sender])) {
                user.exp += m.exp;
                if (!m.error) {
                    user.limit -= m.limit * 1;
                }
                scheduleAutosave();
            }
            let stat;
            if (m.plugin) {
                let now = +new Date;
                if (m.plugin in stats) {
                    stat = stats[m.plugin];
                    if (!isNumber(stat.total))
                        stat.total = 1;
                    if (!isNumber(stat.success))
                        stat.success = m.error != null ? 0 : 1;
                    if (!isNumber(stat.last))
                        stat.last = now;
                    if (!isNumber(stat.lastSuccess))
                        stat.lastSuccess = m.error != null ? 0 : now;
                }
                else
                    stat = stats[m.plugin] = {
                        total: 1,
                        success: m.error != null ? 0 : 1,
                        last: now,
                        lastSuccess: m.error != null ? 0 : now
                    };
                stat.total += 1;
                stat.last = now;
                if (m.error == null) {
                    stat.success += 1;
                    stat.lastSuccess = now;
                }
            }
        }
        try {
            if (!global.opts['noprint'])
                await printMessage(m, this);
        }
        catch (e) {
            console.log(m, m.quoted, e);
        }
        if (this.subbotOptions ? this.subbotOptions.autoRead : global.opts['autoread'])
            await this.readMessages([m.key]).catch(() => {});
    }
}
export async function participantsUpdate({ id, participants, action }) {
    if (global.opts['self'])
        return;
    if (this.isInit)
        return;
    if (db.data == null)
        await loadDatabase();
    let chat = db.data.chats[id] || {};
    let text = '';
    switch (action) {
        case 'add':
        case 'remove':
            if (chat.welcome) {
                let groupMetadata = await Connection.store.fetchGroupMetadata(id, this.groupMetadata);
                for (let participant of participants) {
                    const participantId = typeof participant === 'string' ? participant : participant.id;
                    const participantName = participantId.split('@')[0];
                    let pp = 'https://telegra.ph/file/6193ccec6606cf0cc8b70.jpg';
                    let eventJoin = '';
                    try {
                        pp = await this.profilePictureUrl(participantId, 'image');
                    }
                    catch (e) {
                    }
                    finally {
                        text = (action === 'add' ? (chat.sWelcome || this.welcome || Connection.conn.welcome || 'Welcome, @user!').replace('@subject', await this.getName(id)).replace('@desc', groupMetadata.desc?.toString() || ' ') :
                            (chat.sBye || this.bye || Connection.conn.bye || 'Bye, @user!')).replace('@user', '@' + participantName);
                        eventJoin = (action === 'add' ? 'W E L C O M E' : 'G O O D   B Y E');
                        this.sendLocation(id, pp, eventJoin,text, null, { mentions: this.parseMention(text) });
                    }
                }
            }
            break;
        case 'promote':
            text = (chat.sPromote || this.spromote || Connection.conn.spromote || '@user ```is now Admin```');
        case 'demote':
            if (!text)
                text = (chat.sDemote || this.sdemote || Connection.conn.sdemote || '@user ```is no longer Admin```');
            const demoterParticipant = participants[0];
            const demoterParticipantId = typeof demoterParticipant === 'string' ? demoterParticipant : demoterParticipant.id;
            text = text.replace('@user', '@' + demoterParticipantId.split('@')[0]);
            if (chat.detect)
                this.sendMessage(id, { text, mentions: this.parseMention(text) });
            break;
    }
}
export async function groupsUpdate(groupsUpdate) {
    if (global.opts['self'])
        return;
    for (const groupUpdate of groupsUpdate) {
        const id = groupUpdate.id;
        if (!id)
            continue;
        let chats = db.data.chats[id], text = '';
        if (!chats?.detect)
            continue;
        if (groupUpdate.desc)
            text = (chats.sDesc || this.sDesc || Connection.conn.sDesc || '> Description has been changed').replace('@desc', groupUpdate.desc);
        if (groupUpdate.subject)
            text = (chats.sSubject || this.sSubject || Connection.conn.sSubject || '> Subject has been changed').replace('@subject', groupUpdate.subject);
        if (groupUpdate.icon)
            text = (chats.sIcon || this.sIcon || Connection.conn.sIcon || '> Icon has been changed').replace('@icon', groupUpdate.icon);
        if (groupUpdate.revoke)
            text = (chats.sRevoke || this.sRevoke || Connection.conn.sRevoke || '> Group link has been changed').replace('@revoke', groupUpdate.revoke);
        if (!text)
            continue;
        await this.sendMessage(id, { text, mentions: this.parseMention(text) });
    }
}
export async function deleteUpdate(message) {
    if (Array.isArray(message.keys) && message.keys.length > 0) {
        const tasks = await Promise.allSettled(message.keys.map(async (key) => {
            if (key.fromMe)
                return;
            const msg = this.loadMessage(key.remoteJid, key.id) || this.loadMessage(key.id);
            if (!msg || !msg.message)
                return;
            let chat = db.data.chats[key.remoteJid];
            if (!chat || !chat.delete)
                return;
            const mtype = getContentType(msg.message);
            if (mtype === 'conversation') {
                msg.message.extendedTextMessage = { text: msg.message[mtype] };
                delete msg.message[mtype];
            }
            await this.reply(key.remoteJid, `- Deleted / edited Message Detected`.trim(), msg);
            return await this.copyNForward(key.remoteJid, msg).catch(e => console.log(e, msg));
        }));
        tasks.map(t => t.status === 'rejected' && console.error(t.reason));
    }
}
global.dfail = async (type, m, conn) => {
    let quoted = { key: { remoteJid: "0@s.whatsapp.net" }, message: { orderMessage: { orderId: '780642630945098', thumbnail: await conn.resize(img.profile.sender, 150, 150), itemCount: 666, status: 1, surface: 1, message: "", orderTitle: 'Channel.', sellerJid: '6283143393763@s.whatsapp.net', token: 'AR6pyJ/fz5vRFxggGxURL7EA/vCtjKrhcJSNhHqX1iJh8A==', totalAmount1000: "0", totalCurrencyCode: "IDR" } } };
    if (type === 'unreg') {
        const url = typeof global.getServerUrl === 'function' ? global.getServerUrl() : 'https://not-loaded.yet';
        const text = 'Sorry User, You can only use this command after registering to the bot database.';
        return await conn.sendButton(m.chat, {
            text,
            nativeFlow: [{
                    text: 'Register',
                    url
                }]
        }, quoted);
    }
    let msg = global.config.msg[type];
    if (msg)
        return await conn.reply(m.chat, msg, quoted, { onlyShowTo: [m.sender] });
};
