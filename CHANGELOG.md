<h3>16/December/2026</h3>
<sub>

```diff
• Add sendPoll utility function to lib/utils/simple.js to simplify creating interactive polls with image support and quiz modes.
• Refactor waControlsText in plugins/main/play.js to provide cleaner music player status information.
• Implement helper functions waAuthorName and waSourceOf in plugins/main/play.js to enhance music metadata extraction and formatting.
• Increased audio stream buffer sizes and added rebuffering state in WaAudioEngine to prevent playback underruns.
• Updated MLowCodec default encoder complexity to 9 and signal type to auto for improved VoIP audio quality.
• Extended relay retry schedule and unified DTLS channel error handling in WaManualRelay to trigger relay loss recovery on open connections.
• Replaced @whiskeysockets/baileys, baileys-voip, and node-datachannel dependencies with @hiroosy/baileys-lite in package.json.

________________________

* Edit "lib/packages/voip/media/WaAudioEngine.js"
* Edit "lib/packages/voip/media/mlow-codec.js"
* Edit "lib/packages/voip/relay/WaManualRelay.js"
* Edit "package.json"
* Edit "lib/utils/simple.js"
* Edit "plugins/main/play.js"
```
</sub>

<h3>01/December/2026</h3>
<sub>

```diff
• Update README documentation to include support for Grok, Groq, and custom AI providers.
• Enable web search functionality for providers other than Gemini in the MCP module.
• Refactor the auto-healing error handler to support configured AI models instead of relying on hardcoded Gemma models.
• Refactor AI configuration in config.example.js to support multiple providers including Grok, Groq, and custom endpoints.
• Update the AI module to manage dynamic provider services and improve error handling for different API types.
• Modify the speech synthesis tool in media.js to support multiple AI providers instead of just Gemini.
• Update README documentation to reflect the new provider-based AI setup.
• Upgrade baileys dependency to version 0.4.9.
• Improve WhatsApp version resolution by checking multiple fetchers in connection utility.
• Add fallback to DEFAULT_CONNECTION_CONFIG version in connection options to ensure robust socket initialization.
• Update sub-bot initialization to use default version configuration when version resolution fails.

________________________

* Edit "lib/utils/botsManager.js"
* Edit "lib/utils/connection.js"
* Edit "README.md"
* Edit "config.example.js"
* Edit "lib/package/ai/mcp.js"
* Edit "lib/package/ai/tools/media.js"
* Edit "package.json"
```
</sub>

<h3>30/November/2026</h3>
<sub>

```diff
• Consolidated YouTube search and download scrapers into lib/scrapers/src/youtube.js and separated YouTube Music into lib/scrapers/src/yt-music.js, removing ytdl.js and ytsearch.js.
• Updated lib/scrapers/src/spotify.js to use the musicfab.io API instead of spotsaver.net for Spotify track downloads.
• Updated plugins/dl/spotify.js to pass the track ID to spotifyDownloadByTrack and adjusted its not-found error message.
• Updated plugins/dl/yt.js, plugins/main/play.js, and lib/package/ai/mcp.js to reference the new youtube and yt-music scrapers.
• Upgrade the baileys dependency to version 0.4.8 in package.json to ensure compatibility and stability.
• Refactor view-once message unwrapping logic in plugins/tools/viewonce.js for better maintainability.
• Remove redundant view-once message handling utilities from lib/utils/connection.js to clean up the codebase.
• Update the browser session configuration and add a default paircode in config.example.js.
• Retain view-once media messages and their media keys in the in-memory store in lib/utils/connection.js.
• Improve view-once message detection, unwrapping, and media key validation in plugins/tools/viewonce.js.
• Add audio sticker protobuf patching and media helpers to plugins/main/channel.js.
• Remove the Caption prefix from downloaded media in plugins/dl/x.js.
• Update @hiroosy/baileys-lite to ^0.4.7 in package.json and remove the outdated view-once browser comment in config.example.js.

________________________

* Edit "config.example.js"
* Edit "lib/utils/connection.js"
* Edit "package.json"
* Edit "plugins/dl/x.js"
* Edit "plugins/main/channel.js"
* Edit "plugins/tools/viewonce.js"
* Edit "lib/package/ai/mcp.js"
* Edit "lib/scrapers/src/spotify.js"
- Delete "lib/scrapers/src/ytdl.js"
- Delete "lib/scrapers/src/ytsearch.js"
* Edit "plugins/dl/spotify.js"
* Edit "plugins/dl/yt.js"
* Edit "plugins/main/play.js"
+ Add "lib/scrapers/src/youtube.js"
+ Add "lib/scrapers/src/yt-music.js"
```
</sub>

<h3>29/November/2026</h3>
<sub>

