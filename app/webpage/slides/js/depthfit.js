// Copyright (c) 2026 Yu Chen. All rights reserved.
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

// Depth alignment, replayed: real iBims-1 frames with MoGe's raw prediction and every step of the benchmark's own
// full-resolution fit (assets/align: <frame>.jpg, <frame>.bin = GT then prediction as uint16 at 320 x 240,
// manifest.json with the scale, shift, Huber loss and AbsRel of each step). Raw prediction, least-squares start,
// then each Huber IRLS iteration; the maps, the prediction-vs-GT scatter and the curves follow the current step.

(function () {
    "use strict";
    const root = document.getElementById("depthfit");
    if (!root) return;
    const slide = root.closest(".slide");
    const ROOT = "assets/align/";
    const q = c => root.querySelector(c);
    const readout = slide.querySelector(".df-readout");

    // turbo (Mikhailov 2019, polynomial fit) and a dark-to-warm error map
    function turbo(x) {
        x = Math.min(1, Math.max(0, x));
        const r = 0.13572138 + x * (4.6153926 + x * (-42.66032258 + x * (132.13108234 + x * (-152.94239396 + x * 59.28637943))));
        const g = 0.09140261 + x * (2.19418839 + x * (4.84296658 + x * (-14.18503333 + x * (4.27729857 + x * 2.82956604))));
        const b = 0.1066733 + x * (12.64194608 + x * (-60.58204836 + x * (110.36276771 + x * (-89.90310912 + x * 27.34824973))));
        return [r, g, b].map(v => Math.round(255 * Math.min(1, Math.max(0, v))));
    }
    function heat(x) {
        x = Math.min(1, Math.max(0, x));
        return [Math.round(255 * Math.min(1, x * 1.7)), Math.round(255 * Math.max(0, x * 1.5 - 0.35)), Math.round(255 * (0.25 + 0.5 * Math.max(0, 0.4 - x)))];
    }
    function mulberry(seed) { return () => { seed = (seed + 0x6d2b79f5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
    const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))];

    let manifest = null, frames = [], fi = 0, playing = false, t0 = 0, raf = 0;

    async function load() {
        manifest = await (await fetch(ROOT + "manifest.json")).json();
        frames = await Promise.all(manifest.frames.map(async meta => {
            const [buffer, image] = await Promise.all([
                fetch(`${ROOT}${meta.name}.bin`).then(r => r.arrayBuffer()),
                new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = `${ROOT}${meta.name}.jpg`; }),
            ]);
            const n = meta.width * meta.height, view = new DataView(buffer);
            const gt = new Float32Array(n), pred = new Float32Array(n), valid = [];
            for (let i = 0; i < n; i++) {
                const g = view.getUint16(2 * i, true), p = view.getUint16(2 * (n + i), true);
                pred[i] = meta.predMin + p / 65535 * (meta.predMax - meta.predMin);
                if (g > 0) { gt[i] = (g - 1) / 65534 * meta.gtMax; valid.push(i); }
            }
            const gs = valid.map(i => gt[i]).sort((a, b) => a - b), ps = Array.from(pred).sort((a, b) => a - b);
            const rng = mulberry(7), sample = [];
            for (let k = 0; k < 2400; k++) sample.push(valid[Math.floor(rng() * valid.length)]);
            return { meta, image, gt, pred, valid, sample, range: [pct(gs, 0.02), pct(gs, 0.98)], prange: [pct(ps, 0.02), pct(ps, 0.98)],
                median: pct(gs, 0.5) };
        }));
    }

    // ---------------------------------------------------------------- drawing helpers
    function canvasCtx(c) {
        const r = devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
        if (c.width !== Math.round(w * r) || c.height !== Math.round(h * r)) { c.width = Math.round(w * r); c.height = Math.round(h * r); }
        const ctx = c.getContext("2d"); ctx.setTransform(r, 0, 0, r, 0, 0); return [ctx, w, h];
    }
    function drawMap(c, f, valueAt, color) {
        const { width: W, height: H } = f.meta, img = new ImageData(W, H);
        for (let i = 0; i < W * H; i++) {
            const v = valueAt(i), o = 4 * i;
            if (v === null) { const hatch = ((i % W) + Math.floor(i / W)) % 8 < 2; img.data.set(hatch ? [190, 190, 190, 255] : [235, 235, 235, 255], o); continue; }
            const [r, g, b] = color(v); img.data.set([r, g, b, 255], o);
        }
        const off = document.createElement("canvas"); off.width = W; off.height = H; off.getContext("2d").putImageData(img, 0, 0);
        const [ctx, w, h] = canvasCtx(c); ctx.imageSmoothingQuality = "high"; ctx.drawImage(off, 0, 0, w, h);
    }
    function axes(ctx, w, h, pad, xr, yr, xl, yl, title, value) {
        ctx.clearRect(0, 0, w, h);
        ctx.fillStyle = "#000"; ctx.font = "bold 22px 'Times New Roman'"; ctx.textAlign = "left"; ctx.fillText(title, pad.l, 24);
        if (value) { ctx.textAlign = "right"; ctx.fillText(value, w - 6, 24); }
        ctx.strokeStyle = "#000"; ctx.lineWidth = 1.2; ctx.beginPath();
        ctx.moveTo(pad.l, pad.t); ctx.lineTo(pad.l, h - pad.b); ctx.lineTo(w - pad.r, h - pad.b); ctx.stroke();
        ctx.font = "18px 'Times New Roman'"; ctx.textAlign = "center"; ctx.fillText(xl, (pad.l + w - pad.r) / 2, h - 6);
        ctx.save(); ctx.translate(16, (pad.t + h - pad.b) / 2); ctx.rotate(-Math.PI / 2); ctx.fillText(yl, 0, 0); ctx.restore();
        const X = v => pad.l + (v - xr[0]) / (xr[1] - xr[0]) * (w - pad.l - pad.r);
        const Y = v => h - pad.b - (v - yr[0]) / (yr[1] - yr[0]) * (h - pad.t - pad.b);
        return [X, Y];
    }

    // ---------------------------------------------------------------- one frame of the replay
    // phase: -1 raw prediction, k >= 0 manifest step k (0 = least-squares start)
    function render(f, phase) {
        const steps = f.meta.steps, s = phase >= 0 ? steps[phase] : null, d = 0.05;
        drawMap(q(".df-gt"), f, i => (f.gt[i] > 0 ? f.gt[i] : null), v => turbo(1 - (v - f.range[0]) / (f.range[1] - f.range[0])));
        drawMap(q(".df-pred"), f, i => f.pred[i], v => turbo(1 - (v - f.prange[0]) / (f.prange[1] - f.prange[0])));
        drawMap(q(".df-err"), f, i => {
            if (!(f.gt[i] > 0)) return null;
            if (!s) return 1;
            return Math.abs(s.scale * f.pred[i] + s.shift - f.gt[i]) / f.gt[i] / 0.25;
        }, v => (s ? heat(v) : [60, 60, 60]));
        // scatter: prediction (model units) vs GT (m), the fitted line, down-weighted pixels
        {
            const [ctx, w, h] = canvasCtx(q(".df-scatter")), pad = { l: 46, r: 12, t: 36, b: 40 };
            const xr = [f.prange[0], f.prange[1]], yr = [0, f.range[1] * 1.05];
            const [X, Y] = axes(ctx, w, h, pad, xr, yr, "prediction (model units)", "GT depth (m)", "Prediction vs. GT",
                s ? `${phase === 0 ? "least squares" : `IRLS ${phase}`}` : "raw");
            for (const i of f.sample) {
                const r = s ? (s.scale * f.pred[i] + s.shift - f.gt[i]) / f.median : 0;
                ctx.fillStyle = s && Math.abs(r) > d ? "rgba(224,69,123,0.8)" : "rgba(67,97,238,0.4)";
                ctx.fillRect(X(f.pred[i]) - 1.5, Y(f.gt[i]) - 1.5, 3, 3);
            }
            const line = (st, style, dash) => {
                ctx.strokeStyle = style; ctx.lineWidth = 2.5; ctx.setLineDash(dash); ctx.beginPath();
                ctx.moveTo(X(xr[0]), Y(st.scale * xr[0] + st.shift)); ctx.lineTo(X(xr[1]), Y(st.scale * xr[1] + st.shift)); ctx.stroke(); ctx.setLineDash([]);
            };
            ctx.save(); ctx.beginPath(); ctx.rect(pad.l, pad.t, w - pad.l - pad.r, h - pad.t - pad.b); ctx.clip();
            if (s && phase > 0) line(steps[0], "#7f7f7f", [8, 6]);
            if (s) line(s, "#4361ee", []);
            ctx.restore();
        }
        const curve = (cls, key, title, fmt, scale) => {
            const [ctx, w, h] = canvasCtx(q(cls)), pad = { l: 56, r: 12, t: 36, b: 40 };
            const vals = steps.map(st => st[key] * scale), hi = Math.max(...vals) * 1.1;
            const [X, Y] = axes(ctx, w, h, pad, [0, Math.max(1, steps.length - 1)], [0, hi], "IRLS iteration", "", title, s ? fmt(s[key] * scale) : "–");
            ctx.strokeStyle = "#bfbfbf"; ctx.lineWidth = 2; ctx.beginPath(); vals.forEach((v, k) => (k ? ctx.lineTo(X(k), Y(v)) : ctx.moveTo(X(k), Y(v)))); ctx.stroke();
            if (s) {
                ctx.strokeStyle = "#4361ee"; ctx.lineWidth = 3; ctx.beginPath();
                vals.slice(0, phase + 1).forEach((v, k) => (k ? ctx.lineTo(X(k), Y(v)) : ctx.moveTo(X(k), Y(v)))); ctx.stroke();
                ctx.fillStyle = "#4361ee"; ctx.beginPath(); ctx.arc(X(phase), Y(vals[phase]), 6, 0, 7); ctx.fill();
            }
            ctx.fillStyle = "#000"; ctx.font = "16px 'Times New Roman'"; ctx.textAlign = "right";
            ctx.fillText(fmt(hi / 1.1), pad.l - 4, Y(hi / 1.1) + 5); ctx.fillText("0", pad.l - 4, Y(0) + 5);
        };
        curve(".df-loss", "loss", "Huber loss", v => v.toFixed(4), 1);
        curve(".df-absrel", "absRel", "AbsRel", v => `${v.toFixed(2)}%`, 100);
        const [ctx, w, h] = canvasCtx(q(".df-rgb")); ctx.drawImage(f.image, 0, 0, w, h);
        readout.innerHTML = s
            ? `<b>${phase === 0 ? "Least-squares start" : `Huber IRLS, iteration ${phase}${phase === steps.length - 1 ? " (converged)" : ""}`}</b> · scale ${s.scale.toFixed(3)} · shift ${s.shift.toFixed(3)} m · AbsRel <b>${(100 * s.absRel).toFixed(2)}%</b> · <span style="color:#e0457b">■</span> pixels with Huber weight &lt; 1`
            : `<b>Raw prediction</b>: depth up to an unknown scale and shift · ${f.meta.name.replace("_", " ")} · ${f.meta.fitPixels.toLocaleString("en-US")} GT pixels`;
    }

    function phaseAt(f, t) {   // raw 1.6 s, then 1.2 s per step (least squares, IRLS ...), hold 3 s
        if (t < 1.6) return -1;
        let k = Math.floor((t - 1.6) / 1.2);
        return Math.min(f.meta.steps.length - 1, k);
    }
    let lastPhase = null;
    function tick(now) {
        if (!playing) return;
        raf = requestAnimationFrame(tick);
        const f = frames[fi], t = (now - t0) / 1000, total = 1.6 + 1.2 * f.meta.steps.length + 3;
        if (t > total) { fi = (fi + 1) % frames.length; t0 = now; lastPhase = null; return; }
        const phase = phaseAt(f, t);
        if (phase !== lastPhase) { lastPhase = phase; render(f, phase); }
    }
    const ready = load().catch(error => { readout.textContent = `Could not load the depth fit (${error.message}).`; });
    slide.addEventListener("slideenter", () => ready.then(() => {
        if (!frames.length) return;
        playing = true; t0 = performance.now(); lastPhase = null; cancelAnimationFrame(raf); raf = requestAnimationFrame(tick);
    }));
    slide.addEventListener("slideleave", () => { playing = false; cancelAnimationFrame(raf); });
    // a still for the overview and for print: the converged fit of the first frame
    ready.then(() => { if (frames.length && !playing) render(frames[0], frames[0].meta.steps.length - 1); });
})();
