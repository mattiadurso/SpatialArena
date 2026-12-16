# SpatialArena talk

A 39-slide web presentation of the paper, laid out like the author's thesis-defense deck: 16:10 slides (a 1440 x 900
canvas, 2 px per pt of the 720 x 450 pt PowerPoint page), a centered Arial Bold title (27.8 pt) with a Calibri Light
subtitle (24 pt) whose keywords carry the part colors, paper figures and tables with Times labels, a "key
challenges" box, a Part #1/#2/#3 overview that dims the other parts, a plain "Results"
divider, references bottom left and page numbers bottom right (every slide but the title).

Colors follow the title page (the dashboard's palette): the blue -> indigo -> pink gradient (#4361ee, #3f37c9, #f72585)
for boxes, bullets, highlights and the active controls; parts #1 / #2 / #3 in blue, violet (#7c3aed) and pink; rose
(#e0457b) for failures; ink #1f2430 / #3b4252 on white with faint blue and pink corner tints. The tokens are at the top of
`css/deck.css`. The title slide is the dashboard's first page: the live York Minster LiDAR map (`js/hero.js`, ported
from `js/home_scene.js`, `assets/scene`), drag to orbit. The trajectory-alignment slide runs the dashboard's 3D demo
(`js/trajdemo.js` and `css/trajdemo.css`, ported from `js/home_align.js` and `css/home.css`).

**Self-contained**: every figure, font (Lato, OFL, standing in for Calibri Light), library (three.js 0.160, MathJax
3.2.2) and data file is in this folder; nothing is loaded from the dashboard or the network. Serve the folder over HTTP
and open it (browsers do not run ES modules or `fetch` from `file://`):

```bash
cd slides && python3 -m http.server 8000      # then http://localhost:8000/
```

The folder can be copied anywhere (a USB stick, a laptop without the repo).

## Presenting

| Key | Action |
|---|---|
| → · PageDown · Space · ↓ | next build step, then next slide |
| ← · PageUp · ↑ | previous build step, then previous slide (shown fully built) |
| Home / End | first / last slide |
| O | overview of all slides (click one to jump, Esc leaves) |
| L | laser pointer |
| F | fullscreen |
| B or . | blank screen |
| C | captions: the current build step's speaker note at the bottom of the screen (`?captions=1` starts with them on) |
| P | presenter window |

The controls (bottom right) and side dots (right edge) appear when the mouse moves. `#n` in the URL opens slide n.
`?anon=1` hides the authors and lab for double-blind showings. The PDF button prints one 16:10 page per slide with every
build shown (Chrome: Save as PDF, margins none, background graphics on).

## The 2.5-minute version

`short.html` is the same talk in 7 slides for a 2.5-minute slot: title, why published numbers cannot be compared,
SpatialArena's three parts, the Spatial Arena dataset, the leaderboard, the three findings and the takeaways. Its
script is about 320 words (2:15 at a normal pace, 2:30 with the clicks); captions (C) and the presenter view (P) work
as below, and the presenter's timer shows the 2:30 target (`<meta name="talk-duration">`) and turns pink when over. It
shares this folder's css, js, figures and fonts, so it needs no copy of its own. Each deck file has its own sync
channel: the full talk and the short one can be open at once without driving each other.

## Speaker notes and presenter view

Every slide ends with an `<aside class="notes">`, the spoken script (about 20–25 min for the whole talk). Each
`<p data-at="n">` belongs to build step n (no `data-at`: on entering the slide), so the notes follow the clicks. They
never appear on the slide or in the PDF; edit them next to the slide they describe.

**P** (or the P button) opens `presenter.html` in its own window: the current slide at the current build step, the next
slide fully built (with the number of builds still left on this one), the notes with the current step's paragraph
highlighted, the slide and build counter, an elapsed timer and the clock. The two windows stay in sync both ways over a `BroadcastChannel`; in the
presenter window → / Space / ← / Home / End navigate, a number + Enter jumps to a slide, C and B toggle captions and
the blank screen on the projector, T pauses and R resets the timer, + / − resize the notes. Opened on its own (no slides
window), the presenter view navigates by itself for rehearsal and offers "Open slides window". Like the rest of the
deck it needs the folder served over HTTP.

**Two screens.** Set the displays to *extend*, not mirror (macOS: System Settings → Displays), or the presenter view
shows on the projector too. In Chrome or Edge, P then does the placement: the first time the browser asks to "manage
windows on all your displays" (allow it); the slides go full screen on the other screen and the presenter window
fills this one (if the permission prompt took too long, press P again). In Safari or Firefox, drag the slides window
onto the projector and press F there. "Open slides window" in the presenter view also opens it on the other screen;
one click there makes it full screen. Captions are off whenever presenter mode starts and are never remembered
between loads (C or `?captions=1` turns them on for the audience on purpose).

Slides move by flying through depth (the old slide passes the camera, the next arrives from behind, a faint star field
warps and a light sweep crosses); a key pressed mid-flight finishes the move at once.

## Live slides

- **LiDAR maps and trajectories** (`js/capture.js`): two Spatial Arena SLAM sequences, each frame's LiDAR depth fused
  along the GT poses (`assets/capture`, from `scripts/visualization/export_home_capture_maps.py`); drag to orbit,
  double-click to follow the rig again.
- **Depth alignment** (`js/depthfit.js`): the benchmark's own Huber IRLS fit of real iBims-1 frames, step by step
  (`assets/align`).
- **Trajectory alignment** (`js/trajdemo.js`, the dashboard's 3D demo): every RANSAC sample, the inlier refit and each
  Cauchy IRLS iteration of the alignment study's cases (`assets/align/trajectory`), with Umeyama and R-DAGSfM for
  comparison; pills pick the scenario. `js/trajfit.js` draws the 2D Umeyama figure and the part-box thumbnails.
- **Sparse and dense depth**: three Spatial Arena video-depth clips (`assets/media`).

They animate only while their slide is shown.

## Sources

Numbers, tables and figures are the paper's (`figs/` are crops of its Figures 1–6 at 300 dpi; Tables 1–4 are
retyped). The leaderboard slide is the top 12 of Table 3. Edit slides directly in `index.html` (one `<section class="slide">` each; `data-s="n"` makes an
element appear at the n-th press).
