import fs from 'fs'
import { join } from 'path'
import cp, { exec as _exec } from 'child_process'
import { promisify } from 'util'
import { plugins } from '../../lib/utils/plugins.js'

const _fs = fs.promises
const exec = promisify(_exec).bind(cp)

const pluginNames = () =>
  [...new Set(Object.keys(plugins).map(v => v.replace(/#\d+$/, '').replace(/^plugins\//, '').replace(/\.js$/, '')))]

const listPluginsGrouped = () => {
  let grouped = {}
  for (let name of pluginNames()) {
    let parts = name.split('/')
    let category = parts.length > 1 ? parts[0] : 'general'
    let pluginName = parts.length > 1 ? parts.slice(1).join('/') : parts[0]
    if (!grouped[category]) grouped[category] = []
    grouped[category].push(pluginName)
  }
  return Object.entries(grouped)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([cat, names]) => `*[ ${cat.toUpperCase()} ]*\n${names.sort().map(v => '- ' + v).join('\n')}`)
    .join('\n\n')
}

let handler = async (m, { conn, usedPrefix, command, args, text }) => {
  const cmd = command.toLowerCase()

  if (/^(save|s)(m(edia)?|v?p(lugin)?|f(ile)?)$/i.test(cmd)) {
    if (!text) throw `
Usage: ${usedPrefix}${command} <name file>
Example: ${usedPrefix}savefile main.js
         ${usedPrefix}saveplugin owner
         ${usedPrefix}savemedia img.png
`.trim()
    if (!m.quoted) throw `Reply/quote the media/text you want to save`

    if (/v?p(lugin)?/i.test(cmd)) {
      let name = `plugins/${text}.js`
      await _fs.writeFile(name, m.quoted.text)
      return m.reply(`Saved to ${name}`)
    }
    if (/f(ile)?/i.test(cmd)) {
      await _fs.writeFile(text, m.quoted.text)
      return m.reply(`Saved ${text} to file!`)
    }
    if (/m(edia)?/i.test(cmd) && m.quoted.mediaMessage) {
      const media = await m.quoted.download()
      await _fs.writeFile(text, media)
      return m.reply(`Successfully saved media to *${text}*`)
    }
    return
  }

  if (cmd === 'dfp') {
    if (!text) throw `example:\n${usedPrefix + command} info`
    if (!pluginNames().includes(args[0])) return m.reply(`*🗃️ NOT FOUND!*\n==================================\n\n${listPluginsGrouped()}`)
    const file = join(process.cwd(), 'plugins', `${args[0]}.js`)
    if (!fs.existsSync(file)) return m.reply(`File "${args[0]}" not found.`)
    fs.unlinkSync(file)
    return conn.reply(m.chat, `Success deleted "plugins/${args[0]}.js"`, m)
  }

  if (cmd === 'df') {
    if (!args[0]) throw 'File Name?'
    try {
      const file = join(process.cwd(), args[0])
      if (!fs.existsSync(file)) return m.reply(`File "${args[0]}" not found.`)
      fs.unlinkSync(file)
      return conn.reply(m.chat, `Success deleted "${args[0]}"`, m)
    } catch (e) {
      return m.reply('An error occurred: ' + e.message)
    }
  }

  if (cmd === 'getplugin' || cmd === 'gp') {
    await m.react('🔍')
    const names = pluginNames()

    if (!text) throw `example:\n${usedPrefix + command} tools/sticker\n\n───────────────\n${listPluginsGrouped()}`

    if (!names.includes(text)) {
      return m.reply(`> *NOT FOUND!*\n───────────────\n${global.readmore}\n\n${listPluginsGrouped()}`)
    }

    try {
      const content = await _fs.readFile(join(process.cwd(), 'plugins', `${text}.js`), 'utf8')
      if (content.trim()) m.reply(content)
    } catch (e) {
      m.reply(e.message || String(e))
    }
  }
}

handler.help = [
  ...['plugin', 'file', 'media'].map(v => `save${v} <name file>`),
  'dfp <plugin name>',
  'df <file name>',
  'getplugin <category/name>'
]
handler.tags = ['owner']
handler.command = /^((save|s)(m(edia)?|v?p(lugin)?|f(ile)?)|dfp?|getplugin|gp)$/i

handler.permission = { rowner: true }
handler.platform = { whatsapp: true, discord: false }

export default handler
