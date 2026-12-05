// Pocket Shelf — Co-op: three things for players who BOTH picked 🤝 Co-op (Auto → Hero vs Rival) and are connected
// through Play together (online, or offline over a phone hotspot):
//   1. Co-op missions: chapters of shared goals, checked by reading each game's memory. Finishing one unlocks the next.
//   2. World swap: two players on the same game file trade worlds for a while, then swap back. Only the emulator
//      state and in-game save travel between phones, never the game file.
//   3. Gifts: send your partner a Potion, or heal their team (FireRed / LeafGreen / Emerald).
// Everything here is switched off unless you and the other player are both on Co-op.
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const G = () => window.PocketGhosts;
  const R = () => window.PocketRivals;
  const gm = () => window.EJS_emulator && EJS_emulator.gameManager;
  const toast = (t, ms = 3500) => { try { EJS_emulator.displayMessage(t, ms); } catch (e) {} };
  const now = () => Date.now();
  const TYPE = { FIRE: 10, WATER: 11, GRASS: 12, ELECTRIC: 13 };

  let ctx = null, mem = null, tables = null;
  let mission = { idx: 0, startedAt: 0, seq: 0 };      // the group's current mission (the leader decides)
  let base = null;                                      // my numbers when this mission started
  let live = { won: 0, maps: new Set(), lastMap: "", inBattle: false, foeHp: 0 };
  let peers = new Map();                                // co-op partners: id → { name, title, romHash, ch, prog, seen }
  let romHash = "";

  // ---------------- who is in co-op ----------------
  const myId = () => G() && G().me() && G().me().id;
  const myName = () => (G() && G().me() && G().me().name) || "You";
  const myRole = () => R() && R().role ? R().role() : null;
  function partners() {
    if (!G() || !G().connected() || myRole() !== "coop") return [];
    const st = R() && R().peers ? R().peers() : [];
    return st.filter(s => s.role === "coop" && now() - s.seen < 10000 && s.id !== myId())
      .map(s => Object.assign({ id: s.id, name: s.name }, peers.get(s.id) || {}));
  }
  const active = () => partners().length > 0;

  // ---------------- reading my game ----------------
  async function ready() {
    if (!mem || !mem.supported) mem = await ctx.getMem();
    if (!mem || !mem.supported) throw new Error((mem && mem.reason) || "This game isn't supported.");
    if (!tables && R() && R()._engine && R()._engine.romTables) tables = R()._engine.romTables(mem.rom, mem.profile);
  }
  const FAM = () => (mem.profile.family === "E" ? "E" : "FRLG");
  function ownedBits() {                                  // Pokédex "caught" flags, 52 bytes, by national number
    const rd = mem.reader, sb2 = rd.u32(mem.ram.sb2Ptr);
    return Array.from(rd.bytes(sb2 + 0x28, 52));
  }
  const countBits = (b) => b.reduce((n, v) => { while (v) { n += v & 1; v >>= 1; } return n; }, 0);
  function typesOfNational(nat) {
    try {
      const I = PkSave.codecs.find(c => c.id === "gen3")._internal;
      const sp = tables && tables.species(I.toInternal(nat));
      return sp ? sp.types : [];
    } catch (e) { return []; }
  }
  function readStats() {
    const party = mem.party().filter(Boolean);
    const L = mem.location();
    return { owned: ownedBits(), levels: party.reduce((t, p) => t + (p.level || 0), 0), map: `${L.mapGroup}.${L.mapNum}` };
  }
  // watch battles and places as they happen
  function watch() {
    if (!mem || !mem.supported || swap.foreign) return;
    try {
      const inB = mem.inBattle();
      if (inB) { const foe = mem.battleMon(1); if (foe && foe.maxHp) live.foeHp = foe.hp; }
      if (live.inBattle && !inB && live.foeHp === 0) live.won++;     // battle over and the other side's Pokémon fainted
      if (!inB && !live.inBattle) live.foeHp = -1;
      live.inBattle = inB;
      if (!inB) { const s = readStats(); if (s.map !== live.lastMap) { live.lastMap = s.map; live.maps.add(s.map); } }
    } catch (e) {}
  }
  // how far I've got on the current mission
  function myProgress() {
    if (!base || !mem || !mem.supported) return null;
    try {
      const s = readStats();
      const newly = [];
      s.owned.forEach((byte, i) => { const was = base.owned[i] || 0, add = byte & ~was; for (let k = 0; k < 8; k++) if (add & (1 << k)) newly.push(i * 8 + k + 1); });
      const types = new Set(); newly.forEach(n => typesOfNational(n).forEach(t => types.add(t)));
      return { won: live.won - base.won, caught: newly.length, types: [...types], levels: Math.max(0, s.levels - base.levels),
        places: [...live.maps].filter(m => !base.maps.includes(m)).length };
    } catch (e) { return null; }
  }
  function startBaseline() {
    try { const s = readStats(); base = { idx: mission.idx, seq: mission.seq, owned: s.owned, levels: s.levels, won: live.won, maps: [...live.maps] }; }
    catch (e) { base = null; }
  }

  // ---------------- the missions ----------------
  // Each chapter: a goal for the group. ok(list of everyone's progress) → true when done. After the last chapter
  // the list repeats with bigger numbers.
  const CHAPTERS = [
    { name: "Two Worlds", goal: (k) => `Each of you wins ${k} battle${k > 1 ? "s" : ""}.`, each: (p, k) => p.won >= k, bar: (p, k) => Math.min(p.won, k) / k },
    { name: "Explorers", goal: (k) => `Each of you visits ${3 * k} new places.`, each: (p, k) => p.places >= 3 * k, bar: (p, k) => Math.min(p.places, 3 * k) / (3 * k) },
    { name: "Element Pact", goal: () => "One of you catches a Water-type, the other a Fire-type.", pair: [TYPE.WATER, TYPE.FIRE] },
    { name: "Training Camp", goal: (k) => `Each of you gains ${2 * k} levels.`, each: (p, k) => p.levels >= 2 * k, bar: (p, k) => Math.min(p.levels, 2 * k) / (2 * k) },
    { name: "Rush Hour", goal: (k) => `Each of you wins ${4 + k} battles within 10 minutes.`, timed: 10 * 60e3, each: (p, k) => p.won >= 4 + k, bar: (p, k) => Math.min(p.won, 4 + k) / (4 + k) },
    { name: "Collectors", goal: (k) => `Catch ${4 * k} new Pokémon between you, at least 1 each.`, total: (ps, k) => ps.every(p => p.caught >= 1) && ps.reduce((t, p) => t + p.caught, 0) >= 4 * k,
      bar: (p, k) => Math.min(p.caught, 2 * k) / (2 * k) },
    { name: "Storm & Sprout", goal: () => "One of you catches a Grass-type, the other an Electric-type.", pair: [TYPE.GRASS, TYPE.ELECTRIC] },
    { name: "Marathon", goal: (k) => `Each of you visits ${5 * k} new places and wins ${3 * k} battles.`, each: (p, k) => p.places >= 5 * k && p.won >= 3 * k,
      bar: (p, k) => (Math.min(p.places, 5 * k) / (5 * k) + Math.min(p.won, 3 * k) / (3 * k)) / 2 },
  ];
  const chapter = (idx) => { const c = CHAPTERS[idx % CHAPTERS.length], k = Math.floor(idx / CHAPTERS.length) + 1; return { c, k, n: idx + 1, title: `Chapter ${idx + 1}: ${c.name}`, goal: c.goal(k) }; };
  function pairDone(list, [a, b]) {
    // two different players: one with type a, the other with type b (alone you can do both)
    if (list.length === 1) return list[0].types.includes(a) && list[0].types.includes(b);
    return list.some((p, i) => p.types.includes(a) && list.some((q, j) => j !== i && q.types.includes(b)));
  }
  function done(idx, list) {
    const { c, k } = chapter(idx);
    if (!list.length || list.some(p => !p)) return false;
    if (c.pair) return pairDone(list, c.pair);
    if (c.total) return c.total(list, k);
    return list.every(p => c.each(p, k));
  }
  function barOf(idx, p) {
    if (!p) return 0;
    const { c, k } = chapter(idx);
    if (c.pair) return Math.min(1, p.types.filter(t => c.pair.includes(t)).length ? 1 : 0);
    return Math.max(0, Math.min(1, c.bar(p, k)));
  }

  // ---------------- syncing with partners ----------------
  const send = (m) => G() && G().send(m);
  const leader = () => { const ids = [myId(), ...partners().map(p => p.id)].filter(Boolean).sort(); return ids[0] === myId(); };
  const saved = () => { try { return JSON.parse(localStorage.getItem("ps_coop_" + ctx.getGame().id) || "{}"); } catch (e) { return {}; } };
  function remember() { try { localStorage.setItem("ps_coop_" + ctx.getGame().id, JSON.stringify({ ch: mission.idx })); } catch (e) {} }
  function sendStat() {
    if (!active()) return;
    const p = myProgress();
    send({ t: "co-stat", id: myId(), name: myName(), title: ctx.getGame().title, romHash, ch: saved().ch || 0, idx: mission.idx, seq: mission.seq, prog: p,
      gifts: !!(mem && mem.supported && mem.profile && mem.profile.rom) });
  }
  function setMission(m, announce) {
    const changed = m.idx !== mission.idx || m.seq !== mission.seq;
    mission = { idx: m.idx, startedAt: m.startedAt, seq: m.seq };
    if (changed || !base) startBaseline();
    if (changed && announce) {
      const ch = chapter(mission.idx);
      banner(`🤝 ${ch.title}`, ch.goal);
    }
    remember(); hud();
  }
  function leaderTick() {
    if (!active() || !leader()) return;
    const list = [myProgress(), ...partners().map(p => p.idx === mission.idx && p.seq === mission.seq ? p.prog : null)];
    const ch = chapter(mission.idx);
    if (done(mission.idx, list)) {
      send({ t: "co-done", idx: mission.idx, title: ch.title });
      celebrate(ch.title);
      const next = { idx: mission.idx + 1, startedAt: now(), seq: mission.seq + 1 };
      setMission(next, true); send(Object.assign({ t: "co-mission" }, next));
      return;
    }
    if (ch.c.timed && mission.startedAt && now() - mission.startedAt > ch.c.timed) {   // ran out of time: try again
      const again = { idx: mission.idx, startedAt: now(), seq: mission.seq + 1 };
      toast("⏱ Time's up! Rush Hour starts again.", 4000);
      setMission(again, false); send(Object.assign({ t: "co-mission", retry: true }, again));
      return;
    }
    send(Object.assign({ t: "co-mission" }, mission));                    // keep everyone on the same mission
  }
  function onMsg(msg) {
    if (!msg || typeof msg.t !== "string" || !msg.t.startsWith("co-")) return;
    if (msg.t === "co-stat") { peers.set(msg.id, Object.assign(peers.get(msg.id) || {}, msg, { seen: now() })); if (leader()) adoptResume(); hud(); return; }
    if (msg.t === "co-mission") {
      if (myRole() !== "coop") return;
      if (msg.idx !== mission.idx || msg.seq !== mission.seq) { if (msg.retry) toast("⏱ Time's up! Rush Hour starts again.", 4000); setMission(msg, true); }
      return;
    }
    if (msg.t === "co-done") { if (myRole() === "coop") celebrate(msg.title); return; }
    if (msg.to !== myId()) return;
    if (msg.t === "co-gift") return giftReceived(msg);
    if (msg.t.startsWith("co-swap")) return swapMsg(msg);
  }
  // When a group forms, continue from the furthest chapter anyone has reached
  function adoptResume() {
    const best = Math.max(mission.idx, saved().ch || 0, ...partners().map(p => p.ch || 0));
    if (best > mission.idx) { const m = { idx: best, startedAt: now(), seq: mission.seq + 1 }; setMission(m, true); send(Object.assign({ t: "co-mission" }, m)); }
  }

  // ---------------- world swap ----------------
  // Package = emulator state + in-game save. Sent in pieces (base64) over the Play together link.
  const swap = { partner: null, foreign: false, until: 0, mins: 10, timer: null, incoming: new Map(), asked: null };
  const STASH = () => "coop-stash:" + ctx.getGame().id;
  const b64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = (s) => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
  function packWorld() {
    const m = gm();
    m.saveSaveFiles();
    let sram = new Uint8Array(0);
    try { sram = m.getSaveFile(false) || sram; } catch (e) {}
    return { state: new Uint8Array(m.getState()), sram: new Uint8Array(sram) };
  }
  // The emulator applies a loaded state and save file a frame or two later, so load, let it run, then check the
  // in-game save really is the one we meant before anything gets saved.
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  const same = (a, b) => { if (!a || !b || a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && ++d > 16) return false; return true; };
  async function loadWorld(w) {
    const m = gm();
    for (let tryNo = 0; tryNo < 4; tryNo++) {
      if (w.sram && w.sram.length) { const path = m.getSaveFilePath(); m.FS.writeFile(path, w.sram); m.loadSaveFiles(); }
      await wait(250);
      m.loadState(w.state);
      await wait(400 + tryNo * 300);
      if (!w.sram || !w.sram.length) return;
      m.saveSaveFiles();
      if (same(m.getSaveFile(false), w.sram)) return;
    }
    throw new Error("the emulator didn't take the save");
  }
  function sendWorld(to, kind, w) {
    const xid = Math.random().toString(36).slice(2, 9);
    const parts = { state: b64(w.state), sram: b64(w.sram) };
    const CH = 48000, pieces = [];
    for (const key of ["state", "sram"]) for (let i = 0; i < parts[key].length || i === 0; i += CH) pieces.push({ key, data: parts[key].slice(i, i + CH) });
    pieces.forEach((p, i) => send({ t: "co-swap-part", to, from: myId(), kind, xid, i, n: pieces.length, key: p.key, data: p.data }));
  }
  function gotPart(msg) {
    let x = swap.incoming.get(msg.xid);
    if (!x) { x = { n: msg.n, got: 0, parts: new Array(msg.n), kind: msg.kind, from: msg.from }; swap.incoming.set(msg.xid, x); }
    if (x.parts[msg.i]) return;
    x.parts[msg.i] = msg; x.got++;
    if (x.got < x.n) return;
    swap.incoming.delete(msg.xid);
    const join = (key) => x.parts.filter(p => p.key === key).map(p => p.data).join("");
    const w = { state: unb64(join("state")), sram: unb64(join("sram")) };
    if (x.kind === "out") arriveForeign(w, x.from);
    if (x.kind === "home") arriveHome(w);
  }
  // My own world as it was just before the swap, kept on this phone until the swap is over (not in the save list)
  async function stash(w) { await Store.putSave({ id: STASH(), data: new Uint8Array(0), world: { state: w.state, sram: w.sram }, updated: now() }); }
  async function unstash() { try { await Store.atomic(["saves"], (get) => get("saves").delete(STASH())); } catch (e) {} }
  async function getStash() { try { return await Store.getSave(STASH()); } catch (e) { return null; } }

  function canSwapWith(p) { return p && p.romHash && p.romHash === romHash && !swap.partner; }
  function askSwap(id) {
    const p = partners().find(x => x.id === id);
    if (!p) return info("World swap", "They need to be on Co-op and connected.");
    if (!canSwapWith(p)) return info("World swap", "You can only swap worlds when you both play the exact same game file, for example both on the same FireRed ROM.");
    sheet(`<h3>🔀 Swap worlds with ${esc(p.name)}?</h3><div class="sub">You'll play in ${esc(p.name)}'s world and they'll play in yours, then you swap back. Both of you save in-game first.</div>
      <div class="actions" style="grid-template-columns:1fr 1fr 1fr">${[5, 10, 15].map(n => `<button class="btn ${n === 10 ? "primary" : "ghost"}" data-c="ask-${n}">${n} min</button>`).join("")}</div>
      <div class="actions"><button class="btn ghost full" data-c="close">Cancel</button></div>`, (a) => {
      if (a.startsWith("ask-")) { const mins = +a.slice(4); swap.asked = { to: id, mins }; send({ t: "co-swap-ask", to: id, from: myId(), name: myName(), mins }); info("World swap", `Asked ${esc(p.name)}. Waiting for them to say yes…`); }
      if (a === "close") closeSheet();
    });
  }
  function swapMsg(msg) {
    if (msg.t === "co-swap-part") return gotPart(msg);
    if (msg.t === "co-swap-ask") {
      if (swap.partner) return send({ t: "co-swap-ans", to: msg.from, from: myId(), yes: false, busy: true });
      sheet(`<h3>🔀 ${esc(msg.name)} wants to swap worlds</h3><div class="sub">For ${msg.mins} minutes you play in their world and they play in yours. Then you swap back automatically. Your own world is kept safe on this phone.</div>
        <div class="actions"><button class="btn ghost" data-c="no">No</button><button class="btn primary" data-c="yes">Swap!</button></div>`, (a) => {
        closeSheet();
        send({ t: "co-swap-ans", to: msg.from, from: myId(), yes: a === "yes", mins: msg.mins });
        if (a === "yes") beginSwap(msg.from, msg.mins);
      }, true);
      return;
    }
    if (msg.t === "co-swap-ans") {
      if (!swap.asked || swap.asked.to !== msg.from) return;
      const mins = swap.asked.mins; swap.asked = null;
      if (!msg.yes) return info("World swap", msg.busy ? "They're already in a swap." : "They said no this time.");
      closeSheet(); beginSwap(msg.from, mins);
      return;
    }
    if (msg.t === "co-swap-back" && swap.partner === msg.from && swap.foreign) return goHome(false);
  }
  function beginSwap(partnerId, mins) {
    swap.partner = partnerId; swap.mins = mins;
    // their world may arrive while mine is still being packed: it waits for this
    swap.ready = packAndSend(partnerId);
    return swap.ready;
  }
  async function packAndSend(partnerId) {
    try {
      if (window.PocketPlay) await PocketPlay.flush();             // my latest in-game save is on this phone
      const m = gm(); m.toggleMainLoop(0);
      const w = packWorld();
      await stash(w);
      if (window.PocketPlay) await PocketPlay.setForeign(true);     // from now on, don't save over my own game
      sendWorld(partnerId, "out", w);
      banner("🔀 Swapping worlds…", "Sending your world. Hang on a moment.");
      m.toggleMainLoop(1);
      return true;
    } catch (e) { try { gm().toggleMainLoop(1); } catch (er) {} swap.partner = null; if (window.PocketPlay) PocketPlay.setForeign(false); toast("Couldn't swap: " + e.message, 5000); return false; }
  }
  async function arriveForeign(w, from) {
    if (swap.partner !== from) return;
    try {
      if (!(await swap.ready)) return;                         // my own world is packed, stashed and protected first
      await loadWorld(w);
      swap.foreign = true; swap.until = now() + swap.mins * 60e3;
      const p = partners().find(x => x.id === from);
      banner(`🔀 You're in ${p ? p.name : "your partner"}'s world!`, `${swap.mins} minutes, then you swap back. Take good care of their team…`);
      clearInterval(swap.timer); swap.timer = setInterval(swapTick, 1000); hud();
    } catch (e) { toast("Couldn't load their world: " + e.message, 5000); restoreStash(); }
  }
  function swapTick() {
    if (!swap.foreign) return;
    const left = swap.until - now();
    if (left <= 0) return goHome(true);
    if (!partners().some(p => p.id === swap.partner)) hud(true);   // they left: offer to go home
    else hud();
  }
  // Send their world back to them; they send mine back to me
  function goHome(tellPartner) {
    if (!swap.foreign) return;
    try {
      gm().toggleMainLoop(0);
      const w = packWorld();
      if (tellPartner) send({ t: "co-swap-back", to: swap.partner, from: myId() });
      sendWorld(swap.partner, "home", w);
      swap.foreign = false; swap.backPending = true; clearInterval(swap.timer);
      banner("🔀 Swapping back…", "Getting your own world back.");
      gm().toggleMainLoop(1);
      clearTimeout(swap.giveUp); swap.giveUp = setTimeout(() => { if (swap.backPending) restoreStash(true); }, 45000);
    } catch (e) { toast("Swap back failed: " + e.message, 5000); }
  }
  async function arriveHome(w) {
    try {
      await loadWorld(w);
      await finishHome();
      banner("🏠 Back in your own world", "Anything your partner did here is yours now. Saved.");
    } catch (e) { toast("Couldn't load your world back: " + e.message, 5000); restoreStash(true); }
  }
  async function finishHome() {
    swap.partner = null; swap.foreign = false; swap.backPending = false; clearTimeout(swap.giveUp); clearInterval(swap.timer);
    if (window.PocketPlay) { await PocketPlay.setForeign(false); await PocketPlay.flush(); }
    await unstash(); hud();
  }
  // Partner gone or the transfer failed: put my world back exactly as it was before the swap
  async function restoreStash(sayWhy) {
    const s = await getStash();
    let restored = false;
    if (s && s.world) {
      try { await loadWorld({ state: new Uint8Array(s.world.state), sram: new Uint8Array(s.world.sram) }); restored = true; }
      catch (e) { console.warn("Swap: couldn't restore my world", e); }
    }
    if (!restored) {
      // Never save someone else's world over mine: keep saving switched off. My own save is still on this phone
      // and loads again when the game is reopened.
      swap.partner = null; swap.foreign = false; swap.backPending = false; clearTimeout(swap.giveUp); clearInterval(swap.timer); hud();
      banner("🏠 Reopen the game to get your world back", "Go back to the Library and open this game again. Your own save is safe.");
      return;
    }
    await finishHome();
    if (sayWhy) banner("🏠 Back in your own world", "Your partner's phone didn't send it back, so your world is restored to just before the swap.");
  }

  // ---------------- gifts ----------------
  const GIFTS = { potion: { label: "🧪 Send a Potion", per: 3, every: 60 * 60e3 }, heal: { label: "💖 Heal their team", per: 1, every: 60 * 60e3 } };
  const POTION = 13;
  function giftsLeft(kind) {
    let log = []; try { log = JSON.parse(localStorage.getItem("ps_coop_gifts_" + kind) || "[]"); } catch (e) {}
    log = log.filter(t => now() - t < GIFTS[kind].every);
    return { left: GIFTS[kind].per - log.length, log, next: log.length ? Math.ceil((GIFTS[kind].every - (now() - log[0])) / 60e3) : 0 };
  }
  function sendGift(id, kind) {
    const p = partners().find(x => x.id === id); if (!p) return;
    const g = giftsLeft(kind);
    if (g.left <= 0) return info("Gifts", `You can send that again in about ${g.next} minutes.`);
    if (!p.gifts) return info("Gifts", `${esc(p.name)}'s game can't receive gifts. Gifts work in FireRed, LeafGreen and Emerald.`);
    g.log.push(now()); try { localStorage.setItem("ps_coop_gifts_" + kind, JSON.stringify(g.log)); } catch (e) {}
    send({ t: "co-gift", to: id, from: myId(), name: myName(), kind });
    closeSheet(); toast(`${kind === "potion" ? "🧪 Potion" : "💖 Healing"} sent to ${p.name}!`);
  }
  const pendingGifts = [];
  function giftReceived(msg) {
    if (!GIFTS[msg.kind]) return;
    let log = []; try { log = JSON.parse(localStorage.getItem("ps_coop_got_" + msg.kind) || "[]"); } catch (e) {}
    log = log.filter(t => now() - t < GIFTS[msg.kind].every);
    if (log.length >= GIFTS[msg.kind].per) return;            // too many too fast: ignore
    log.push(now()); try { localStorage.setItem("ps_coop_got_" + msg.kind, JSON.stringify(log)); } catch (e) {}
    pendingGifts.push(msg); applyGifts();
  }
  // Gifts land when you're walking around in your own world (not mid-battle, menu or swap)
  function applyGifts() {
    if (!pendingGifts.length || !mem || !mem.supported || swap.foreign || swap.partner) return;
    try { if (mem.inBattle() || (mem.inOverworld && !mem.inOverworld())) return; } catch (e) { return; }
    while (pendingGifts.length) {
      const g = pendingGifts.shift();
      try {
        if (g.kind === "potion") { addItem(POTION, 1); banner(`🧪 ${g.name} sent you a Potion!`, "It's in your Bag."); }
        if (g.kind === "heal") { healParty(); banner(`💖 ${g.name} healed your team!`, "HP restored and status cured."); }
      } catch (e) { toast("Couldn't receive a gift: " + e.message, 5000); }
    }
  }
  function bagInfo() {
    const rd = mem.reader, fam = FAM(), sb1 = rd.u32(mem.ram.sb1Ptr), sb2 = rd.u32(mem.ram.sb2Ptr);
    const pocket = fam === "E" ? { at: sb1 + 0x560, n: 30 } : { at: sb1 + 0x310, n: 42 };
    const key = rd.u32(sb2 + (fam === "E" ? 0xAC : 0xF20)) & 0xFFFF;
    return { rd, pocket, key };
  }
  function addItem(item, qty) {
    const { rd, pocket, key } = bagInfo();
    const slots = [];
    for (let i = 0; i < pocket.n; i++) { const a = pocket.at + i * 4; slots.push({ a, id: rd.u16(a), q: rd.u16(a + 2) ^ key }); }
    // make sure this really is the Bag before writing to it
    if (!slots.every(s => s.id === 0 || (s.id < 400 && s.q >= 1 && s.q <= 999))) throw new Error("couldn't find the Bag in this game");
    let s = slots.find(x => x.id === item);
    if (!s) { s = slots.find(x => x.id === 0); if (!s) throw new Error("the Bag's item pocket is full"); rd.w16(s.a, item); s.q = 0; }
    rd.w16(s.a + 2, (Math.min(999, s.q + qty)) ^ key);
  }
  function healParty() {
    const rd = mem.reader, n = Math.min(6, rd.u8(mem.ram.partyCount));
    for (let i = 0; i < n; i++) {
      const a = mem.ram.party + i * 100, max = rd.u16(a + 88);
      if (!max || max > 999) continue;
      rd.w16(a + 80, 0); rd.w16(a + 82, 0);                     // status cleared
      rd.w16(a + 86, max);                                     // HP full
    }
  }

  // ---------------- screens ----------------
  function sheet(html, onAction, modal) {
    let s = $("#coopSheet");
    if (!s) { s = document.createElement("div"); s.id = "coopSheet"; s.className = "switcher"; s.innerHTML = `<div class="sheet"></div>`; document.body.appendChild(s); s.addEventListener("click", (e) => { if (e.target === s && !s.dataset.modal) closeSheet(); }); }
    const box = s.querySelector(".sheet");
    if (modal) s.dataset.modal = "1"; else delete s.dataset.modal;
    box.innerHTML = html;
    box.onclick = (e) => { const a = e.target.closest("[data-c]"); if (a) onAction(a.dataset.c, a); };
    s.classList.add("open");
  }
  function closeSheet() { const s = $("#coopSheet"); if (s) s.classList.remove("open"); }
  function info(title, html) { sheet(`<h3>${esc(title)}</h3><div class="sub">${html}</div><div class="actions"><button class="btn ghost full" data-c="close">OK</button></div>`, () => closeSheet()); }
  function banner(title, text) {
    let b = $("#coopBanner");
    if (!b) { b = document.createElement("div"); b.id = "coopBanner"; document.body.appendChild(b); b.onclick = () => b.classList.remove("show"); }
    b.innerHTML = `<b>${esc(title)}</b><span>${esc(text)}</span>`;
    b.classList.add("show"); clearTimeout(banner._t); banner._t = setTimeout(() => b.classList.remove("show"), 5500);
  }
  function celebrate(title) { banner(`🎉 ${title} complete!`, "Nice teamwork. Next chapter unlocked."); try { navigator.vibrate && navigator.vibrate([30, 40, 30]); } catch (e) {} }
  function hud(partnerGone) {
    let h = $("#coopHud");
    if (!active() && !swap.partner) { if (h) h.hidden = true; return; }
    if (!h) { h = document.createElement("button"); h.id = "coopHud"; document.body.appendChild(h); h.onclick = () => openMenu(); }
    h.hidden = false;
    const ch = chapter(mission.idx);
    const mine = barOf(mission.idx, myProgress());
    const theirs = partners().map(p => ({ name: p.name, v: p.idx === mission.idx && p.seq === mission.seq ? barOf(mission.idx, p.prog) : 0 }));
    let line = `<span class="ch">🤝 ${esc(ch.title)}</span>`;
    line += `<span class="bars">${[{ name: "You", v: mine }, ...theirs].map(x => `<span class="bar"><i style="width:${Math.round(x.v * 100)}%"></i></span>`).join("")}</span>`;
    if (swap.foreign) {
      const left = Math.max(0, swap.until - now()), mm = Math.floor(left / 60e3), ss = Math.floor(left / 1000) % 60;
      line = `<span class="ch">🔀 ${partnerGone ? "Partner left · tap to go home" : `Their world · ${mm}:${String(ss).padStart(2, "0")}`}</span>` + line;
    }
    h.innerHTML = line;
  }

  async function openMenu() {
    if (myRole() !== "coop") return info("🤝 Co-op", `Co-op is for players who both pick <b>🤝 Co-op</b>. Open <b>Auto → Hero vs Rival</b>, choose <b>Co-op</b>, and connect with <b>Auto → Play together</b>.`);
    try { await ready(); } catch (e) { return info("🤝 Co-op", esc(e.message)); }
    const ps = partners();
    if (swap.foreign && !ps.some(p => p.id === swap.partner)) {
      return sheet(`<h3>🔀 Your partner left</h3><div class="sub">You're still in their world. Go home to get your own world back as it was before the swap.</div><div class="actions"><button class="btn primary full" data-c="home">Go home</button></div>`, (a) => { closeSheet(); if (a === "home") restoreStash(false); });
    }
    if (!ps.length) return howTo(true);
    const ch = chapter(mission.idx), mine = myProgress();
    const rows = [{ name: "You", prog: mine, ok: true }, ...ps.map(p => ({ name: p.name, prog: p.idx === mission.idx && p.seq === mission.seq ? p.prog : null }))];
    const timed = ch.c.timed && mission.startedAt ? Math.max(0, Math.ceil((ch.c.timed - (now() - mission.startedAt)) / 60e3)) : null;
    sheet(`<h3>🤝 ${esc(ch.title)}</h3><div class="sub">${esc(ch.goal)}${timed != null ? ` <b>${timed} min left.</b>` : ""}</div>
      ${rows.map(r => `<div class="row"><span class="k">${esc(r.name)}</span> <span class="d">${progText(mission.idx, r.prog)}</span></div>
        <div class="coop-bar"><i style="width:${Math.round(barOf(mission.idx, r.prog) * 100)}%"></i></div>`).join("")}
      <h4 style="margin:14px 0 6px">With a partner</h4>
      ${ps.map(p => `<div class="row" style="align-items:center"><span class="k">${esc(p.name)}</span><span class="d" style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">
        <button class="btn ghost" data-c="swap-${esc(p.id)}" ${canSwapWith(p) ? "" : "disabled"}>🔀 Swap</button>
        <button class="btn ghost" data-c="gift-potion-${esc(p.id)}" ${p.gifts ? "" : "disabled"}>🧪</button>
        <button class="btn ghost" data-c="gift-heal-${esc(p.id)}" ${p.gifts ? "" : "disabled"}>💖</button></span></div>
        ${canSwapWith(p) ? "" : `<p class="d" style="margin:2px 0 8px;font-size:12px">${swap.partner ? "You're already in a swap." : "Swap needs the exact same game file on both phones."}</p>`}`).join("")}
      <div class="actions"><button class="btn ghost" data-c="how">How co-op works</button><button class="btn primary" data-c="close">Done</button></div>`, (a) => {
      if (a === "close") return closeSheet();
      if (a === "how") return howTo(false);
      if (a.startsWith("swap-")) return askSwap(a.slice(5));
      if (a.startsWith("gift-")) { const [, kind, ...rest] = a.split("-"); return sendGift(rest.join("-"), kind); }
    });
  }
  function progText(idx, p) {
    if (!p) return "waiting for their game…";
    const { c, k } = chapter(idx);
    if (c.pair) { const names = { 10: "Fire", 11: "Water", 12: "Grass", 13: "Electric" }; const got = p.types.filter(t => c.pair.includes(t)).map(t => names[t]); return got.length ? `caught a ${got.join(" + ")} type` : "no match yet"; }
    if (c.name === "Collectors") return `${p.caught} caught`;
    if (c.name === "Explorers") return `${p.places} / ${3 * k} places`;
    if (c.name === "Training Camp") return `${p.levels} / ${2 * k} levels`;
    if (c.name === "Marathon") return `${p.places} / ${5 * k} places · ${p.won} / ${3 * k} wins`;
    if (c.name === "Rush Hour") return `${p.won} / ${4 + k} wins`;
    return `${p.won} / ${k} wins`;
  }
  function howTo(noPartner) {
    sheet(`<h3>🤝 How co-op works</h3>
      ${noPartner ? `<div class="sub"><b>Nobody else is on Co-op right now.</b> Your partner also picks Co-op in <b>Auto → Hero vs Rival</b>, and you both connect through <b>Auto → Play together</b>. That works online, or with no internet over one phone's hotspot (good for planes).</div>` : ""}
      <div class="row"><span class="k">📖 Missions</span></div><p class="d" style="margin:0 0 10px">Chapters of goals you finish together: win battles, explore, catch certain types, level up. The bar at the top shows everyone's progress. Finish a chapter and the next one unlocks.</p>
      <div class="row"><span class="k">🔀 World swap</span></div><p class="d" style="margin:0 0 10px">If you both play the same game file, swap worlds for 5, 10 or 15 minutes. You play their save, they play yours, then it swaps back by itself. Save in-game first. If your partner disappears, tap the bar at the top to go home and your world comes back as it was.</p>
      <div class="row"><span class="k">🎁 Gifts</span></div><p class="d" style="margin:0 0 10px">Send a Potion (3 an hour) or heal their whole team (once an hour). It arrives when they're walking around, not mid-battle. FireRed, LeafGreen and Emerald.</p>
      <p class="d">You can also do these face to face: walk up to them, face them and tap <b>Interact</b>.</p>
      <div class="actions"><button class="btn primary full" data-c="close">Got it</button></div>`, () => closeSheet());
  }
  function css() {
    const s = document.createElement("style");
    s.textContent = `#coopHud{position:fixed;left:8px;top:calc(env(safe-area-inset-top) + 44px);z-index:25;display:flex;flex-direction:column;gap:3px;align-items:flex-start;max-width:62vw;
  background:rgba(12,12,18,.78);color:#fff;border:1px solid rgba(255,255,255,.18);border-radius:12px;padding:6px 9px;font:600 12px system-ui,sans-serif;text-align:left}
#coopHud[hidden]{display:none}#coopHud .ch{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
#coopHud .bars{display:flex;gap:4px;width:100%}#coopHud .bar{flex:1;min-width:34px;height:5px;background:#333;border-radius:3px;overflow:hidden}#coopHud .bar i{display:block;height:100%;background:#4cd97b}
.coop-bar{height:7px;background:#2a2a34;border-radius:4px;overflow:hidden;margin:2px 0 8px}.coop-bar i{display:block;height:100%;background:#4cd97b;transition:width .4s}
#coopBanner{position:fixed;left:50%;top:calc(env(safe-area-inset-top) + 10px);transform:translate(-50%,-140%);transition:transform .35s;z-index:45;
  width:min(92vw,420px);background:#fffdf4;color:#1a1a1a;border:3px solid #2b2b3a;border-radius:12px;padding:10px 14px;box-shadow:0 8px 24px rgba(0,0,0,.45);display:flex;flex-direction:column;gap:2px;font:15px system-ui,sans-serif}
#coopBanner.show{transform:translate(-50%,0)}#coopBanner span{font-size:13.5px;color:#444}`;
    document.head.appendChild(s);
  }

  async function hashRom() {
    try { const r = await ctx.getRom(); const d = await crypto.subtle.digest("SHA-256", r); romHash = Array.from(new Uint8Array(d).slice(0, 8)).map(b => b.toString(16).padStart(2, "0")).join(""); } catch (e) { romHash = ""; }
  }

  window.PocketCoop = {
    init(c) {
      ctx = c; css();
      if (G() && G().on) G().on(onMsg);
      mission.idx = saved().ch || 0;
      getStash().then(st => { if (st && !swap.partner) unstash(); });   // left over from an app closed mid-swap (the save itself is reloaded on start)
      hashRom();
      let shownHow = false;
      setInterval(async () => {
        if (myRole() !== "coop" || !(G() && G().connected())) { hud(); return; }
        try { await ready(); } catch (e) { return; }
        if (!base) startBaseline();
        watch(); applyGifts();
        if (active() && !shownHow && !localStorage.getItem("ps_coop_how")) { shownHow = true; try { localStorage.setItem("ps_coop_how", "1"); } catch (e) {} howTo(false); }
      }, 500);
      setInterval(() => { sendStat(); leaderTick(); hud(); }, 2500);
    },
    open: openMenu,
    active,
    // for the Interact menu (ghosts.js): extra buttons when the person you're facing is on Co-op with you
    actionsFor(id) {
      const p = partners().find(x => x.id === id); if (!p) return [];
      const out = [];
      if (canSwapWith(p)) out.push({ key: "swap", label: "🔀 Swap worlds" });
      if (p.gifts) { out.push({ key: "potion", label: "🧪 Send Potion" }); out.push({ key: "heal", label: "💖 Heal team" }); }
      return out;
    },
    act(id, key) { if (key === "swap") return askSwap(id); if (key === "potion" || key === "heal") return sendGift(id, key); },
    _test: { CHAPTERS, chapter, done, barOf, pairDone, setMem: (m) => { mem = m; }, setTables: (t) => { tables = t; }, state: () => ({ mission, base, live, peers, swap, romHash }), myProgress, startBaseline, watch, addItem, healParty, packWorld, loadWorld, onMsg },
  };
})();