```diff
• Updated AI prompts and bot manager rules to specify that plugin permissions belong in handler.platform instead of separate handler flags.
• Improved bot admin detection in AI group context resolution by checking both JID and LID identifiers.
• Removed gemini-2.5-flash-lite from the AI text fallback models list.
• Added onlyfiles.com as an upload provider in the upload scraper for files up to 100 MB.

________________________

* Edit "lib/package/ai/mcp.js"
* Edit "lib/package/ai/prompt.txt"
* Edit "lib/package/ai/tools/plugin.js"
* Edit "lib/scrapers/src/upload.js"
* Edit "lib/utils/botsManager.js"
* Edit "lib/utils/connection.js"
* Edit "lib/utils/handler.js"
* Edit "lib/utils/plugins.js"
* Edit "plugins/group/access.js"
* Edit "plugins/group/add.js"
* Edit "plugins/group/ban.js"
* Edit "plugins/group/fakemsg.js"
* Edit "plugins/group/info.js"
* Edit "plugins/group/kick.js"
* Edit "plugins/group/lock.js"
* Edit "plugins/group/mute.js"
* Edit "plugins/group/nickname.js"
* Edit "plugins/group/prefix.js"
* Edit "plugins/group/promote.js"
* Edit "plugins/group/role.js"
* Edit "plugins/group/setwelcome.js"
* Edit "plugins/group/slowmode.js"
* Edit "plugins/main/play.js"
* Edit "plugins/owner/backup.js"
* Edit "plugins/tools/say.js"
* Edit "plugins/tools/upload.js"
+ Add "plugins/group/theme.js"
```
</sub>

<h3>28/November/2026</h3>
<sub>

```diff
• Improved the Pinterest preview interface with refined CSS and automatic dark mode support.
• Adjusted the maximum result limit for Pinterest searches to 12 for better resource management.
• Refined Baileys internal error detection in lib/main.js by checking stack frames and fatal signatures while lowering the ignored error window and threshold.
• Updated @hiroosy/baileys-lite dependency to ^0.4.6 in package.json.
• Added error handling around message reactions and readMessages calls in lib/utils/handler.js and plugins/main/ping.js to prevent unhandled rejections.
• Added a comment in config.example.js documenting the browser setting for fixing viewonce issues.
• Upgrade the default AI model to gemini-4-hydrogen in lib/package/ai/mcp.js
• Add mandatory project-aware coding and structural rules to prompt.txt
• Implement project import validation helper to detect invalid paths in lib/package/ai/tools/files.js
• Optimize command fuzzy matching with Damerau-Levenshtein in lib/utils/handler.js
• Update AI help menu in plugins/ai/ai.js to reflect the new default model

________________________

* Edit "lib/package/ai/mcp.js"
* Edit "lib/package/ai/prompt.txt"
* Edit "lib/package/ai/tools/files.js"
* Edit "lib/package/ai/tools/web.js"
* Edit "lib/utils/handler.js"
* Edit "plugins/ai/ai.js"
* Edit "plugins/main/menu.js"
* Edit "plugins/tools/resize.js"
* Edit "config.example.js"
* Edit "lib/main.js"
* Edit "package.json"
* Edit "plugins/main/ping.js"
* Edit "plugins/dl/pinterest.js"
```
</sub>

<h3>27/November/2026</h3>
<sub>

```diff
• Update the Node.js engine requirement in package.json to allow compatibility with all Node.js 18.x versions.
• Broaden the project runtime version support to improve compatibility across different environments.
• Expand the ffmpeg native bridge to support image conversion and direct argument execution.
• Introduce new demuxers for Matroska, TS, and image formats to improve container support.
• Add advanced ffmpeg pipeline options like video filters, frame control, and stream mapping.
• Integrate native ffmpeg argument execution into the Pinterest and X scrapers to bypass external dependencies.
• Implement internal support for image processing and network-based inputs within the ffmpeg package.

________________________

* Edit "lib/package/ffmpeg/bridge.js"
* Edit "lib/package/ffmpeg/index.d.ts"
* Edit "lib/package/ffmpeg/index.js"
* Edit "lib/package/ffmpeg/lib/cli.js"
* Edit "lib/package/ffmpeg/lib/demux/index.js"
* Edit "lib/package/ffmpeg/lib/pipeline.js"
* Edit "lib/scrapers/src/pinterest.js"
* Edit "lib/scrapers/src/x.js"
* Edit "plugins/dl/e621.js"
* Edit "plugins/dl/pornhub.js"
* Edit "plugins/main/channel.js"
+ Add "lib/package/ffmpeg/lib/bsf.js"
+ Add "lib/package/ffmpeg/lib/compat.js"
+ Add "lib/package/ffmpeg/lib/demux/image.js"
+ Add "lib/package/ffmpeg/lib/demux/matroska.js"
+ Add "lib/package/ffmpeg/lib/demux/merge.js"
+ Add "lib/package/ffmpeg/lib/demux/ts.js"
+ Add "lib/package/ffmpeg/lib/ffargs.js"
+ Add "lib/package/ffmpeg/lib/filter/video.js"
+ Add "lib/package/ffmpeg/lib/image/bmp.js"
+ Add "lib/package/ffmpeg/lib/image/frame.js"
+ Add "lib/package/ffmpeg/lib/image/gif.js"
+ Add "lib/package/ffmpeg/lib/image/index.js"
+ Add "lib/package/ffmpeg/lib/image/jpeg.js"
+ Add "lib/package/ffmpeg/lib/image/png.js"
+ Add "lib/package/ffmpeg/lib/net.js"
* Edit "package.json"
```
</sub>

