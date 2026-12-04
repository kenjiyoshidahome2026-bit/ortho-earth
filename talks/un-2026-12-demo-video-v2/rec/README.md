# Recording kit: UN demo video v2 clips (r1–r4)

These scripts record the four raw clips from the live app with Playwright driving Google Chrome (WebGPU). The output is
1920×1080, 30 fps, H.264. Copy this folder to the recording machine (for example the MacBook Pro), install, and run one
command per shot.

## Prerequisites

- macOS with **Google Chrome** installed (stable channel). Playwright drives this Chrome (`channel: "chrome"`), so there is
  no `npx playwright install` step.
- **Node 22** (the repository's `.node-version`). Node 20 also works.
- Network access to `www.ortho-earth.com` and `api.ortho-earth.com`.
- The fix for the blank-tile bug (`claude/fix-demo-bugs`, failed HEALPix tiles are retried and keep the old picture
  meanwhile) must be **deployed** before recording, because the clips record the live site.

```bash
cd talks/un-2026-12-demo-video-v2/rec
npm i
```

`npm i` installs `playwright` (the library only) and `ffmpeg-static` (an ffmpeg binary for encoding).

## One command per shot

| shot | command | how | length | content |
|---|---|---|---|---|
| r1 | `node r1-equal.mjs` | virtual clock | ~90 s | globe → Equal Earth → pan → zoom into East Africa and back to the whole world → Choropleth **Human Development Index** (UNDP) + hover Niger, Norway, India → **Population** (UN) with legend, hold 4 s → none → back to the globe → Pacific → right-click "Equal Earth centered here" → hold 3 s → back |
| r2 | `node step-shots.mjs r2` | frame-stepped camera | 39 s | globe → North Pole → Longyearbyen z15 → McMurdo z15 |
| r3 | `node r3-save.mjs` | virtual clock | ~90 s | Nairobi → Data → Choose cells → 3×3 → estimate → Save (×4 time-lapse) → "Cells saved" → offline reload → zoom → search "Nairobi" |
| r4 | `node step-shots.mjs r4` | frame-stepped camera | 45 s | UN HQ 3D → continuous zoom-out to the whole Solar System, with a slow westward orbit from t=12 s so the stars turn |

Add `test` to any command for a short dry run, written to `out/check/`:
- r1 stops after the statistics part.
- r3 stops at the estimate, before saving.
- r2 and r4 record the first 8 s only.

Output:
- `out/<clip>.mp4` and three full-size stills `out/<clip>-01..03.png` per clip.
- The frames stay in `frames/<shot>/`, so you can re-encode a clip without recording it again.
- `out/`, `frames/` and `profile-r3/` are git-ignored. Copy the finished clips to `../clips/`.

The slide still of the globe (`../assets/eqt-globe-1800.png`, plus a transparent version) is made like this:

```bash
node globe-still.mjs out/eqt-globe-1800.png
```

```bash
node alpha.mjs out/eqt-globe-1800.png out/eqt-globe-1800-alpha.png
```

## Why the clips are smooth now

The first takes used the CDP screencast for the interactive shots, so the clips stuttered whenever Chrome delivered
frames late. Now every output frame is one screenshot, taken at a known point in time:

- **Interactive shots (r1, r3) use a virtual clock.** `lib.mjs` `VirtualRec` installs Playwright's fake clock, which
  covers `Date`, `performance.now`, timers and `requestAnimationFrame`. Each frame then does three things:
  1. It applies that frame's input: pointer position, button, wheel or key.
  2. It advances the page clock by exactly 1/30 s.
  3. It takes a screenshot.

  The app's animations (morph, flights, inertia, fades) advance one frame per output frame, however slow the machine
  is. CSS transitions follow the same pace through the DevTools animation playback rate.
- **Camera-only shots (r2, r4) are frame-stepped.** The camera pose is a function of time (`jumpTo` per frame). Before
  each capture the script waits up to 6 s for the tiles to load, so the frames show full detail.

Recording therefore takes longer than the clip.
- `RATE` (default `0.25`) sets the real time per frame: 133 ms at 30 fps. A 90 s clip takes about 6 minutes.
- The log prints the real ms per frame. On a fast machine you can raise `RATE`, e.g. `RATE=0.5 node r1-equal.mjs`.
- `FPS=60` records at 60 fps.

## Known caveats

- **On-screen clock.** In r2 and r4 the on-screen clock runs faster than real time; in r1 and r3 it runs at clip time.
  The yellow ring marks clicks, and the arrow is a cursor drawn into the page (screenshots do not show the OS cursor).
- **Small screens.** The window asks for 1920×1200. On a smaller screen, such as a MacBook's built-in display, the
  window is clipped. Capture is unaffected because the page renders to a 1920×1080 emulated viewport, but use an
  external display if Chrome misbehaves.
- **r1 hover positions are computed.** The three countries are placed from the Equal Earth readout (meridian and zoom,
  bottom-left of the map), so the pan and zoom can vary a little. The East Africa zoom point is `ZX=490 ZY=610`; adjust
  it if the pan lands elsewhere.
- **r3 needs time and storage.** It downloads about 407 MB (308 MB of that is the one-time world overview) into a fresh
  profile (`profile-r3/`). The save plays ×4 faster (`LAPSE=4`); trim it further in the edit if needed.
- **Network runs in real time.** Only the page clock is virtual. Tiles can therefore look as if they arrive faster
  than they would live, never slower. A request that fails on the live site is retried by the app with backoff, and
  the old picture stays meanwhile (after the fix).
- **Warm-up.** Each script opens the page and warms the caches it needs (Equal Earth, statistics data, target areas)
  before recording. That part is not in the clip.
- **Browser windows.** Don't use the mouse or keyboard on the recording window while a script runs.
