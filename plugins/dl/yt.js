const { search: yts } = global.scraper.youtube
const { ytdl } = global.scraper.youtube

function isLink(text) {
    return String(text || '').match(/https?:\/\/\S+/gi)
}

let handler = async (m, { conn, usedPrefix, text, command, platform }) => {
    if (/^yt(s|search)$/i.test(command)) {
        if (!text) throw '- *Contoh:* .yts <query>'
        const found = await yts(text)
        const data = found.all.filter(v => v.type == 'video').slice(0, 10)
        if (!data.length) return m.reply('Tidak ada hasil ditemukan.')

        if (platform === 'discord') {
            const list = data.map((v, i) => `**${i + 1}.** ${v.title}\n${v.author.name} · ${v.timestamp} · ${v.ago}\n<${v.url}>`).join('\n\n')
            return conn.discord(m.chat, {
                embed: { title: `YouTube: ${text}`.slice(0, 256), description: list.slice(0, 4000) },
                select: [
                    {
                        placeholder: 'Download audio',
                        options: data.map(v => ({ label: v.title.slice(0, 100), description: `${v.author.name} · ${v.timestamp}`.slice(0, 100), action: `yta ${v.url}` }))
                    },
                    {
                        placeholder: 'Download video',
                        options: data.map(v => ({ label: v.title.slice(0, 100), description: `${v.author.name} · ${v.timestamp}`.slice(0, 100), action: `ytv ${v.url}` }))
                    }
                ]
            })
        }

        const res = data.map((v, i) => `> [ ${i + 1} ] ${v.title}\n- *Author:* ${v.author.name}\n- *Publish:* ${v.ago}\n- *Durasi:* ${v.timestamp}\n- *Views:* ${(parseInt(v.views)).toSimpleNumber()}\n- ${(v.url).replace('https://', '')}`).join('\n\n')
        return conn.reply(m.chat, res, m)
    }

    const links = isLink(text)
    if (!text || !links) return m.reply(`*Cara Penggunaan:* \`${usedPrefix + command} <link_kamu>\`\n\nContoh: \`${usedPrefix + command} https://youtube.com/watch?v=xxxx\``)
    const isAudio = /yt(a|audio|mp3)/i.test(command)
    try {
        const data = await ytdl(isAudio ? 'audio' : 'video', links[0])
        const filename = isAudio ? 'YouTube.mp3' : 'YouTube.mp4'
        if (platform === 'discord') {
            if (data.buffer.length > 24 * 1024 * 1024) return m.reply('File terlalu besar untuk diupload di Discord.')
            return conn.discord(m.chat, { [isAudio ? 'audio' : 'video']: data.buffer, fileName: filename })
        }
        await conn.sendMessage(m.chat, {
            [isAudio ? 'audio' : 'video']: data.buffer,
            mimetype: data.mime,
            asDocument: db.data.chats[m.chat].useDocument,
            fileName: filename
        }, { quoted: m })
    } catch (e) {
        return m.reply('Gagal download, scraper bermasalah')
    }
}

handler.help = [
    'ytv <link>', 'yta <link>', 'yts <query>'
]
handler.tags = ['downloader']
handler.command = ['yta', 'ytaudio', 'ytmp3', 'ytv', 'ytvideo', 'ytmp4', 'yts', 'ytsearch']
handler.description = {
    yta: 'Download audio dari video YouTube',
    ytv: 'Download video YouTube',
    yts: 'Cari video di YouTube'
}
handler.limit = true
handler.ai = { risk: 'low', description: 'download musik atau video dari youtube' }

handler.platform = { whatsapp: true, discord: true }

export default handler