<h3>25/November/2026</h3>
<sub>

```diff
• Migrated the configuration system from .jsonc to .js files to improve project settings flexibility.
• Added a custom native FFmpeg implementation to reduce external binary dependencies for media processing.
• Integrated the new native FFmpeg library into AI audio conversion tools and the VoIP media engine to enhance processing efficiency.
• Updated documentation and system references to align with the new configuration and media handling architecture.

________________________

* Edit "README.md"
- Delete "config.example.jsonc"
* Edit "lib/main.js"
* Edit "lib/package/ai/mcp.js"
* Edit "lib/package/ai/tools/convert.js"
* Edit "lib/package/ai/tools/files.js"
* Edit "lib/package/voip/media/WaAudioEngine.js"
* Edit "lib/package/voip/media/WaVideoEngine.js"
* Edit "lib/start.js"
* Edit "lib/utils/botsManager.js"
* Edit "lib/utils/connection.js"
* Edit "lib/utils/helper.js"
* Edit "lib/utils/reload.js"
* Edit "lib/utils/simple.js"
* Edit "package.json"
* Edit "plugins/owner/github.js"
* Edit "plugins/owner/migratedb.js"
+ Add "config.example.js"
+ Add "config.js"
+ Add "lib/package/ffmpeg/LICENSE"
+ Add "lib/package/ffmpeg/bin/ffnode.js"
+ Add "lib/package/ffmpeg/bridge.js"
+ Add "lib/package/ffmpeg/index.d.ts"
+ Add "lib/package/ffmpeg/index.js"
+ Add "lib/package/ffmpeg/lib/bits.js"
+ Add "lib/package/ffmpeg/lib/cli.js"
+ Add "lib/package/ffmpeg/lib/codec/flac.js"
+ Add "lib/package/ffmpeg/lib/codec/index.js"
+ Add "lib/package/ffmpeg/lib/codec/libopus.js"
+ Add "lib/package/ffmpeg/lib/codec/mp3.js"
+ Add "lib/package/ffmpeg/lib/codec/mpa.js"
+ Add "lib/package/ffmpeg/lib/codec/mpa_tables.js"
+ Add "lib/package/ffmpeg/lib/codec/opus.js"
+ Add "lib/package/ffmpeg/lib/codec/pcm.js"
+ Add "lib/package/ffmpeg/lib/crc.js"
+ Add "lib/package/ffmpeg/lib/debug.js"
+ Add "lib/package/ffmpeg/lib/demux/adts.js"
+ Add "lib/package/ffmpeg/lib/demux/flac.js"
+ Add "lib/package/ffmpeg/lib/demux/index.js"
+ Add "lib/package/ffmpeg/lib/demux/mp3.js"
+ Add "lib/package/ffmpeg/lib/demux/mp4.js"
+ Add "lib/package/ffmpeg/lib/demux/ogg.js"
+ Add "lib/package/ffmpeg/lib/demux/wav.js"
+ Add "lib/package/ffmpeg/lib/errors.js"
+ Add "lib/package/ffmpeg/lib/filter/gain.js"
+ Add "lib/package/ffmpeg/lib/filter/mix.js"
+ Add "lib/package/ffmpeg/lib/filter/resample.js"
+ Add "lib/package/ffmpeg/lib/io.js"
+ Add "lib/package/ffmpeg/lib/mux/adts.js"
+ Add "lib/package/ffmpeg/lib/mux/flac.js"
+ Add "lib/package/ffmpeg/lib/mux/mp3.js"
+ Add "lib/package/ffmpeg/lib/mux/mp4.js"
+ Add "lib/package/ffmpeg/lib/mux/ogg.js"
+ Add "lib/package/ffmpeg/lib/mux/wav.js"
+ Add "lib/package/ffmpeg/lib/pipeline.js"
+ Add "lib/package/ffmpeg/lib/probe.js"
+ Add "lib/package/ffmpeg/lib/tags.js"
+ Add "lib/package/ffmpeg/lib/util.js"
```
</sub>
