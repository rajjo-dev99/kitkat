# KitKat

Split a song into vocals, drums, bass and music, listen to any combination, and download
the layers as WAV or MP3. It also estimates the tempo (BPM) and key. It is a static page: no server, no build step, and the song never
leaves the device.

## Put it online

1. Create a public GitHub repository and upload everything in this folder.
2. In the repository, open **Settings > Pages**, choose **Deploy from a branch**, `main`,
   `/ (root)`, and save.
3. After a minute or two the site is at `https://<username>.github.io/<repository>/`.

To run it locally, serve the folder (opening `index.html` directly won't work):
`python3 -m http.server`, then open `http://localhost:8000`.

## Quality options

| Option | Model | Download | Layers |
| --- | --- | --- | --- |
| Best | HTDemucs | 85 MB | Vocals, drums, bass, music |
| Six layers | HTDemucs 6s | 56 MB | Adds guitar and piano |
| Fast | Spleeter, 16 kHz | 79 MB | Vocals, drums, bass, music |

Phones and tablets have Fast only: the other two need more memory than a phone can give.
Computers start on Best if they have a usable graphics chip, otherwise on Fast. If Best
turns out to be slow, KitKat says how long it needs and offers to switch. The model
downloads on first use and is then saved in the browser, so the app also works offline.

Best and Six layers use the graphics chip through WebGPU when the browser has it, and the
processor otherwise. Fast always uses the processor.

## Limits

Songs can be up to 6 minutes on phones and tablets and 35 minutes on computers. Layers are
written to the browser's private storage as they are made (about 170 MB for a 4-minute song
with four layers) and removed after the tab is closed. Phones use two processor cores at
most, with pauses, so the device stays responsive.

On a two-core computer without a usable graphics chip, a 4-minute song took about 1 minute
with Fast and 5 minutes with Best.

## Tempo and key

Both are estimates. On 200 labelled songs from the GTZAN collection the tempo was right for
78% (96% if double or half counts), and the key for 55%. A question mark after the key means
the notes fit another key nearly as well.

## Browsers

Needs a browser from about 2023 or later: Chrome or Edge 111+, Firefox 114+, Safari 16.4+
(iOS 16.4+). Which song formats open depends on the browser; MP3, M4A and WAV work everywhere.

## Files

| File | Job |
| --- | --- |
| `index.html`, `style.css`, `app.js` | Page, waveforms, player, downloads |
| `engine.js` | Separation, in a worker |
| `analyze.js` | Tempo and key |
| `widen.js` | Makes the Fast models calculate in 32 bits; in 16 bits they fail on some songs |
| `audio.js` | Waveform, WAV and checksum helpers |
| `encode.js` | WAV and MP3 files, in a worker |
| `sw.js` | Several processor cores on GitHub Pages, and offline use |
| `config.js` | App name, models and their addresses |

To stop depending on Hugging Face for a model, put its file in `models/` and add that path
first in its `urls` in `config.js`.

## Use

Only separate music you have the right to use. Licence: MIT, see `LICENSE`. Models and
libraries have their own terms, see `THIRD_PARTY.md`.
