"use strict";
// fh-hud (client): replaces the game's HUD with ours (health, stamina, mana, hunger, thirst, house crest, spell bar, flight HUD).
// Every native HUD group is hidden unless the server config switches it on ("native", or the older keepGroups; default: the minimap).
// The page is a pure overlay: it never takes focus, so mouse and keyboard stay with the game.
// Work is kept small: one 100 ms loop instead of five timers, spells follow the game's own events instead of being polled,
// cooldowns count down inside the page, and each kind of data goes to the page on its own channel only when it changed.
(() => {
  // Key bindings outlive their resource: drop them when it stops, or the key later errors with "The function belongs to a resource that has stopped".
  const __binds = [];
  const bindKey = (key, fn) => { const ok = Key.bind(key, fn); __binds.push([key, fn]); return ok; };
  try { Events.on("resourceStop", (name) => { if (name !== "fh-hud") return; for (const [k, f] of __binds) { try { Key.unbind(k, f); } catch (_) { try { Key.unbind(k); } catch (__) {} } } __binds.length = 0; }); } catch (_) {}
  const URL = "fw://resources/fh-hud/dist/index.html";
  let view = -1, ready = false, shown = false, covered = false, stats = null, lastHealth = "";
  let keep = ["minimap"];
  let native = {};   // group name (normalised) -> true: leave it to the game, false: hide it

  const parse = (raw) => {
    if (typeof raw !== "string") return raw && typeof raw === "object" ? raw : {};
    try { const v = JSON.parse(raw); return v && typeof v === "object" ? v : {}; } catch (_) { return {}; }
  };
  const hudApi = () => typeof Hud === "object" && Hud && typeof Hud.groups === "function" && typeof Hud.hideGroup === "function";
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
  const kept = (g) => (Object.prototype.hasOwnProperty.call(native, norm(g)) ? native[norm(g)] === true : keep.some((k) => norm(g).includes(k)));
  const groups = () => { try { return Hud.groups() || []; } catch (_) { return []; } };
  const live = () => shown && ready && view >= 0 && !covered;    // the page exists and is on screen
  const toPage = (name, data) => { if (view >= 0 && ready) { try { Web.emit(view, name, data); } catch (_) {} } };

  // ---- native HUD: hide everything except keepGroups ----
  // Mounting/dismounting makes the game rebuild part of its HUD: the new pieces are visible again for a moment,
  // so hiding is renewed every two seconds, and with a fast burst around mount changes.
  const hidden = new Set();
  const known = new Map(); // group -> addresses of widgets already seen
  let sweepPausedUntil = 0;   // other scripts can pause the sweep (fh-hud:pauseSweep { ms }): hiding native pieces while the game runs an ability can cancel it
  Events.on("fh-hud:pauseSweep", (raw) => { const ms = Number(parse(raw).ms); if (Number.isFinite(ms) && ms > 0) sweepPausedUntil = Math.max(sweepPausedUntil, Date.now() + Math.min(ms, 30000)); });
  let testNative = false, testStamina = false;   // /hudtest: switch a part off to find out what disturbs something else
  function sweep(log) {
    if (!shown || !hudApi() || testNative || Date.now() < sweepPausedUntil) return;
    for (const g of groups()) {
      if (kept(g)) { if (hidden.has(g)) { try { Hud.showGroup(g); } catch (_) {} hidden.delete(g); } continue; }
      let fresh = false;
      if (typeof Hud._groupState === "function") {
        try {
          const list = (Hud._groupState(g)?.widgets || []).map((w) => String(w.address || ""));
          const seen = known.get(g);
          if (seen) fresh = list.some((a) => a && !seen.has(a));
          known.set(g, new Set(list));
        } catch (_) {}
      }
      try {
        if (fresh) { Hud.showGroup(g); Hud.hideGroup(g); if (log) console.info(`[fh-hud] ${g}: new native piece hidden`); }
        else Hud.hideGroup(g);
        hidden.add(g);
      } catch (_) {}
    }
  }
  function releaseNative() {
    if (!hudApi()) return;
    for (const g of [...hidden]) { try { Hud.showGroup(g); } catch (_) {} }
    hidden.clear();
    known.clear();
  }
  // ---- nametags and broom crosshair: ArcaneMP's own switches. Changed only when the config asks for something other than
  // the default, and put back to what they were when the HUD goes away.
  let extraUndo = [];
  function applyExtras() {
    if (extraUndo.length) return;
    const tags = stats && stats.nametags && typeof stats.nametags === "object" ? stats.nametags : {};
    const change = (label, ns, set, get, value) => {
      try {
        if (!ns || typeof ns[set] !== "function") return console.warn(`[fh-hud] ${label}: not available in this ArcaneMP version`);
        const before = typeof ns[get] === "function" ? ns[get]() === true : !value;
        if (before === value) return;
        ns[set](value);
        extraUndo.push(() => ns[set](before));
      } catch (error) { console.error(`[fh-hud] ${label} failed: ${error && error.message}`); }
    };
    const tagApi = typeof Nametags === "object" ? Nametags : null;
    if (tags.visible === false) change("nametags.visible", tagApi, "setVisible", "isVisible", false);
    if (tags.health === false) change("nametags.health", tagApi, "setHealthVisible", "isHealthVisible", false);
    if (tags.self === true) change("nametags.self", tagApi, "setSelfVisible", "isSelfVisible", true);
    if (stats && stats.broomCrosshair === true) change("broomCrosshair", typeof Camera === "object" ? Camera : null, "setBroomCrosshair", "getBroomCrosshair", true);
  }
  function releaseExtras() {
    for (const undo of extraUndo) { try { undo(); } catch (_) {} }
    extraUndo = [];
  }

  let burstTimer = 0, burstUntil = 0;
  function startBurst() {
    burstUntil = Date.now() + 3000;
    if (burstTimer) return;
    burstTimer = setInterval(() => { sweep(true); if (Date.now() >= burstUntil) { clearInterval(burstTimer); burstTimer = 0; } }, 50);
  }

  // ---- view ----
  function ensureView() {
    if (view >= 0) return view;
    try { view = Web.createView(URL, { visible: false }); } catch (_) { view = -1; }
    if (view < 0) return view;
    Web.on(view, "ready", () => { ready = true; pushAll(true); });
    return view;
  }
  function pushAll(force) {
    if (!live()) return;
    toPage("stats", pageStats());
    pushHealth(force); pushStamina(true); pushMana(true); pushSpells(true); pushBroom(true);
    toPage("voice", { level: voiceLevel });
  }
  function show() {
    if (ensureView() < 0) return;
    if (!shown) {
      shown = true;
      if (!covered) Web.showView(view); // no focusView
      console.info(`[fh-hud] native HUD groups: ${groups().join(", ")}`);
    }
    applyExtras();
    sweep(true);
    pushAll(true);
  }
  function hide() {
    shown = false;
    covered = false;
    try { LocalPlayer.setSprintEnabled(true); LocalPlayer.setDodgeEnabled(true); } catch (_) {}
    ST.sprintOff = false; ST.dodgeOff = false; ST.exhausted = false; staminaStop();
    manaRelease();
    hideVoiceRing();
    if (view >= 0) Web.hideView(view);
    releaseNative();
    releaseExtras();
  }
  // What the page needs besides the live numbers.
  function pageStats() {
    const s = stats || {};
    return {
      hunger: Number(s.hunger), thirst: Number(s.thirst), features: s.features || {}, playerId: s.playerId, showId: s.showId !== false, house: s.house || null,
      effects: s.effects || "normal", iconBase: s.iconBase || "", layout: s.layout || null,
      costs: manaCfg().enabled === false ? {} : parse(manaCfg().costs),   // a spell the player cannot pay for is greyed out
    };
  }

  // ---- health (the game has no health event: read it, send only a change) ----
  function readHealth() {
    try {
      const info = LocalPlayer.stateInfo;
      const hp = info.getHealth(), max = info.getMaxHealth();
      if (!Number.isFinite(hp) || !Number.isFinite(max) || max <= 0) return null;
      return { hp, max, dead: info.isDead() === true || info.isNearDeathKneeling() === true };
    } catch (_) { return null; }
  }
  function pushHealth(force) {
    if (!live()) return;
    const h = readHealth();
    const key = h ? `${Math.round(h.hp)}/${Math.round(h.max)}/${h.dead}` : "";
    if (!force && key === lastHealth) return;
    lastHealth = key;
    toPage("health", h);
  }

  // ---- spell bar: the game's loadout and cooldown EVENTS tell when to read; casting stays with the game ----
  // Cooldowns are kept as { remaining, total, at } and counted down by the page itself, so nothing is polled for them.
  const cdMap = new Map();   // spell -> { r, t, at }
  let lastSpells = "", spellTimer = 0;
  const spellApi = () => (typeof Spells === "object" && Spells && typeof Spells.loadout === "function" ? Spells : null);
  function readSlots() {
    const api = spellApi();
    if (!api) return null;
    try {
      const set = Number(api.currentLoadout());
      const cur = api.loadout(Number.isInteger(set) ? set : undefined);
      if (!cur || !Array.isArray(cur.slots)) return null;
      const sets = [];
      for (let i = 0; i < 4; i++) {
        let st = null;
        try { st = i === cur.index ? cur : api.loadout(i); } catch (_) {}
        if (st && Array.isArray(st.slots) && (i === cur.index || st.slots.some(Boolean))) sets.push(i);
      }
      return { set: cur.index, sets, slots: cur.slots.slice(0, 4).map((s) => s || null) };
    } catch (_) { return null; }
  }
  const round1 = (v) => Math.round(v * 10) / 10;
  function cooldownsNow() {
    const out = {}, now = Date.now();
    for (const [name, c] of cdMap) {
      const left = c.r - (now - c.at) / 1000;
      if (left > 0) out[name] = { r: round1(left), t: round1(c.t) }; else cdMap.delete(name);
    }
    return out;
  }
  // Replace the local picture by what the game reports now. Returns true when it differs enough to matter.
  function resyncCooldowns() {
    const api = spellApi();
    if (!api || typeof api.cooldowns !== "function") return false;
    let running = [];
    try { running = api.cooldowns() || []; } catch (_) { return false; }
    const before = cooldownsNow(), now = Date.now();
    let changed = false;
    const seen = new Set();
    for (const c of running) {
      if (!c || !c.spell || !(c.remaining > 0) || !(c.total > 0)) continue;
      seen.add(c.spell);
      const old = before[c.spell];
      if (!old || Math.abs(old.r - c.remaining) > 0.6) changed = true;
      cdMap.set(c.spell, { r: c.remaining, t: c.total, at: now });
    }
    for (const name of Object.keys(before)) if (!seen.has(name)) { cdMap.delete(name); changed = true; }
    return changed;
  }
  // Mounted (broom, hippogriff, thestral, graphorn): the flight HUD replaces the spell bar.
  function riding() {
    const ask = (ns) => { try { return !!ns && typeof ns === "object" && typeof ns.mounted === "function" && ns.mounted() === true; } catch (_) { return false; } };
    return ask(typeof Broom === "undefined" ? null : Broom) || ask(typeof FlyingMount === "undefined" ? null : FlyingMount) || ask(typeof GroundMount === "undefined" ? null : GroundMount);
  }
  let slotsCache = null;   // the loadout is read again only when the game says it changed (or every 2 s as a safety net)
  function pushSpells(force, reread = true) {
    if (!live()) return;
    if (riding()) slotsCache = null;
    else if (reread || !slotsCache) slotsCache = readSlots();
    const base = slotsCache;
    const cd = base ? cooldownsNow() : {};
    // Only the membership of the cooldowns is part of the key: the page counts the seconds down itself.
    const key = JSON.stringify([base, Object.keys(cd).sort(), Object.values(cd).map((c) => c.t)]);
    if (!force && key === lastSpells) return;
    lastSpells = key;
    toPage("spells", base ? { ...base, cd } : null);
  }
  function queueSpells() {
    if (spellTimer) return;
    spellTimer = setTimeout(() => { spellTimer = 0; pushSpells(false); }, 30);
  }
  try {
    Events.on("spellLoadoutChanged", () => queueSpells());
    Events.on("spellAssignment", () => queueSpells());
    Events.on("spellCooldownChanged", (spell, cd) => {
      if (!spell) return;
      if (cd && cd.remaining > 0 && cd.total > 0) cdMap.set(String(spell), { r: cd.remaining, t: cd.total, at: Date.now() }); else cdMap.delete(String(spell));
      pushSpells(true, false);   // one small message per cast or change; the slots are not read again
    });
  } catch (_) {}
  // real cast / stop events from the game: the slot lights up when its spell is cast, and sustained spells
  // (Lumos, Wingardium Leviosa, Disillusionment) stay lit until the game says they stopped.
  const spellName = (path) => (String(path || "").match(/\/Spells\/([^/]+)\//) || [])[1] || "";
  const relayCast = (path, on) => { const name = spellName(path); if (name) toPage("spellevt", { name, on }); };
  try { Events.on("localSpellCast", (path) => relayCast(path, true)); Events.on("localSpellStopped", (path) => relayCast(path, false)); } catch (_) {}

  // ---- flight HUD: boost meter ----
  let lastBroom = "null", boostMax = 1;
  function readBroom() {
    if (typeof Broom !== "object" || !Broom || typeof Broom.mounted !== "function" || typeof Broom.state !== "function") return null;
    try {
      if (Broom.mounted() !== true) return null;
      const st = Broom.state();
      if (!st || typeof st.boost !== "number" || !Number.isFinite(st.boost)) return null;
      if (st.boost > boostMax) boostMax = st.boost > 1 ? Math.max(100, st.boost) : 1; // 0..1 or 0..100
      return { b: Math.round(Math.max(0, Math.min(1, st.boost / boostMax)) * 1000) / 1000, t: st.turbo === true };
    } catch (_) { return null; }
  }
  function pushBroom(force) {
    if (!live()) return;
    const data = readBroom();
    const key = JSON.stringify(data);
    if (!force && key === lastBroom) return;
    lastBroom = key;
    toPage("broom", data);
  }

  // ---- one loop: 100 ms, cheap checks only ----
  let wasRiding = null, beat = 0;
  setInterval(() => {
    beat++;
    const now = riding();
    if (wasRiding !== null && now !== wasRiding) { startBurst(); queueSpells(); }
    wasRiding = now;
    if (now) { try { if (Broom.state().mountSettled === false) startBurst(); } catch (_) {} }
    if (live()) {
      if (beat % 2 === 0) pushHealth(false);   // 200 ms
      if (now || lastBroom !== "null") pushBroom(false);
    }
    if (beat % 20 === 0) {                      // 2 s: safety nets, the events do the real work
      sweep(false);
      if (live() && !now) { const moved = resyncCooldowns(); pushSpells(moved); }
    }
  }, 100);

  // ---- stamina ----
  // Sprinting drains it, a dodge costs it, it comes back after a short pause. At 0 you cannot sprint or dodge until it is back to resumeAt.
  // The game reports both (ArcaneMP 1.17): LocalPlayer.isSprinting() with the event localSprintChanged, and the event localDodged.
  // Neither happens while mounted, so nothing is spent on a broom or a creature. Sprint and dodge are held off with
  // LocalPlayer.setSprintEnabled / setDodgeEnabled (one hold per resource, dropped when the resource stops).
  // The timer only runs while the value is moving (sprinting or filling up again).
  const ST = { value: 100, max: 100, init: false, exhausted: false, lastUse: 0, lastTick: 0, sprintOff: false, dodgeOff: false, timer: 0, pushed: -1 };
  const staminaCfg = () => (stats && stats.stamina && typeof stats.stamina === "object" ? stats.stamina : { max: 100, sprintPerSecond: 8, dodgeCost: 20, regenPerSecond: 12, regenDelaySeconds: 1, resumeAt: 20 });
  const canTellSprint = typeof LocalPlayer.isSprinting === "function";
  if (!canTellSprint) console.warn("[fh-hud] stamina needs ArcaneMP 1.17 or newer: sprint and dodge are not limited");
  const sprintingNow = () => { try { return LocalPlayer.isSprinting() === true; } catch (_) { return false; } };
  function holdSprint(off) { if (ST.sprintOff === off) return; ST.sprintOff = off; try { LocalPlayer.setSprintEnabled(!off); } catch (_) {} }
  function holdDodge(off) { if (ST.dodgeOff === off) return; ST.dodgeOff = off; try { LocalPlayer.setDodgeEnabled(!off); } catch (_) {} }
  function staminaStop() { if (ST.timer) { clearInterval(ST.timer); ST.timer = 0; } }
  function pushStamina(force) {
    if (!live()) return;
    const v = Math.round(ST.value * 2) / 2;
    if (!force && v === ST.pushed) return;
    ST.pushed = v;
    toPage("stamina", { v: ST.value, max: ST.max });
  }
  function staminaApply() {
    const cfg = staminaCfg();
    ST.value = Math.max(0, Math.min(ST.max, ST.value));
    if (ST.value <= 0) ST.exhausted = true;
    else if (ST.exhausted && ST.value >= (Number(cfg.resumeAt) || 0)) ST.exhausted = false;
    holdSprint(ST.exhausted);
    holdDodge(ST.exhausted || ST.value < (Number(cfg.dodgeCost) || 0));
    pushStamina(false);
  }
  function staminaTick() {
    const cfg = staminaCfg(), now = Date.now();
    ST.max = Number(cfg.max) || 100;
    if (!ST.init) { ST.init = true; ST.value = ST.max; }
    if (!shown || !stats || testStamina || !canTellSprint || cfg.enabled === false) {
      holdSprint(false); holdDodge(false); staminaStop();
      if (cfg.enabled === false) { ST.value = ST.max; ST.exhausted = false; }
      return;
    }
    const dt = Math.max(0, Math.min(0.5, (now - ST.lastTick) / 1000));
    ST.lastTick = now;
    const sprinting = sprintingNow();
    if (sprinting) { ST.value -= (Number(cfg.sprintPerSecond) || 0) * dt; ST.lastUse = now; }
    else if (now - ST.lastUse >= (Number(cfg.regenDelaySeconds) || 0) * 1000) ST.value += (Number(cfg.regenPerSecond) || 0) * dt;
    staminaApply();
    if (!sprinting && ST.value >= ST.max) staminaStop();
  }
  function staminaWake() {
    if (!ST.timer) { ST.lastTick = Date.now(); ST.timer = setInterval(staminaTick, 100); }
    staminaTick();
  }
  Events.on("localSprintChanged", () => staminaWake());
  Events.on("localDodged", (info) => {
    if (!info || info.refused) return;
    staminaWake();
    if (!ST.timer && !(shown && stats && canTellSprint && !testStamina && staminaCfg().enabled !== false)) return;   // switched off
    ST.value -= Number(staminaCfg().dodgeCost) || 0;
    ST.lastUse = Date.now();
    staminaApply();
    if (!ST.timer) { ST.lastTick = Date.now(); ST.timer = setInterval(staminaTick, 100); }
  });

  // ---- mana ----
  // Each listed spell costs mana; what is not listed (the basic cast, Protego) is free. A spell that costs more than what is left
  // is refused by the game itself (Spells.blockCasts, ArcaneMP 1.18): it does not fire and plays the failed cast.
  // Like stamina it is run by the player's own client: a soft limit, not an anti-cheat.
  const MN = { value: 100, init: false, lastUse: 0, lastTick: 0, timer: 0, pushed: -1, blocked: "", lit: new Set(), stopped: {} };
  const SUSTAINED = ["lumos", "wingardium", "disillusionment"];   // stay on until cast again: putting one out is free and never refused
  const manaCfg = () => (stats && stats.mana && typeof stats.mana === "object" ? stats.mana : {});
  const manaMax = () => Number(manaCfg().max) || 100;
  const canBlock = () => typeof Spells === "object" && !!Spells && typeof Spells.blockCasts === "function";
  if (!canBlock()) console.warn("[fh-hud] mana needs ArcaneMP 1.18 or newer: spells are not limited");
  const manaOn = () => shown && !!stats && canBlock() && manaCfg().enabled !== false;
  // What a cast is called: the spell's folder-and-record name, or the id of a spell defined by a script.
  const castName = (path) => {
    const object = String(path || "").split(/[./]/).pop() || "";
    return object.replace(/^DA_/i, "").replace(/SpellRecord(DH)?$/i, "").toLowerCase();
  };
  const costTable = () => new Map(Object.entries(parse(manaCfg().costs)).map(([name, cost]) => [name.toLowerCase(), [name, Number(cost) || 0]]));
  function manaRelease() {
    if (MN.timer) { clearInterval(MN.timer); MN.timer = 0; }
    if (MN.blocked) { MN.blocked = ""; try { Spells.unblockCasts(); } catch (_) {} }
  }
  function pushMana(force) {
    if (!live()) return;
    const v = Math.round(MN.value * 2) / 2;
    if (!force && v === MN.pushed) return;
    MN.pushed = v;
    toPage("mana", { v: MN.value, max: manaMax() });
  }
  // Refuses every spell that now costs too much. Called only when something changed; the game is told only when the list did.
  function manaApply() {
    MN.value = Math.max(0, Math.min(manaMax(), MN.value));
    pushMana(false);
    if (!manaOn()) return manaRelease();
    const list = [];
    for (const [key, [name, cost]] of costTable()) {
      if (cost > MN.value && !MN.lit.has(key)) list.push(name, `DA_${name}SpellRecord`, `DA_${name}SpellRecordDH`);
    }
    const sig = list.join(",");
    if (sig === MN.blocked) return;
    try { if (list.length) Spells.blockCasts(list, { fizzle: true }); else Spells.unblockCasts(); MN.blocked = sig; }
    catch (error) { console.error(`[fh-hud] mana block failed: ${error && error.message}`); }
  }
  function manaTick() {
    const cfg = manaCfg(), now = Date.now();
    const dt = Math.max(0, Math.min(0.5, (now - MN.lastTick) / 1000));
    MN.lastTick = now;
    if (manaOn() && now - MN.lastUse >= (Number(cfg.regenDelaySeconds) || 0) * 1000) MN.value += (Number(cfg.regenPerSecond) || 0) * dt;
    manaApply();
    if (MN.value >= manaMax() && MN.timer) { clearInterval(MN.timer); MN.timer = 0; }
  }
  // The timer only runs while the mana is below full.
  function manaWake() {
    if (!MN.init && stats) { MN.init = true; MN.value = manaMax(); }
    manaApply();
    if (manaOn() && !MN.timer && MN.value < manaMax()) { MN.lastTick = Date.now(); MN.timer = setInterval(manaTick, 100); }
  }
  try {
    Events.on("localSpellCast", (path) => {
      if (!manaOn()) return;
      const key = castName(path), entry = costTable().get(key);
      if (!entry) return;
      if (SUSTAINED.includes(key)) {
        // the recast that puts it out: already on, or reported just after the game said it stopped
        if (MN.lit.has(key) || Date.now() - (MN.stopped[key] || 0) < 400) return;
        MN.lit.add(key);
      }
      MN.value -= entry[1];
      MN.lastUse = Date.now();
      manaWake();
    });
    Events.on("localSpellStopped", (path) => {
      const key = castName(path);
      if (!MN.lit.delete(key)) return;
      MN.stopped[key] = Date.now();
      manaWake();
    });
    Events.on("localSpellCastBlocked", () => { if (MN.blocked && live()) toPage("manaLow", {}); });
  } catch (_) {}
  // other scripts (through the server: fh-hud:setMana / fh-hud:addMana) set or add mana
  Events.on("fh-hud:mana", (raw) => {
    const v = parse(raw);
    if (Number.isFinite(Number(v.set))) MN.value = Number(v.set);
    else if (Number.isFinite(Number(v.add))) MN.value += Number(v.add);
    else return;
    MN.init = true;
    manaWake();
  });

  // ---- voice range: N cycles 2 / 5 / 10 / 25 / 50 m. Shown by the HUD, announced to other scripts. ----
  // The server applies it to the voice chat (Voice.setPlayerRange) when it gets fh-hud:voiceRange.
  const VOICE_RANGES = [2, 5, 10, 25, 50].map((m) => ({ name: `${m} m`, meters: m }));
  let voiceLevel = 3;
  // A ring on the ground around the player, for a few seconds after the range changes: how far people can really hear you.
  // It is a Shapes ring that follows the local player (only this player sees it), faded out and then destroyed.
  const RING_KEY = "fh-hud:voice", RING_COLOR = { r: 0.95, g: 0.78, b: 0.4 };
  let ringTimers = [];
  function hideVoiceRing() {
    for (const t of ringTimers) clearTimeout(t);
    ringTimers = [];
    try { if (typeof Shapes === "object" && Shapes) Shapes.destroy(RING_KEY); } catch (_) {}
  }
  function showVoiceRing(meters) {
    if (typeof Shapes !== "object" || !Shapes || typeof Shapes.create !== "function") return;
    const cfg = stats && stats.voiceRing && typeof stats.voiceRing === "object" ? stats.voiceRing : {};
    if (cfg.enabled === false) return;
    const total = Math.max(1, Math.min(15, Number(cfg.seconds) || 4)) * 1000, fade = Math.min(700, total / 2), steps = 7;
    hideVoiceRing();
    const paint = (k) => ({ color: { ...RING_COLOR, a: 0.9 * k }, fill: { ...RING_COLOR, a: 0.1 * k } });
    try { Shapes.create(RING_KEY, { type: "ring", radius: meters * 100, attachTo: "localPlayer", ground: true, thickness: Math.max(1, Math.min(30, Number(cfg.thickness) || 4)), ...paint(1) }); }
    catch (error) { console.error(`[fh-hud] voice ring failed: ${error && error.message}`); return; }
    for (let i = 1; i <= steps; i++) ringTimers.push(setTimeout(() => { try { Shapes.update(RING_KEY, paint(Math.max(0.02, 1 - i / steps))); } catch (_) {} }, total - fade + (fade * i) / steps));
    ringTimers.push(setTimeout(hideVoiceRing, total + 50));
  }
  function setVoiceRange(level) {
    voiceLevel = level;
    const r = VOICE_RANGES[level - 1];
    showVoiceRing(r.meters);
    toPage("voice", { level });
    try { Events.emit("fh-hud:voiceRange", { level, name: r.name, meters: r.meters }); } catch (_) {}
    try { Events.emitServer("fh-hud:voiceRange", JSON.stringify({ level })); } catch (_) {}
    try { Game.notify(`Voice: ${r.name}`); } catch (_) {}
  }
  try { bindKey("n", () => { if (shown) setVoiceRange((voiceLevel % VOICE_RANGES.length) + 1); }); } catch (error) { console.error(`[fh-hud] cannot bind n: ${error && error.message}`); }

  // ---- other pages: a full-screen page of ours (menu, map, inventory, wardrobe...) tells the HUD to step aside with the client event fh-hud:cover { held } ----
  // No polling: the HUD only reacts to that event. While it is covered nothing is sent to the page.
  Events.on("fh-hud:cover", (raw) => {
    const said = parse(raw), held = said.held === true;
    // A page that hid the native groups itself (fh-characters) hands them over still hidden: we show the ones left to the game and keep the rest.
    if (held) { try { Events.emit("fh-hud:here", "{}"); } catch (_) {} }
    if (Array.isArray(said.release)) { for (const g of said.release) hidden.add(String(g)); if (shown) { sweep(false); startBurst(); } }
    if (held === covered) return;
    covered = held;
    if (!shown || view < 0) return;
    try { if (held) Web.hideView(view); else { Web.showView(view); pushAll(true); sweep(false); } } catch (_) {}
  });

  // ---- voice: the voice gauge lights up while the local player talks (client events voiceStart / voiceStop) ----
  const talking = (on) => toPage("talking", { on });
  try { Events.on("voiceStart", () => talking(true)); Events.on("voiceStop", () => talking(false)); } catch (_) {}

  // ---- server events ----
  let helloTimer = 0;
  Events.on("fh-hud:stats", (raw) => {
    stats = parse(raw);
    if (Array.isArray(stats.keepGroups)) keep = stats.keepGroups.map(norm).filter(Boolean);
    native = {};
    for (const [g, on] of Object.entries(parse(stats.native))) native[norm(g)] = on === true;
    if (helloTimer) { clearInterval(helloTimer); helloTimer = 0; }
    show();
    toPage("stats", pageStats());
    hungerCheck();
    staminaWake();
    manaWake();
  });
  // hunger comes from the server; at or below confusionAt the screen gets a dizzy, washed-out look
  const HG = { on: false };
  const FADE_IN = 8, FADE_OUT = 3;   // seconds: the effect builds up slowly, stays steady, and fades out when the hunger is back above the threshold
  function hungerFx(on) {
    if (on === HG.on) return;
    HG.on = on;
    if (!on) { try { Camera.removePostProcess("fh-hunger", FADE_OUT); } catch (_) {} return; }
    let names = null;
    try { names = new Set((Camera.postProcessSettings() || []).map((n) => String((n && n.name) || n))); } catch (_) {}
    const want = { ColorSaturation: 0.55, VignetteIntensity: 0.85, SceneFringeIntensity: 2.5, MotionBlurAmount: 0.6, MotionBlurMax: 40, BloomIntensity: 1.3 };
    const settings = {};
    for (const k of Object.keys(want)) if (!names || names.has(k)) settings[k] = want[k];
    try { Camera.setPostProcess("fh-hunger", { settings, fade: FADE_IN }); } catch (error) { console.error(`[fh-hud] hunger effect failed: ${error && error.message}`); HG.on = false; }
  }
  function hungerCheck() {
    // hunger or thirst, whichever is at or below its own threshold
    const low = (name) => {
      const cfg = stats && stats[`${name}Cfg`];
      const featured = !stats || !stats.features || stats.features[name] !== false;
      return featured && Number(stats[name]) <= (cfg ? Number(cfg.confusionAt) : 10);
    };
    hungerFx(!!stats && shown && (low("hunger") || low("thirst")));
  }
  Events.on("fh-hud:hunger", (raw) => {
    const v = parse(raw), n = Number(v.hunger);
    if (!stats || !Number.isFinite(n)) return;
    stats.hunger = n;
    if (live()) toPage("hunger", { v: n });
    hungerCheck();
  });
  Events.on("fh-hud:thirst", (raw) => {
    const v = parse(raw), n = Number(v.thirst);
    if (!stats || !Number.isFinite(n)) return;
    stats.thirst = n;
    if (live()) toPage("thirst", { v: n });
    hungerCheck();
  });
  // other scripts (through the server: fh-hud:setStamina / fh-hud:addStamina) set or add stamina
  Events.on("fh-hud:stamina", (raw) => {
    const v = parse(raw);
    if (Number.isFinite(Number(v.set))) ST.value = Number(v.set);
    else if (Number.isFinite(Number(v.add))) ST.value += Number(v.add);
    else return;
    ST.value = Math.max(0, Math.min(ST.max, ST.value));
    if (ST.value >= (Number((staminaCfg() || {}).resumeAt) || 0)) ST.exhausted = false;
    ST.lastUse = Date.now();
    pushStamina(true);
    staminaWake();
  });
  // /hudtest native | stamina | off: turns the native-HUD hiding or the stamina holds off (and on again) for testing
  Events.on("fh-hud:test", (raw) => {
    const what = String(parse(raw).what || "").toLowerCase();
    if (what === "native") { testNative = !testNative; if (testNative) releaseNative(); else sweep(true); }
    else if (what === "stamina") { testStamina = !testStamina; staminaWake(); }
    else if (what === "off") { testNative = false; testStamina = false; sweep(true); staminaWake(); }
    else return Game.notify("[hudtest] /hudtest native | stamina | off");
    Game.notify(`[hudtest] native HUD hiding ${testNative ? "OFF" : "on"}, stamina ${testStamina ? "OFF" : "on"}`);
  });
  // /hudgroups [seconds]: writes the native HUD groups and their state to the server log now and again after N seconds (open a game page in between), to learn what changes
  Events.on("fh-hud:groups", (raw) => {
    const wait = Math.max(0, Math.min(30, Number(parse(raw).seconds) || 0));
    const dump = (label) => {
      const out = [];
      for (const g of groups()) {
        let st = null;
        try { st = typeof Hud._groupState === "function" ? Hud._groupState(g) : null; } catch (_) {}
        const rest = {};
        if (st && typeof st === "object") for (const [k, v] of Object.entries(st)) if (k !== "widgets") rest[k] = v;
        out.push(`${g} w=${st && Array.isArray(st.widgets) ? st.widgets.length : "?"} ${JSON.stringify(rest).slice(0, 120)}`);
      }
      try { Events.emitServer("fh-hud:groupsDump", JSON.stringify({ label, lines: out })); } catch (_) {}
    };
    dump("now");
    if (wait) setTimeout(() => dump(`after ${wait}s`), wait * 1000);
    Game.notify(wait ? `[hudgroups] dump now and in ${wait}s: open the page now` : "[hudgroups] dumped");
  });
  Events.on("fh-hud:hide", hide);
  Events.on("resourceStop", (name) => { if (name === "fh-hud") { hungerFx(false); hide(); } });

  // Ask for the data; if the server was not ready (character not chosen yet) ask again every 5 s for up to three minutes.
  let hellos = 0;
  const hello = () => { try { Events.emitServer("fh-hud:hello", "{}"); } catch (_) {} };
  hello();
  helloTimer = setInterval(() => { if (stats || ++hellos > 36) { clearInterval(helloTimer); helloTimer = 0; } else hello(); }, 5000);
  console.info("[fh-hud] ready");
})();
