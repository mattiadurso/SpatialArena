// Copyright (c) 2026 Yu Chen. All rights reserved.
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

// Spatial Arena LiDAR maps and camera trajectories, replayed (assets/capture, written by SpatialArena's
// scripts/visualization/export_home_capture_maps.py): each frame's LiDAR depth fused along the GT poses, the points
// stored in the order of the frame that first saw them, so frame f draws a prefix of them. The camera follows the rig,
// then orbits the finished map before the next sequence. Drag orbits (and stops following); renders only while its
// slide is shown.

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const ROOT = "assets/capture/";
const WALK_SECONDS = 24, OVERVIEW_SECONDS = 6, GLOW_FRAMES = 14, PAST_EVERY = 30;
const COLORS = { path: 0x4361ee, cur: 0xf72585, glow: new THREE.Color(0xe8930c) };

const root = document.getElementById("capture");
if (root) start(root);

async function start(root) {
    const slide = root.closest(".slide");
    const q = c => root.querySelector(c) || slide.querySelector(c);
    const canvas = q(".capture-canvas");
    const manifest = await (await fetch(ROOT + "manifest.json")).json();
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    renderer.setClearColor(0xffffff, 0);
    const scene3 = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 3000);
    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true; controls.dampingFactor = 0.08;
    canvas.addEventListener("wheel", e => { if (!e.ctrlKey && !e.metaKey) e.stopImmediatePropagation(); }, { capture: true });
    const state = { index: 0, data: null, frame: 0, phase: "walk", phaseT: 0, follow: true, active: false, last: null, orbit: 0.6, cache: {} };
    controls.addEventListener("start", () => { state.follow = false; });
    canvas.addEventListener("dblclick", () => { state.follow = true; });

    const mats = {
        path: new THREE.MeshBasicMaterial({ color: COLORS.path }),
        pathAll: new THREE.LineBasicMaterial({ color: COLORS.path, transparent: true, opacity: 0.25 }),
        past: new THREE.LineBasicMaterial({ color: COLORS.path, transparent: true, opacity: 0.7 }),
        cur: new THREE.LineBasicMaterial({ color: COLORS.cur }),
        curFill: new THREE.MeshBasicMaterial({ color: COLORS.cur, transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false }),
    };
    function frustum(fovY, aspect) {
        const h = Math.tan(THREE.MathUtils.degToRad(fovY / 2)), w = h * aspect, c = [[-w, -h, 1], [w, -h, 1], [w, h, 1], [-w, h, 1]];
        const lines = [], fill = [];
        c.forEach((p, i) => { lines.push(0, 0, 0, ...p, ...p, ...c[(i + 1) % 4]); fill.push(0, 0, 0, ...p, ...c[(i + 1) % 4]); });
        return [new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(lines, 3)),
            new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(fill, 3))];
    }
    const M = new THREE.Matrix4();
    function place(object, p, size) {
        M.set(p[3] * size, p[4] * size, p[5] * size, p[0], p[6] * size, p[7] * size, p[8] * size, p[1], p[9] * size, p[10] * size, p[11] * size, p[2], 0, 0, 0, 1);
        object.matrix.copy(M); object.matrixWorldNeedsUpdate = true;
    }
    function parse(buffer) {
        const v = new DataView(buffer), count = v.getUint32(4, true), frames = v.getUint32(8, true);
        const lo = [0, 1, 2].map(i => v.getFloat32(12 + 4 * i, true)), span = [0, 1, 2].map(i => v.getFloat32(24 + 4 * i, true));
        const at = 36 + 52 * frames;
        return { count, frames, lo, span, ends: new Uint32Array(buffer, 36, frames), poses: new Float32Array(buffer, 36 + 4 * frames, frames * 12),
            xyz: new Uint16Array(buffer, at, count * 3), rgb: new Uint8Array(buffer, at + 6 * count, count * 3) };
    }
    function build(meta, sac, sprites) {
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(sac.xyz, 3, true));
        g.setAttribute("color", new THREE.BufferAttribute(sac.rgb, 3, true));
        const material = new THREE.ShaderMaterial({
            vertexColors: true,
            uniforms: { uLo: { value: new THREE.Vector3(...sac.lo) }, uSpan: { value: new THREE.Vector3(...sac.span) }, uScale: { value: 500 },
                uSize: { value: 0.05 }, uRecent: { value: 0 }, uEnd: { value: 0 }, uGlow: { value: COLORS.glow } },
            vertexShader: `uniform vec3 uLo, uSpan; uniform float uScale, uSize, uRecent, uEnd; varying vec3 vColor; varying float vGlow;
                void main() { vec4 mv = modelViewMatrix * vec4(uLo + position * uSpan, 1.0); gl_Position = projectionMatrix * mv;
                  float i = float(gl_VertexID); vGlow = i >= uRecent ? clamp((i - uRecent) / max(uEnd - uRecent, 1.0), 0.0, 1.0) : 0.0;
                  vColor = color; gl_PointSize = clamp(uSize * uScale / -mv.z, 1.0, 5.0) * (1.0 + 0.7 * vGlow); }`,
            fragmentShader: `uniform vec3 uGlow; varying vec3 vColor; varying float vGlow;
                void main() { vec2 d = gl_PointCoord - 0.5; if (dot(d, d) > 0.25) discard; gl_FragColor = vec4(mix(vColor, uGlow, 0.85 * vGlow), 1.0); }`,
        });
        const points = new THREE.Points(g, material); points.frustumCulled = false;
        const group = new THREE.Group(); group.add(points);
        const pose = f => sac.poses.subarray(12 * f, 12 * f + 12);
        const centers = Array.from({ length: sac.frames }, (_, f) => new THREE.Vector3(...pose(f).subarray(0, 3)));
        const curve = new THREE.CatmullRomCurve3(centers.filter((_, f) => f % 2 === 0 || f === sac.frames - 1));
        const segments = Math.max(16, Math.floor(sac.frames / 2));
        const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, segments, 0.2, 6, false), mats.path);
        group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(centers), mats.pathAll), tube);
        const [lineGeo, fillGeo] = frustum(meta.fov_y_deg, meta.aspect), past = [];
        for (let f = 0; f < sac.frames; f += PAST_EVERY) {
            const o = new THREE.LineSegments(lineGeo, mats.past); o.matrixAutoUpdate = false; place(o, pose(f), 1.3); group.add(o); past.push([f, o]);
        }
        const current = new THREE.Group(); current.matrixAutoUpdate = false;
        current.add(new THREE.LineSegments(lineGeo, mats.cur), new THREE.Mesh(fillGeo, mats.curFill)); group.add(current);
        const box = new THREE.Box3().setFromPoints(centers), center = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
        return { meta, sac, sprites, group, points, tube, segments, past, current, centers, pose, center, radius: Math.max(size.x, size.z, 20) * 0.75 + 12 };
    }
    const img = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
    async function load(i) {
        const meta = manifest.scenes[i];
        if (!state.cache[meta.key]) {
            const [buffer, rgb, lidar] = await Promise.all([fetch(ROOT + meta.file).then(r => r.arrayBuffer()), img(ROOT + meta.thumbs.rgb), img(ROOT + meta.thumbs.lidar)]);
            state.cache[meta.key] = build(meta, parse(buffer), { rgb, lidar });
        }
        return state.cache[meta.key];
    }
    async function show(i) {
        state.index = (i + manifest.scenes.length) % manifest.scenes.length;
        [...q(".capture-tabs").children].forEach((b, k) => b.setAttribute("aria-selected", String(k === state.index)));
        const data = await load(state.index);
        if (state.data) scene3.remove(state.data.group);
        state.data = data; scene3.add(data.group);
        state.frame = 0; state.phase = "walk"; state.phaseT = 0; state.follow = true; thumbs.rgb = thumbs.lidar = -1;
        resize(); aim(data); camera.position.copy(want.p); controls.target.copy(want.t); camera.lookAt(want.t);
        apply(); renderer.render(scene3, camera);
    }
    manifest.scenes.forEach((meta, i) => {
        const b = document.createElement("button"); b.textContent = meta.name.replace("Cambridge ", ""); b.addEventListener("click", () => show(i)); q(".capture-tabs").appendChild(b);
    });

    const want = { p: new THREE.Vector3(), t: new THREE.Vector3() };
    function aim(d) {
        if (state.phase === "overview") {
            const r = d.radius * Math.max(1, 1 / Math.max(camera.aspect, 0.3));
            want.t.copy(d.center); want.p.set(d.center.x + Math.sin(state.orbit) * r, d.center.y + r * 0.7, d.center.z + Math.cos(state.orbit) * r);
            return;
        }
        const f = Math.max(0, Math.min(d.sac.frames - 1, Math.round(state.frame))), p = d.pose(f);
        const fwd = new THREE.Vector3(p[5], 0, p[11]); if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1); fwd.normalize();
        const here = d.centers[f], ahead = d.centers[Math.min(d.sac.frames - 1, f + 25)];
        want.p.copy(here).addScaledVector(fwd, -16).add(new THREE.Vector3(0, 11, 0)); want.t.copy(here).lerp(ahead, 0.5);
    }
    const thumbs = { rgb: -1, lidar: -1 };
    function thumb(cls, image, d, f) {
        const c = q(cls), t = d.meta.thumbs, tile = Math.min(t.count - 1, Math.floor(f / t.stride));
        const key = cls.includes("rgb") ? "rgb" : "lidar"; if (thumbs[key] === tile) return; thumbs[key] = tile;
        const ctx = c.getContext("2d"); ctx.imageSmoothingQuality = "high";
        ctx.drawImage(image, (tile % t.columns) * t.width, Math.floor(tile / t.columns) * t.height, t.width, t.height, 0, 0, c.width, c.height);
    }
    function apply() {
        const d = state.data; if (!d) return;
        const { sac, meta } = d, f = Math.max(0, Math.min(sac.frames - 1, Math.round(state.frame)));
        const end = sac.ends[f], recent = f >= GLOW_FRAMES ? sac.ends[f - GLOW_FRAMES] : 0;
        d.points.geometry.setDrawRange(0, end);
        d.points.material.uniforms.uEnd.value = end; d.points.material.uniforms.uRecent.value = state.phase === "overview" ? end : recent;
        d.tube.geometry.setDrawRange(0, Math.round((sac.frames > 1 ? f / (sac.frames - 1) : 1) * d.segments) * 36);
        d.past.forEach(([pf, o]) => { o.visible = pf <= f; });
        place(d.current, d.pose(f), 2.6);
        thumb(".capture-rgb", d.sprites.rgb, d, f); thumb(".capture-lidar", d.sprites.lidar, d, f);
        q(".capture-step").innerHTML = state.phase === "overview" ? `<b>${meta.name}</b> · the whole map` : `<b>${meta.name}</b> · frame ${f + 1} / ${sac.frames}`;
        q(".capture-stats").innerHTML = `<b>${meta.name}</b>: ${sac.frames.toLocaleString("en-US")} frames at ${meta.rate_hz} Hz, ${Math.round(meta.path_m)} m camera path, ${meta.range} SLAM range, ${(meta.points / 1e6).toFixed(1)} M fused LiDAR points (${Math.round(meta.voxel_m * 100)} cm voxels). LiDAR depth fused along the GT trajectory (blue); current camera in pink; new points in amber; drag to orbit.`;
    }
    function resize() {
        const w = canvas.clientWidth, h = canvas.clientHeight; if (!w || !h) return;
        renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
        const s = h * renderer.getPixelRatio() / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
        Object.values(state.cache).forEach(d => { d.points.material.uniforms.uScale.value = s; });
    }
    function tick(now) {
        if (!state.active) return;
        requestAnimationFrame(tick);
        const dt = state.last === null ? 0 : Math.min(now - state.last, 100) / 1000; state.last = now;
        const d = state.data; if (!d) return;
        if (state.phase === "walk") {
            state.frame += dt * d.sac.frames / WALK_SECONDS;
            if (state.frame >= d.sac.frames - 1) {
                state.frame = d.sac.frames - 1; state.phase = "overview"; state.phaseT = 0;
                state.orbit = Math.atan2(camera.position.x - d.center.x, camera.position.z - d.center.z);
            }
        } else {
            state.phaseT += dt; state.orbit += dt * 0.09;
            if (state.phaseT > OVERVIEW_SECONDS) { show(state.index + 1); return; }
        }
        apply();
        if (state.follow) {
            aim(d); const k = 1 - Math.pow(state.phase === "overview" ? 0.12 : 0.05, dt * 4);
            camera.position.lerp(want.p, k); controls.target.lerp(want.t, k); camera.lookAt(controls.target);
        } else controls.update();
        renderer.render(scene3, camera);
    }
    new ResizeObserver(resize).observe(canvas);
    await show(0);
    slide.addEventListener("slideenter", () => { state.active = true; state.last = null; resize(); requestAnimationFrame(tick); });
    slide.addEventListener("slideleave", () => { state.active = false; });
    if (slide.classList.contains("active")) { state.active = true; requestAnimationFrame(tick); }
}
