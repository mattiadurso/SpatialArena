// Copyright (c) 2026 Yu Chen. All rights reserved.
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

// SpatialArena talk: presenter view. Two embedded, chrome-less copies of the deck (index.html?embed=1) show the
// current slide at the current build step and the next slide fully built; the speaker notes of the current slide are
// listed with the paragraph of the current step highlighted. The slides window (index.html) owns the state: it
// broadcasts {slide, step, blank, captions} on a BroadcastChannel and executes the commands sent from here. With no
// slides window open, this page navigates its own copies (rehearsal).
// Keys: → Space PageDown ↓ next · ← PageUp ↑ back · Home End · digits + Enter jump · C captions · B blank ·
// T pause timer · R reset timer · + / − notes size.

(function () {
    "use strict";

    const $ = id => document.getElementById(id);
    const params = new URLSearchParams(location.search);
    // ?deck=short.html presents another deck of this folder (default index.html)
    const deckFile = /^[\w.-]+\.html$/.test(params.get("deck") || "") ? params.get("deck") : "index.html";
    params.delete("deck"); params.set("embed", "1");
    const embedSrc = n => `${deckFile}?${params}#${n}`;
    const audienceSearch = (() => { const p = new URLSearchParams(location.search); p.delete("embed"); p.delete("captions"); p.delete("deck"); const s = String(p); return s ? `?${s}` : ""; })();
    const channel = "BroadcastChannel" in window
        ? new BroadcastChannel("spatialarena-deck:" + location.pathname.replace(/[^/]*$/, "") + deckFile) : null;

    let now = null, nxt = null;                     // window.deck of the two embedded copies
    let state = { slide: Math.max(0, (parseInt(location.hash.slice(1), 10) || 1) - 1), step: 0, blank: false, captions: false };
    let live = false, jumpBuffer = "";

    // ---------------------------------------------------------------- embedded copies
    function load(frame, n) {
        return new Promise(resolve => {
            frame.addEventListener("load", function poll() {
                const deck = frame.contentWindow.deck;
                if (deck) resolve(deck); else setTimeout(poll, 50);
            }, { once: true });
            frame.src = embedSrc(n);
        });
    }

    // ---------------------------------------------------------------- render one state
    const esc = s => String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
    function render() {
        if (!now) return;
        const total = now.slides.length, i = Math.min(state.slide, total - 1), max = now.maxStep(i);
        const step = Math.min(state.step, max);
        now.show(i, step);
        if (i + 1 < total) nxt.show(i + 1, nxt.maxStep(i + 1));
        $("endBadge").hidden = i + 1 < total;
        $("slideNo").textContent = `${i + 1} / ${total}`;
        $("slideTitle").textContent = now.title(i);
        $("stepDots").innerHTML = max ? Array.from({ length: max + 1 }, (_, k) => `<i class="${k <= step ? "on" : ""}"></i>`).join("") : "";
        const more = max - step;
        $("nextLabel").innerHTML = i + 1 < total
            ? `Next slide <b>${i + 2}. ${esc(now.title(i + 1))}</b>${more ? ` <b style="color:#f72585">· ${more} more build${more > 1 ? "s" : ""} first</b>` : ""}`
            : "Next";
        // notes: past steps dimmed, the current step's paragraph(s) highlighted
        const notes = now.notes(i);
        const at = notes.reduce((a, n) => (n.at <= step && n.at > a ? n.at : a), -1);
        const box = $("notes");
        box.innerHTML = notes.length ? notes.map(n => {
            const cls = n.at === at ? "now" : n.at < at ? "past" : "later";
            const tag = max ? `<span class="step">${n.at ? `click ${n.at}` : "on entry"}</span>` : "";
            return `<p class="${cls}">${tag}${n.html}</p>`;
        }).join("") : `<p class="empty">No notes for this slide.</p>`;
        box.querySelector("p.now")?.scrollIntoView({ block: "center", behavior: "smooth" });
        $("blankBadge").hidden = !(live && state.blank);
        $("blankBtn").classList.toggle("active", live && state.blank);
        $("captionsBtn").classList.toggle("active", live && state.captions);
        $("link").classList.toggle("live", live);
        $("linkText").textContent = live ? "Synced with the slides window" : "Rehearsal: no slides window";
        history.replaceState(null, "", location.search + `#${i + 1}`);
    }

    // ---------------------------------------------------------------- commands
    function local(action, slide, step) {
        const total = now.slides.length, { slide: i, step: s } = state, max = now.maxStep(i);
        if (action === "next") state = s < max ? { ...state, step: s + 1 } : i + 1 < total ? { ...state, slide: i + 1, step: 0 } : state;
        else if (action === "prev") state = s > 0 ? { ...state, step: s - 1 } : i > 0 ? { ...state, slide: i - 1, step: now.maxStep(i - 1) } : state;
        else if (action === "first") state = { ...state, slide: 0, step: 0 };
        else if (action === "last") state = { ...state, slide: total - 1, step: now.maxStep(total - 1) };
        else if (action === "goto") state = { ...state, slide: Math.max(0, Math.min(total - 1, slide)), step: step || 0 };
        else return;   // blank and captions act on the slides window only
        render();
    }
    function command(action, slide, step) {
        if (!now) return;
        if (live && channel) channel.postMessage({ type: "cmd", action, slide, step });
        else local(action, slide, step);
    }
    if (channel) {
        channel.onmessage = ({ data }) => {
            if (!data) return;
            if (data.type === "state") { live = true; state = data; render(); }
            else if (data.type === "bye") { live = false; render(); }
        };
    }

    document.querySelectorAll("[data-cmd]").forEach(b => b.addEventListener("click", () => command(b.dataset.cmd)));
    // "Open slides window": on the other screen when the browser can tell (window-management permission); the slides
    // window then asks for one click to go full screen there.
    $("openAudience").addEventListener("click", async () => {
        let features = "";
        if ("getScreenDetails" in window) {
            try {
                const details = await window.getScreenDetails(), here = details.currentScreen;
                const others = details.screens.filter(sc => sc !== here);
                const target = others.find(sc => !sc.isInternal) || others[0];
                if (target) features = `popup,left=${target.availLeft},top=${target.availTop},width=${target.availWidth},height=${target.availHeight}`;
            } catch (err) { /* permission refused: a normal window */ }
        }
        window.open(`${deckFile}${audienceSearch}#${state.slide + 1}`, "spatialarena-audience", features);
    });

    // ---------------------------------------------------------------- timer and clock
    // a deck may set its target length: <meta name="talk-duration" content="150"> (seconds); the timer shows it and
    // turns pink once the talk runs over
    let started = performance.now(), pausedAt = 0, target = 0;
    const fmt = ms => {
        const t = Math.floor(ms / 1000), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = t % 60;
        const p = v => String(v).padStart(2, "0");
        return h ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
    };
    function tick() {
        const elapsed = (pausedAt || performance.now()) - started;
        $("timer").textContent = fmt(elapsed) + (target ? ` / ${fmt(target * 1000)}` : "");
        $("timer").classList.toggle("paused", Boolean(pausedAt));
        $("timer").classList.toggle("over", Boolean(target) && elapsed > target * 1000);
        $("clock").textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    }
    function togglePause() {
        if (pausedAt) { started += performance.now() - pausedAt; pausedAt = 0; } else pausedAt = performance.now();
        tick();
    }
    function resetTimer() { started = performance.now(); if (pausedAt) pausedAt = started; tick(); }
    $("timer").addEventListener("click", togglePause);
    $("timerReset").addEventListener("click", resetTimer);
    setInterval(tick, 500); tick();

    // ---------------------------------------------------------------- notes size
    let size = Number(localStorage.getItem("spatialarena-notes-size")) || 24;
    function setSize(v) {
        size = Math.max(14, Math.min(44, v));
        document.documentElement.style.setProperty("--notes-size", size + "px");
        try { localStorage.setItem("spatialarena-notes-size", String(size)); } catch (err) { /* private mode */ }
    }
    setSize(size);
    $("fontUp").addEventListener("click", () => setSize(size + 2));
    $("fontDown").addEventListener("click", () => setSize(size - 2));

    // ---------------------------------------------------------------- keys
    function showJump() { $("jump").hidden = !jumpBuffer; $("jump").textContent = `Go to ${jumpBuffer}`; }
    addEventListener("keydown", e => {
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        const k = e.key;
        if (/^[0-9]$/.test(k)) { jumpBuffer = (jumpBuffer + k).slice(-3); showJump(); return; }
        if (k === "Enter" && jumpBuffer) { command("goto", Number(jumpBuffer) - 1, 0); jumpBuffer = ""; showJump(); return; }
        if (k === "Escape" || k === "Backspace") { jumpBuffer = ""; showJump(); return; }
        if (["ArrowRight", "PageDown", " ", "ArrowDown"].includes(k)) { e.preventDefault(); command("next"); }
        else if (["ArrowLeft", "PageUp", "ArrowUp"].includes(k)) { e.preventDefault(); command("prev"); }
        else if (k === "Home") command("first");
        else if (k === "End") command("last");
        else if (k === "c" || k === "C") command("captions");
        else if (k === "b" || k === "B" || k === ".") command("blank");
        else if (k === "t" || k === "T") togglePause();
        else if (k === "r" || k === "R") resetTimer();
        else if (k === "+" || k === "=") setSize(size + 2);
        else if (k === "-" || k === "_") setSize(size - 2);
    });

    // ---------------------------------------------------------------- start
    Promise.all([load($("nowFrame"), state.slide + 1), load($("nextFrame"), state.slide + 2)]).then(([a, b]) => {
        now = a; nxt = b;
        target = Number($("nowFrame").contentDocument.querySelector('meta[name="talk-duration"]')?.content) || 0;
        document.title = `Presenter · ${$("nowFrame").contentDocument.title}`;
        tick();
        render();
        channel?.postMessage({ type: "hello" });   // the slides window answers with its state
    });
})();
