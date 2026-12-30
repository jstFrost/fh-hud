"use strict";
// fh-hud (server): health, stamina, hunger, house crest, spell bar and flight HUD for ArcaneMP.
// It needs nothing but ArcaneMP. Other resources are used only when they are there:
//   hmp-core    -> one hunger value per character instead of one per account; staff by group
//   hmp-houses  -> the house crest follows the player's house
//   hmp-admin, afk-adminmenu -> staff permissions for the test commands
// The client is not trusted: it can only say "hello" and report its own voice range.
//   Stamina is run by the player's own client (only it sees the keys), so it is presentation plus a soft limit.
//   Hunger and thirst are run here: the server owns the values, keeps them per character and takes the health at 0.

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

// The short number people see and type (1, 2, 3...): the lowest free one, kept for as long as the player is connected.
// player.id is ArcaneMP's own and grows to eleven digits after a reconnect. The number lives on the player, so scripts
// that use it agree on it whichever of them asks first, and each works without the others.
const shownId = (player) => {
  try {
    const own = player.state.get("fhId");
    if (own) return own;
    const used = new Set(PlayerManager.getAll().filter((p) => p && p.id !== player.id && p.connected !== false).map((p) => p.state.get("fhId")));
    let n = 1;
    while (used.has(n)) n += 1;
    player.state.set("fhId", n);
    return n;
  } catch (_) { return player.id; }
};

