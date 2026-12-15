let handler = async (m, { conn, args, usedPrefix, command }) => {
  let isBanned = command === 'banchat'
  let chat = db.data.chats[m.chat]
  if (!chat) return m.reply('Chat is not registered in the database')
  
  if (chat.isBanned === isBanned) return m.reply(`This chat is already ${isBanned ? 'banned' : 'unbanned'}`)
  
  chat.isBanned = isBanned
  m.reply(`Chat successfully ${isBanned ? 'banned' : 'unbanned'}`)
}

handler.command = ['banchat', 'unbanchat']
handler.description = {
  banchat: 'Ban the bot from responding in this chat',
  unbanchat: 'Unban the bot in this chat'
}
handler.tags = ['group']
handler.permission = { admin: true, group: true }
handler.platform = { whatsapp: true, discord: false }

export default handler
