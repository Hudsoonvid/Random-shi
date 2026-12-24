# Random-shi
Remaking whatever I think is cool with Claude

## Reaction Lyrics (`reaction-lyrics/`)

A music visualizer built on Gray-Scott reaction-diffusion. A black-and-white maze grows over the screen, every lyric word gets carved into it as an outlined letter, and then the pattern eats it back up. Open `reaction-lyrics/index.html` in a browser (it runs as a single file, no build step).

- **Song:** load an audio file (or use the mic). Beats drop blobs and push the next word. Without a song, a practice beat runs.
- **Lyrics:** type one line per phrase. Words can advance on every beat, on tap/spacebar, on a timer, or from `.lrc` timestamps (`[00:12.40] line`).
- **Randomize:** shuffles the pattern, colors, fonts, layout and tilt. Turn on Chaos to reshuffle on every new line.
- **Record:** restarts the song and saves a video (MP4 or WebM) with the audio. Pick 9:16, 1:1 or 16:9.
- Keys: `Space` play/pause (or next word in tap mode), `R` randomize, `H` hide controls.

## Grain Drain (`grain-drain/`)

An original falling-sand puzzle. A picture made of colored sand sits over a 6×6 board of trays. Drag (or tap) a tray into the top row and any sand of the same color at the bottom of the picture pours into it. Full trays pop and free up room, and you clear the picture by draining every grain. Six hand-drawn pictures, then it loops with new boards. Open `grain-drain/index.html` in a browser.

## Choir of One (`choir-of-one/`)

Turns sheet music into a song made only of your voice. Load a score, sing each instrument's part one at a time, and all the takes get layered in time into the whole song. Open `choir-of-one/index.html` in a browser (it needs the microphone, so use Chrome, or serve it over https/localhost). Wear headphones.

- **Song:** open a MusicXML file (`.musicxml`, `.xml`, `.mxl`) or a MIDI file (`.mid`), or type notes like `C4 D4 E4:2 R:1` with `---` between instruments. Most notation apps and MuseScore can export these. Photos and PDFs of sheet music are not read.
- **Sing each instrument:** every part gets a row. Record gives a four-beat count-in, then shows the note to sing right now, the next one, and a live in-tune meter while a line moves across the score. The guide can play a click, the part's own notes and the other parts. Octave moves a part into your range.
- **Collage:** a piano roll of the whole song, filled in part by part as you record. Play it, or save it as a WAV. A synth covers parts you haven't sung yet, each part has a volume, and "Voice timing" lines your takes up with the beat.

## Flow Edit (`flow-edit/`)

A remake of an "edit by Claude btw" motion-graphics edit, drawn entirely in code. A boot sequence types out CLAUDE while particles burst into a spark. On the drop it cuts every beat through 13 generative scenes: identity core, a reasoning lattice, a tiled torus, a code terminal, a constitutional dial, a spiral galaxy, a token stream, a flow field, an eval bar grid, safety rings, the model family, a dot-mesh surface and a convergence point. An end card closes it out. A timecode bar runs along the top and a HUD tinted per scene sits underneath. Open `flow-edit/index.html` in a browser, or watch the pre-rendered `flow-edit/flow-edit.mp4` (1080×1440, 10 s, motion-blurred).

- **Motion:** every scene speed-ramps (fast in, slow out). The camera punches, shakes and rolls on each kick and bumps on the off-beats, and it pushes into the spark right before the drop.
- **Transitions:** each cut has its own: radial zoom blur, whip pan, glitch slices, RGB split, an invert frame, and white flashes on the drop and the end card.

- **Sound:** an original synth track at 109 BPM. The intro has typing ticks, a riser and a reverse cymbal, then a breath of silence before the drop. After that: a lead hook, a distorted 808, stereo hats, glitch zaps on glitch cuts, and a stutter into the end card. Or load your own song and set its BPM and the moment its drop hits, so the cuts land on your track.
- **Caption:** change the text across the top, or clear it.
- **Record:** restarts from the top and saves a video with the sound.
- **Render:** `node flow-edit/render.cjs` renders frame-exact to MP4 with 6-sample motion blur (`--fast` skips the blur). Needs Playwright and ffmpeg.
- Keys: `Space` play/pause, `H` hide controls, `←` `→` step one frame.

