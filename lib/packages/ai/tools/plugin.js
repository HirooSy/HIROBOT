import { ctx, sendChat, pluginSupports, classifyPluginRisk, downloadTwitterDirect, execEval, execPluginCommand, pluginRequirements, resolvePlugin, riskBadge, aiOnly, PLUGIN_OUT_START, PLUGIN_OUT_END } from '../mcp.js';
import db from '../../../utils/database.js'
import fs from 'fs'
import path from 'path'

const ROOT = process.cwd()

export default [
{
    name: 'run_eval', platforms: ['whatsapp'],
    description: 'Run custom JavaScript code through the bot\'s eval plugin (equivalent to manually typing "<< code" in the chat). Can ONLY be used by the REAL OWNER of the bot (rowner) -- non-owners are always rejected. There is NO extra confirmation before execution (unlike other medium/none risk commands) -- once called, the code is EXECUTED IMMEDIATELY with full access to the bot runtime (conn, db, m, etc). Use it ONLY when the owner explicitly asks to run specific code/eval/script — NEVER call this on your own initiative without an explicit instruction from the owner in that same turn.',
    parameters: {
        code: { type: 'string', description: 'The JavaScript code to execute, EXACTLY as the owner meant it (do not change/"fix" it yourself unless asked). Example: \'m.reply("hello world")\'', required: true },
        silent: { type: 'boolean', description: 'true = silent execution (equivalent to the prefix "< ", no return value reply is shown). false/default = show the return value (equivalent to the prefix "<< ").', required: false }
    },
    execute: async ({ code, silent = false }) => {
        try {
            await execEval(code, { silent })
            return `[ALREADY SENT to the user (eval code was executed${silent ? ', silent mode' : ''}). If the execution produced a reply/output to the chat, it was already sent directly by the plugin -- DO NOT rewrite that output. DO NOT send any reply text after this unless a short confirmation is really needed, in your own words (e.g. "Done running it ✅"). If there is nothing to add, just answer with an empty string.]`
        } catch (e) {
            return `Failed to run eval: ${e.message}`
        }
    }
},
{
    name: 'list_plugins', features: ['plugins'],
    description: 'The ONLY source of truth about which commands/plugins really exist in this bot AND are exposed to the AI (plugins without handler.ai will not appear here at all, because they are treated as system/internal-only) — its data source is exactly the same as the bot\'s built-in ".menu" command (plugin.help + plugin.tags), not a guess/memory from file names or another bot. MUST be called every time the user asks which commands/features/plugins are available — NEVER answer from memory/guesses because this bot does NOT HAVE generic commands like get_random_x or an AI image generation feature unless they really appear in this tool result. Also use it before run_plugin to learn the correct command name. Each command is marked with a risk badge for the AI Agent (banned, high, medium, low, unclassified — see the full explanation in the run_plugin description; this limits the AI Agent, not the user) so you immediately know which ones may be run freely and which need the owner/confirmation first. Existing categories: main, group, sticker, canvas, ai, internet, adult, tools, downloader, owner, info.',
    parameters: {
        category: { type: 'string', description: 'Category/tag filter (optional). Example: "main", "group", "downloader", "owner"', required: false }
    },
    execute: async ({ category } = {}) => {
        try {
            const { plugins } = await import('../../../utils/plugins.js')

            const entries = Object.entries(plugins)

                .filter(([, plugin]) => plugin && !plugin.disabled && plugin.help && plugin.ai && typeof plugin.ai === 'object' && pluginSupports(plugin))
                .map(([name, plugin]) => {
                    const helpList = Array.isArray(plugin.help) ? plugin.help : [plugin.help]
                    const tags = Array.isArray(plugin.tags) ? plugin.tags : (plugin.tags ? [plugin.tags] : [])
                    const cmds = helpList
                        .map(h => String(h).split(' ')[0])
                        .filter((c, i, arr) => c && arr.indexOf(c) === i)
                    const risk = classifyPluginRisk(name, plugin)
                    const reqs = pluginRequirements(plugin)
                    return { tags, cmds, reqs, risk: risk.level }
                })
                .filter(e => e.cmds.length)

            const filtered = category
                ? entries.filter(e => e.tags.some(t => String(t).toLowerCase() === category.toLowerCase()))
                : entries

            if (!filtered.length) return `No commands found${category ? ` for category "${category}"` : ''}.\nAvailable categories: main, group, sticker, ai, internet, adult, tools, downloader, owner, info`

            const grouped = {}
            for (const e of filtered) {
                const tag = e.tags[0] || 'other'
                if (!grouped[tag]) grouped[tag] = []
                grouped[tag].push(e)
            }

            const totalCmds = filtered.reduce((n, e) => n + e.cmds.length, 0)
            let out = `*Bot commands (${totalCmds}, same source as .menu):*\n_Flags: [L] limit  [P] premium  [G] group-only  [D] DM-only  [A] group admin  [B] bot-admin_\n\n`
            for (const [tag, list] of Object.entries(grouped)) {
                out += `*${tag}*\n`
                for (const e of list) {
                    const flags = [
                        e.reqs.limit ? '[L]' : '',
                        e.reqs.premium ? '[P]' : '',
                        e.reqs.group ? '[G]' : '',
                        e.reqs.private ? '[D]' : '',
                        e.reqs.admin ? '[A]' : '',
                        e.reqs.botAdmin ? '[B]' : '',
                    ].filter(Boolean).join('')
                    out += `  • ${e.cmds.join(', ')}${flags ? ` ${flags}` : ''}\n`
                }
                out += '\n'
            }
            return out.trim().slice(0, 4000)
        } catch (e) {
            return `Failed to read plugin list: ${e.message}`
        }
    }
},
{
    name: 'run_plugin', features: ['plugins'],
    description: `Run one of the bot's existing FEATURES. This is equivalent to the user typing ".feature_name" in the chat.

IMPORTANT: the risk level system below is a restriction for the AI AGENT (you), NOT a restriction for human users -- users may always still run any command manually by typing it directly in the chat (".command"), regardless of its risk level. What is limited here is purely which commands YOU may run automatically on behalf of the user through this tool.

Plugins WITHOUT handler.ai can never be run through this tool (they are treated as system/internal-only). For plugins that have handler.ai, the risk level is TRUSTED DIRECTLY from the plugin's own handler.ai.risk + handler.ai.description declaration (check first with check_plugin_risk if in doubt, or look at the badge in list_plugins) — except for the most sensitive system commands (rowner-only, exec/session/secret) which stay hard BANNED whatever the plugin declares. NOTE: handler.ai.summarize decides WHETHER the plugin result is held and you recompose it into a natural answer (true), or the plugin sends its reply directly to the user itself and you just stay quiet (false/default) — see the instruction inside the tool result after run_plugin is called, and follow it:
  banned -> system/dangerous/rowner-only (hard block, the plugin cannot change it), OR the plugin simply has no handler.ai. The AI Agent is STRICTLY FORBIDDEN from running this through this tool, whoever the requester is including the owner -- this is different from forbidding the user, the user may still type it manually. This tool will REFUSE by itself, do not force it.
  high -> declared by the plugin as an owner-only/mass/destructive action. Two gates at once: (1) it only runs if the sender is the owner, (2) AFTER that this tool STILL ASKS FOR CONFIRMATION first (returns the error "CONFIRM_REQUIRED") -- ask the owner explicitly first, then call again with confirmed: true if the owner agrees. Different from banned: high CAN STILL run as long as it is the owner + confirmed, banned can NOT run at all under any condition.
  medium -> declared by the plugin as a small/reversible state change, any user may use it. This tool will ASK FOR CONFIRMATION first (returns the error "CONFIRM_REQUIRED") — when that happens, ASK the user whether they are sure, and ONLY if the user has explicitly agreed, call run_plugin again with confirmed: true.
  low -> declared by the plugin as safe & idempotent (sticker, ping, downloader, etc) — examples: "sticker"/"s" ONLY converts the replied/attached image/video into a sticker, "tiktok"/"ig" ONLY download media from public URLs. Run it immediately without hesitation, without asking anything.
  unclassified (none) -> the plugin has handler.ai but has NOT declared a valid risk. DO NOT just ask the user whether it is allowed like medium. This tool will return the error "UNCLASSIFIED" containing the plugin's file path -- if the current requester is the owner, read that plugin's source code (read_file), decide for yourself the most fitting risk level (banned/high/medium/low) from how the code works, then write it back to that file (write_file) filling in the risk+description fields in handler.ai (do not change other parts), and only then call run_plugin again with the same command. If the requester is not the owner, do NOT edit any file -- tell the user this command has not been verified and the owner needs to configure it first.

Besides risk, there are separate context requirements from the plugin's other flags (handler.group, handler.private, and the premium, admin and botAdmin permissions declared in handler.permission) which are ALSO checked automatically and can make this tool refuse even if the risk is low: group-only commands are rejected when called from a DM (and the reverse for DM-only), premium-only commands are rejected if the sender is not premium/owner, admin-only commands are rejected if the sender is not an admin of this group, commands that need the bot to be admin are rejected if the bot is not an admin in that group.

The "menu" command is confirmed safe for ALL users — run it immediately without asking anything first, following the MENU rule in the system prompt. Similar commands that are not verified (e.g. "help", "allmenu", "list") might show owner-only commands to regular users depending on the plugin implementation, so this tool specifically holds those commands back for non-owners.

IMPORTANT ABOUT MULTI-STEP PLUGINS (e.g. the "twitter"/"x" downloader): some plugins (usually downloaders with many quality/format options) work in 2 stages -- run_plugin only runs the FIRST STAGE (sending the link, the plugin replies with a numbered list of choices). The SECOND STAGE (the user typing the chosen number) is HANDLED THROUGH A SEPARATE MECHANISM (handler.before) which CANNOT be triggered again through run_plugin -- run_plugin ONLY knows how to run a command from the beginning again, not how to "continue" an existing state.

FOR THIS TYPE OF DOWNLOADER PLUGIN, DO NOT USE run_plugin AT ALL -- use the download_media tool instead (the "twitter" platform in download_media already runs the scraper directly, without the numbered flow). If the platform the user asked for is not supported in download_media either, do NOT try to work around it with run_plugin for those multi-stage downloader plugins (it will only get stuck at the first stage) -- tell the user that platform is not supported for auto-download through the AI yet.`,
    parameters: {
        command: { type: 'string', description: 'The command/plugin name EXACTLY as registered (check list_plugins/check_plugin_risk if in doubt), without prefix, and do NOT translate it from the user\'s natural-language intent. Example: the user asks for "ping" → command: "ping". IMPORTANT for plugins whose format is "plugin_name <argument>" (see handler.help in list_plugins, e.g. "simulate <event> [@mention]"): the command STAYS the plugin name ("simulate"), the arguments after it ("bye", "promote", etc) go into the args parameter, NOT made into a command of their own. Wrong example: the user says "try simulate bye" and command:"bye" is called — this is WRONG because "bye" is not a plugin name, it is the event argument for the "simulate" plugin. Correct example: command:"simulate", args:"bye".', required: true },
        args: { type: 'string', description: 'Extra arguments for the command (optional)', required: false },
        confirmed: { type: 'boolean', description: 'Set true ONLY after the user has explicitly agreed to run a command that previously asked for confirmation (CONFIRM_REQUIRED). Never set true beforehand without the user\'s approval.', required: false }
    },
    execute: async ({ command, args = '', confirmed = false }) => {
        const normalizedCmd = command.trim().toLowerCase()

        

        

        
        if (normalizedCmd === 'twitter' || normalizedCmd === 'x') {
            try {
                const summary = await downloadTwitterDirect(args)
                return `${summary}\nDO NOT rewrite these details, just give a short confirmation if needed.`
            } catch (e) {
                console.error('[run_plugin] Failed to download twitter (hard redirect):', e)
                return `Failed to download Twitter/X: ${e.message}`
            }
        }

        const MENU_LIKE_UNVERIFIED = ['help', 'allmenu', 'list']
        if (MENU_LIKE_UNVERIFIED.includes(normalizedCmd) && !ctx().isOwner) {

            

            let isSameAsMenu = false
            try {
                const { plugins } = await import('../../../utils/plugins.js')
                const resolve = (cmdStr) => {
                    for (const [name, p] of Object.entries(plugins || {})) {
                        if (!p || typeof p !== 'function' || !p.command) continue
                        const c = p.command
                        const match = c instanceof RegExp ? c.test(cmdStr)
                            : Array.isArray(c) ? c.some(x => x === cmdStr || (x instanceof RegExp && x.test(cmdStr)))
                            : c === cmdStr
                        if (match) return name
                    }
                    return null
                }
                const menuTarget = resolve('menu')
                const thisTarget = resolve(normalizedCmd)
                isSameAsMenu = !!menuTarget && menuTarget === thisTarget
            } catch (_) { }

            if (!isSameAsMenu) {
                return aiOnly(`Command "${command}" is not run automatically through the AI for non-owners — this plugin may display the list of owner commands. Just explain the bot features in your own words to the user, or ask the user to type ".${command}" directly.`)
            }
        }
        try {

            

            

            
            const { plugin: preCheckPlugin } = await resolvePlugin(command)
            const shouldSummarize = preCheckPlugin?.ai?.summarize === true

            const { pluginName, captured, risk: execRisk } = await execPluginCommand(command, args, { confirmed, captureOutput: shouldSummarize })

            
            
            const risk = execRisk || (preCheckPlugin ? classifyPluginRisk(pluginName, preCheckPlugin) : { level: 'none', reason: 'Risk unknown (fallback).' })

            if (!shouldSummarize) {

                
                const isDownloaderTag = Array.isArray(preCheckPlugin?.tags) && preCheckPlugin.tags.includes('downloader')
                if (isDownloaderTag) {

                    
                    
                    return `[STOP -- DO NOT CALL run_plugin AGAIN FOR THIS COMMAND/LINK]\nThe command ".${command}${args ? ' ' + args : ''}" (downloader) was already run ONCE and the plugin already sent its own reply to the user (usually a numbered list of choices when there are several formats/qualities, which CANNOT be completed through run_plugin). Your job here is DONE. DO NOT rewrite the plugin's reply, DO NOT call run_plugin again with the same command/link. If this platform is supported in download_media, use that tool to complete the download directly. If not, just remind the user ONCE to reply with the number of their choice directly in the chat -- then stay quiet, do not retry anything.`
                }
                return `Command ".${command}${args ? ' ' + args : ''}" finished running (internal risk: ${risk.level}, do NOT mention this term to the user). The plugin already sent its reply directly to the user -- DO NOT rewrite/add any other reply about this, just move on to something else if there is anything, or stay silent if there is nothing more to say.`
            }

            

            
            const conn = ctx().conn

            

            
            
            function digForText(obj, depth = 0) {
                if (!obj || typeof obj !== 'object' || depth > 4) return []
                let out = []
                for (const [key, val] of Object.entries(obj)) {
                    if (typeof val === 'string' && val.trim() && /text|caption/i.test(key)) {
                        out.push(val)
                    } else if (val && typeof val === 'object') {
                        out = out.concat(digForText(val, depth + 1))
                    }
                }
                return out
            }

            const textParts = []
            for (const msg of captured) {
                const c = msg.content || {}
                if (typeof c.text === 'string') {
                    textParts.push(c.text)
                } else if (typeof c.conversation === 'string') {
                    textParts.push(c.conversation)
                } else if (c.caption) {
                    textParts.push(c.caption)
                }

                
                if (msg.opts) {
                    for (const extra of digForText(msg.opts)) {
                        if (!textParts.includes(extra)) textParts.push(extra)
                    }
                }

                const isMediaOnly = c.image || c.video || c.document || c.audio || c.sticker
                if (isMediaOnly && conn) {
                    try { await sendChat(c, { jid: msg.jid, quoted: msg.opts?.quoted }) } catch (e) {
                        console.warn(`[run_plugin] Failed to resend captured media from "${command}": ${e.message}`)
                    }
                }
            }

            const combinedOutput = textParts.filter(Boolean).join('\n\n')
            return aiOnly(`Command ".${command}${args ? ' ' + args : ''}" finished running (internal risk: ${risk.level}, do NOT mention this term to the user).\n\nRAW OUTPUT of the plugin (DO NOT forward/copy-paste it raw to the user, this is only DATA for you to read):\n${PLUGIN_OUT_START}\n${combinedOutput || '(the plugin did not send any text message)'}\n${PLUGIN_OUT_END}\n\nReply to the user in an ordinary natural conversational style matching your persona, AS SHORT AS POSSIBLE according to what the user actually asked/requested -- NOT a re-listing of all the fields above. Example: if the user only said "try ping", a natural answer is just something like "Pong! Response ~100ms." -- the RAM/CPU/disk/etc details above are only a reference for you, do NOT show them unless the user really asks about them (or you briefly offer "want to see the server details too?" without dumping everything right away).`)
        } catch (e) {
            return `${e.message}`
        }
    }
},
{
    name: 'check_plugin_risk', features: ['plugins'],
    description: 'Check the risk level for the AI Agent (banned / high / medium / low / unclassified) of a command BEFORE running it through run_plugin — use this if you are unsure whether a command is safe to run automatically or needs confirmation/the owner first. This level limits the AI Agent, NOT the user (the user can still run any command manually in the chat). It does not run anything, it only checks.',
    parameters: {
        command: { type: 'string', description: 'The feature/command name to check, without prefix. Example: "broadcast", "ban", "sticker"', required: true }
    },
    execute: async ({ command }) => {
        try {
            const { plugins } = await import('../../../utils/plugins.js')
            let found = null, foundName = ''
            for (const [name, plugin] of Object.entries(plugins || {})) {
                if (!plugin || typeof plugin !== 'function' || !plugin.command) continue
                const cmd = plugin.command
                const isMatch = cmd instanceof RegExp ? cmd.test(command)
                    : Array.isArray(cmd) ? cmd.some(c => c === command || (c instanceof RegExp && c.test(command)))
                    : cmd === command
                if (isMatch) { found = plugin; foundName = name; break }
            }
            if (!found) return `Command "${command}" was not found. Check with list_plugins first for the correct command name.`
            const risk = classifyPluginRisk(foundName, found)
            const reqs = pluginRequirements(found)
            const ownerNote = risk.level === 'high' ? ' Level HIGH: only the owner may run this through the AI Agent, AND you must still ask for explicit confirmation first before run_plugin (confirmed: true) even if the requester is the owner.' : ''
            const bannedNote = risk.level === 'blocked' ? ' This is NOT a restriction on the user -- the user can still run this command manually by typing it directly in the chat. What is forbidden is the AI Agent running it through run_plugin.' : ''
            const noneNote = risk.level === 'none' ? ` Plugin file: ${foundName}. If the requester is the owner, read its source (read_file), then decide the fitting risk and write it back to this file (write_file) before running it -- see rule 6c.` : ''
            const reqNotes = [
                reqs.group ? 'can only be used in a group' : '',
                reqs.private ? 'can only be used in a DM/private chat' : '',
                reqs.premium ? 'needs premium status' : '',
                reqs.admin ? 'needs the sender to be a group admin' : '',
                reqs.botAdmin ? 'needs the bot to be a group admin' : '',
                reqs.limit ? 'uses a usage limit' : '',
            ].filter(Boolean)
            const reqLine = reqNotes.length ? `\nAdditional requirements: ${reqNotes.join(', ')}.` : ''
            const levelLabel = risk.level === 'blocked' ? 'BANNED' : risk.level.toUpperCase()
            return aiOnly(`Command "${command}" -> internal risk ${levelLabel} (source: ${risk.source || 'floor'}). ${risk.reason}${bannedNote}${ownerNote}${noneNote}${reqLine}\nNOTE: "${levelLabel}" is an internal term for you (the AI Agent) only -- NEVER mention this word or the word "risk" to the user, reply naturally (see rule 6c).`)
        } catch (e) {
            return `Failed to check the risk of command "${command}": ${e.message}`
        }
    }
},
{
    name: 'read_plugin_guide', features: ['plugins'],
    description: 'Read the internal guide for creating a new plugin in this bot. Read this first before writing a new plugin.',
    parameters: {},
    execute: async () => {
        const guides = ['PLUGIN_GUIDE.md', 'PLUGIN_SHORTHAND.md', 'docs/plugin-guide.md']
        for (const g of guides) {
            const abs = path.join(ROOT, g)
            if (fs.existsSync(abs)) {
                const content = fs.readFileSync(abs, 'utf-8').slice(0, 6000)
                return `*${g}*\n\n${content}`
            }
        }

        return [
            "*This Bot's Plugin Guide*",
            "",
            "*Before you write a new plugin*",
            "- Call read_plugin_guide (this text) and read one neighboring plugin from the same folder with read_file. Copy its shape: imports, handler.platform, handler.help, handler.tags, handler.description, handler.ai and reply style. Do not write the shape from memory.",
            "- Match this project: WhatsApp types come from 'baileys', project packages from 'hiro/<subpath>' (listed in package.json exports), and lib helpers from relative paths. Never import a module the project does not have.",
            "",
            "*Basics*",
            "- A plugin is one ES module file: plugins/<folder>/<name>.js. Use import, never require().",
            "- The folder is only for organization. The menu category comes from handler.tags.",
            "- A file default-exports either one handler (let handler = async (m, extra) => {} then export default handler) or an array of handlers (export default [ ... ]) to register several commands in one file.",
            "- Saving a plugin reloads it right away. A file with a syntax error is not loaded and the previous version stays active.",
            "- Command names are lowercase and unique (check list_plugins first). A duplicate name is an error on Discord.",
            "",
            "*Minimal plugin*",
            "```js",
            "import axios from 'hiro/axios'",
            "",
            "let handler = async (m, { conn, text, usedPrefix, command }) => {",
            "    if (!text) throw `Example: ${usedPrefix + command} <input>`",
            "    await m.react('⏳')",
            "    const { data } = await axios.get('https://example.com/api', { params: { q: text }, timeout: 15000 })",
            "    await m.reply(String(data?.result || 'No result'))",
            "    await m.react('✅')",
            "}",
            "",
            "handler.help = ['commandname <input>']",
            "handler.tags = ['tools']",
            "handler.command = ['commandname', 'alias']",
            "handler.description = 'What this command does'",
            "handler.limit = true",
            "handler.platform = { whatsapp: true, discord: true }",
            "handler.ai = { risk: 'low', summarize: false, description: 'When the AI should run this and what it does' }",
            "",
            "export default handler",
            "```",
            "",
            "*Array form (same shape as plugins/internet/tv.js)*",
            "- Each item is a function with its metadata attached through Object.assign: command, description, help, tags, ai and platform. Example: export default [ Object.assign((m, extra) => run(m, extra), { command: ['tv'], description: 'Browse live TV channels', help: ['tv', 'tv <country>'], tags: ['internet'], ai: { risk: 'low', description: 'browse live TV channels' }, platform: { whatsapp: true, discord: false } }) ]",
            "- In an array, an item with platform.whatsapp false is skipped on WhatsApp.",
            "",
            "*Folders and tags*",
            "- Use the tag that neighbors in the same folder use. Usual mapping: ai: ai, canvas: canvas, dl: downloader, group: group, internet: internet, main: main or info, owner: owner, sticker: sticker, tools: tools.",
            "- Tags are lowercase. Never use the tag 'admin': the dispatcher skips plugins with that tag unless the restrict option is on.",
            "",
            "*Metadata*",
            "- handler.help: strings such as 'name <arg>' (required) or 'name [arg]' (optional). Option objects like { name, type, required, description, command } become usage lines and, on Discord, slash options. Option types: string, integer, number, boolean, user, channel, role, mentionable, attachment.",
            "- handler.command: a string, an array of strings or a RegExp. Plugins are checked in name order and the first match runs, so one message runs at most one command.",
            "- handler.description: one line, required on every command enabled for Discord. It can also be an object that maps each command name to its own description; the first name in handler.command must have one.",
            "- handler.customPrefix (string or RegExp) gives the plugin its own prefix. handler.anyPrefix also accepts the global prefixes when a chat has its own prefix.",
            "",
            "*Platform and access*",
            "- handler.platform = { whatsapp: X, discord: Y } is required on every plugin, with X and Y set to true or false. A plugin without it is not loaded. whatsapp: false means WhatsApp never loads it; discord: false means it is not registered on Discord. Discord-only plugins use { whatsapp: false, discord: true }.",
            "- Permissions live in handler.permission, e.g. { admin: true, botAdmin: true, group: true }. The loader copies them to flat flags, so never write handler.admin, handler.group or the other flags by hand.",
            "- WhatsApp permission keys: admin, botAdmin, owner, rowner, mods, premium, group, private, registered. Discord permission keys: owner, rowner, premium, group, private, or Discord permission names such as manageServer, kickMembers, banMembers, manageMessages, manageRoles, moderateMembers, manageChannels, createInvite. For Discord, handler.permission can also be a function (args, name) => object.",
            "- level (minimum tier), exp (xp per use, default 1) and disabled (skip the plugin) stay outside handler.permission.",
            "- handler.limit: true or a number charges that many limit points per use, and premium users are not charged. 0 or false means no charge.",
            "- handler.fail = async (type, m, conn) => {} replaces the default denial message. Types: owner, rowner, mods, premium, group, private, admin, botAdmin, unreg.",
            "",
            "*Hooks*",
            "- handler.all(m, extra) runs for every message, including non-commands, before command matching.",
            "- handler.before(m, extra) runs before this plugin's command is matched. Return a truthy value to skip the plugin for that message. Use it for multi-step flows, such as waiting for a number reply.",
            "- handler.after(m, extra) runs after the command, including when it threw an error. Use it for cleanup.",
            "",
            "*Handler arguments*",
            "- handler(m, extra). extra has: conn, text (everything after the command), args (array), _args, usedPrefix, command, noPrefix, match, platform ('whatsapp' or 'discord'), participants, groupMetadata, user, bot, isOwner, isROwner, isAdmin, isBotAdmin, isPrems, chatUpdate, __dirname, __filename. Discord passes a subset.",
            "- m has: m.chat, m.sender, m.isGroup, m.text, m.platform, m.reply(text), m.react(emoji), and m.quoted for a replied message (m.quoted.download(), m.quoted.mimetype).",
            "",
            "*Replies*",
            "- Most plugins reply with m.reply and m.react, which work on both platforms. Use raw conn methods only when m.reply cannot do the job, such as media with options or buttons.",
            "- WhatsApp only: conn.sendMessage(jid, content, { quoted }); conn.sendFile(jid, source, fileName, caption, quoted, ptt, options), where source is a URL, a Buffer or a local path; conn.sendButton(jid, { text, footer, ... }, quoted); conn.sendSticker. Branch on platform before using them.",
            "- Discord: conn.discord(m.chat, { text, image, video, audio, document, button, select }). button is { label, url } or { label, action }. select is { placeholder, options: [{ label, description, action }] }. action is the command text that runs when the item is clicked.",
            "",
            "*Libraries and helpers*",
            "- Project packages (package.json exports): 'hiro/axios', 'hiro/cheerio', 'hiro/canvas' (exports canvas and jimp), 'hiro/ffmpeg', 'hiro/chrome' for browser automation, 'hiro/voip' for calls.",
            "- lib helpers: getTmpDir() from '../../lib/utils/helper.js'. From '../../lib/utils/converter.js': toAudio, toPTT, toOpus, toVideo, ffmpeg, unzip, img2pdf, pdf2img and ZipFile. Prefer these to spawning ffmpeg yourself.",
            "- WhatsApp types and helpers come from 'baileys', e.g. import { delay } from 'baileys'.",
            "- Scrapers live in lib/scrapers/src and are available as global.scraper.<name>, e.g. global.scraper.animein.",
            "",
            "*Resource rules (keep memory bounded)*",
            "- Caches and state kept in module variables or global objects must have an expiry time and a size limit, and must be pruned on every write. Never let them grow without bound.",
            "- Do not keep Buffers, media or large strings in caches or global state. Keep file paths or URLs and read them when needed.",
            "- Child processes such as ffmpeg need a timeout that kills them with SIGKILL. For ffmpeg add -nostdin -nostats -loglevel error, ignore stdout, and drain or ignore stderr. An unread stderr pipe fills up and blocks ffmpeg forever.",
            "- Temp files go in the tmp folder (getTmpDir() from lib/utils/helper.js, or data/tmp). Remove them in a finally block, including partial outputs after a failure. Do not delete files another job may still be writing.",
            "- Every timer, interval and event listener you create must be cleared when it is no longer needed.",
            "- Give every network request a timeout. When the size is unknown, also set a maximum size.",
            "",
            "*AI access (handler.ai)*",
            "- handler.ai = { risk, description, summarize }. Without handler.ai the AI can never run the plugin. Neighboring plugins use the same shape, e.g. { risk: 'low', summarize: true, description: '...' }.",
            "- risk: low (safe and repeatable, the AI runs it directly); medium (any user, the AI asks for confirmation first); high (changes other people or groups, owner only, and the AI still asks for confirmation); banned (system, file, database, session or secret access, never run by the AI).",
            "- Pick the risk honestly from what the code does. A missing or invalid risk is treated as unclassified.",
            "- summarize: true means the AI reads the plugin's text output and answers in its own words. false or missing means the plugin's own reply is sent as is.",
            "- The plugin name, command names and tags are checked for sensitive words: exec, shell, terminal, cmd, backup, restore, migrate, migration, resetdb, truncate, session, pairing, logout, jadibot, env, secret, token, apikey, credential, creds. A match makes the plugin banned for the AI, whatever risk is declared.",
            "- Code that calls WhatsApp group actions (participantsUpdate, groupParticipantsUpdate, groupSettingUpdate, groupUpdateSubject, groupUpdateDescription, groupRevokeInvite, updateBlockStatus, groupLeave) is raised to high automatically.",
            "",
            "*Errors*",
            "- Missing input: throw a usage message, e.g. throw `Example: ${usedPrefix + command} <input>`. throw 'text' shows that text to the user. throw new Error(...) shows a formatted error, and the bot may run AutoHeal if it is enabled.",
            "- Never fail silently. React with ❌ and reply with the reason.",
            "",
            "*Checklist before you finish*",
            "- Shape matches a neighbor in the same folder. Command name is unique (list_plugins). Tags, help, platform and ai are set; description is set for Discord. Risk is honest. Input has a usage throw. Timeouts on every network call and child process. Temp files removed. Caches bounded.",
        ].join('\n')
    }
}
]
