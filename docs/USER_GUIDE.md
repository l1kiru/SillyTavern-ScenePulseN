# ScenePulseN · User guide

[English overview](../README.md) · [Обзор на русском](../README.ru.md)

Detailed feature reference and configuration for the current checkout, preserving
feature descriptions and continuity rules from the former README. The current version is **7.2.0**; see the [changelog](../CHANGELOG.md#720)
and [verification record](../tests/README.md). Screenshots illustrate existing UI;
appearance may differ with your theme and build.

## Contents

- [Features](#features)
- [Installation](#installation)
- [Quick Start](#quick-start)
- [How It Works](#how-it-works)
- [Compatibility](#compatibility)
- [Configuration](#configuration)
- [Custom Panels](#custom-panels)
- [Known Issues](#known-issues)
- [Architecture](#architecture)
- [Model Presets](#model-presets)
- [Project History](#project-history)

## Features

### Live Dashboard
- **Environment cards** — time, date, weather, temperature, location with animated weather icons
- **Scene details** — mood, tension, topic, interaction style, sound environment
- **Witnesses** — dimmed chips for background observers not in `characters[]` (bystanders, unnamed staff, crowd)
- **Real-time updates** every AI message
<img width="857" height="390" alt="Live scene dashboard" src="https://github.com/user-attachments/assets/7740dada-d740-49d8-8ae3-1ae6d72767d5" />


### Relationship Tracking
- Animated meter bars for **affection, desire, trust, stress, compatibility** (0–100)
- **Unique per-meter delta icons** — emotionally distinct up/down variants: heart/cracked heart (affection), Adinkra symbol/X'd symbol (desire), star/broken star (trust), calm shield/lightning bolt (stress), linked/separated rings (compatibility)
- **Mini sparklines** with dark background and 20% gridlines — always visible, even with <2 data points
- **Full-screen SVG graph** on click — last 30 data points, all meters overlaid, clickable legend, hover tooltips with message preview, click data points to navigate to that message
- Delta indicators showing +/- changes (green up, red down, yellow stress increase, green stress decrease)
- **Previous-value white marker** on the bar showing where the meter was last update
- Relationship phase, milestones, and time together
- Confidence-based color matching between character and relationship cards
<img width="859" height="423" alt="Relationship meters and history" src="https://github.com/user-attachments/assets/7094c6bb-28af-46b5-a7da-54a5f117371d" />


### Quest Journal
- **North Star** — overarching life purpose
- **Main Quests and Side Quests** — tiered and collapsible (legacy `activeTasks` is stripped if present in old snapshots)
- **Quest lifecycle** — NEW (teal badge), UPDATED (amber badge), RESOLVED (green badge, strikethrough)
- Urgency indicators (critical/high/moderate/low/resolved) and detailed descriptions
- User quest management — complete (✓), remove (✕), undo, and add quests directly
- Perspective enforcement — quests always framed from the user's point of view
<img width="856" height="556" alt="Quest journal" src="https://github.com/user-attachments/assets/3bf59314-4e69-4635-84e9-8823a68bc32b" />


### Character Profiles
- Full appearance tracking: hair, face, outfit, state of dress, posture
- Inner thoughts, immediate needs, short/long-term goals
- Inventory tracking
- Optional fertility status fields with full field-level granularity
- Smart name resolution when models omit the `name` field
<img width="860" height="326" alt="Character profile" src="https://github.com/user-attachments/assets/cb314a4e-a6d4-449d-96ad-929556564d40" />

### Scene Continuity

- **Physical Conditions** — evidence-backed injuries, fatigue and temporary limitations;
  recovery requires a narrated change.
- **Items and Ownership** — a shared object register with stable IDs, holder, last known
  location, quantity, condition and status. Transfers change the holder of the same
  object. Player items use a separate holder type and never create a player NPC card.
  Unknown quantities stay unknown. This register is authoritative for tracked objects;
  the existing simple NPC inventory remains available.
- **World Facts** — established setting facts with scope and source, kept separately
  from rumors, knowledge, quests and unresolved hooks.
- **Knowledge Provenance** — optional informant/document, acquisition channel and
  corroboration status on the existing knowledge records. A rumor does not become a
  world fact or another NPC's knowledge without evidence. Requires Knowledge and Beliefs.
- **Emotional State** — a current description with emotional tone, activation, sense
  of control and observed/interpreted basis. Recomputed from the current scene, cleared
  when missing from an update, and excluded from off-scene character context.
- **Established Traits** — sourced preferences, principles, fears, habits and skills;
  no automatic personality generation on introduction.

These six options follow the built-in default (enabled) and have complete RU/EN labels.
Use **Panel Manager → Characters → Fields** for conditions, emotions, traits and knowledge
provenance; use **Scene Details → Fields** for items and world facts. Disabling removes
the field from extraction and subsequent prompt context without deleting old snapshots.
Durable records survive Full/Delta updates; `[]` explicitly clears a list. Resolved
conditions and superseded world facts stay in saved snapshots but are omitted from
the next-response context. Records describe the scene and never force subsequent dialogue.
In Together mode, the previous snapshot accompanies generation; in Separate mode, enable
**Embed Snapshots** to include it in the next narrative response. Custom schemas/prompts
remain user-controlled and must explicitly include the new fields.

- **Final-state context** — Together and Separate pass the last recorded state into the next response (Separate respects **Embed snapshots**). State provides context; it does not prescribe dialogue, tone, actions, or future outcomes. ScenePulse does not reject or regenerate narrative responses for deviating from prior state.
- **Character Plans** — tracks an NPC's established plans, observed progress, place,
  condition and source. Status changes require narrative evidence. Off-scene plans stay
  at their last known state; turns do not advance tasks or apply completion effects.
- **Story Hooks** — records established significant objects, clues, statements and
  unexplained events with their source and any stated relevance condition. Hooks stay
  open until the narrative resolves or dismisses them. They do not trigger events,
  expire by age, or reveal secrets automatically. Promises and appointments remain in
  **Story Threads**; the tracker is instructed to avoid duplicate records.

- **Character context** — current intention, the evidence or interpretation behind an inner thought, and knowledge/beliefs/secrets with their established sources. Knowing something as the model or player does not establish that an NPC knows it.
- **Story threads** — a compact record of established promises, appointments, and loose ends, with source and any established time/condition. Resolved threads remain visible for one snapshot. No off-screen ticking or automatic event completion.
- **Relationship context** — current reaction, enduring relationship basis, reasons for meter changes, and unresolved conflicts. Meters describe the narrative; no fixed progression rules force the story to fit a score.
- Available in dynamic profiles through the existing **Scene Details**, **Characters**, and **Relationships** field toggles. Inspect the collapsible context sections in the dashboard and character wiki. Explicit custom schemas and full custom prompts remain user-controlled; add the new fields there to opt in.
- Knowledge, relationship foundations, conflicts, and open threads persist across delta updates and full refreshes. Current intentions, thought explanations, reactions, and change reasons are refreshed rather than treated as new evidence on later turns. States remain tied to their message and swipe.

Toggle the new fields independently in **Panel Manager → Characters → Fields → Character Plans**
and **Panel Manager → Scene Details → Fields → Story Hooks**. Both follow the normal
built-in field defaults (enabled). Disabling a field removes its extraction instructions,
schema and next-response context and hides it in the live panel; saved history remains
available when re-enabled. Completed/cancelled plans and resolved/dismissed hooks remain
in snapshots for reference and are omitted from the next-response context. The tracker
returns the complete list when updating it; an explicit empty list clears it.

### Character Wiki
- **Full-screen browser** for every character ever encountered, not just those currently in scene
- Walks all snapshots once on open to aggregate **first seen, last seen, appearance count, last known location**
- Per-character cards with appearance grid, relationship meters with mini sparklines, goals, inventory, fertility, history metadata
- **Search**, filter pills (All / In Scene / Absent), sort options (name, first seen, last seen, appearances, relevance)
- **Compact grid view**, per-character user notes, avatars, JSON / MD export
- Reachable from the toolbar (book icon)

### Relationship Web
- **SVG circular graph** of all characters with relationship edges
- Edge weight reflects relationship strength; node color matches per-character color assignment
- Reachable from the Character Wiki header

### Story Ideas
- 5 AI-generated plot directions per update (dramatic, intense, comedic, twist, exploratory)
- One-click **paste to edit** or **inject directly** into chat
- Toggle **Generate and show story ideas** in Settings → General — when off, `plotBranches` is omitted from the tracker prompt and hidden from the panel
<img width="860" height="445" alt="Suggested story directions" src="https://github.com/user-attachments/assets/e2614c4c-0b1c-42db-9761-5f3efbc8dd2a" />


### Relationship History Graphs
- **Mini sparklines** inline next to each relationship meter — dark background with 20% gridlines, glowing data lines
- **Full-screen SVG graph** on click — all 5 meters overlaid, clickable legend to focus, area fill under focused line, value labels on data points
- **Clickable X-axis labels** — click any snapshot number to load that historical state
- **Stats bar** — snapshots, data points, current value, average
- Fuzzy name matching across snapshots (handles "Nova" vs "Nova Glaciara")

### Token Usage Analytics
- **Analytics panel** — full-screen overlay with per-snapshot token breakdown
- Summary cards: total tokens, snapshots, avg generation time, total time, session tokens, avg delta savings
- Source breakdown: together/separate/fallback counts, fastest/slowest generation
- Per-snapshot table with tokens, time, source, delta savings
- Accessible from the stats footer

### Theme Presets
- **6 themes**: Default, SillyTavern, Midnight, Fantasy, Cyberpunk, Minimal
- Live CSS variable switching — changes instantly, no reload
- Theme selector in Settings > General

### Prompt + Schema Profiles
- **Self-contained profile bundles** — each profile owns its own `{schema, systemPrompt, panels, fieldToggles, dashCards, customPanels}`
- **Switch profiles via dropdown** in Settings → Prompts (e.g. Medieval Fantasy ↔ Pokemon ↔ Modern Slice-of-Life) without manually editing prompts and schemas
- **Full Profile Manager overlay** — list view with active marker, inline rename / duplicate / clear panels / export / delete
- **Per-chat override** — a chat can pin its own profile via `chatMetadata.scenepulse.activeProfileId` (resolution order: per-chat → global → first profile)
- **Import / export** — share profiles as `.json` files; auto-suffixed name on collision, never overwrites
- **Read-through architecture** — switching is `s.activeProfileId = newId`, no destructive copy, no risk of mid-edit data loss
- Force-full regen on switch (delta against a different schema is nonsensical)
- Existing setups auto-migrated into a "Default" profile on first load — nothing lost
- `/sp-profile [name]` slash command for chat-input switching

### Crash Log + Debug Inspector
- **Combined crash log** — captures errors from both ScenePulse AND the host SillyTavern via `window.error`, `window.unhandledrejection`, and ScenePulse-internal `err()` calls. Tagged by source.
- **Persistent across reloads** — hybrid storage (in-memory ring buffer + localStorage mirror + server file flush to `data/<user>/user/files/scenepulse-crash-log.json`)
- **Privacy-conscious** — only stack + metadata + version, no message content by default
- **Debug Inspector overlay** (Settings → Advanced → Debug → 🔍 Debug Inspector) with tabs:
  - **Overview** — current-session health summary and quick jumps into the other tabs
  - **Issues** — severity + source filters, expand-for-stack rows, copy entry, copy all, clear, **"Report on GitHub"** per row that pre-fills a new-issue template with the captured stack
  - **Activity** — chronological logger.js debug log with level filter, search, live refresh, copy, export
  - **Last Response** — pretty-printed raw LLM JSON from the most recent generation
  - **Network** — metadata-only fetch capture for tracker requests
  - **Performance** — FPS / paint attribution for ScenePulse components
  - **Config** — effective settings dump for bug reports

### Performance / Reduce Visual Effects
- One-click **"Reduce visual effects"** toggle in Settings → General disables the animated dashboard canvas, particles, shimmers, and decorative blend modes — recommended for laptops or integrated GPUs
- Honors OS-level `prefers-reduced-motion` automatically — no toggle needed
- WDM canvas throttled to ~20fps and paused via `IntersectionObserver` when off-screen even when enabled

### Slash Commands
- `/sp status` — Show tracker state summary (with active profile)
- `/sp regen [section]` — Regenerate tracker (optional: dashboard, scene, quests, relationships, characters, branches)
- `/sp refresh` — Force a full-state regeneration (bypass delta mode, reset drift counter)
- `/sp clear` — Clear all tracker data (with confirmation)
- `/sp toggle <panel>` — Toggle a panel on/off (built-in OR custom panel name; case-insensitive)
- `/sp profile [name]` — List profiles, or switch to one by name (case-insensitive)
- `/sp export` — Export tracker history + profiles as JSON
- `/sp debug` — Show diagnostics
- `/sp help` — List commands

Standalone shortcuts: `/sp-status`, `/sp-regen`, `/sp-refresh`, `/sp-clear`, `/sp-toggle`, `/sp-profile`, `/sp-export`, `/sp-debug`, `/sp-help`. Alias: `/scenepulse <subcommand>`.

### Custom Macros
Template variables for use in character cards, system prompts, Quick Replies. Re-read live on every prompt build — values stay current across generations.

**Scene state:**
- `{{sp_location}}`, `{{sp_time}}`, `{{sp_date}}`, `{{sp_mood}}`, `{{sp_tension}}`
- `{{sp_weather}}`, `{{sp_topic}}`, `{{sp_temperature}}`, `{{sp_summary}}`, `{{sp_northstar}}`

**Aggregations:**
- `{{sp_characters}}` — comma-separated names of characters present in the current scene
- `{{sp_char_count}}` — present-character count (for `{{#if}}` conditionals)
- `{{sp_relationships}}` — formatted `"Jenna (lover, aff:75), Reyes (rival, aff:30)"`
- `{{sp_quests}}` — active quest names (main + side)
- `{{sp_main_quests}}` / `{{sp_side_quests}}` — split tiers
- `{{sp_quest_count}}` — non-resolved quest count
- `{{sp_active_profile}}` — name of the active ScenePulse profile

### Inner Thoughts Panel *(Desktop)*
- Floating, draggable panel showing each character's inner monologue
- Ghost mode (transparent), snap-to-edge, resizable
- Dynamic autofit — panel adjusts when window resizes, never overlaps chat area
<img width="844" height="287" alt="Floating character thoughts" src="https://github.com/user-attachments/assets/660015cd-be56-4456-bee3-f4303d3d2ed4" />


### Immersive Effects *(Desktop)*
- **Weather overlay** — rain, snow, hail, fog, sandstorm, aurora, ash with particle systems
- **Time-of-day tint** — dawn, morning, afternoon, dusk, evening, night ambience
- **Scene transitions** — feathered location change popups with backdrop blur and soft radial fade

### Timeline & Snapshot Browser
- Every AI message creates a snapshot (60 retained by default; configurable, 0 means unlimited)
- **Timeline scrubber** — visible from the first snapshot; click any dot to load historical scene data and scroll to the message
- **"Browse All" button** — paginated snapshot list (10 per page) with time, location, tension, character count, token usage
- Click any row to jump to that snapshot and scroll to the message in chat
- **Historical message navigation** — automatically loads lazy-loaded messages via ST's `showMoreMessages` API
- **Message highlight** — JS-driven glow pulse with graceful fade when scrolling to a message
- 200ms debounced navigation for smooth scrubbing
<img width="850" height="82" alt="Scene snapshot timeline" src="https://github.com/user-attachments/assets/5b46e312-2921-4a24-9781-4c297669ea27" />


### Payload Inspector
- Built-in diff viewer for debugging tracker data
- 5 view modes: Changes Only, Full Diff, Side by Side, Delta Payload, Previous/Current
- Green/red line-level diff with context collapsing
- Copy to clipboard, works on current and historical timeline nodes

### Custom Panel Overview
- Create panels to track **anything** — health, mana, reputation, faction standings
- Choose **Global** for a standalone panel or **Each Character** to repeat the fields inside every character card
- Each field supports text, number, meter, list, or enum types
- LLM hints tell the AI what to output for each field
<img width="858" height="472" alt="Custom tracking panel" src="https://github.com/user-attachments/assets/6732fa65-dc8b-4390-8445-bbd08d36f9df" />


### Delta Mode (Token Saving)
- Enabled by default since v6.9.0 (no General-tab toggle — always on unless forced off internally)
- LLM returns only changed fields instead of echoing the full snapshot
- Client-side delta merge preserves unchanged data from previous snapshot
- Can reduce output tokens on subsequent messages; savings depend on scene changes and model compliance
- Periodic full-state refresh (default every 15 delta turns); use `/sp-refresh` if data looks stale
- Delta savings displayed in stats footer with hover tooltip

### Temporal Validator
- **Auto-corrects** LLM time regressions and implausible jumps before they reach the timeline (no more #60 16:15 → #62 14:52 → #64 15:00 surprises)
- **Three block rules** — backward without flashback signal, forward exceeding 2× the model's `elapsed`, forward >1h with no `elapsed` claim
- **Respects intent** — the model can declare a flashback or time-skip via the optional `temporalIntent` schema field (`continue` / `flashback` / `timeSkip` / `parallel`), or annotate the `elapsed` field with `(flashback)` / `(time skip)` / `(meanwhile)`. Cross-date jumps are always trusted.
- **Respects you** — manual time edits via the panel are stamped `userEdited` and never auto-overridden
- **Anti-cascade guard** — refuses to anchor on a previously-rewritten snapshot, so one bad turn can't poison every subsequent classification
- Skips group chats cleanly (per-character clocks deferred to a future release)

### Localization
- English plus 29 locale dictionaries synchronized to the complete active UI key catalog
- Explicit English fallback for untranslated values, with per-language coverage tracked in [`locales/_coverage.json`](../locales/_coverage.json)
- Complete Russian UI dictionary; the other dictionaries are community-maintained and currently partial
- LLM output localization — narrative string values are requested in the selected language
- Enum values translated at display time where translations are available
- Auto-detect from SillyTavern's locale or manual override
- Live language switch — changes take effect immediately, no reload required
- Scoped right-to-left layout support for Arabic and Hebrew
- **Languages:** Chinese (Simplified/Traditional), Spanish, Hindi, Arabic, Portuguese, Russian, Japanese, French, German, Korean, Turkish, Vietnamese, Italian, Thai, Polish, Ukrainian, Indonesian, Dutch, Romanian, Czech, Greek, Hungarian, Swedish, Malay, Finnish, Danish, Norwegian, Hebrew

### Accessibility
- `:focus-visible` outlines on all interactive elements for keyboard navigation
- `@media (prefers-reduced-motion: reduce)` disables all animations
- Status badges include text indicators alongside color

### Settings Tabs
- Settings organized into **General**, **Generation**, **Prompts**, and **Advanced** tabs
- "Enable ScenePulse" checkbox always active even when extension is disabled
- Schema editor with lock/unlock and confirmation dialog
- Config export/import as shareable JSON

### Keyboard Shortcuts
- `Alt+Shift+P` — Toggle ScenePulse panel
- `Alt+Shift+R` — Regenerate tracker (with loading animations)
- `Escape` — Close overlays (diff viewer, graph, confirm dialogs)

### Auto-Update System
- **Update check** on startup via ST's `/api/extensions/version` endpoint with proper auth headers
- **Amber pulsing dot** on brand icon when update available — icon glows amber in sync
- **Update banner** at top of panel: "Update Available" with **"Update & Reload"** button
- One-click update calls ST's `/api/extensions/update` (git pull) then reloads the browser
- **"Later"** dismisses the banner; clicking the glowing icon re-shows it
- Installing/success/error states with visual feedback
- Branch and commit hash displayed in settings header

### Font Scaling
- Adjustable font size slider (0.7x–1.5x) in settings
- Scales only text — layout elements (toolbar, meters, icons) unaffected
- Dashboard cards excluded from scaling

### Mobile Support
- Full-screen panel with slide animations
- Custom top bar replacing SillyTavern's toolbar
- Touch-optimized 42px tap targets
- Floating restore icon in ST's send form
- Post-generation banner notifications
<img width="473" height="1024" alt="Mobile scene dashboard" src="https://github.com/user-attachments/assets/3bb99fa7-ddf6-408e-8568-e6288cc97a85" />

## Installation

> [!WARNING]
> Do not install ScenePulseN alongside the upstream ScenePulse extension.
> Both extensions use the same interceptor and persistent-state identifiers,
> so enabling both can duplicate generation hooks and overwrite shared state.
> Disable or remove the upstream extension before installing ScenePulseN.

### Method 1: SillyTavern Extension Installer
1. Open SillyTavern
2. Go to **Extensions** → **Install Extension**
3. Paste the URL:
   ```
   https://github.com/l1kiru/SillyTavern-ScenePulseN
   ```
4. Click Install
5. Reload SillyTavern

### Method 2: Manual (Git Clone)
```bash
cd SillyTavern/data/default-user/extensions/third-party
git clone https://github.com/l1kiru/SillyTavern-ScenePulseN
```
Restart SillyTavern after cloning.

## Quick Start

1. **Install the extension** using either method above
2. **Open a chat** with any character
3. ScenePulse appears as a **side panel** (desktop) or **radar icon** (mobile)
4. **Send a message** — the AI automatically appends tracker data
5. The dashboard updates with scene intelligence

### First-Time Setup
On first load, ScenePulse shows a **Setup Wizard** to configure:
- **Language (7.2.0)** — select the interface language before recovery setup; changes apply immediately
- **Fallback profile** — a dedicated connection profile for when the AI omits tracker data
- **Fallback preset** — optimized sampler settings for JSON output
- **Auto-recovery** — whether to automatically retry when the tracker is missing

You can also take a **Guided Tour** to explore every feature with example data.

## How It Works

ScenePulse operates in **Together mode** by default:

1. A tracker prompt is registered as SillyTavern extension prompts (`IN_PROMPT` main + short `IN_CHAT` tail) via `PromptInjectionPlan` — not by splicing messages into `chat`
2. Before the request is sent, ScenePulse verifies the instruction is still intact in the last frontend payload (Text: `GENERATE_AFTER_DATA`, Chat: `CHAT_COMPLETION_SETTINGS_READY`)
3. The AI writes its normal narrative response, then appends a JSON block wrapped in `<!--SP_TRACKER_START-->` / `<!--SP_TRACKER_END-->` markers
4. ScenePulse extracts the JSON, strips it from the visible message, and updates the dashboard
5. The footer shows a verified **SP Context** input footprint for that Together run (historical snapshots keep their own value)
6. **7.2.0:** where available, MessageFormatter hides explicit tracker blocks before regex rendering. On the legacy path, a **regex filter** (`markdownOnly: true`) strips tracker JSON from the DOM during markdown rendering — helping hide tracker payloads during streaming; see the visibility limitation below
7. A **streaming hider** (MutationObserver + polling) provides a CSS fallback layer on the legacy display path
8. Malformed JSON is automatically repaired by the vendored [`jsonrepair`](../src/vendor/) library (handles trailing commas, unquoted keys, unescaped quotes inside strings, single-quoted values, Python literals, comments, markdown fences, and ~20 other common LLM JSON errors via a tokenizer-based parser)
9. Post-extraction **schema validation** warns about missing fields or invalid enum values

If the AI omits the tracker, ScenePulse can **automatically fall back** to a separate API call using a dedicated connection profile. Prompt size / integrity failures do **not** trigger that fallback — they stop before the network request.

### Separate Mode

Separate extraction prefers SillyTavern's raw generation API, sending the selected
recent messages, previous state and character background explicitly. Quiet generation
is a fallback for hosts without that API. Extraction does not activate World Info
or Author's Note; facts already present in the scene or saved state remain available.
JSON and Native requests both include the exact tracker structure; Native additionally
sends the provider's JSON schema option. Provider compliance and response time still
vary, so Native does not guarantee a valid result on the first attempt.
This dedicated extraction runs after each message and is useful for models that struggle with inline instructions.

**7.2.0 — direct profile requests.** Ordinary Separate requests and Together continuation also use a saved Connection
Manager profile directly when its API is available and no separate preset override
is selected. This leaves the main connection unchanged. “Same as current” and explicit
preset overrides retain the existing scoped switching path, including on 1.18.

**Parallel requests** is optional and off by default. With it enabled, Core identifies the
current scene, then character groups and global state are extracted with a concurrency
limit of 2, 3, or 4 requests. Adaptive Delta can keep a small update in one request.
Use a saved Connection Manager profile: parallel requests use the preset saved in that
profile. The separate preset override applies to ordinary requests, including a single
adaptive Delta request. A higher concurrency limit does not guarantee a faster result;
provider limits, retries and scene size affect the total time.

Automatic custom panels require Separate with parallel requests. In Together or with
parallel disabled, enabled panels use manual selection; the automatic preference is
retained for when you return to a supported mode. Audience filters still apply. A newly
activated panel must receive initial values for matching characters currently in the
scene; archived characters keep their last known state.

**Embed snapshots** also works with parallel requests. The next narrative receives the
same descriptive continuity context, including established knowledge and open threads.
It does not receive instructions for how characters must speak or how events must unfold.
If some extraction requests fail and previous data is retained, the panel displays a
partial-update notice. Carried thoughts, intentions and reactions are cleared so they
cannot appear to be new observations. Cancelling a Full update keeps the next update Full.

### Delta Mode
By default (since v6.9.0), the LLM returns only fields that changed since the last snapshot. The client merges the delta with the previous snapshot, reducing repeated output; savings depend on the scene and model. Entity arrays (characters, relationships, quests) are merged by name at the field level. Periodic full-state refresh runs every 15 delta turns; `/sp-refresh` forces a full output immediately.

### Smart Snapshot Selection
When embedding multiple snapshots in the generation prompt, ScenePulse selects the most significant state changes (location changes, new characters, quest completions, tension shifts) rather than just the N most recent.

## Compatibility

### Integration updates (7.2.0)

These changes are present in the working tree but are not a new release.

Floating scene-build notifications use SillyTavern's non-blocking Action Loader.
Its stop button cancels the indicated scene build. Detailed progress, errors and
retry actions remain under the message.

ScenePulse remembers the last accepted persona for each chat. If a different
persona is selected, it offers **Restore previous persona** or **Continue with
new persona**. Continuing records the new choice without rewriting scene history.
For older chats, a previous persona can be inferred only from an unambiguous user
message name; deleted or ambiguous personas are not selected automatically.

SillyTavern's extension **Clean** action resets ScenePulse settings (including
custom prompt/schema profiles), connection selections and caches. **The panel
library and snapshots in every chat are preserved.** Cleanup is explicit and
optional on uninstall. Export custom settings first if you want to keep them.

Approximate token counts use ST's UTF-8 byte heuristic. Where prompt-injection
measurement can use the active connection's tokenizer, it continues to do so.
Counts for another connection profile remain estimates.

### Requirements and coverage

- **SillyTavern** 1.18.0+
- **Models**: bundled presets are starting points; compliance varies by model and settings.
- **API providers**: uses SillyTavern connections; structured-output support depends on the provider.
- **Browser verification**: recorded Chromium and targeted Firefox checks are in [tests/README.md](../tests/README.md); this is not blanket browser or release certification.
- **Languages**: English plus 29 locale dictionaries, with LLM output localization (Russian UI complete; other locales partial with English fallback)

> **Note:** Together mode works best with instruction-following models that reliably append structured data. Smaller or older models may need Separate mode or a fallback profile.

## Configuration

Access settings via **Extensions** → **ScenePulse** in SillyTavern's settings panel. Settings are organized into 4 tabs:

### General Tab
| Setting | Description |
|---------|-------------|
| **Enable ScenePulse** | Master toggle |
| **Auto-generate** | Update tracker on every AI message |
| **Generate and show story ideas** | When off, story ideas (`plotBranches`) are removed from the tracker prompt and hidden from the panel |
| **Show thought bubbles** | Floating inner-thoughts panel (with optional truncate / auto-fit sub-options) |
| **Show developer tools** | Extra debug controls in the UI |
| **Reduce visual effects** | Disables the animated dashboard canvas, particles, and decorative blend modes. Recommended on laptops or integrated GPUs |
| **Language** | UI + LLM output language (English plus 29 locales, with auto-detect). Russian UI is complete; other locales are partial with English fallback |
| **Theme** | Visual theme preset (6 options: Default, SillyTavern, Midnight, Fantasy, Cyberpunk, Minimal) |
| **Font scale** | Adjust text size (0.7x–1.5x) |
| **Experimental** *(Advanced tab)* | NPC relationship graph, weather overlay effects, time-of-day ambience. Scene Source Trace is available in this checkout as an opt-in Together-mode lorebook provenance view |

Delta mode is always on by default (since v6.9.0) and is **not** a General-tab checkbox. Use `/sp-refresh` if snapshot data looks stale.

### Generation Tab
| Setting | Description |
|---------|-------------|
| **Injection method** | Together (inline) or Separate (dedicated API call) |
| **Context messages** | How many recent messages to include (Separate mode) |
| **Fallback profile** | Connection profile for auto-recovery |
| **Model discovery (OpenRouter)** | Optional, off by default. When enabled, the preset browser refreshes OpenRouter pricing and context windows; roleplay popularity comes from the bundled static baseline so you can compare alternatives at a glance. Read-only — never touches your prompts, samplers, or generations. Cached refresh; availability depends on OpenRouter |

### Prompts Tab
| Setting | Description |
|---------|-------------|
| **Profile** | Active profile selector + new / duplicate / rename / export / import / delete / manage. Each profile bundles its own prompt + schema + panels |
| **Configure Prompts** | Unified modal with two tabs: **Slots** (per-slot editor — role, critical rules, language, name awareness, quest validation, delta mode) and **Templates** (browse all 39 bundled model presets with sort + search + family filter, sampler hints, OR pricing/context/popularity chips when discovery is enabled). Stock-prompts presets are flagged with an amber footnote so you know applying them is informational pending community overrides |
| **JSON schema** | Output structure definition (writes to the active profile, lockable) |

### Advanced Tab
| Setting | Description |
|---------|-------------|
| **Max snapshots** | Maximum scene snapshots stored per chat (0 = unlimited) |
| **Generate / Clear / Reset** | Manual generation, data clearing, settings reset |
| **Export / Import Config** | Save/load ScenePulse configuration as JSON (includes profiles + per-chat panels) |
| **Debug Inspector** | Tabbed overlay: Overview, Issues, Activity, Last Response, Network, Performance, Config |
| **Development** *(collapsed + locked by default)* | Manual triggers for one-time popups: Setup Guide, OR Connector Prompt, Preset Suggestion, Update Banner. Plus a Reset all one-time popup state button that clears every "already shown" flag so popups behave as if you were a fresh install on next reload. Section auto-relocks every settings open |

## Custom Panels

Create custom tracking panels with any fields you need:

1. Open **Panel Manager** (grid icon in toolbar)
2. Scroll to **Custom Panels** → **+ Add Panel**
3. Choose a target:
   - **Global panel** — fields live at the root of the tracker and render as a standalone section
   - **Each character** — fields are added to every `characters[]` item and render inside character cards
4. Add fields with:
   - **Key** — JSON field name (e.g., `player_health`)
   - **Label** — display name (e.g., "Health Points")
   - **Type** — text, number, meter (0–100), list, or enum
   - **LLM Hint** — instruction for the AI (e.g., "Current HP out of 100")

Custom fields are automatically included in the tracker prompt and extracted from AI responses. Character-scoped fields are required during a full refresh and optional in Delta Mode, so unchanged values can carry forward without being repeated every turn. Profiles with a custom schema or full system-prompt override must declare the character fields in that override manually.

## Known Issues

- **Model compliance** — Some models intermittently skip the tracker block or output mangled markers; the fallback system handles this with a separate API call, and extraction supports multiple marker variants
- **Delta mode** — Enabled by default since v6.9.0 (no UI toggle). If you see incomplete or stale data after many turns, use `/sp-refresh` to force a full-state regeneration. The system auto-refreshes every 15 delta turns
- **Payload visibility** — The regex filter and streaming hider work together to hide tracker JSON during streaming. In rare cases with very fast token rates, a brief flash may occur before the hider locks. Cancel and failed-extract paths clear the hider lock so the narrative bubble is not left collapsed (fixed in 7.1.3)
- **Mobile** — Weather effects, time-of-day tint, inner thoughts panel, and condense view are disabled on mobile to optimize performance
- **GPU on integrated graphics** — If the panel feels heavy on a laptop or low-power GPU, toggle **Reduce visual effects** in Settings → General. The animated dashboard canvas alone can be expensive on weaker hardware
- **Translations** — Russian currently has complete UI-dictionary coverage. Other languages use explicit English fallback for untranslated entries; exact counts are published in [`locales/_coverage.json`](../locales/_coverage.json). Community corrections are welcome in [`locales/`](../locales/).

## Architecture

The maintained [architecture map](../ARCHITECTURE.md) describes module ownership,
request lifecycles, scene continuity and persistence. Native ES modules load directly
in SillyTavern; no bundler is needed. See [contributing](../CONTRIBUTING.md) for checks.

## Model Presets

Bundled presets offer model-specific prompt and sampler guidance. Provider and
sampler combinations still need real-world testing. Useful contributions include
prompt-slot overrides, role adjustments, JSON compliance fixes, continuity tuning
and presets for models not yet covered.

- [Preset format and contribution guide](../presets/README.md)
- [Example presets](../presets/_examples/)
- [Built-in presets](../src/presets/built-in.js)
- [Suggest a tested improvement](https://github.com/l1kiru/SillyTavern-ScenePulseN/issues/new/choose)

Include the model, provider, changed values and observed before/after behavior.

## Project History

ScenePulse started as a desire for something more — a scene-aware companion that could grow alongside the stories being told. These projects paved the way and remain worth checking out:

- [**RPG Companion**](https://github.com/SpicyMarinara/rpg-companion-sillytavern) by SpicyMarinara — The original RPG tracking extension for SillyTavern
- [**Dooms Enhancement Suite**](https://github.com/DangerDaza/Dooms-Enhancement-Suite) by DangerDaza — A comprehensive SillyTavern enhancement suite for RPG tracking and scene management
- [**WTracker**](https://github.com/bmen25124/SillyTavern-WTracker) by bmen25124 — Lightweight world state tracking
- [**zTracker**](https://github.com/Zaakh/SillyTavern-zTracker) by Zaakh — Scene and character tracking with a clean UI

Their ideas and approaches directly shaped what ScenePulse is becoming. If you're exploring scene tracking or extensions for SillyTavern, give them a look.

[Full changelog](../CHANGELOG.md) · [GPL-3.0 license](../LICENSE)

## Saving and recovery

Back up personal and group chat JSONL files before opening old branches with this build. Each chat stores its scene memory under `chat_metadata.scenepulse`. No server plugin is required.

Separate waits for the reply to appear on disk and saves the completed scene automatically, even if you send nothing else. Together normally includes the scene in SillyTavern's own reply save. Manual edits are batched. Wait for **Scene saved** before switching devices. Avoid editing the same chat from two tabs or devices at once.

Pending changes live only in this tab. Reloading, closing the tab or changing accounts can lose them. There is no draft storage setting. A failed write is retried after 2, 5 and 15 seconds. **Retry** checks the file and retries the save without asking the model again. **Download** saves a JSON copy of the pending scene data, which may contain private content. **Cancel** discards queued changes. It cannot undo a write already sent to SillyTavern. If the result is unknown, retry verification first. On a conflict, download your changes and reopen the chat before editing again.

A branch uses history up to its fork. Only facts that can be traced to the branch are carried forward into its Wiki. Older archives without source information may be incomplete in a branch. A completed check removes snapshots whose origin cannot be verified from the child file. An unavailable or malformed response pauses verification. A reported missing parent can leave inherited snapshots unverifiable. Reopen after temporary errors. You can manually regenerate missing scenes, which can incur model charges and produce different results. Restore a backup to recover the exact original data.
