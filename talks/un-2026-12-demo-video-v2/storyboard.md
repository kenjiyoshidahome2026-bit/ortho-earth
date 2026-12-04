# The Earth Is Round: live demo video v2 (unmap-equaltiles)

For the UN Open GIS Initiative Monthly (2026-12-09, 23:00 JST). Plays right after slide 9 "One working answer: ortho-earth" (deck: 12 slides). Slide 10 "Leaving the plane does not mean rewriting everything" follows; its note opens "So that is the round Earth, from a street to the solar system."

About 3:00, silent. Everything on screen is English: captions, the app's UI (`?lang=en`) and place names (`?names=en`). Colours and type match the slides (ink #0E1A2B, paper #F4F1EA, orange #E8743B; Space Grotesk + Inter). Every map shot carries the UN boundary disclaimer bottom right, as on slide 9.

Recorded live in `www.ortho-earth.com/unmap-equaltiles/` (experimental EqualTiles viewer) on the Mac mini, Chrome, real GPU (WebGPU), 1920×1080.

| Time | Scene | Picture | Captions |
|---|---|---|---|
| 0:00–0:06 | Title | Ink card: "Live demo" / "ortho-earth · EqualTiles (experimental)" | (none) |
| 0:06–0:16 | Four views | Kenji's still (slide-4views-square-en.png): Mercator, Equal Earth, HEALPix 12 faces, Globe, with the same 12 face outlines in each | 1 |
| 0:16–0:50 | 1 Globe ⇄ Equal Earth | Whole globe over Africa, slow turn → Equal Earth button: the globe unfolds into the flat map → pan (slide) and zoom in on a region, zoom back out → close: it folds back to the same view → turn to the Pacific, right-click "Equal Earth centered here" → back to the globe | 2–6 |
| 0:50–1:25 | 2 The poles | Fly up over the North Pole (looking straight down) → down to Longyearbyen, Svalbard, 78°N, street level → across to Antarctica → McMurdo Station, 78°S | 7–9 |
| 1:25–2:10 | 3 Save an area | Data → Choose cells on map → order-6 HEALPix cells → 3×3 around Nairobi → size estimate (407 MB, incl. a one-time 308 MB world overview) → Save (2.5 min of progress fast-forwarded ×20) → reload offline (`?online=0`) → the saved cells draw → search "Nairobi" and fly there | 10–13 |
| 2:10–2:52 | 4 Street to Solar System | UN Headquarters, New York, tilted with buildings → one continuous zoom out: city, continent, planet, the Moon's orbit, the planets, the whole Solar System | 14–17 |
| 2:52–3:00 | End | Ink card: "The Earth is round." / "From a street to the Solar System, one model." | (none) |

## Shots to record (raw, no captions)

1920×1080, no browser chrome, 30 fps. Each shot 2–3 s longer than its slot so it can be trimmed. URL base: `https://www.ortho-earth.com/unmap-equaltiles/?lang=en&names=en&status=0` (+ `debug=1` when scripting the camera through `window.__map`).

- **r1-equal.mp4 (~48 s)**: `#2/10/20`. Slow rotation 6 s, click the Equal Earth button, wait for the morph, pan ~4 s, zoom in to a region and back out ~6 s, close, wait for the fold-back, rotate to the Pacific (lon ~170), right-click → "Equal Earth centered here", hold 5 s, close.
- **r2-poles.mp4 (~38 s)**: flyTo the North Pole (lat 90, zoom ~2.5), hold 4 s, flyTo Longyearbyen 78.223, 15.646 zoom 15, pitch ~50, hold 4 s, flyTo McMurdo Station −77.846, 166.676 zoom 15, pitch ~50, hold 4 s.
- **r3-save.mp4 (~70 s raw; save progress gets sped up)**: clean browser profile (no saved areas). Fly to Nairobi −1.29, 36.82 zoom ~6. Data → "Choose cells on map", choose 3×3 at Nairobi, show the size estimate 3 s, Save, record the whole progress. Then reload the same profile with `&online=0`; show the cells drawing near Nairobi; type "Nairobi" in the search box and fly there.
- **r4-solar.mp4 (~45 s)**: start at UN HQ 40.7489, −73.9680, zoom 17, pitch 60, bearing ~30 with buildings; hold 3 s; one continuous zoom out to zoom −16 (Solar System) over ~35 s, easing so each realm is readable (city, globe, Moon's orbit around zoom −3 to −5, planets, Solar System); hold 4 s at the end.

## As cut (2026-12-04)

Raw clips on branch `claude/demo-v2-clips` (talks/un-2026-12-demo-video-v2/clips/). Cut points per scene are `segs` in `timeline.json` ([clip start, clip end, speed]). Assembled with `compose.py` (overlays from `overlays.cjs`) on branch `claude/project-thread-uduofv`. The fast clock in the zoomed-out part of r4 is masked.

## Re-recorded 2026-12-04 (MacBook Pro)

Shots re-taken on the MacBook Pro with a fixed-step virtual clock (1/30 s per frame), after the blank-tile fix (PR #1327) went live. Scene 1 now adds statistics on Equal Earth: Human Development Index (UNDP) with country tooltips (Niger, Norway, India), then Population (UN Population Division); the Pacific-centred part was dropped to keep 3:00. Watermark "ortho-earth.com" top left throughout; "Kenji Yoshida" on the title and end cards. Times: title 0–6, four views 6–16, ① 16–64, ② 64–94, ③ 94–136, ④ 136–172, end 172–180.
