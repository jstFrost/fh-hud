"use strict";
// fh-hud (server): health, stamina, hunger, house crest, spell bar and flight HUD for ArcaneMP.
// It needs nothing but ArcaneMP. Other resources are used only when they are there:
//   hmp-core    -> one hunger value per character instead of one per account; staff by group
//   hmp-houses  -> the house crest follows the player's house
//   hmp-admin   -> staff permissions for the test commands
// The client is not trusted: it can only say "hello" and report its own voice range.
//   Stamina is run by the player's own client (only it sees the keys), so it is presentation plus a soft limit.
//   Hunger is run here: the server owns the value, keeps it per character and takes the health at 0.

const fs = require("node:fs");
const path = require("node:path");
const util = require("./lib/util.js");
const { lower, messageOf, parsePayload, intIn, clampInt, text, createLimiter, createFiles } = util;

const logger = {
  info: (m) => console.log(`[fh-hud] ${m}`),
  warn: (m) => console.warn(`[fh-hud] ${m}`),
  error: (m) => console.error(`[fh-hud] ${m}`),
};
const files = createFiles({ fs, path, logger });
const soft = (name) => {
  try { const api = Imports.get(name); return api && Object.keys(api).length ? api : null; } catch (_) { return null; }
};

// ---- configuration
const CONFIG_FILE = path.resolve(process.cwd(), process.env.FH_HUD_CONFIG || "data/fh-hud.json");
const DEFAULTS = {
  keepGroups: ["MiniMap"],   // native HUD groups whose name contains one of these stay visible; everything else is hidden
  admins: [],                // accountIds that may use the test commands (hmp-core groups and hmp-admin are honoured too)
  adminGroup: { key: "admin", minimumGrade: 1 },   // hmp-core group that counts as staff
  effects: "normal",         // "full": every animation. "normal": without the ones that repaint every frame. "lite": almost still.
  showPlayerId: true,        // the player id under the crest
  voiceRing: { enabled: true, seconds: 4, thickness: 4 },   // a ring on the ground showing the voice range for a few seconds after N changes it (thickness of the line, 1-30)
  iconBase: "",              // optional URL prefix for spell icons without art of their own: <iconBase><SpellName>.webp
  layout: { hud: { x: 30, y: 26, s: 0.78 }, bar: { x: 46, y: 28, s: 1 } },   // pixels from the top-left / bottom-right, and scale
  stamina: {
    enabled: true,           // false: no stamina bar, sprint and dodge are never limited
    max: 100,
    sprintPerSecond: 8,      // drained while sprinting
    dodgeCost: 20,           // each dodge / roll; below this you cannot dodge
    regenPerSecond: 12,      // comes back while not sprinting
    regenDelaySeconds: 1,    // pause after sprinting or dodging before it starts coming back
    resumeAt: 20,            // after it hits 0, sprint and dodge stay off until it is back to this
  },
  hunger: {
    enabled: true,           // false: no hunger gauge, no hunger drain, no starvation
    hours: 4,                // a full stomach (100) lasts this long, counted while the character is in the game
    confusionAt: 10,         // at or below this the screen gets the confusion effect
    starveDamagePercent: 10, // at 0: this share of max health is taken...
    starveEverySeconds: 10,  // ...every this many seconds
    canKill: false,          // false: starving leaves you at 1 health at least
    saveEverySeconds: 60,    // how often the values are written to data/fh-hud/players.json
  },
};
const plain = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
function loadConfig() {
  let saved = null;
  try { saved = files.read(CONFIG_FILE); } catch (error) { logger.error(`Cannot read ${CONFIG_FILE}: ${messageOf(error)}`); }
  if (saved === null) { try { files.write(CONFIG_FILE, DEFAULTS, true); } catch (_) {} }
  const s = plain(saved);
  return {
    ...DEFAULTS, ...s,
    adminGroup: { ...DEFAULTS.adminGroup, ...plain(s.adminGroup) },
    layout: { hud: { ...DEFAULTS.layout.hud, ...plain(plain(s.layout).hud) }, bar: { ...DEFAULTS.layout.bar, ...plain(plain(s.layout).bar) } },
    voiceRing: { ...DEFAULTS.voiceRing, ...plain(s.voiceRing) },
    stamina: { ...DEFAULTS.stamina, ...plain(s.stamina) },
    hunger: { ...DEFAULTS.hunger, ...plain(s.hunger) },
  };
}
const config = loadConfig();
const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
// A number a script or an admin typed: a number or a numeric string, never null, "" or NaN (those would become 0).
const numeric = (v) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);
const list = (v) => (Array.isArray(v) ? v : []);

