# Nour AI: desktop companion roadmap

Status: Phase 1 and 3 done, Phase 4 started (Nov 30, 2026). Each phase ends with a working, tested build and a list of what is still missing. Nothing below is marked done unless it was implemented and tested.

## 1. What exists today (Phase 1 inspection)

| Part | Where | What it does | State |
|---|---|---|---|
| Character source | `assets/character/source/` | the user's original monkey (`nour-original.png`), the same picture with the old shirt text cleared, and its vector trace (`nour-trace.json`) | **Saved in Phase 1.** Until now these existed only in a temporary folder. |
| Character rig (vector) | `scripts/character/*.py` → `src/renderer/character/nour-nx.ts` | traced parts (head, torso, legs, tail, glasses, face shapes, props) plus vector arms with elbows; the shirt text is real text that says exactly "NxxR" | Regenerates byte-for-byte from the saved source (verified). |
| Identity guard | `scripts/character/check_identity.py` | fails if the shirt text is not exactly "NxxR", or if the shipped monkey's shape or colours drift from `assets/character/identity-baseline.png` | New in Phase 1; tested both passing and failing. |
| Blender rig | `scripts/blender/` | 40 layers, armature (bending torso, neck, head with glasses, 7-bone tail, leg IK, arm with hand), renders all clips with Blender 4.5 | Working; 1,421 frames. |
| Animation data | `scripts/sprites/poses.js` | 23 states plus a speaking variant; generated transitions | Working; seam check passes. |
| Playback engine | `src/renderer/sprite/nour-sprite.ts` | 60 Hz canvas, cross-dissolve, frame-accurate hand-overs, lazy sheet loading, lip sync | Working; no on-screen jumps in tests. |
| Voice (free) | `src/renderer/voice/nour-voice.ts` | macOS system voice, word timing for lip sync | Working. |
| Desktop app | `app/` (Electron 45) | transparent, always-on-top window (260×316 px), menu-bar icon, ⌥Space, drag, click-through, Settings, keys in Keychain | Working (v0.4.0); tested on Linux only, **not yet on a real Mac**. |
| Wake word | `app/renderer/companion.js` + `asr-worker.js` | always-on listening for "Nour" / "Hey Nour", offline, using the Whisper base model in a worker | Working in tests with recorded speech. |
| Brain | `app/brain.js` | Claude API (the user's own key), tools: open app, open website, set volume, Mac status; $5 spending cap | Working against a test server; not tried with the real key here. |
| Realistic voice | `app/brain.js` | ElevenLabs (the user's key), OpenAI as backup | Working against a test server. |
| Python side | `src/openjarvis/nxxr/` | OpenJarvis companion hub (WebSocket, `/say`, `/ask`, `/state`) | 29 tests pass. Not used by the Mac app yet. |

**Not built yet:** walking across the desktop, Dock or app-icon interaction, size modes, memory and database, task planner, email, WhatsApp, reminders, calendar, files, daily briefing, activity log, emergency stop.

## 2. Things you need to decide (they change the plan)

1. **Answered: keep Claude (brain) and ElevenLabs (voice).** Original question: "From scratch" brain versus the Claude API. Part 9 says no external AI APIs and no downloaded model weights unless you approve them. Today Nour depends on things you chose earlier:
   - **Claude** (your paid key) is the brain;
   - **ElevenLabs** (your paid key) is the voice;
   - **Whisper base** (a downloaded pretrained model) hears the wake word.

   A small model trained from scratch cannot plan "check my emails, summarise WhatsApp, set reminders". It could only do fixed commands. **Proposal:** keep Claude, ElevenLabs and Whisper, shown clearly in Settings as optional, switchable integrations that are listed and never hidden. As a second step, replace Whisper with Apple's built-in speech recognition, which needs no downloaded model. Nothing new gets enabled without your yes.
2. **Side-view drawings.** Your artwork is one front view. Walking left and right properly, turning and sitting need the monkey drawn from the side, in the same style. Mirroring the front view is not allowed because it would turn "NxxR" backwards. Options:
   - you provide side and back drawings;
   - I draw side-view parts that match your style, and you approve them before anything ships.
3. **Gmail** needs a free Google Cloud "OAuth client" created in your Google account (about 10 minutes, I will guide you). Gmail sign-in then happens in your browser; Nour never sees your password.

## 3. What macOS and WhatsApp allow (honest limits)

| Wish | What is possible | Plan |
|---|---|---|
| Open apps ("open Spotify") | Fully supported (Launch Services: `open -a`, `NSWorkspace`) | Launch, then verify the app is actually running before saying so. |
| Walk to the Dock icon | Dock icon positions can be read with the Accessibility API, **only after you grant permission** | Ask for Accessibility once; without it, Nour opens the app from where it stands. |
| WhatsApp, personal account | **No official API** for personal accounts. (The WhatsApp Business Platform is for business numbers only.) | Official deep links (`whatsapp://send?phone=…&text=…`) open the right chat with the message typed; you press Send. Reading or summarising messages would need screen reading of WhatsApp Desktop through Accessibility. It works but breaks when WhatsApp changes its layout, so it would be marked as experimental and only run with your permission. |
| "What did I miss?" across all apps | macOS gives apps **no access** to other apps' notifications or to notification history | Nour summarises only what it can really read: Gmail, Calendar, Reminders, its own alerts, and WhatsApp unread counts if screen reading is allowed. It will say what it cannot see. |
| Alarms in the Clock app | **No public API** for Clock alarms on macOS | Alarms become Reminders or Calendar events with an alert (these ring even if Nour is closed), or Nour's own alarm. Every one is read back to verify it. |
| Reminders and Calendar | Supported (EventKit / AppleScript), with your permission | Create, edit, cancel and read back. |
| Files, PDFs, Word | Supported inside folders you allow | Search with Spotlight (`mdfind`); never delete without confirmation (Trash only). |
| Gmail | Supported (official API plus OAuth) | Read, summarise, search, draft. Send only after you confirm. |

## 4. Animation library: requested versus existing

**Existing (23):** idle (with breathing), listening, thinking, speaking, working, waiting, sleeping, waking, walking, running, jumping, landing, dancing, waving, celebrating, confused, surprised, sad, angry, error, success, greeting, translating.

**Missing (14):**
- **Front-view art is enough for:** blinking (the eyes exist under the glasses, so Nour can lift his glasses, blink and put them back), looking around, smiling, laughing, pointing, touching or tapping, opening an app, reacting to an app opening, carrying a small object, returning to idle.
- **Needs side-view art (decision 2):** turning, sitting, standing up, walking toward an app, walking back.

**Fingers:** the original hands are mittens with creases, with no separate fingers. Separate fingers would be a change to the design.

## 5. Phases

| # | Phase | Delivers | Test that proves it |
|---|---|---|---|
| 1 | Inspection and preserving the character | this plan; original art saved in the project; identity guard | **Done:** exact regeneration, guard passes and catches a wrong shirt |
| 2 | Animation library | the 14 missing animations (side-view ones after decision 2); blink with glasses lift; walk cycle with measured stride | seam check, identity check, on-screen jump test |
| 3 ✅ | Small floating mascot | 15–20 % of screen height by default; compact, normal and large sizes; resize; remembered size and position per display; never over the menu bar or Dock | window size measured on 1440×900, 1680×1050 and 2560×1440 screens |
| 4 (walking ✅, Dock icons next) | Walking on the desktop and app interaction | window moves along the bottom edge in step with the walk cycle (no foot sliding); screen-edge, Dock and multi-display awareness; walk to a Dock icon, tap it, launch, check it opened, react, walk back | stride against window speed; Dock positions with Accessibility on and off |
| 5 | Voice | "Nour" / "Hey Nour"; interrupt by speaking; continuous conversation; English and French with one voice identity | recorded-speech tests in both languages |
| 6 | Mac control | app and file launching with verification, Spotify and YouTube controls, volume, Safari search | each command verified on the Mac |
| 7 | Messages | Gmail (OAuth), WhatsApp drafts and deep links (experimental reading), notification summary limited to real sources | test account; nothing sent without confirmation |
| 8 | Time | reminders, recurring reminders, calendar events, alarms (as reminders or events), timers; local timezone; read back | create, read back, cancel |
| 9 | Planner and memory | SQLite memory (you can see and delete it); multi-step planner with permission checks, retries, verification and activity history; daily briefing | scripted multi-step requests; failures reported as failures |
| 10 | Hardening | integration, CPU and memory, security review, emergency stop, activity log | about 1 % CPU when idle on an Intel Mac; no microphone use while paused |

**Always:** the shirt says exactly "NxxR" (checked by `check_identity.py`); one monkey only, with no sprite sheets or grids on screen; nothing is sent, deleted or bought without your confirmation; keys stay in the Keychain; Blender is never needed at runtime.

## 6. Reference behaviours (from the user's Dexter clips) and where they land

| Seen in the clips | Nour version | Phase |
|---|---|---|
| Tiny character sitting at the bottom of the screen | Small size (11% of screen height), feet on the bottom of the usable area | 3 ✅ |
| Moves around the desktop | Hop travel: the window moves only while the feet are off the ground; wanders, looks around, goes home | 4 ✅ |
| Sleeps with Zzz, pops awake ("I'm up sir") | sleeping and waking exist; wake on the "Nour" wake word | 5 |
| Reply draft card next to the character ("I prepared the reply") | Draft card beside Nour with Send / Edit / Cancel; nothing is sent without a click | 7 |
| One request opens several apps ("prepare my stream" → OBS + Twitch) | Routines: one sentence → several verified app launches | 6 / 9 |
| "Switch to chat mode" panel | Small dark chat panel next to Nour | 10 |

**Phase 3–4 test results (Linux virtual display 1440×900):**
- Sizes measured: Small 99 px (11 %), Normal 144 px (16 %), Large 189 px (21 %); the feet always rest on the bottom of the usable area.
- A walk across 40 % of the screen took 9 hops in 6.4 s and stopped exactly on target. The window moved 143 times while airborne and 0 times while the feet were on the ground.
- "Come back home" and "go to the left" both reached their target.
- The on-screen smoothness test (hops, look-around, jump, thinking) found no jumps.
- Not yet run on a real Mac.

## 7. Phase 2 (Mac control): status, v0.6.0

**Decided:** the brain stays Claude and the voice stays ElevenLabs. Section 19 of the master prompt ("from scratch, no Claude") was overruled by the user.

**Implemented** in `app/mac.js`: 20 fixed tools with checked inputs. No code written by the AI is ever run.

| Area | Tools |
|---|---|
| Apps | `open_app` (checked by looking at the running apps), `quit_app` (asks first), `list_open_apps`, `switch_to_app`, `window_action` (minimize, hide, fullscreen, zoom) |
| Files (home folder only; `~/Library` and hidden folders are off-limits; symlinks are resolved) | `find_files` (Spotlight), `open_file`, `read_document` (PDF via PDFKit; Word, RTF and HTML via textutil), `create_folder`, `move_file` and `copy_file` (never overwrite), `move_to_trash` (asks first, can be restored), `organize_folder` (asks first, keeps an undo list), `find_duplicates` (report only) |
| Time | `create_reminder` (read back to check; also used for alarms), `list_reminders`, `create_event` (read back to check), `list_events`, `set_timer` |
| Media | `spotify` |
| Screen | `describe_screen` (asks first; the screenshot goes to Claude and is not saved) |

- **Dock walk:** the Dock icon's position comes from System Events (Accessibility). Nour hops there with long leaps and taps the icon (new `tapping` animation); the app launches on the tap. Once the launch is confirmed he celebrates, then hops home. Without permission he taps in place.
- **Safety:** an activity log (`nour-activity.jsonl`), "Stop everything" (stops tools in the middle of a task), and native confirmation dialogs that the AI cannot click.
- **New animations:** tapping and pointing.

**Tests on Linux, with macOS commands faked:**
- 27/27 tool tests passed;
- a multi-step request went through the real brain loop against a stand-in Claude server;
- the Dock walk test reached the icon exactly, launched on the tap and returned home exactly;
- the sprite seam, identity and on-screen jump checks all passed;
- a smoke test of the packaged app caught and fixed one bug: `mac.js` was missing from the package.

**Not yet tested on a real Mac:** the AppleScript calls for Reminders, Calendar, Spotify, System Events and the Dock.

**Not yet built:** WhatsApp, email, notification summary, clicking or typing inside other apps, recurring reminders, the memory database, operating modes, the daily briefing.

## 8. v0.7.0: everything that used to be "coming soon" is now built

| Area | How it works | Tested here (Linux, macOS faked) |
|---|---|---|
| Long-term memory | `memory.js`: local SQLite with full-text search on word stems (Electron's built-in `node:sqlite`). Stores preferences, facts, projects, dates and study notes, plus tasks and the conversation, which survives restarts. Refuses passwords, PINs, card numbers and keys. Settings → Memory lists and deletes entries | yes, real SQLite |
| Email | Apple Mail (accounts added in Internet Accounts; Gmail uses Apple's OAuth). Unread, search, read, save attachments, draft, and send after confirmation; a send is verified when the mail leaves the Outbox | yes |
| Contacts / phones | The Contacts app; numbers normalized with the user's country code; asks when a name matches several people | yes |
| WhatsApp | WhatsApp Desktop: unread count from the Dock badge, reading the visible window (experimental, Accessibility), opening a chat by official deep link, sending after confirmation (Return key), checked on screen afterwards | yes |
| Calls | `tel:` (iPhone Continuity) or FaceTime links, after confirmation | yes |
| Notifications | Unread counts of every app (Dock badges). macOS gives apps no notification history, and Nour says so | yes |
| App control | Read a window's text and buttons, type (by pasting), press keys (cmd+q/w blocked), click menu items and buttons (risky ones confirmed), clipboard | yes |
| Repeating reminders | Repeating Calendar events with a sound alarm (Reminders has no AppleScript repeat); change, complete or delete reminders | yes |
| Web | Claude's server-side `web_search_20250305` ($0.01 per search, counted in the budget) and `web_fetch_20250910` | yes (mock) |
| Weather | Open-Meteo (free, no key) | not run here (host not allowed) |
| LMS | `lms.js`: Moodle web services (the mobile-app service). The password is exchanged once for a token, and only the token is stored. Deadlines, courses, files, downloads | yes (fake Moodle) |
| OpenERP / Odoo | `erp.js`: XML-RPC (`/xmlrpc/2` and the older `/xmlrpc`). Stock, customers, quotations (confirmed and read back), order confirmation, order list | yes (fake Odoo) |
| Daily briefing | Collects calendar, reminders, email, unread counts, tasks, LMS deadlines and weather. Can run on demand or at a set time | yes |
| Modes | Assistant, Secretary (every 10 min: new unread badges and events within 15 min, spoken without calling Claude, respects quiet hours) and Autonomous (up to 20 steps without asking in between; risky steps still confirmed). Switched from the menu bar, Settings, or by voice | partly (scheduler not time-travelled) |
| Tutoring | Modes in the prompt: explanation, step-by-step, quiz, exam, revision. Uses the user's own documents first | — |

**Totals:** 44/44 module tests passed; the end-to-end brain test (memory → restart → context, web search cost) passed; the packaged app starts with all modules; the Settings page loads with no errors.

**Still needs a real Mac:** every AppleScript/JXA call (Mail, Contacts, WhatsApp's accessibility layout, Calendar, Reminders), the real AUN LMS (mobile-app access must be enabled there), and the user's real OpenERP server.

## 9. v0.8.0: the remaining "not built yet" list

| Area | How | Tested here |
|---|---|---|
| iMessage / SMS | Reads the Messages database read-only (Full Disk Access); decodes the newer `attributedBody` text; names from Contacts; sends via the Messages app (iMessage, or SMS through the iPhone) after confirmation; checks the database that the message went out | yes (real SQLite file in the same layout) |
| Web pages | Safari / Chrome "JavaScript from Apple Events": read the page (text plus numbered links, buttons and fields), click (submit and risky buttons confirmed), fill fields (passwords, PINs and cards refused), download files to Downloads (installers confirmed). Page text is marked as untrusted data | yes |
| YouTube | Search, play first result, pause, play, next, skip ad, fullscreen | yes |
| Email housekeeping | Mark read/unread/flag, archive (Gmail All Mail), move to mailbox or label, delete to Trash (confirmed), search all mailboxes | yes |
| Calendar | Find events (with uid), update, delete (confirmed), conflict check (the prompt checks before adding) | yes |
| Documents | Markdown → Word (macOS `textutil`), PDF (Chromium printToPDF, real file checked), RTF, ODT, txt, md, html; never overwrites | yes (real PDF) |
| Music | Spotify playlists, albums and tracks by link or URI (playback checked); Apple Music play, pause, next, previous, playlist, song | yes |
| Slack / Discord / Telegram | Read with `read_window`; send through the quick switcher (cmd+K) or a Telegram @username link, after confirmation, then checked on screen | yes (experimental: depends on each app's layout) |

**Bugs caught by the tests:** iMessage dates overflowed JavaScript numbers (fixed: converted in SQL); PDF creation loaded an inline web address (fixed: temporary file).

**Totals:** 99 tests passed (27 + 44 + 28); the packaged app starts.

## 10. v0.9.0: new animations and animations on command

- **New animations (Blender):**
  - blinking: pushes his sunglasses up, his real eyes show, blinks twice with a new eyelid layer, puts them back;
  - laughing;
  - smiling, with a glint on the glasses;
  - carrying his mug.

  Every gesture stays clear of the NxxR letters. 32 animations in total.
- **On command:** short spoken orders in English or French ("Nour jump", "Nour walk left", "go to the middle", "Nour saute"…) run instantly without calling Claude. Longer requests go to Claude, which has the `animate` and `move_on_screen` tools. Orders he can't do yet (sit, turn around) get an honest answer.
- **Engine bug fixed:** a negative time step at start or resume could ask for frame −1 and throw (it was already in earlier versions). It was caught by a new error log, `nour-errors.log`.
- **Tests:** 21/21 command checks passed in the real app; seam, identity and on-screen jump checks all passed; three clean packaged starts.

## 11. v1.0.0: hands-free upgrade

- **Wake word fixes:**
  - the microphone retries in the background if it wasn't available at launch (before, it only started after a click);
  - "Nour <order>" in one breath runs the order, even a one-word order;
  - wake phrases can be up to 7 s long (was 3 s);
  - sound-alikes of the name ("or", "Lord", "uh"…) are accepted when followed by one of his short orders;
  - the same order twice plays twice.
- **Hands-free follow-up:** after an answer he keeps listening for 6 s without the wake word (setting).
- **Dexter-style work animations:** every tool step is acted out (laptop typing, carrying files, thinking, dancing to music) and shown on a live checklist card; multi-step tasks end with a celebration.
- **Study pack:** Haiku finds the assignment (email, LMS or files); Claude Sonnet 5.5 (`claude-sonnet-5-5`, effort medium) writes a structured guide: what it asks, checklist, key concepts, worked solutions for calculations or an outline for essays, mistakes to avoid, real sources, self-check. Saved as a PDF (tables and checklists supported); about $0.03 per pack in the test. "Humanizing" text to get past AI detectors is refused, with this offered instead.
- **Routines** (SQLite): good morning / study time / good night built in, plus custom ones ("save a routine called…").
- **Selected text:** "explain / translate / summarize this".
- **Visible browsing:** search, open the best page, summarize it.
- **Proactive LMS deadline nudge:** less than 24 h left, once a day, respects quiet hours, no Claude cost.
- **Tests:**
  - all 127 earlier tests still pass;
  - the assignment → PDF flow ran end to end against a fake Claude, with a real PDF;
  - the microphone starts by itself (fake mic);
  - spoken "or jump" / "Uh, jump" now trigger the jump (espeak recordings);
  - routines checked.
- **Known limit:** the offline speech model sometimes mishears a quick "Nour" (espeak "Noor, dance" → "No, I'm sorry"). Tip: "Hey Nour" with a pause, or ⌥Space.

## 12. v1.1.0: a wake word that hears "Nur"

The user pronounces the name "Nur" (short "ur"). Measured: the offline Whisper model never transcribes it as the name ("No.", "Uh", "Oh", "and"; "Nur, open Safari" → "Open Safari"), so matching on the transcribed text could not work.

**Fix: `renderer/name-spotter.js`, a keyword spotter built from scratch.**
- **Sound fingerprints:** MFCC features (26 mel bands, 12 coefficients), a noise floor, and mean normalisation over one name-length of voiced audio.
- **Matching:** subsequence DTW against 5 recordings of the user saying the name, with a threshold calibrated from their own repetitions and two templates required to agree.
- **Teaching:** asked once on first run (also in the menu bar and Settings), then stored in the settings.
- **After a match:** the rest of the phrase is transcribed by Whisper and handled like any request.

**Measured (espeak voice):**
- stand-alone: 10/10 name calls recognised (clean and noisy, including "Nur, open Safari" and "Nur, jump" in one breath);
- stand-alone: 0/22 other phrases wrongly woke him ("No", "Now", "Near", "Nurse", "Her", sentences…);
- in the app: teaching flow plus 8/8 checks.

**Diagnostics:** menu bar → "What did Nour hear?" lists the latest transcripts and name-match scores.
