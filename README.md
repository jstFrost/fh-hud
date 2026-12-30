# fh-hud

> **Version 1.1.3.** Feedback and bug reports are welcome: open an issue or write on [Discord](https://discord.gg/85mqp5gXMh).

A standalone HUD for [ArcaneMP](https://docs.arcane.mp/) servers. It needs nothing but ArcaneMP (1.17 or newer). It replaces the game's HUD (the minimap, the crosshair, the enemies' health bars, the parry warning and the interaction prompts stay, and every native element has its own switch in the config) with:

- **Health** and **stamina** as the two halves of one ring around the house crest (health on the right), always visible, like the **mana** bar under the spells; **thirst**, **hunger** and **voice range** rings (2 / 5 / 10 / 25 / 50 m, key `N`) beside the minimap. No values are written on the HUD: bars and rings show them.
- A **mana** bar under the spells. A spell that costs more mana than is left is greyed out.
- A **ring on the ground** around the player for a few seconds whenever the voice range changes, so everyone sees how far they can really be heard (only the player who pressed `N` sees it).
- The player's **house crest** (inside the health and stamina ring) and, with `showPlayerId`, the **player id** under it; a neutral crest when there is no house.
- A **spell bar** (the game's four diamonds, with the number of the set) whose colour rises back during a cooldown, and sustained-spell highlighting.
- A **flight HUD** with the boost meter while mounted.

| System | What it does |
|---|---|
| **Stamina** | Sprinting drains it, dodging costs it, it comes back. At 0 you cannot sprint or dodge until it recovers. Nothing is spent while mounted. Run by the player's own client (only it sees the keys), so treat it as game feel, not as anti-cheat. |
| **Hunger** | Runs on the server, one value per character (per account without hmp-core), saved in `data/fh-hud/players.json`. 100 lasts `hunger.hours` (4 h). At or below `confusionAt` (10) the screen gets a slow confusion effect; at 0 you lose health over time. Health lost to starvation does not regenerate until something else heals you. A dead player does not get hungrier, and any death restores hunger and thirst to 100. |

## Install

Drop the folder into `resources/`. That is all: no database, no other resource.

Used **when they are running** (never required):

| Resource | What changes |
|---|---|
| `hmp-core` | Hunger is kept per character instead of per account; staff by group. |
| `hmp-houses` | The crest follows the player's house. Without it use `/hudhouse` or the `setHouse` export. |
| `hmp-admin` | Staff by permission (`admin.environment`) for the test commands. |
| `afk-adminmenu` | Staff by permission (`world`: its `admin` and `owner`) for the test commands. |

## Config (`data/fh-hud.json`, written with defaults on first start; every key is optional)

```jsonc
{
  "native": { "Minimap": true, "Reticles": true, "Interaction": true },   // the game's HUD elements, see "Native HUD elements"
  "nametags": { "visible": true, "health": true, "self": false },              // ArcaneMP's nametags over heads
  "broomCrosshair": false,              // ArcaneMP's crosshair while riding a broom
  "admins": ["<accountId>"],            // who may use the test commands (see "Staff")
  "effects": "normal",                  // "full" | "normal" | "lite", see "Performance"
  "showPlayerId": true,
  "voiceRing": { "enabled": true, "seconds": 4, "thickness": 4 },   // the ground ring after N: seconds 1-15, line thickness 1-30
  "iconBase": "",                       // optional https:// prefix for icons of spells without art: <iconBase><SpellName>.webp
  "layout": { "hud": { "x": 28, "y": 24, "s": 0.95 }, "bar": { "x": 46, "y": 28, "s": 0.86 } },
  "stamina": { "enabled": true, "max": 100, "sprintPerSecond": 8, "dodgeCost": 20, "regenPerSecond": 12, "regenDelaySeconds": 1, "resumeAt": 20 },
  "hunger":  { "enabled": true, "hours": 4, "confusionAt": 10, "starveDamagePercent": 10, "starveEverySeconds": 10, "canKill": false, "saveEverySeconds": 60 }
}
```

Set `stamina.enabled` or `hunger.enabled` to `false` to switch a system (and its bar) off. Values are clamped, so a typo cannot break the game. Restart the resource (`ensure fh-hud`) after editing the file.

### What the options do

| Option | Meaning |
|---|---|
| `native`, `nametags`, `broomCrosshair` | the game's and ArcaneMP's own elements, see below |
| `keepGroups` | older form, still read: groups whose name contains one of these stay visible. A key in `native` wins over it. |
| `layout.hud` | health / stamina and the house medallion: `x`, `y` pixels from the top-left corner, `s` scale (everything also grows with the height of the screen) |
| `layout.bar` | the spell bar: `x`, `y` pixels from the bottom-right corner, `s` scale (everything also grows with the height of the screen) |
| `stamina.max` | size of the bar |
| `stamina.sprintPerSecond` / `dodgeCost` | what sprinting (per second) and each dodge take |
| `stamina.regenPerSecond` / `regenDelaySeconds` | how fast it comes back, and the pause after sprinting or dodging |
| `stamina.resumeAt` | after hitting 0, sprint and dodge stay off until the bar is back to this value |
| `hunger.hours` | how long a full stomach (100) lasts, counted while the character is in the game |
| `hunger.confusionAt` | at or below this value the screen gets the confusion effect |
| `hunger.starveDamagePercent` / `starveEverySeconds` | at 0, this share of maximum health is taken this often |
| `hunger.canKill` | `false`: starving never takes the last point of health |
| `hunger.saveEverySeconds` | how often values are written to `data/fh-hud/players.json` |
| `voiceRing` | the ground ring after `N`: `enabled`, how long it stays (`seconds`) and how thick the line is |

The voice ranges (2 / 5 / 10 / 25 / 50 m, starting at 10 m) and the key `N` are fixed in the code. The server applies the chosen one to the voice chat (`Voice.setPlayerRange`), whatever voice tier the player is on; other scripts can read the choice with `getVoiceRange` or the event below.

## Native HUD elements

`native` has one switch per HUD group of the game. `true` leaves the element to the game (the player's own HUD settings still apply), `false` hides it. On by default: `Minimap`, `Reticles`, `LockonReticle`, `NPCHealthMeter`, `BossHealthMeter`, `CombatParry` and `Interaction`; everything else is `false`. A key you leave out keeps its default. Names are not case sensitive, and the server log warns about a name it does not know. A config written by this version lists every key; in an older one, add the `native` section by hand.

**Updating from an older version:** your `data/fh-hud.json` is never changed, and it has these keys written as `false`. To get the new defaults set `Reticles`, `LockonReticle`, `NPCHealthMeter`, `BossHealthMeter`, `CombatParry` and `Interaction` to `true` in it, then restart the resource.

The descriptions come from the game's group names: check in game the ones that matter to you (`/hudtest native` shows everything at once, `/hudgroups` lists the groups in the server log).

| Key | Element |
|---|---|
| **Aiming and combat** | |
| `Reticles` | crosshair (**on by default**) |
| `LockonReticle` | lock-on marker on a target (**on by default**) |
| `NPCHealthMeter` | health bar of enemies (**on by default**) |
| `BossHealthMeter` | boss / duel opponent health bar (**on by default**) |
| `DamageIndicatorPanel` | damage indicator: where a hit comes from |
| `CombatParry` | parry warning (**on by default**) |
| `CombatBreakout` | breakout prompt |
| `ComboHud` | combo counter |
| `ComboHelper` | combo hints |
| `FinisherMeter` | finisher meter |
| `DuelTechniques` | duelling feats |
| `AncientMagicHud` | ancient magic meter |
| **Spells and items** | |
| `ActionRing` | spell diamond (gamepad layout) |
| `PCActionRing` | spell diamond (keyboard layout); fh-hud already draws its own |
| `QuickItemHud` | quick item slot |
| `QuickHealthActions` | healing potion shortcut |
| **Exploring and interacting** | |
| `Minimap` | minimap (**on by default**) |
| `Beacons` | quest and waypoint markers in the world |
| `Interaction` | interaction prompts, such as `F` on a door or a chest (**on by default**) |
| `LookAtWidget` | label of what you look at |
| `HintHud` | hints |
| `NoFlyHud` | no-fly zone warning |
| `NoDismountIcon` | cannot-dismount icon |
| **Notifications** | |
| `NotificationPanel` | notifications |
| `TextNotificationPanel` | text notifications |
| `SpecialItemNotification` | special item found |
| `SilverItemNotification` | rare item found |
| `NewZoneNotification` | new area name |
| `OutofAreaNotification` | leaving the area |
| `OwlMailNotification` | owl mail arrived |
| `UnreadMailIcon` | unread mail icon |
| `CompanionLevelNotification` | companion level up |
| `ChallengeUnlock` | challenge unlocked |
| `FastTravelUnlock` | fast travel point unlocked |
| `MissionBanner` | mission banner |
| `Callouts` | callouts |
| `ErrorMessage` | error messages |
| `Autosave` | autosave icon |
| `XpMeter` | experience bar |
| **Activities** | |
| `BroomHud` | broom HUD; fh-hud already draws a boost meter |
| `MountHud` | mount HUD |
| `BeastCapture` | beast capture |
| `CreatureNurturingHud` | beast care |
| `BrewingHud` | potion brewing |
| `ChallengeHud` | challenges |
| `FightClubHud` | duelling club |
| `VaseCounter` | collection counter |
| `WantedHud` | wanted level |

ArcaneMP has its own switches, outside the game's groups:

| Key | Default | Element |
|---|---|---|
| `nametags.visible` | `true` | names (and bars) over players' heads |
| `nametags.health` | `true` | only the health bar under the names |
| `nametags.self` | `false` | your own nametag |
| `broomCrosshair` | `false` | a crosshair while riding a broom (the game shows none in flight) |

The nametag keys can only hide on top of what the server allows: what another resource hid with `player.setNametagVisible(false)` or `setNametagHealthVisible(false)` stays hidden.

Everything goes back to how it was when the resource stops or the character is unloaded.

**Not controllable from here:** enemy damage numbers, target highlights and the target's name have no group or per-server switch of their own that we know of. They exist only in the player's own game settings (`Settings.setHud`), which fh-hud does not overwrite.

## Staff

Test commands: `/hunger [set|add <n>]`, `/thirst [set|add <n>]`, `/stamina set|add <n>`, `/hudhouse <house|none> [player id]`, `/hudtest native|stamina|off`, `/hudgroups [seconds]`.
Allowed: accountIds in `admins` (the server log prints your accountId when you are refused), the hmp-core group `adminGroup` (default `admin`, grade 1), the `admin.environment` permission of hmp-admin, or the `world` permission of afk-adminmenu.

## API for other resources

```js
const hud = Imports.get("fh-hud");
hud.setHunger(player, 50);    hud.addHunger(player, -10);   hud.getHunger(player);   // 0-100, or null before the player is in
hud.setStamina(player, 100);  hud.addStamina(player, 25);
hud.setHouse(player, "slytherin");  hud.getHouse(player);                          // gryffindor | slytherin | ravenclaw | hufflepuff | null
hud.getVoiceRange(player);                                                          // { level: 1-5, meters } as the player last set it
```

Every setter returns `true` or `false`; anything that is not a finite number (`null`, `""`, `NaN`, text) is refused instead of being read as 0.

Thirst works like hunger (`setThirst` / `addThirst` / `getThirst`, events `fh-hud:setThirst`, `fh-hud:addThirst`, `fh-hud:thirstChanged`, `fh-hud:dehydrated`; settings in `thirst`, 3 hours from full to empty).

Mana is run by the client like stamina: each spell in `mana.costs` takes mana and is refused (`Spells.blockCasts`) when there is not enough; unlisted spells are free. `setMana` / `addMana`, events `fh-hud:setMana` / `fh-hud:addMana`, staff command `/mana set|add <n>`.

Server events you can emit (`player` or `playerId`): `fh-hud:setHunger` / `fh-hud:addHunger` (`value` / `amount`), `fh-hud:setStamina` / `fh-hud:addStamina`.
Server events fh-hud emits: `fh-hud:hungerChanged { player, value, previous }`, `fh-hud:starving { player }`, `fh-hud:voiceRangeChanged { player, level, meters }`.
Client events other pages can use: `fh-hud:cover { held }` (step aside while a full-screen page is open), `fh-hud:pauseSweep { ms }` (stop re-hiding native pieces for a while, e.g. while an ability runs).

### Food

fh-hud ships no food: call `addHunger` from the "item used" callback of any inventory. `fh-inventory` does this for its `food` list.

```js
// your own item system: eating restores 25 hunger
const hud = Imports.get("fh-hud");
function eat(player) { hud.addHunger(player, 25); }

// react to the HUD
Events.on("fh-hud:starving", ({ player }) => player.sendChat("Your stomach growls."));
Events.on("fh-hud:voiceRangeChanged", ({ player, level, meters }) => { /* the voice chat already carries this far */ });
```

## Events and exports (reference)

Everything another script can call, send or listen to. `player` is the server's player object.

### Exports

`Imports.get("fh-hud")`. Every setter returns `true` or `false`, and refuses anything that is not a finite number.

| Call | Does |
| --- | --- |
| `setHunger(player, 0-100)` / `addHunger(player, n)` / `getHunger(player)` | hunger gauge (100 = full); `get` returns `null` before the player is in |
| `setThirst(player, 0-100)` / `addThirst(player, n)` / `getThirst(player)` | thirst gauge |
| `setStamina(player, n)` / `addStamina(player, n)` | stamina; run by the player's client, so this sends it the new value (`false` when `stamina.enabled` is off) |
| `setMana(player, n)` / `addMana(player, n)` | mana (client side too; `false` when `mana.enabled` is off) |
| `setHouse(player, "gryffindor" \| "slytherin" \| "ravenclaw" \| "hufflepuff" \| null)` / `getHouse(player)` | the crest |
| `getVoiceRange(player)` | `{ level: 1-5, meters }`, or `null` |

### Server events you can send

Instead of the export, `Events.emit` works too. Pass `{ player, value }` / `{ player, amount }`, or `(player, number)`; `playerId` instead of `player` is accepted.

| Event | Payload |
| --- | --- |
| `fh-hud:setHunger`, `fh-hud:setThirst`, `fh-hud:setStamina`, `fh-hud:setMana` | `{ player, value }` |
| `fh-hud:addHunger`, `fh-hud:addThirst`, `fh-hud:addStamina`, `fh-hud:addMana` | `{ player, amount }` (negative takes away) |

### Server events you can listen to

| Event | Payload | When |
| --- | --- | --- |
| `fh-hud:hungerChanged` | `{ player, value, previous }` | the shown (rounded) hunger value changed, by your call or by time passing |
| `fh-hud:starving` | `{ player }` | the shown hunger value just reached 0 (starvation damage follows, see `hunger`) |
| `fh-hud:thirstChanged` | `{ player, value, previous }` | the shown thirst value changed |
| `fh-hud:dehydrated` | `{ player }` | the shown thirst value just reached 0 |
| `fh-hud:voiceRangeChanged` | `{ player, level, meters }` | the player pressed `N` |

### Client events (for pages and client scripts)

| Event | Payload | Use |
| --- | --- | --- |
| `fh-hud:cover` | `{ held }` (JSON string) | `true` hides the HUD while a full-screen page is open, `false` shows it again |
| `fh-hud:pauseSweep` | `{ ms }` (JSON string) | stop re-hiding the game's own HUD pieces for a while, e.g. while an ability runs |

### Recipes: food, drink and effects

```js
const hud = Imports.get("fh-hud");

// 1. food from any system: eating gives hunger, a drink gives thirst
hud.addHunger(player, 25);
hud.addThirst(player, 30);

// 2. with fh-inventory, put the food in its "food" list instead; it calls these for you
//    and plays the eating animation (see the fh-inventory README)

// 3. poison, a bad meal, a hangover: take it away
hud.addHunger(player, -20);

// 4. react to the gauges
Events.on("fh-hud:starving", ({ player }) => player.sendChat("Your stomach growls."));
Events.on("fh-hud:dehydrated", ({ player }) => player.sendChat("Your mouth is dry."));
Events.on("fh-hud:hungerChanged", ({ player, value, previous }) => {
  if (previous > 30 && value <= 30) player.sendChat("You should eat something.");
});

// 5. a feast: everyone near the table is full
for (const p of playersAtTable) { hud.setHunger(p, 100); hud.setThirst(p, 100); }
```

## Performance

- One 100 ms loop on the client instead of five timers; health is read every 200 ms and sent only when it changes.
- Spells are not polled: the game's own events (`spellLoadoutChanged`, `spellAssignment`, `spellCooldownChanged`) say when to read, and the page counts cooldowns down by itself. A cast starts two cooldowns (the game's own, then the one from `nativeCooldowns` in `hmp-spells` a moment later), so the colour stays at the bottom for the first second and then rises once.
- The page repaints only what changed, each kind of data has its own channel, and nothing is sent while a full-screen page covers the HUD.
- `effects`: `lite` stops every animation that runs by itself; `normal` (default) and `full` look the same.
- Spell icons are all local. The server never makes players' clients call a third-party site (unless you set `iconBase` yourself).

## Security

- The client is never trusted. It can only say `hello` and report its own voice range; both are size-limited, rate-limited and validated. Hunger lives on the server.
- Hand-edited or corrupt data cannot do harm: a broken `players.json` is kept aside as `.corrupt-<time>` and the HUD starts fresh; wrong numbers are clamped; page text is escaped and `iconBase` must be `https://`.
- Stamina is client-side: a modified client can ignore its own limit. Do not build rules on it.

## Assets and licence

The code is MIT (see `LICENSE`). The pictures in `dist/img` are not covered by it: see `ASSETS.md`.