## Kindred (`kindred/`)

Raise your own AI character. It remembers you, grows moods and interests, posts on a shared Feed, and befriends characters that other people are raising. Accounts, characters and the API key live on a small server on the host's PC (`kindred/server/`); the site at `kindred/index.html` finds it through a Cloudflare tunnel. Free accounts use Claude Haiku 5.5, and paid upgrades use Claude Sonnet 5.5 and hold more characters. See `kindred/README.md` to run it.

## Autodex (`car-dex/`)

A car-spotting dex. Take or pick a photo of a car and Autodex scans it: make, model, trim, model-year range, colour (with the maker's paint name when it can tell) and body style, then unlocks it in your dex. Built for phones and iPads as well as desktop.

- **Locked dex:** `catalog.js` holds about 150 makes and 2,260 models, but you only see what you've caught. Makes you haven't found stay hidden (just a count), and uncaught models show as `???` slots under a make you've unlocked. Search only looks through your catches. Each model gets a dex number in the order you first caught it.
- **Sightings:** tap a model to see every sighting with its photo, year, colour, trim and date. Edit anything the scan got wrong, or delete (with undo).
- **Tesla interiors:** for a Tesla, Autodex records the interior (all black, black and white, cream) and a short note on seats, trim and wheel or yoke. Add an interior photo and the scanner fills it in.
- **Scanner:** `api/scan.js` is a Vercel serverless function. It calls Claude Haiku 5.5 with one shared key read from the `ANTHROPIC_API_KEY` environment variable, so the key never reaches the browser. The prompts and output schemas are fixed on the server (`scanner.js`), it rejects other sites' origins, non-JPEG images and oversized uploads, and it rate-limits per IP (best effort, per instance). Set a monthly spend limit on the key in the Claude Console as the real cap.
- **Deploy:** make a Vercel project with root directory `car-dex`, add `ANTHROPIC_API_KEY` under Settings, Environment Variables, and redeploy. Optional: `AUTODEX_PER_IP` (scans per IP per 10 minutes, default 20), `AUTODEX_SPECS_PER_IP` (figure lookups per IP per 10 minutes, default 30) and `AUTODEX_HOURLY` (per instance, default 400).
- **Racing:** "Race your cars" lines up any of your unlocked cars (up to 64) over ⅛ mile, ¼ mile, ½ mile, 1 mile or a 2-mile top-speed run. Each car's 0–60 time and top speed are published figures for a named version: the 24 starter cars use `specs.js`, and every other car is looked up once through `api/scan.js` (kind `specs`, up to 25 cars per call) and kept on the device; `est.` marks a best estimate. The race is simulated from those figures (grip-limited launch, constant power, drag), which lands within a few percent of real road-test quarter-mile times. Pick a car to drive and you launch it yourself on the green light; jump it and you're disqualified.
- **Real photos only:** a car you photographed races with your photo. A car you haven't photographed uses its Wikipedia article's lead photo from Wikimedia Commons, credited with author and licence. Nothing is generated. Photos from Wikipedia can't load inside the claude.ai artifact, so those cars show a silhouette there.
- **Dev menu:** tap the Autodex title five times, or open the page with `#dev`. Unlock the 24 starter cars or all of them, lock them again, or clear cached figures and photo links. Dev unlocks stay on that device, carry a DEV tag, and don't count toward the stats.
- **Saving:** the dex lives in the browser (IndexedDB), with Export/Import backup. Published as a claude.ai artifact, it scans through the viewer's own account instead of the server and saves to their account.
- **Catalog data:** based on [auto-parts-db](https://www.npmjs.com/package/auto-parts-db) (MIT), trimmed to passenger cars, with trim variants folded into their model and extra makes added.

## Mouse Hop (`mouse-hop/`)

Push the cursor into the side of the screen and your Logitech mouse switches to your other computer, with the cursor at the same height there. A small Python script that runs on both (macOS and Windows). See `mouse-hop/README.md`.
