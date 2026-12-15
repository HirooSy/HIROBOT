import scraper from '../../../scrapers/index.js'
import { ctx, chatReady, sendChat, sendImages, DOWNLOAD_PLATFORM_MAP, downloadTwitterDirect, downloadUserImageAsUrl, execPluginCommand, fetchSocialMulti, speechAvailable, generateSpeech, getVoiceSetting, extractSpeechMarkers } from '../mcp.js';
import { toPTT } from '../../../utils/converter.js'

const DOWNLOAD_PLATFORM_KEYS = ['tiktok', 'instagram', 'youtube', 'youtube_audio', 'twitter', 'facebook']

function buildStyle(tone, pace) {
    return [tone, pace && pace !== 'normal' ? `${pace} pace` : ''].filter(Boolean).join(', ')
}

export default [
{
    name: 'download_media',
    description: 'Download media (video/photo/audio) from supported social platforms and send it straight to the user. Choose "platform" according to the source: "tiktok" for tiktok.com/vt.tiktok.com URLs, "instagram" for instagram.com URLs (Reels/Post), "youtube" for youtube.com/youtu.be URLs when the user wants a VIDEO file, "youtube_audio" when the user asks to play a song/search for a song/download an MP3 from YouTube (a song title is enough, a URL is not required), "twitter" for twitter.com/x.com URLs, "facebook" for facebook.com URLs',
    parameters: {
        platform: {
            type: 'string',
            description: 'Media source platform: "tiktok", "facebook", "instagram", "youtube", "youtube_audio", or "twitter".',
            enum: DOWNLOAD_PLATFORM_KEYS,
            required: true
        },
        query: { type: 'string', description: 'URL of the media to download. For the "youtube_audio" platform a song title may be given when there is no URL.', required: true }
    },
    execute: async ({ platform, query }) => {
        const target = DOWNLOAD_PLATFORM_MAP[platform]
        if (!target) return `Platform "${platform}" is not recognized. Valid options: ${DOWNLOAD_PLATFORM_KEYS.join(', ')}.`

        

        

        

        
        if (platform === 'twitter') {
            try {
                return await downloadTwitterDirect(query)
            } catch (e) {
                console.error('[download_media] Failed to download twitter:', e)
                return `Failed to download Twitter/X: ${e.message}`
            }
        }

        try {
            await execPluginCommand(target.command, query)
            return `${target.label} was processed through the .${target.command} plugin, the result was sent straight to this chat.`
        } catch (e) {
            return `Failed to download ${target.label}: ${e.message}`
        }
    }
},
{
    name: 'generate_image',
    description: 'Generate images from a text description (text-to-image) using Bing Image Creator, then send them straight to the user. Each request produces 4 images that are sent together in one rich message. Use it when the user asks you to create/draw something, e.g. \"draw an astronaut cat\", \"make a picture of a mountain landscape\", \"generate image of...\". The process usually takes around 10-30 seconds, so you MUST tell the user first that this takes a few seconds before calling this tool.',
    parameters: {
        prompt: { type: 'string', description: 'The image description/prompt to generate, in English for the best result (translate it first if the user asked in another language)', required: true },
        aspect_ratio: {
            type: 'string',
            description: 'Image aspect ratio: \"1:1\" (square), \"3:2\" (landscape), or \"2:3\" (portrait). Infer it from the request if there is a clear hint, e.g. \"landscape\"/\"wide scenery\"/\"wallpaper\" -> \"3:2\", \"poster\"/\"vertical\"/\"phone wallpaper\"/\"portrait\" -> \"2:3\". If the user did not mention anything about orientation/ratio, do NOT guess, use the default \"1:1\".',
            enum: ['1:1', '3:2', '2:3'],
            required: false
        }
    },
    execute: async ({ prompt, aspect_ratio }) => {
        if (!chatReady()) return 'Connection not ready'
        try {
            const { generateImage } = await scraper.get('ai-image')
            const imgUrls = await generateImage(prompt, { aspectRatio: aspect_ratio })
            if (!imgUrls?.length) return 'Failed to generate the image: no result from the server.'

            await sendImages({ text: prompt, urls: imgUrls })

            return `[ALREADY SENT] ${imgUrls.length} images for \"${prompt}\" were generated successfully and have been sent.`
        } catch (e) {
            console.error('[generate_image] Failed to generate:', e)
            return `Failed to generate the image: ${e.message}`
        }
    }
},
{
    name: 'ai_edit_image',
    description: 'Edit an image the user sent/replied to using AI (image-to-image) based on a text instruction — for example "add glasses", "change it to anime style", "change the background to a beach", etc. An image MUST be attached to this message OR this message must reply to a message containing an image/sticker. The process can take a while, so tell the user first that this takes a bit before calling this tool.',
    parameters: {
        instruction: { type: 'string', description: 'The edit instruction in English for the best result (translate it first if the user asked in another language), as detailed as possible about what should change', required: true }
    },
    execute: async ({ instruction }) => {
        if (!chatReady()) return 'Connection not ready'
        if (!ctx().currentM) return 'There is no message context to fetch the source image from.'
        try {
            const imageUrl = await downloadUserImageAsUrl(ctx().currentM)
            if (!imageUrl) {
                return 'No image was detected — make sure the user attached an image directly or replied to a message containing an image/sticker.'
            }

            const { nanoEditImage } = await scraper.get('nano')
            const resultUrls = await nanoEditImage(imageUrl, instruction)
            if (!resultUrls?.length) {
                return 'The edit finished but no result URL could be found in the response.'
            }

            await sendChat({ image: { url: resultUrls[0] }, caption: instruction })

            return `The image was edited successfully according to the instruction "${instruction}" and has been sent to this chat.`
        } catch (e) {
            console.error('[ai_edit_image] Failed to edit:', e)
            return `Failed to edit the image: ${e.message}`
        }
    }
},
{
    name: 'text_to_speech',
    description: 'Convert text into spoken audio (text-to-speech) and send it straight to the user as a voice note. Use it when the user asks you to speak/read something aloud, send a voice note, or reply with a voice message, and when a turn carries a voice reply note. Choose "tone" and "pace" from the conversation: match the mood of the user, angry when the user is angry, playful for jokes, soft and sad for serious or bad news, excited for good news. Text can be up to 5000 characters, and longer text takes longer to generate. Once the voice note is sent, NO text reply is sent for that turn, so the text parameter must contain the complete answer.',
    parameters: {
        text: { type: 'string', description: 'The text to speak aloud, up to 5000 characters.', required: true },
        tone: {
            type: 'string',
            description: 'How the speech should sound, as a short English phrase such as "angrily", "cheerfully and teasing" or "softly and sadly". Leave it empty for a neutral delivery.',
            required: false
        },
        pace: {
            type: 'string',
            description: 'Speaking speed: "slow", "normal" or "fast". Use fast for anger or excitement and slow for sadness or calm.',
            enum: ['slow', 'normal', 'fast'],
            required: false
        }
    },
    available: () => speechAvailable(),
    execute: async ({ text, tone, pace }) => {
        if (!chatReady()) return 'Connection not ready'
        if (!speechAvailable()) return 'Text-to-speech is not available with the current AI provider. Reply in text instead.'
        const spoken = extractSpeechMarkers(text)
        if (!spoken.text) return 'Text-to-speech needs text to speak.'
        if (spoken.text.length > 5000) return 'Text-to-speech accepts at most 5000 characters.'
        try {
            const speech = await generateSpeech(spoken.text, getVoiceSetting(), buildStyle([tone, ...spoken.tones].filter(Boolean).join(', '), pace || spoken.pace))
            const converted = await toPTT(speech.buffer, speech.ext)
            const audio = await converted.toBuffer()
            await converted.clear()
            await sendChat({ audio, mimetype: 'audio/ogg; codecs=opus', ptt: true }, { quoted: ctx().quoteReply ? ctx().currentM : null })
            ctx().voiceSent = true
            return '[ALREADY SENT] The voice note was generated and has been sent to this chat.'
        } catch (e) {
            console.error('[text_to_speech] Failed:', e)
            return `Failed to generate the voice note: ${e.message}`
        }
    }
}
]
