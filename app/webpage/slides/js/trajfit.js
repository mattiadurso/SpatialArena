// Copyright (c) 2026 Yu Chen. All rights reserved.
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

// Trajectory figures from the alignment study (assets/align/trajectory/<scenario>_<k>.json, recorded from the SLAM
// evaluator's own estimator), drawn top-down on the GT's principal plane: the part-box thumbnails (.traj-thumb, the
// tracking-jump case after the fit) and the "Umeyama hides failures" figure (.traj-umeyama, the outlier case). The
// step-by-step replay is the dashboard's 3D demo (js/trajdemo.js).

(function () {
    "use strict";
    const ROOT = "assets/align/trajectory/";
    const cache = {};
    const loadCase = name => (cache[name] ||= fetch(ROOT + name).then(r => r.json()));

    // ---------------------------------------------------------------- similarity transforms (scipy quaternion order)
    const quatToMat = ([x, y, z, w]) => [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
        2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
    function apply(sim, p) {
        const R = quatToMat(sim.q), s = sim.s;
        return [s * (R[0] * p[0] + R[1] * p[1] + R[2] * p[2]) + sim.t[0], s * (R[3] * p[0] + R[4] * p[1] + R[5] * p[2]) + sim.t[1],
            s * (R[6] * p[0] + R[7] * p[1] + R[8] * p[2]) + sim.t[2]];
    }

    // the GT's principal plane: project every point on its two main axes
    function planeOf(points) {
        const n = points.length, c = [0, 1, 2].map(j => points.reduce((s, p) => s + p[j], 0) / n);
        const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
        points.forEach(p => { for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i][j] += (p[i] - c[i]) * (p[j] - c[j]); });
        const power = (M, skip) => {   // dominant eigenvector, deflated against "skip"
            let v = skip ? [skip[1], -skip[0], 0.3] : [1, 0.5, 0.2];
            for (let it = 0; it < 60; it++) {
                let w = M.map(r => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
                if (skip) { const d = w[0] * skip[0] + w[1] * skip[1] + w[2] * skip[2]; w = w.map((x, i) => x - d * skip[i]); }
                const nn = Math.hypot(...w) || 1; v = w.map(x => x / nn);
            }
            return v;
        };
        const a = power(C), b = power(C, a);
        return p => [(p[0] - c[0]) * a[0] + (p[1] - c[1]) * a[1] + (p[2] - c[2]) * a[2], (p[0] - c[0]) * b[0] + (p[1] - c[1]) * b[1] + (p[2] - c[2]) * b[2]];
    }

    function canvasCtx(c) {
        const r = devicePixelRatio || 1, w = c.clientWidth || c.width, h = c.clientHeight || c.height;
        if (c.clientWidth && (c.width !== Math.round(w * r) || c.height !== Math.round(h * r))) { c.width = Math.round(w * r); c.height = Math.round(h * r); }
        const ctx = c.getContext("2d"); ctx.setTransform(c.clientWidth ? r : 1, 0, 0, c.clientWidth ? r : 1, 0, 0); return [ctx, w, h];
    }

    // draw: GT path (black), a predicted path under "sim" (purple, outliers red), optional Umeyama (gray dashed)
    function draw(canvas, data, view, { sim, mask, weights, umeyama, pair, errors = true, label }) {
        const [ctx, w, h] = canvasCtx(canvas);
        ctx.clearRect(0, 0, w, h);
        const gt = data.gt.c.map(view.project);
        const pr = sim ? data.pred.c.map(p => view.project(apply(sim, p))) : null;
        const um = umeyama ? data.pred.c.map(p => view.project(apply(umeyama, p))) : null;
        const [X, Y] = view.toScreen(w, h);
        const path = (pts, style, width, dash = []) => {
            ctx.strokeStyle = style; ctx.lineWidth = width; ctx.setLineDash(dash); ctx.beginPath();
            pts.forEach((p, i) => (i ? ctx.lineTo(X(p[0]), Y(p[1])) : ctx.moveTo(X(p[0]), Y(p[1])))); ctx.stroke(); ctx.setLineDash([]);
        };
        path(gt, "#000", 2.6);
        gt.forEach(p => { ctx.fillStyle = "#000"; ctx.fillRect(X(p[0]) - 2, Y(p[1]) - 2, 4, 4); });
        if (um) path(um, "#a6a6a6", 2.4, [9, 7]);
        if (pr) {
            if (errors) { ctx.strokeStyle = "rgba(67,97,238,0.16)"; ctx.lineWidth = 1; pr.forEach((p, i) => { ctx.beginPath(); ctx.moveTo(X(p[0]), Y(p[1])); ctx.lineTo(X(gt[i][0]), Y(gt[i][1])); ctx.stroke(); }); }
            path(pr, "rgba(67,97,238,0.55)", 1.6);
            pr.forEach((p, i) => {
                const out = mask ? !mask[i] : weights ? weights[i] < 0.5 : false;
                ctx.fillStyle = out ? "#e0457b" : "#4361ee";
                ctx.beginPath(); ctx.arc(X(p[0]), Y(p[1]), out ? 4.5 : 3.4, 0, 7); ctx.fill();
            });
            if (pair) pair.forEach(i => { ctx.strokeStyle = "#e8930c"; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(X(pr[i][0]), Y(pr[i][1]), 11, 0, 7); ctx.stroke(); });
        }
        if (label) { ctx.fillStyle = "#000"; ctx.font = "bold 22px 'Times New Roman'"; ctx.textAlign = "left"; ctx.fillText(label, 14, 28); }
    }
    function makeView(data, sims, pad = 0.1) {
        const project = planeOf(data.gt.c);
        const pts = data.gt.c.map(project);
        sims.forEach(sim => data.pred.c.forEach(p => pts.push(project(apply(sim, p)))));
        const xs = pts.map(p => p[0]).sort((a, b) => a - b), ys = pts.map(p => p[1]).sort((a, b) => a - b);
        const q = (a, f) => a[Math.floor(f * (a.length - 1))];
        const bx = [q(xs, 0.02), q(xs, 0.98)], by = [q(ys, 0.02), q(ys, 0.98)];
        return {
            project,
            toScreen(w, h) {
                const sx = (bx[1] - bx[0]) * (1 + 2 * pad) || 1, sy = (by[1] - by[0]) * (1 + 2 * pad) || 1, k = Math.min(w / sx, h / sy);
                const cx = (bx[0] + bx[1]) / 2, cy = (by[0] + by[1]) / 2;
                return [x => w / 2 + (x - cx) * k, y => h / 2 - (y - cy) * k];
            },
        };
    }

    // ---------------------------------------------------------------- part-box thumbnails and the Umeyama figure
    loadCase("jump_0.json").then(d => {
        const sim = d.final?.sim || d.irls.at(-1).sim, view = makeView(d, [sim], 0.08);
        document.querySelectorAll("canvas.traj-thumb").forEach(c => draw(c, d, view, { sim, umeyama: d.umeyama.sim, weights: d.irls.at(-1).weights, errors: false }));
    });
    loadCase("outliers_0.json").then(data => {
        const fig = document.querySelector("canvas.traj-umeyama");
        if (fig) {
            const v2 = makeView(data, [data.umeyama.sim], 0.12);
            const render = () => draw(fig, data, v2, { sim: data.umeyama.sim, label: "GT (black) and Umeyama-aligned prediction (blue)" });
            render(); fig.closest(".slide").addEventListener("slideenter", render);
            const note = document.querySelector(".traj-umeyama-note");
            if (note) note.innerHTML = `${data.source}, 45% outlier frames: Umeyama reports <b>${(data.umeyama.stats.ateRatio * 100).toFixed(0)}%</b> of the true ATE, rotation off by <b>${data.umeyama.stats.rotErr.toFixed(0)}°</b>`;
        }
    });
})();
