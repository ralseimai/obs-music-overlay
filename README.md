# OBS Music Overlay

A desktop music player for Windows with a "now playing" overlay for OBS Studio.
It also edits music tags (title, artist, album, genre and cover art) in the music files.

## Features

- Music library: add single files or whole folders (MP3, FLAC, M4A/MP4 audio).
- Player: play, pause, next, previous, seek, volume, shuffle, repeat.
- Moves to the next track when a track ends.
- Tag editor: change title, artist, album, genre and cover art, then save them into the file.
- Overlay for OBS Studio: a local browser source URL, and an optional transparent window that stays on top.
- Saves your library and settings between starts.

## Install (Windows)

1. Get `OBS-Music-Overlay-Setup-<version>.exe` from the build output or a release.
2. Run the setup and pick a folder.
3. Start **OBS Music Overlay** from the desktop or the Start Menu.

The installer is not code signed. Windows SmartScreen may show a warning. Choose **More info > Run anyway**.

## Use with OBS Studio

1. Start OBS Music Overlay. The control window shows the overlay URL, by default `http://127.0.0.1:47800/overlay`.
   If port 47800 is busy, the app picks the next free port and shows the URL it uses.
2. In OBS Studio, add a **Browser** source.
3. Set the URL to the overlay URL.
4. Set the width and height, for example 800 x 200.
5. Turn on **Shutdown source when not visible** if you want the source to reload when you show it.

You can also open the overlay as a separate transparent window from the app.
The overlay page and its data stay on this computer; the app does not listen on other network interfaces.

## Tags

The tag editor writes these formats directly, with no extra tools:

- MP3: ID3v2 (reads 2.2, 2.3 and 2.4, writes 2.3)
- FLAC: Vorbis comments and PICTURE block
- M4A/MP4: `moov > udta > meta > ilst`

The cover art stays in the file unless you change or remove it in the editor.

## Develop

You need [Bun](https://bun.sh) and Windows.

```sh
bun install
bun run start        # run the app from source
bun run test         # tag read/write tests
bun run smoke        # start the app, play audio, check the overlay, save screenshots
bun run icon         # rebuild build/icon.png and build/icon.ico from build/icon.svg
bun run pack         # unpacked app in dist/win-unpacked
bun run dist         # Windows installer in dist/OBS-Music-Overlay-Setup-<version>.exe
```

The build scripts call `electron-builder` with Bun, so you do not need a separate Node.js install.
The installer is not signed; `build/dist.js` turns off the certificate search.

The Electron binary is downloaded during `bun install`. If the download is skipped, run `bun node_modules/electron/install.js` once.

## Project layout

| Path | Purpose |
| --- | --- |
| `entry.js` | App entry point. Starts the app and logs startup errors. |
| `main.js` | Electron main process: state, playback, IPC, windows, overlay server. |
| `src/main/library.js` | Finds audio files and builds track IDs. |
| `src/main/server.js` | Local HTTP and event server for the overlay. |
| `src/main/tags/` | Tag reader and writer for MP3, FLAC and M4A. |
| `src/preload.js` | The bridge between the window and the main process. |
| `src/renderer/` | Control window user interface. |
| `src/overlay/` | Overlay page for OBS Studio. |
| `build/` | App icon, icon script and the build wrapper. |
| `test/` | Tag tests and the end-to-end smoke check. |

The app saves its state in `%APPDATA%\OBS Music Overlay\state.json`.

## Notes

- The app is for Windows x64 only.
- Cover art and tags stay in your music files. The app does not upload anything.
