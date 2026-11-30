import axios from "hiro/axios";

const ytmKey     = "AIzaSyC9XL3ZjWddXya6X74dJoCTL-WEYFDNX30"
const ytmVersion = "1.20260915.14.00"

function runsText(node) {
  return (node?.runs || []).reduce((acc, run) => acc + (run?.text || ""), "").trim()
}

function textOf(node) {
  return node?.simpleText || runsText(node)
}

function lastThumbUrl(thumbs) {
  return Array.isArray(thumbs) && thumbs.length ? thumbs[thumbs.length - 1].url : null
}

function isUgc(endpoint) {
  return endpoint?.watchEndpoint?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType === "MUSIC_VIDEO_TYPE_UGC"
}

async function ytmPost(endpoint, payload) {
  const r = await axios.post(`https://music.youtube.com/youtubei/v1/${endpoint}?key=${ytmKey}&prettyPrint=false`, {
    context: { client: { clientName: "WEB_REMIX", clientVersion: ytmVersion, hl: "id", gl: "ID" } },
    ...payload
  }, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Linux; Android 13; SM-A536E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
      "Content-Type": "application/json",
      "X-Goog-Api-Key": ytmKey,
      "X-YouTube-Client-Name": "67",
      "X-YouTube-Client-Version": ytmVersion,
      "Origin": "https://music.youtube.com",
      "Referer": "https://music.youtube.com/"
    },
    timeout: 20000,
    validateStatus: s => s < 600,
    transformResponse: [v => v]
  })
  if (typeof r.data !== "string") return r.data
  try { return JSON.parse(r.data) } catch (_) { return r.data }
}

async function ytmSearch(query) {
  const out = []
  for (const tab of (await ytmPost("search", { query, params: "EgWKAQIIAWoKEAkQBRAKEAMQBA==" }))?.contents?.tabbedSearchResultsRenderer?.tabs || []) {
    for (const sec of tab?.tabRenderer?.content?.sectionListRenderer?.contents || []) {
      const shelf = sec.musicShelfRenderer
      if (!shelf) continue
      for (const it of shelf.contents || []) {
        const item = it.musicResponsiveListItemRenderer
        if (!item) continue
        if (isUgc(item?.playNavigationEndpoint)) continue
        const videoId = item?.playlistItemData?.videoId || null
        const texts = (item.flexColumns || []).map(col => runsText(col?.musicResponsiveListItemFlexColumnRenderer?.text)).filter(Boolean)
        if (videoId && texts[0]) {
          out.push({
            videoId,
            title: texts[0],
            subtitle: texts[1] || null,
            duration: item.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text?.runs?.[0]?.text || null,
            thumbnail: lastThumbUrl(item?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails)
          })
        }
      }
    }
  }
  return out
}

function panelVideos(node, out = []) {
  if (!node || typeof node !== "object") return out
  if (Array.isArray(node)) {
    for (const el of node) panelVideos(el, out)
    return out
  }
  if (node.playlistPanelVideoRenderer) out.push(node.playlistPanelVideoRenderer)
  for (const key of Object.keys(node)) panelVideos(node[key], out)
  return out
}

async function ytmRadio(videoId) {
  const out = []
  for (const item of panelVideos(await ytmPost("next", { videoId, playlistId: "RDAMVM" + videoId }))) {
    const id = item.videoId || item.navigationEndpoint?.watchEndpoint?.videoId
    const title = textOf(item.title)
    if (!id || !title || isUgc(item.navigationEndpoint) || out.some(song => song.videoId === id)) continue
    out.push({
      videoId: id,
      title,
      subtitle: textOf(item.longBylineText) || textOf(item.shortBylineText) || null,
      duration: textOf(item.lengthText) || null,
      thumbnail: lastThumbUrl(item.thumbnail?.thumbnails)
    })
  }
  return out
}

export { ytmSearch, ytmRadio }
