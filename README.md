# fb-hud

A standalone HUD for [ArcaneMP](https://docs.arcane.mp/) servers. It needs nothing but ArcaneMP (1.17 or newer). It replaces the game's HUD (the minimap stays) with:

- **Health** and **stamina** bars, a **hunger** gauge and a **voice range** gauge (2 / 5 / 10 / 25 / 50 m, key `N`).
- A **ring on the ground** around the player for a few seconds whenever the voice range changes, so everyone sees how far they can really be heard (only the player who pressed `N` sees it).
- The player's **house crest** (with house-coloured smoke) and **player id**; a neutral crest when there is no house.
- A **spell bar** (the game's four diamonds, with the set marker) with cooldowns that fill like the game's own, and sustained-spell highlighting.
- A **flight HUD** with the boost meter while mounted.

| System | What it does |
|---|---|
| **Stamina** | Sprinting drains it, dodging costs it, it comes back. At 0 you cannot sprint or dodge until it recovers. Nothing is spent while mounted. Run by the player's own client (only it sees the keys), so treat it as game feel, not as anti-cheat. |
| **Hunger** | Runs on the server, one value per character (per account without hmp-core), saved in `data/fb-hud/players.json`. 100 lasts `hunger.hours` (4 h). At or below `confusionAt` (10) the screen gets a slow confusion effect; at 0 you lose health over time. Health lost to starvation does not regenerate until something else heals you. A dead player does not get hungrier. |

## Install

Drop the folder into `resources/`. That is all: no database, no other resource.

Used **when they are running** (never required):

| Resource | What changes |
|---|---|
| `hmp-core` | Hunger is kept per character instead of per account; staff by group. |
| `hmp-houses` | The crest follows the player's house. Without it use `/hudhouse` or the `setHouse` export. |
| `hmp-admin` | Staff by permission (`admin.environment`) for the test commands. |

## Config (`data/fb-hud.json`, written with defaults on first start; every key is optional)

```jsonc
{
  "keepGroups": ["MiniMap"],            // native HUD groups that stay visible
  "admins": ["<accountId>"],            // who may use the test commands (see "Staff")
  "effects": "normal",                  // "full" | "normal" | "lite", see "Performance"
  "showPlayerId": true,
  "voiceRing": { "enabled": true, "seconds": 4, "thickness": 4 },   // the ground ring after N: seconds 1-15, line thickness 1-30
  "iconBase": "",                       // optional https:// prefix for icons of spells without art: <iconBase><SpellName>.webp
  "layout": { "hud": { "x": 30, "y": 26, "s": 0.78 }, "bar": { "x": 46, "y": 28, "s": 1 } },
  "stamina": { "enabled": true, "max": 100, "sprintPerSecond": 8, "dodgeCost": 20, "regenPerSecond": 12, "regenDelaySeconds": 1, "resumeAt": 20 },
  "hunger":  { "enabled": true, "hours": 4, "confusionAt": 10, "starveDamagePercent": 10, "starveEverySeconds": 10, "canKill": false, "saveEverySeconds": 60 }
}
```

Set `stamina.enabled` or `hunger.enabled` to `false` to switch a system (and its bar) off. Values are clamped, so a typo cannot break the game. Restart the resource (`ensure fb-hud`) after editing the file.

### What the options do

| Option | Meaning |
|---|---|
| `keepGroups` | native HUD groups that stay visible; the minimap is `MiniMap`. Every other native group is hidden. Use `/hudgroups` to list the names. |
| `layout.hud` | the health / stamina / hunger / voice cluster: `x`, `y` pixels from the top-left corner, `s` scale |
| `layout.bar` | the spell bar: `x`, `y` pixels from the bottom-right corner, `s` scale |
| `stamina.max` | size of the bar |
| `stamina.sprintPerSecond` / `dodgeCost` | what sprinting (per second) and each dodge take |
| `stamina.regenPerSecond` / `regenDelaySeconds` | how fast it comes back, and the pause after sprinting or dodging |
| `stamina.resumeAt` | after hitting 0, sprint and dodge stay off until the bar is back to this value |
| `hunger.hours` | how long a full stomach (100) lasts, counted while the character is in the game |
| `hunger.confusionAt` | at or below this value the screen gets the confusion effect |
| `hunger.starveDamagePercent` / `starveEverySeconds` | at 0, this share of maximum health is taken this often |
| `hunger.canKill` | `false`: starving never takes the last point of health |
| `hunger.saveEverySeconds` | how often values are written to `data/fb-hud/players.json` |
| `voiceRing` | the ground ring after `N`: `enabled`, how long it stays (`seconds`) and how thick the line is |

The voice ranges (2 / 5 / 10 / 25 / 50 m) and the key `N` are fixed in the code; other scripts can read the choice with `getVoiceRange` or the event below.

## Staff

Test commands: `/hunger [set|add <n>]`, `/stamina set|add <n>`, `/hudhouse <house|none> [player id]`, `/hudtest native|stamina|off`, `/hudgroups [seconds]`.
Allowed: accountIds in `admins` (the server log prints your accountId when you are refused), the hmp-core group `adminGroup` (default `admin`, grade 1), or the `admin.environment` permission of hmp-admin.

## API for other resources

```js
const hud = Imports.get("fb-hud");
hud.setHunger(player, 50);    hud.addHunger(player, -10);   hud.getHunger(player);   // 0-100, or null before the player is in
hud.setStamina(player, 100);  hud.addStamina(player, 25);
hud.setHouse(player, "slytherin");  hud.getHouse(player);                          // gryffindor | slytherin | ravenclaw | hufflepuff | null
hud.getVoiceRange(player);                                                          // { level: 1-5, meters } as the player last set it
```

Every setter returns `true` or `false`; anything that is not a finite number (`null`, `""`, `NaN`, text) is refused instead of being read as 0.

Server events you can emit (`player` or `playerId`): `fb-hud:setHunger` / `fb-hud:addHunger` (`value` / `amount`), `fb-hud:setStamina` / `fb-hud:addStamina`.
Server events fb-hud emits: `fb-hud:hungerChanged { player, value, previous }`, `fb-hud:starving { player }`, `fb-hud:voiceRangeChanged { player, level, meters }`.
Client events other pages can use: `fb-hud:cover { held }` (step aside while a full-screen page is open), `fb-hud:pauseSweep { ms }` (stop re-hiding native pieces for a while, e.g. while an ability runs).

### Food

fb-hud ships no food: call `addHunger` from the "item used" callback of any inventory. `fb-inventory` does this for its `food` list.

```js
// your own item system: eating restores 25 hunger
const hud = Imports.get("fb-hud");
function eat(player) { hud.addHunger(player, 25); }

// react to the HUD
Events.on("fb-hud:starving", ({ player }) => player.sendChat("Your stomach growls."));
Events.on("fb-hud:voiceRangeChanged", ({ player, level, meters }) => { /* e.g. scale your voice-chat radius */ });
```

## Performance

- One 100 ms loop on the client instead of five timers; health is read every 200 ms and sent only when it changes.
- Spells are not polled: the game's own events (`spellLoadoutChanged`, `spellAssignment`, `spellCooldownChanged`) say when to read, and the page counts cooldowns down by itself.
- The page repaints only what changed, each kind of data has its own channel, and nothing is sent while a full-screen page covers the HUD.
- `effects`: `normal` (default) keeps the look but drops the animations that repaint every frame; `full` is the original, `lite` is almost still (a handful of animations).
- Spell icons are all local. The server never makes players' clients call a third-party site (unless you set `iconBase` yourself).

## Security

- The client is never trusted. It can only say `hello` and report its own voice range; both are size-limited, rate-limited and validated. Hunger lives on the server.
- Hand-edited or corrupt data cannot do harm: a broken `players.json` is kept aside as `.corrupt-<time>` and the HUD starts fresh; wrong numbers are clamped; page text is escaped and `iconBase` must be `https://`.
- Stamina is client-side: a modified client can ignore its own limit. Do not build rules on it.

## Assets and licence

The code is MIT (see `LICENSE`). The pictures in `dist/img` are not covered by it: see `ASSETS.md`.