const EFFECTS = ["full", "normal", "lite"].includes(lower(config.effects)) ? lower(config.effects) : "normal";
const stamina = {
  enabled: config.stamina.enabled !== false, max: num(config.stamina.max, 10, 10000, 100),
  sprintPerSecond: num(config.stamina.sprintPerSecond, 0, 1000, 8), dodgeCost: num(config.stamina.dodgeCost, 0, 1000, 20),
  regenPerSecond: num(config.stamina.regenPerSecond, 0, 1000, 12), regenDelaySeconds: num(config.stamina.regenDelaySeconds, 0, 60, 1),
  resumeAt: num(config.stamina.resumeAt, 0, 10000, 20),
};
const hungerCfg = {
  enabled: config.hunger.enabled !== false, hours: num(config.hunger.hours, 0.01, 1000, 4), confusionAt: num(config.hunger.confusionAt, 0, 100, 10),
  starveDamagePercent: num(config.hunger.starveDamagePercent, 0, 100, 10), starveEverySeconds: num(config.hunger.starveEverySeconds, 1, 3600, 10),
  canKill: config.hunger.canKill === true, saveEverySeconds: num(config.hunger.saveEverySeconds, 5, 3600, 60),
};
const layout = {
  hud: { x: num(config.layout.hud.x, 0, 3000, 30), y: num(config.layout.hud.y, 0, 2000, 26), s: num(config.layout.hud.s, 0.4, 2, 0.78) },
  bar: { x: num(config.layout.bar.x, 0, 3000, 46), y: num(config.layout.bar.y, 0, 2000, 28), s: num(config.layout.bar.s, 0.4, 2, 1) },
};
const voiceRing = { enabled: config.voiceRing.enabled !== false, seconds: num(config.voiceRing.seconds, 1, 15, 4), thickness: num(config.voiceRing.thickness, 1, 30, 4) };
const KEEP_GROUPS = list(config.keepGroups).map((g) => text(g, 60)).filter(Boolean).slice(0, 20);
const ICON_BASE = /^https:\/\/[^\s"'<>]{1,200}$/.test(String(config.iconBase || "")) ? String(config.iconBase) : "";
const HOUSES = ["gryffindor", "slytherin", "ravenclaw", "hufflepuff"];
const VOICE_METERS = [2, 5, 10, 25, 50];

// ---- players and storage
const allPlayers = () => { try { return PlayerManager.getAll() || []; } catch (_) { return []; } };
// Player objects are compared by id, never by identity: the game may hand out a new object for the same player on every call.
const online = (player) => allPlayers().some((p) => p && p.id === player.id);
const safeKey = (v) => String(v).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
const emit = (name, payload) => { try { Events.emit(name, payload); } catch (_) {} };
const send = (player, event, payload) => { try { player.emit(event, JSON.stringify(payload)); return true; } catch (_) { return false; } };
const reply = (player, t) => { try { player.sendChat && player.sendChat(`[hud] ${t}`); } catch (_) {} };

// Whose hunger this is: the character when hmp-core runs, else the account ArcaneMP has verified.
function ownerOf(player) {
  if (!player) return null;
  const core = soft("hmp-core");
  if (core && core.characters) {
    let ch = null;
    try { ch = core.characters.active(player) || null; } catch (_) {}
    return ch ? { key: safeKey(`c${ch.id}`), charId: ch.id } : null;
  }
  return player.accountId ? { key: safeKey(`a${player.accountId}`), charId: null } : null;
}

const STORE_FILE = path.resolve(process.cwd(), "data/fh-hud/players.json");
let store = { version: 1, players: {} };
try {
  const saved = files.read(STORE_FILE);
  if (saved && typeof saved === "object" && saved.players && typeof saved.players === "object") store = { version: 1, players: saved.players };
} catch (error) { logger.error(`Cannot read ${STORE_FILE}: ${messageOf(error)}`); }
let storeDirty = false;
function flushStore() {
  if (!storeDirty) return;
  try { files.write(STORE_FILE, store, false); storeDirty = false; } catch (error) { logger.warn(`Not saved: ${messageOf(error)}`); }
}
const storeTimer = setInterval(flushStore, hungerCfg.saveEverySeconds * 1000);

// ---- per-player state
// { player, key, value, sent, lastStarve, damaged, cap, noRecovery, house, voice, sentJson, timer }
const states = new Map();   // playerId -> state
const loading = new Map();  // playerId -> Promise (one load at a time per player)
const waitingLogged = new Set();   // players already reported as waiting, so the log is not flooded

const roundHunger = (v) => Math.round(v * 100) / 100;
function remember(st) {
  store.players[st.key] = { hunger: roundHunger(st.value), ...(st.house ? { house: st.house } : {}) };
  storeDirty = true;
}
async function houseFrom(player, st) {
  let name = null;
  const houses = soft("hmp-houses");
  if (houses && houses.membership) {
    try { const m = await houses.membership.get(player); name = m && m.house ? lower(m.house) : null; } catch (_) {}
  }
  if (!name) name = st.house || null;
  return HOUSES.includes(name) ? name : null;
}
// Sends the HUD its data. Identical data is not sent twice, and several requests in a row become one.
function queueSend(player, delay = 40) {
  const st = states.get(player.id);
  if (!st || st.timer) return;
  st.timer = setTimeout(() => {
    st.timer = null;
    deliver(player).catch((e) => logger.warn(`HUD data not sent to #${player.id}: ${messageOf(e)}`));
  }, delay);
}
async function deliver(player) {
  const st = states.get(player.id);
  if (!st) return;
  const house = await houseFrom(player, st);
  if (states.get(player.id) !== st) return;
  const payload = {
    playerId: player.id, showId: config.showPlayerId !== false, features: { hunger: hungerCfg.enabled, stamina: stamina.enabled },
    hunger: Math.round(st.value), hungerCfg: { confusionAt: hungerCfg.confusionAt }, stamina, house, layout, keepGroups: KEEP_GROUPS,
    effects: EFFECTS, iconBase: ICON_BASE, voiceRing,
  };
  const json = JSON.stringify(payload);
  if (json === st.sentJson) return;
  if (send(player, "fh-hud:stats", payload)) { st.sentJson = json; st.sent = Math.round(st.value); }
}

// `character` is the one hmp-core just loaded (its event carries it; active() may not answer yet at that moment).
async function loadState(player, character) {
  if (!player) return;
  const owner = character && character.id != null ? { key: safeKey(`c${character.id}`), charId: character.id } : ownerOf(player);
  if (!owner) return;
  const old = states.get(player.id);
  if (old && old.key === owner.key) return;
  if (loading.has(player.id)) return loading.get(player.id);
  const job = (async () => {
    if (old) dropState(player, false);
    const row = store.players[owner.key];
    let value = row && Number.isFinite(row.hunger) ? row.hunger : NaN;
    let house = row && HOUSES.includes(row.house) ? row.house : null;
    if (!row && owner.charId != null) {
      // First time under the built-in store: take over what an older version kept in the character metadata.
      const core = soft("hmp-core");
      try {
        const saved = core && core.metadata ? await core.metadata.getCharacter(owner.charId, "fh-hud:hunger") : null;
        if (saved && typeof saved === "object" && Number.isFinite(Number(saved.value))) value = Number(saved.value);
      } catch (_) {}
    }
    if (!Number.isFinite(value)) value = 100;
    const now = character ? owner : ownerOf(player);
    if (!now || now.key !== owner.key || !online(player)) return;   // left or switched character while we waited
    value = Math.max(0, Math.min(100, value));
    const st = { player, key: owner.key, value, sent: Math.round(value), lastStarve: 0, damaged: false, cap: 0, noRecovery: false, house, voice: 3, sentJson: "", timer: null, lastSave: Date.now() };
    states.set(player.id, st);
    remember(st);
    queueSend(player, 0);
  })().finally(() => loading.delete(player.id));
  loading.set(player.id, job);
  return job;
}
function dropState(player, leaving) {
  const st = states.get(player.id);
  if (!st) return;
  clearTimeout(st.timer);
  if (st.noRecovery) { try { player.setHealthRecovery(true); } catch (_) {} }
  remember(st);
  states.delete(player.id);
  if (!leaving) { send(player, "fh-hud:hide", {}); flushStore(); }   // a character switch is rare: write it now
}

// ---- hunger
function setHunger(player, value) {
  const st = player && states.get(player.id);
  const n = numeric(value);
  if (!st || !Number.isFinite(n)) return false;
  st.value = Math.max(0, Math.min(100, n));
  if (st.value > 0) st.lastStarve = 0;
  remember(st);
  tell(st);
  return true;
}
const getHunger = (player) => { const st = player && states.get(player.id); return st ? st.value : null; };
function addHunger(player, delta) {
  const st = player && states.get(player.id);
  const n = numeric(delta);
  return st && Number.isFinite(n) ? setHunger(player, st.value + n) : false;
}
// Tells the client when the shown (rounded) value changed.
function tell(st) {
  const shown = Math.round(st.value);
  if (shown === st.sent) return;
  const before = st.sent;
  st.sent = shown;
  send(st.player, "fh-hud:hunger", { hunger: shown });
  st.sentJson = "";   // the next full send must not be suppressed by an old snapshot
  emit("fh-hud:hungerChanged", { player: st.player, value: shown, previous: before });
  if (shown === 0) emit("fh-hud:starving", { player: st.player });
}

let lastTick = Date.now();
setInterval(() => {
  const now = Date.now(), dt = Math.min(5, (now - lastTick) / 1000);
  lastTick = now;
  for (const st of states.values()) {
    const p = st.player;
    let vitals = null;
    try { vitals = typeof Pvp !== "undefined" ? Pvp.getVitals(p.id) : null; } catch (_) {}
    const alive = !vitals || vitals.hp > 0;
    if (!hungerCfg.enabled) { if (st.noRecovery) { try { p.setHealthRecovery(true); st.noRecovery = false; } catch (_) {} } continue; }
    if (alive) { st.value = Math.max(0, st.value - (100 / (hungerCfg.hours * 3600)) * dt); }
    tell(st);
    // While the hunger is at or below the confusion level the natural health recovery is off, otherwise the health taken at 0
    // would simply grow back. Health lost to starvation does not grow back by itself, even after eating: recovery stays off until
    // something else heals the player (a potion, a spell) or they die. `damaged` marks that, `cap` is the health after the last hit.
    if (st.damaged && (!alive || (vitals && vitals.hp > st.cap + 1))) st.damaged = false;
    const starving = st.value <= hungerCfg.confusionAt || st.damaged;
    if (starving !== st.noRecovery) { try { p.setHealthRecovery(!starving); st.noRecovery = starving; } catch (error) { logger.warn(`Health recovery not changed for #${p.id}: ${messageOf(error)}`); } }
    if (st.value <= 0 && alive && vitals && vitals.max > 0 && now - st.lastStarve >= hungerCfg.starveEverySeconds * 1000) {
      st.lastStarve = now;
      const take = vitals.max * hungerCfg.starveDamagePercent / 100;
      const next = hungerCfg.canKill ? Math.max(0, vitals.hp - take) : Math.max(Math.min(1, vitals.hp), vitals.hp - take);
      try { if (next < vitals.hp) { p.setHealth(Math.round(next)); st.damaged = true; st.cap = Math.round(next); } } catch (error) { logger.warn(`Starvation damage failed for #${p.id}: ${messageOf(error)}`); }
    }
    if (now - st.lastSave >= hungerCfg.saveEverySeconds * 1000) { st.lastSave = now; remember(st); }
  }
}, 1000);

// ---- stamina (run by the client; these only set or add)
function setStamina(player, value) {
  const n = numeric(value);
  if (!player || !stamina.enabled || !Number.isFinite(n)) return false;
  return send(player, "fh-hud:stamina", { set: num(n, 0, 100000, 0) });
}
function addStamina(player, amount) {
  const n = numeric(amount);
  if (!player || !stamina.enabled || !Number.isFinite(n)) return false;
  return send(player, "fh-hud:stamina", { add: num(n, -100000, 100000, 0) });
}

// ---- house
function setHouse(player, name) {
  const st = player && states.get(player.id);
  if (!st) return false;
  const h = name == null || name === "" ? null : lower(name);
  if (h !== null && !HOUSES.includes(h)) return false;
  st.house = h;
  remember(st);
  queueSend(player, 0);
  return true;
}
const getHouse = (player) => { const st = player && states.get(player.id); return st ? st.house : null; };

// ---- open API for other resources
//   Exports:  setHunger addHunger getHunger setStamina addStamina setHouse getHouse getVoiceRange
//   Events you can emit:  fh-hud:setHunger { player|playerId, value }   fh-hud:addHunger { player|playerId, amount }
//                         fh-hud:setStamina { player|playerId, value }  fh-hud:addStamina { player|playerId, amount }
//   Events fh-hud emits:  fh-hud:hungerChanged { player, value, previous }   fh-hud:starving { player }
//                         fh-hud:voiceRangeChanged { player, level, meters }
const playerFrom = (v) => {
  if (!v || typeof v !== "object") return null;
  if (v.player && typeof v.player === "object") return v.player;
  if (v.playerId != null) return allPlayers().find((p) => p && p.id === Number(v.playerId)) || null;
  return typeof v.emit === "function" ? v : null;
};
const fromEvent = (a, b, key) => (a && typeof a === "object" && !a.emit ? { player: playerFrom(a), value: a[key] !== undefined ? a[key] : a.value } : { player: playerFrom(a), value: b });
Events.on("fh-hud:setHunger", (a, b) => { const x = fromEvent(a, b, "value"); if (x.player) setHunger(x.player, x.value); });
Events.on("fh-hud:addHunger", (a, b) => { const x = fromEvent(a, b, "amount"); if (x.player) addHunger(x.player, x.value); });
Events.on("fh-hud:setStamina", (a, b) => { const x = fromEvent(a, b, "value"); if (x.player) setStamina(x.player, x.value); });
Events.on("fh-hud:addStamina", (a, b) => { const x = fromEvent(a, b, "amount"); if (x.player) addStamina(x.player, x.value); });
const getVoiceRange = (player) => { const st = player && states.get(player.id); return st ? { level: st.voice, meters: VOICE_METERS[st.voice - 1] } : null; };
try {
  Exports.register("setHunger", setHunger); Exports.register("addHunger", addHunger); Exports.register("getHunger", getHunger);
  Exports.register("setStamina", setStamina); Exports.register("addStamina", addStamina);
  Exports.register("setHouse", setHouse); Exports.register("getHouse", getHouse); Exports.register("getVoiceRange", getVoiceRange);
} catch (_) {}

// ---- commands (staff)
async function isStaff(player) {
  if (player.accountId && list(config.admins).includes(player.accountId)) return true;
  const core = soft("hmp-core");
  if (core && core.groups) { try { if (await core.groups.has(player, config.adminGroup.key, config.adminGroup.minimumGrade)) return true; } catch (_) {} }
  const admin = soft("hmp-admin");
  if (admin && admin.permissions) { try { if (await admin.permissions.has(player, "admin.environment")) return true; } catch (_) {} }
  return false;
}
const shown = (n) => `${Math.round(n * 10) / 10}`;
const COMMANDS = new Set(["hunger", "stamina", "hudtest", "hudgroups", "hudhouse"]);
async function runCommand(player, cmd, args) {
  if (!(await isStaff(player))) {
    logger.info(`#${player.id} may not use /${cmd} (accountId ${player.accountId}; add it to "admins" to allow)`);
    return reply(player, `You do not have permission to use /${cmd}.`);
  }
  const sub = lower(args[0] || "show"), n = numeric(args[1]);
  if (cmd === "hunger") {
    const now = getHunger(player);
    if (now == null) return reply(player, "No active character.");
    if (sub === "show") return reply(player, `Hunger: ${shown(now)} / 100.`);
    if (!Number.isFinite(n) || (sub !== "set" && sub !== "add")) return reply(player, "Usage: /hunger | /hunger set <0-100> | /hunger add <n>");
    if (sub === "set") setHunger(player, n); else addHunger(player, n);
    return reply(player, `Hunger: ${shown(getHunger(player))} / 100.`);
  }
  if (cmd === "stamina") {
    if (!Number.isFinite(n) || (sub !== "set" && sub !== "add")) return reply(player, "Usage: /stamina set <n> | /stamina add <n>");
    return reply(player, (sub === "set" ? setStamina(player, n) : addStamina(player, n)) ? "Done." : "Stamina is switched off.");
  }
  if (cmd === "hudtest") return void send(player, "fh-hud:test", { what: text(args[0], 20) });
  if (cmd === "hudgroups") return void send(player, "fh-hud:groups", { seconds: num(args[0], 0, 30, 0) });
  if (cmd === "hudhouse") {
    const target = args[1] ? allPlayers().find((p) => String(p.id) === String(args[1]).replace(/^#/, "")) : player;
    if (!target) return reply(player, `Player '${text(args[1], 30)}' not found.`);
    const want = lower(args[0]);
    if (!want) return reply(player, `House of #${target.id}: ${getHouse(target) || "none"}. Usage: /hudhouse <gryffindor|slytherin|ravenclaw|hufflepuff|none> [player id]`);
    return reply(player, setHouse(target, want === "none" ? null : want) ? `House set to ${want}.` : "Unknown house, or that player has no active character.");
  }
}
Events.on("chatCommand", (player, _message, command, rawArgs) => {
  const cmd = lower(command);
  if (!COMMANDS.has(cmd) || !player) return;
  const args = Array.isArray(rawArgs) ? rawArgs.map((a) => text(String(a), 80)) : [];
  runCommand(player, cmd, args).catch((e) => logger.warn(`/${cmd} failed: ${messageOf(e)}`));
});

// ---- events from clients (all untrusted)
const limiter = createLimiter({ limit: 30, windowMs: 3000, now: () => Date.now() });
function onClient(name, handler, maxLength) {
  Events.onClient(`fh-hud:${name}`, (player, raw) => {
    if (!player || !limiter.allow(player.id)) return;
    const payload = parsePayload(raw, maxLength);
    if (!payload) return;
    try { const out = handler(player, payload); if (out && out.catch) out.catch((e) => logger.warn(`${name} failed: ${messageOf(e)}`)); } catch (e) { logger.warn(`${name} failed: ${messageOf(e)}`); }
  });
}
onClient("hello", (player) => {
  const st = states.get(player.id);
  if (st) { st.sentJson = ""; queueSend(player, 0); return; }
  // the client (re)loaded before the first send: load now
  return loadState(player).then(() => { if (!states.has(player.id) && !waitingLogged.has(player.id)) { waitingLogged.add(player.id); logger.info(`#${player.id}: HUD waits (no active character, or no account id yet)`); } });
}, 256);
// The player's own voice range (key N). It is only a claim about themselves: clamped and announced for voice scripts.
onClient("voiceRange", (player, v) => {
  const st = states.get(player.id);
  const level = intIn(v.level, 1, VOICE_METERS.length);
  if (!st || level === null) return;
  if (st.voice === level) return;
  st.voice = level;
  emit("fh-hud:voiceRangeChanged", { player, level, meters: VOICE_METERS[level - 1] });
}, 256);
// Staff only: the native HUD group dump of /hudgroups. Size and line count are capped, control characters removed.
onClient("groupsDump", async (player, v) => {
  if (!(await isStaff(player))) return;
  const lines = list(v.lines).slice(0, 200).map((l) => text(l, 200).replace(/[\u0000-\u001f\u007f]/g, " "));
  logger.info(`Native groups (${text(v.label, 40).replace(/[\u0000-\u001f\u007f]/g, " ")}): ${lines.length}`);
  for (const l of lines) logger.info(`  ${l}`);
}, 24000);

// ---- lifecycle
Events.on("loadingFinished", (player) => { if (player) loadState(player).catch((e) => logger.warn(`Load failed: ${messageOf(e)}`)); });
Events.on("hmp:character:loaded", (payload) => {
  const player = payload && payload.session && payload.session.player;
  if (!player) return;
  const st = states.get(player.id);
  if (st) dropState(player, false);   // another character: the old one is saved, the new one starts from its own value
  loadState(player, payload.character).catch((e) => logger.warn(`Load failed: ${messageOf(e)}`));
});
Events.on("hmp:character:unloading", (payload) => {
  const player = payload && payload.session && payload.session.player;
  if (player) dropState(player, false);
});
Events.on("playerDisconnect", (player) => {
  if (!player) return;
  dropState(player, true);
  loading.delete(player.id);
  waitingLogged.delete(player.id);
  limiter.forget(player.id);
  flushStore();
});
// A house was assigned or cleared (hmp-houses): refresh the crest at once.
Events.on("hmp:houses:changed", (payload) => {
  const one = payload && payload.player;
  for (const p of one ? [one] : allPlayers()) if (p && states.has(p.id)) queueSend(p, 0);
});
Events.on("resourceStop", (name) => {
  if (name !== "fh-hud") return;
  clearInterval(storeTimer);
  for (const st of states.values()) { remember(st); if (st.noRecovery) { try { st.player.setHealthRecovery(true); } catch (_) {} } }
  flushStore();
});

// After a live restart the players are already in the world.
for (const p of allPlayers()) loadState(p).catch(() => {});

logger.info(`HUD ready: effects "${EFFECTS}", keeping native groups ${JSON.stringify(KEEP_GROUPS)}.`);