// ---- configuration
const CONFIG_FILE = path.resolve(process.cwd(), process.env.FH_HUD_CONFIG || "data/fh-hud.json");
// The game's HUD groups (Hud.groups()). true: left to the game. false: hidden by fh-hud.
const NATIVE_DEFAULTS = {
  // aiming and combat
  Reticles: true, LockonReticle: true, NPCHealthMeter: true, BossHealthMeter: true, DamageIndicatorPanel: false,
  CombatParry: true, CombatBreakout: false, ComboHud: false, ComboHelper: false, FinisherMeter: false,
  DuelTechniques: false, AncientMagicHud: false,
  // spells and items
  ActionRing: false, PCActionRing: false, QuickItemHud: false, QuickHealthActions: false,
  // exploring and interacting
  Minimap: true, Beacons: false, Interaction: true, LookAtWidget: false, HintHud: false, NoFlyHud: false, NoDismountIcon: false,
  // notifications
  NotificationPanel: false, TextNotificationPanel: false, SpecialItemNotification: false, SilverItemNotification: false,
  NewZoneNotification: false, OutofAreaNotification: false, OwlMailNotification: false, UnreadMailIcon: false,
  CompanionLevelNotification: false, ChallengeUnlock: false, FastTravelUnlock: false, MissionBanner: false, Callouts: false,
  ErrorMessage: false, Autosave: false, XpMeter: false,
  // activities
  BroomHud: false, MountHud: false, BeastCapture: false, CreatureNurturingHud: false, BrewingHud: false, ChallengeHud: false,
  FightClubHud: false, VaseCounter: false, WantedHud: false,
};
const DEFAULTS = {
  native: NATIVE_DEFAULTS,   // one switch per native HUD group
  nametags: { visible: true, health: true, self: false },   // ArcaneMP nametags over heads: names and bars, health bar, your own
  broomCrosshair: false,     // ArcaneMP's crosshair while riding a broom
  admins: [],                // accountIds that may use the test commands (hmp-core groups, hmp-admin and afk-adminmenu are honoured too)
  adminGroup: { key: "admin", minimumGrade: 1 },   // hmp-core group that counts as staff
  effects: "normal",         // "full": every animation. "normal": without the ones that repaint every frame. "lite": almost still.
  showPlayerId: true,        // the player id under the crest
  voiceRing: { enabled: true, seconds: 4, thickness: 4 },   // a ring on the ground showing the voice range for a few seconds after N changes it (thickness of the line, 1-30)
  iconBase: "",              // optional URL prefix for spell icons without art of their own: <iconBase><SpellName>.webp
  layout: { hud: { x: 28, y: 24, s: 0.95 }, bar: { x: 46, y: 28, s: 0.86 } },   // pixels from the top-left / bottom-right, and scale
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
  thirst: {
    enabled: true,           // false: no thirst gauge, no thirst drain, no dehydration
    hours: 3,                // a full drink (100) lasts this long, counted while the character is in the game
    confusionAt: 10,         // at or below this the screen gets the confusion effect
    starveDamagePercent: 10, // at 0: this share of max health is taken...
    starveEverySeconds: 10,  // ...every this many seconds
    canKill: false,          // false: dehydration leaves you at 1 health at least
  },
  mana: {
    enabled: true,           // false: no mana bar, spells cost nothing
    max: 100,
    regenPerSecond: 4,       // comes back by itself
    regenDelaySeconds: 2,    // pause after a paid cast before it starts coming back
    // Mana each spell takes. A spell that is not listed is free and never refused (the basic cast, Protego).
    // Names are the game's (the folder of its spell record); a spell defined by a script goes by its id. Bombarda is Expulso.
    costs: { Lumos: 5, Revelio: 5, Reparo: 5, Wingardium: 5, Conjuration: 10, Vanishment: 10, Levioso: 15, Accio: 15, Incendio: 15, Depulso: 15, Descendo: 15, Flipendo: 15, Disillusionment: 15, Confringo: 20, Expelliarmus: 20, Glacius: 20, Diffindo: 20, Confundo: 20, Obliviate: 20, Oppugno: 20, Firestorm: 20, Expulso: 30, ArrestoMomentum: 30, Transformation: 30, TransformationOverland: 30, Petrificus: 30, Episkey: 30, Imperius: 60, FiendFyreSimple: 60, Crucio: 80, AvadaKedavra: 100 },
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
    // Only what the owner wrote: the written keys win over keepGroups, the older way of keeping groups visible.
    native: plain(s.native),
    keepGroups: s.keepGroups === undefined ? Object.keys(NATIVE_DEFAULTS).filter((g) => NATIVE_DEFAULTS[g]) : s.keepGroups,
    nametags: { ...DEFAULTS.nametags, ...plain(s.nametags) },
    adminGroup: { ...DEFAULTS.adminGroup, ...plain(s.adminGroup) },
    layout: { hud: { ...DEFAULTS.layout.hud, ...plain(plain(s.layout).hud) }, bar: { ...DEFAULTS.layout.bar, ...plain(plain(s.layout).bar) } },
    voiceRing: { ...DEFAULTS.voiceRing, ...plain(s.voiceRing) },
    stamina: { ...DEFAULTS.stamina, ...plain(s.stamina) },
    hunger: { ...DEFAULTS.hunger, ...plain(s.hunger) },
    thirst: { ...DEFAULTS.thirst, ...plain(s.thirst) },
    mana: { ...DEFAULTS.mana, ...plain(s.mana) },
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
const mana = {
  enabled: config.mana.enabled !== false, max: num(config.mana.max, 10, 10000, 100),
  regenPerSecond: num(config.mana.regenPerSecond, 0, 1000, 4), regenDelaySeconds: num(config.mana.regenDelaySeconds, 0, 60, 2),
  // only well-formed entries: they become names the client refuses to cast
  costs: Object.fromEntries(Object.entries(plain(config.mana.costs)).filter(([name, cost]) => /^[A-Za-z0-9_]{2,40}$/.test(name) && typeof cost === "number" && cost > 0 && cost <= 10000).slice(0, 100)),
};
const hungerCfg = {
  enabled: config.hunger.enabled !== false, hours: num(config.hunger.hours, 0.01, 1000, 4), confusionAt: num(config.hunger.confusionAt, 0, 100, 10),
  starveDamagePercent: num(config.hunger.starveDamagePercent, 0, 100, 10), starveEverySeconds: num(config.hunger.starveEverySeconds, 1, 3600, 10),
  canKill: config.hunger.canKill === true, saveEverySeconds: num(config.hunger.saveEverySeconds, 5, 3600, 60),
};
const thirstCfg = {
  enabled: config.thirst.enabled !== false, hours: num(config.thirst.hours, 0.01, 1000, 3), confusionAt: num(config.thirst.confusionAt, 0, 100, 10),
  starveDamagePercent: num(config.thirst.starveDamagePercent, 0, 100, 10), starveEverySeconds: num(config.thirst.starveEverySeconds, 1, 3600, 10),
  canKill: config.thirst.canKill === true,
};
// The two needs work the same way; only where they are kept and what they are called differ.
const NEEDS = {
  hunger: { cfg: hungerCfg, value: "value", sent: "sent", last: "lastStarve", title: "Hunger", changed: "fh-hud:hungerChanged", empty: "fh-hud:starving" },
  thirst: { cfg: thirstCfg, value: "thirst", sent: "sentThirst", last: "lastDry", title: "Thirst", changed: "fh-hud:thirstChanged", empty: "fh-hud:dehydrated" },
};
const layout = {
  hud: { x: num(config.layout.hud.x, 0, 3000, 28), y: num(config.layout.hud.y, 0, 2000, 24), s: num(config.layout.hud.s, 0.4, 2, 0.95) },
  bar: { x: num(config.layout.bar.x, 0, 3000, 46), y: num(config.layout.bar.y, 0, 2000, 28), s: num(config.layout.bar.s, 0.4, 2, 0.86) },
};
const voiceRing = { enabled: config.voiceRing.enabled !== false, seconds: num(config.voiceRing.seconds, 1, 15, 4), thickness: num(config.voiceRing.thickness, 1, 30, 4) };
const KEEP_GROUPS = list(config.keepGroups).map((g) => text(g, 60)).filter(Boolean).slice(0, 20);
const NATIVE = {};
const knownGroups = new Set(Object.keys(NATIVE_DEFAULTS).map(lower));
for (const [group, on] of Object.entries(config.native).slice(0, 100)) {
  const name = text(group, 60);
  if (typeof on !== "boolean") { logger.warn(`native.${name} ignored: it must be true or false`); continue; }
  if (!knownGroups.has(lower(name))) logger.warn(`native.${name} is not a HUD group this version knows: check the spelling (/hudgroups lists them)`);
  NATIVE[name] = on;
}
const NAMETAGS = { visible: config.nametags.visible !== false, health: config.nametags.health !== false, self: config.nametags.self === true };
const BROOM_CROSSHAIR = config.broomCrosshair === true;
const ICON_BASE = /^https:\/\/[^\s"'<>]{1,200}$/.test(String(config.iconBase || "")) ? String(config.iconBase) : "";
const HOUSES = ["gryffindor", "slytherin", "ravenclaw", "hufflepuff"];
const VOICE_METERS = [2, 5, 10, 25, 50], VOICE_START = 3;
// The level each connected player chose with N. It belongs to the connection, like the range itself: the client keeps showing it
// when the character changes.
const voiceLevels = new Map();
const voiceLevel = (player) => voiceLevels.get(player.id) || VOICE_START;
// How far the voice really carries. The game counts in centimetres; its own range (25 m up to ArcaneMP 1.18, 7 m since 1.19) no longer matters.
function setVoiceReach(player, centimetres) {
  try { if (typeof Voice === "object" && Voice) Voice.setPlayerRange(player, centimetres); } catch (e) { logger.warn(`Voice range failed: ${messageOf(e)}`); }
}
const applyVoice = (player) => setVoiceReach(player, VOICE_METERS[voiceLevel(player) - 1] * 100);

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
// { player, key, value (hunger), sent, lastStarve, thirst, sentThirst, lastDry, damaged, cap, noRecovery, house, voice, sentJson, timer }
const states = new Map();   // playerId -> state
const loading = new Map();  // playerId -> Promise (one load at a time per player)
const waitingLogged = new Set();   // players already reported as waiting, so the log is not flooded

const roundHunger = (v) => Math.round(v * 100) / 100;
function remember(st) {
  store.players[st.key] = { hunger: roundHunger(st.value), thirst: roundHunger(st.thirst), ...(st.house ? { house: st.house } : {}) };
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
    playerId: shownId(player), showId: config.showPlayerId !== false, features: { hunger: hungerCfg.enabled, thirst: thirstCfg.enabled, stamina: stamina.enabled, mana: mana.enabled },
    hunger: Math.round(st.value), hungerCfg: { confusionAt: hungerCfg.confusionAt },
    thirst: Math.round(st.thirst), thirstCfg: { confusionAt: thirstCfg.confusionAt }, stamina, mana, house, layout, keepGroups: KEEP_GROUPS,
    native: NATIVE, nametags: NAMETAGS, broomCrosshair: BROOM_CROSSHAIR,
    effects: EFFECTS, iconBase: ICON_BASE, voiceRing,
  };
  const json = JSON.stringify(payload);
  if (json === st.sentJson) return;
  if (send(player, "fh-hud:stats", payload)) { st.sentJson = json; st.sent = Math.round(st.value); st.sentThirst = Math.round(st.thirst); }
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
    const thirst = row && Number.isFinite(row.thirst) ? Math.max(0, Math.min(100, row.thirst)) : 100;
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
    const st = { player, key: owner.key, value, sent: Math.round(value), lastStarve: 0, thirst, sentThirst: Math.round(thirst), lastDry: 0, damaged: false, cap: 0, noRecovery: false, house, voice: voiceLevel(player), sentJson: "", timer: null, lastSave: Date.now() };
    states.set(player.id, st);
    applyVoice(player);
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

// ---- hunger and thirst
function setNeed(name, player, value) {
  const need = NEEDS[name], st = player && states.get(player.id);
  const n = numeric(value);
  if (!st || !Number.isFinite(n)) return false;
  st[need.value] = Math.max(0, Math.min(100, n));
  if (st[need.value] > 0) st[need.last] = 0;
  remember(st);
  tell(st, name);
  return true;
}
const getNeed = (name, player) => { const st = player && states.get(player.id); return st ? st[NEEDS[name].value] : null; };
function addNeed(name, player, delta) {
  const st = player && states.get(player.id);
  const n = numeric(delta);
  return st && Number.isFinite(n) ? setNeed(name, player, st[NEEDS[name].value] + n) : false;
}
const setHunger = (player, value) => setNeed("hunger", player, value);
const getHunger = (player) => getNeed("hunger", player);
const addHunger = (player, delta) => addNeed("hunger", player, delta);
const setThirst = (player, value) => setNeed("thirst", player, value);
const getThirst = (player) => getNeed("thirst", player);
const addThirst = (player, delta) => addNeed("thirst", player, delta);
// Tells the client when the shown (rounded) value changed.
function tell(st, name) {
  const need = NEEDS[name];
  const shown = Math.round(st[need.value]);
  if (shown === st[need.sent]) return;
  const before = st[need.sent];
  st[need.sent] = shown;
  send(st.player, `fh-hud:${name}`, { [name]: shown });
  st.sentJson = "";   // the next full send must not be suppressed by an old snapshot
  emit(need.changed, { player: st.player, value: shown, previous: before });
  if (shown === 0) emit(need.empty, { player: st.player });
}

let lastTick = Date.now();
setInterval(() => {
  const now = Date.now(), dt = Math.min(5, (now - lastTick) / 1000);
  lastTick = now;
  const active = Object.keys(NEEDS).filter((name) => NEEDS[name].cfg.enabled);
  for (const st of states.values()) {
    const p = st.player;
    let vitals = null;
    try { vitals = typeof Pvp !== "undefined" ? Pvp.getVitals(p.id) : null; } catch (_) {}
    const alive = !vitals || vitals.hp > 0;
    if (!active.length) { if (st.noRecovery) { try { p.setHealthRecovery(true); st.noRecovery = false; } catch (_) {} } continue; }
    for (const name of active) {
      const need = NEEDS[name];
      if (alive) st[need.value] = Math.max(0, st[need.value] - (100 / (need.cfg.hours * 3600)) * dt);
      tell(st, name);
    }
    // While hunger or thirst is at or below the confusion level the natural health recovery is off, otherwise the health taken at 0
    // would simply grow back. Health lost that way does not grow back by itself, even after eating or drinking: recovery stays off until
    // something else heals the player (a potion, a spell) or they die. `damaged` marks that, `cap` is the health after the last hit.
    if (st.damaged && (!alive || (vitals && vitals.hp > st.cap + 1))) st.damaged = false;
    const low = st.damaged || active.some((name) => st[NEEDS[name].value] <= NEEDS[name].cfg.confusionAt);
    if (low !== st.noRecovery) { try { p.setHealthRecovery(!low); st.noRecovery = low; } catch (error) { logger.warn(`Health recovery not changed for #${p.id}: ${messageOf(error)}`); } }
    let hp = vitals ? vitals.hp : 0;
    for (const name of active) {
      const need = NEEDS[name];
      if (st[need.value] > 0 || !alive || !(vitals && vitals.max > 0) || now - st[need.last] < need.cfg.starveEverySeconds * 1000) continue;
      st[need.last] = now;
      const take = vitals.max * need.cfg.starveDamagePercent / 100;
      const next = need.cfg.canKill ? Math.max(0, hp - take) : Math.max(Math.min(1, hp), hp - take);
      try { if (next < hp) { p.setHealth(Math.round(next)); hp = next; st.damaged = true; st.cap = Math.round(next); } } catch (error) { logger.warn(`${need.title} damage failed for #${p.id}: ${messageOf(error)}`); }
    }
    if (now - st.lastSave >= hungerCfg.saveEverySeconds * 1000) { st.lastSave = now; remember(st); }
  }
}, 1000);

// A death, whatever caused it, fills the stomach and quenches the thirst: nobody comes back only to starve again.
Events.on("playerDied", (player) => {
  const st = player && states.get(player.id);
  if (!st) return;
  st.damaged = false;   // the new life starts with its natural health recovery
  setHunger(player, 100);
  setThirst(player, 100);
});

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

// ---- mana (run by the client, like stamina; these only set or add)
function setMana(player, value) {
  const n = numeric(value);
  if (!player || !mana.enabled || !Number.isFinite(n)) return false;
  return send(player, "fh-hud:mana", { set: num(n, 0, 100000, 0) });
}
function addMana(player, amount) {
  const n = numeric(amount);
  if (!player || !mana.enabled || !Number.isFinite(n)) return false;
  return send(player, "fh-hud:mana", { add: num(n, -100000, 100000, 0) });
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
//   Exports:  setHunger addHunger getHunger setThirst addThirst getThirst setMana addMana setStamina addStamina setHouse getHouse getVoiceRange
//   Events you can emit:  fh-hud:setHunger { player|playerId, value }   fh-hud:addHunger { player|playerId, amount }
//                         fh-hud:setThirst { player|playerId, value }   fh-hud:addThirst { player|playerId, amount }
//                         fh-hud:setStamina { player|playerId, value }  fh-hud:addStamina { player|playerId, amount }
//   Events fh-hud emits:  fh-hud:hungerChanged { player, value, previous }   fh-hud:starving { player }
//                         fh-hud:thirstChanged { player, value, previous }   fh-hud:dehydrated { player }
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
Events.on("fh-hud:setThirst", (a, b) => { const x = fromEvent(a, b, "value"); if (x.player) setThirst(x.player, x.value); });
Events.on("fh-hud:addThirst", (a, b) => { const x = fromEvent(a, b, "amount"); if (x.player) addThirst(x.player, x.value); });
Events.on("fh-hud:setMana", (a, b) => { const x = fromEvent(a, b, "value"); if (x.player) setMana(x.player, x.value); });
Events.on("fh-hud:addMana", (a, b) => { const x = fromEvent(a, b, "amount"); if (x.player) addMana(x.player, x.value); });
Events.on("fh-hud:setStamina", (a, b) => { const x = fromEvent(a, b, "value"); if (x.player) setStamina(x.player, x.value); });
Events.on("fh-hud:addStamina", (a, b) => { const x = fromEvent(a, b, "amount"); if (x.player) addStamina(x.player, x.value); });
const getVoiceRange = (player) => { const st = player && states.get(player.id); return st ? { level: st.voice, meters: VOICE_METERS[st.voice - 1] } : null; };
try {
  Exports.register("setHunger", setHunger); Exports.register("addHunger", addHunger); Exports.register("getHunger", getHunger);
  Exports.register("setThirst", setThirst); Exports.register("addThirst", addThirst); Exports.register("getThirst", getThirst);
  Exports.register("setMana", setMana); Exports.register("addMana", addMana);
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
  const menu = soft("afk-adminmenu");
  try { return Boolean(menu) && await menu.admin.can(player, "world") === true; } catch (_) { return false; }
}
const shown = (n) => `${Math.round(n * 10) / 10}`;
const COMMANDS = new Set(["hunger", "thirst", "mana", "stamina", "hudtest", "hudgroups", "hudhouse"]);
async function runCommand(player, cmd, args) {
  if (!(await isStaff(player))) {
    logger.info(`#${player.id} may not use /${cmd} (accountId ${player.accountId}; add it to "admins" to allow)`);
    return reply(player, `You do not have permission to use /${cmd}.`);
  }
  const sub = lower(args[0] || "show"), n = numeric(args[1]);
  if (cmd === "hunger" || cmd === "thirst") {
    const { title } = NEEDS[cmd], now = getNeed(cmd, player);
    if (now == null) return reply(player, "No active character.");
    if (sub === "show") return reply(player, `${title}: ${shown(now)} / 100.`);
    if (!Number.isFinite(n) || (sub !== "set" && sub !== "add")) return reply(player, `Usage: /${cmd} | /${cmd} set <0-100> | /${cmd} add <n>`);
    if (sub === "set") setNeed(cmd, player, n); else addNeed(cmd, player, n);
    return reply(player, `${title}: ${shown(getNeed(cmd, player))} / 100.`);
  }
  if (cmd === "mana") {
    if (!Number.isFinite(n) || (sub !== "set" && sub !== "add")) return reply(player, "Usage: /mana set <n> | /mana add <n>");
    return reply(player, (sub === "set" ? setMana(player, n) : addMana(player, n)) ? "Done." : "Mana is switched off.");
  }
  if (cmd === "stamina") {
    if (!Number.isFinite(n) || (sub !== "set" && sub !== "add")) return reply(player, "Usage: /stamina set <n> | /stamina add <n>");
    return reply(player, (sub === "set" ? setStamina(player, n) : addStamina(player, n)) ? "Done." : "Stamina is switched off.");
  }
  if (cmd === "hudtest") return void send(player, "fh-hud:test", { what: text(args[0], 20) });
  if (cmd === "hudgroups") return void send(player, "fh-hud:groups", { seconds: num(args[0], 0, 30, 0) });
  if (cmd === "hudhouse") {
    const wanted = text(args[1], 30).replace(/^#/, "");
    const target = args[1] ? allPlayers().find((p) => String(shownId(p)) === wanted) || allPlayers().find((p) => String(p.id) === wanted) : player;
    if (!target) return reply(player, `Player '${text(args[1], 30)}' not found.`);
    const want = lower(args[0]);
    if (!want) return reply(player, `House of #${shownId(target)}: ${getHouse(target) || "none"}. Usage: /hudhouse <gryffindor|slytherin|ravenclaw|hufflepuff|none> [player id]`);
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
  voiceLevels.delete(player.id);   // a client that has just started shows the first level again
  if (st) { st.voice = VOICE_START; applyVoice(player); st.sentJson = ""; queueSend(player, 0); return; }
  // the client (re)loaded before the first send: load now
  return loadState(player).then(() => { if (!states.has(player.id) && !waitingLogged.has(player.id)) { waitingLogged.add(player.id); logger.info(`#${player.id}: HUD waits (no active character, or no account id yet)`); } });
}, 256);
// The player's own voice range (key N): one of the fixed levels, applied to the voice chat and announced to other scripts.
onClient("voiceRange", (player, v) => {
  const st = states.get(player.id);
  const level = intIn(v.level, 1, VOICE_METERS.length);
  if (!st || level === null) return;
  if (st.voice === level) return;
  st.voice = level;
  voiceLevels.set(player.id, level);
  applyVoice(player);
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
  voiceLevels.delete(player.id);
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
  for (const p of allPlayers()) setVoiceReach(p, 0);   // back to the game's own range
  for (const st of states.values()) { remember(st); if (st.noRecovery) { try { st.player.setHealthRecovery(true); } catch (_) {} } }
  flushStore();
});

// After a live restart the players are already in the world.
for (const p of allPlayers()) loadState(p).catch(() => {});

const visibleNative = Object.keys({ ...NATIVE_DEFAULTS, ...NATIVE }).filter((g) => (NATIVE[g] !== undefined ? NATIVE[g] : KEEP_GROUPS.some((k) => lower(g).includes(lower(k)))));
logger.info(`HUD ready: effects "${EFFECTS}", native groups left visible ${JSON.stringify(visibleNative)}.`);
