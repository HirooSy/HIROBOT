<h3>02/January/2027</h3>
<sub>

```diff
• Refactored project module structure by converting package files into dedicated directories.
• Updated all internal and external import paths from 'hiro/*' to direct package names.
• Updated AI prompt instructions and documentation to reflect the new module resolution strategy.
• Simplified import validation logic in AI tools to rely on package.json dependencies.
• Removed deprecated direct library files after transitioning to the directory-based package structure.
• Add a structured media field to the X scraper to standardize video, photo, and audio output.
• Implement a state management system in the X downloader plugin to track user selection context.
• Create an interactive download menu in the X plugin, allowing users to choose specific media items to download.
• Refactor Instagram scraper to improve reliability and remove unnecessary external dependencies.
• Simplify the Instagram downloader plugin by removing redundant FFMPEG video-audio merging.
• Update the MCP Instagram resolver to integrate with the new scraper interface.
• Clean up Discord opus configuration and optimize voice player input handling.

________________________

* Edit "lib/packages/ai/mcp.js"
* Edit "lib/packages/discord/opus.js"
* Edit "lib/packages/discord/voice.js"
* Edit "lib/scrapers/src/ig.js"
* Edit "plugins/dl/ig.js"
* Edit "lib/scrapers/src/x.js"
* Edit "plugins/dl/x.js"
* Edit "README.md"
* Edit "lib/packages/ai/prompt.txt"
* Edit "lib/packages/ai/tools/convert.js"
* Edit "lib/packages/ai/tools/files.js"
* Edit "lib/packages/ai/tools/plugin.js"
- Delete "lib/packages/axios.js"
- Delete "lib/packages/canvas.js"
- Delete "lib/packages/cheerio.js"
* Edit "lib/packages/discord/payload.js"
* Edit "lib/packages/voip/index.js"
* Edit "lib/packages/voip/media/WaAudioEngine.js"
* Edit "lib/packages/website/server.js"
* Edit "lib/scrapers/src/ai-image.js"
* Edit "lib/scrapers/src/aicheck.js"
* Edit "lib/scrapers/src/animein.js"
* Edit "lib/scrapers/src/apkpure.js"
* Edit "lib/scrapers/src/brat.js"
* Edit "lib/scrapers/src/deepai.js"
* Edit "lib/scrapers/src/deepseek.js"
* Edit "lib/scrapers/src/discordstalk.js"
* Edit "lib/scrapers/src/drive.js"
* Edit "lib/scrapers/src/e621.js"
* Edit "lib/scrapers/src/ezgif.js"
* Edit "lib/scrapers/src/facebook.js"
* Edit "lib/scrapers/src/hd.js"
* Edit "lib/scrapers/src/igstalk.js"
* Edit "lib/scrapers/src/iloveimg.js"
* Edit "lib/scrapers/src/mediafire.js"
* Edit "lib/scrapers/src/nano.js"
* Edit "lib/scrapers/src/notrack.js"
* Edit "lib/scrapers/src/pinterest.js"
* Edit "lib/scrapers/src/pollination.js"
* Edit "lib/scrapers/src/pornhub.js"
* Edit "lib/scrapers/src/reddit.js"
* Edit "lib/scrapers/src/roblox.js"
* Edit "lib/scrapers/src/sfile.js"
* Edit "lib/scrapers/src/shinigami.js"
* Edit "lib/scrapers/src/spotify.js"
* Edit "lib/scrapers/src/ssweb.js"
* Edit "lib/scrapers/src/telegram.js"
* Edit "lib/scrapers/src/threads.js"
* Edit "lib/scrapers/src/tiktok.js"
* Edit "lib/scrapers/src/wink.js"
* Edit "lib/scrapers/src/youtube.js"
* Edit "lib/scrapers/src/yt-music.js"
* Edit "lib/utils/botsManager.js"
* Edit "lib/utils/converter.js"
* Edit "lib/utils/simple.js"
* Edit "package.json"
* Edit "plugins/canvas/quotes.js"
* Edit "plugins/dl/e621.js"
* Edit "plugins/dl/pornhub.js"
* Edit "plugins/group/theme.js"
* Edit "plugins/internet/discordstalk.js"
* Edit "plugins/internet/tv.js"
* Edit "plugins/main/play.js"
* Edit "plugins/main/profile.js"
* Edit "plugins/owner/call.js"
* Edit "plugins/owner/setpp.js"
* Edit "plugins/tools/alightmotion.js"
* Edit "plugins/tools/fetch.js"
* Edit "plugins/tools/reaction.js"
* Edit "plugins/tools/resize.js"
+ Add "lib/packages/axios/index.js"
+ Add "lib/packages/canvas/index.js"
+ Add "lib/packages/cheerio/index.js"
```
</sub>

<h3>30/December/2026</h3>
<sub>

```diff
• Removed YouTube transcript scraping and formatting utilities from lib/scrapers/src/youtube.js.
• Deleted the plugins/internet/yttranscribe.js plugin as the YouTube transcription feature was removed.
• Updated pluginNames in plugins/owner/files.js to strip numeric suffixes and deduplicate plugin names.
• Added isGeminiInlineMime filter to prevent invalid media types from being passed to the Gemini agent.
• Removed redundant ensureGitRepo call from the Git push flow.
• Simplified AI coding guideline rule 1.8 to reduce prompt noise.
• Updated the internal plugin guide with more accurate instructions for creating and organizing plugins.
• Switched the baileys dependency in package.json to @whiskeysockets/baileys@^7.3.1.
• Updated lib/main.js, lib/utils/connection.js, and plugins/owner/restart.js to reconnect WhatsApp in-process instead of exiting on watchdog or restart triggers.
• Replaced the YouTube downloader in lib/scrapers/src/youtube.js with youtubeultra.com, localized plugins/dl/yt.js, and added plugins/internet/yttranscribe.js.
• Restricted global.dfail replies in lib/utils/handler.js to the sender and forwarded onlyShowTo options for polls in lib/utils/simple.js.
• Ensured git initialization before status checks in lib/packages/ai/mcp.js and set the working directory to the project root in lib/start.js.

________________________

* Edit "lib/main.js"
* Edit "lib/packages/ai/mcp.js"
* Edit "lib/scrapers/src/youtube.js"
* Edit "lib/start.js"
* Edit "lib/utils/connection.js"
* Edit "lib/utils/handler.js"
* Edit "lib/utils/simple.js"
* Edit "package.json"
* Edit "plugins/dl/yt.js"
* Edit "plugins/owner/restart.js"
- Delete "plugins/internet/yttranscribe.js"
* Edit "lib/packages/ai/prompt.txt"
* Edit "lib/packages/ai/tools/plugin.js"
* Edit "plugins/owner/files.js"
```
</sub>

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
