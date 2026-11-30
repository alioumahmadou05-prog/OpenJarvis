# Nour AI: desktop assistant

Nour is a voice-first personal assistant for macOS, starting with an Intel MacBook Pro 2020 with 16 GB of RAM. It uses Claude as its main brain and a local Qwen3 4B as a free backup. It has a floating animated cat, local voice, memory, Mac control and secretary features. It is built in phases, and each phase is tested before the next one starts.


**Plan:** see [ROADMAP.md](ROADMAP.md). The original character artwork lives in `assets/character/source/`.

## Status

| Phase | What | Status |
|---|---|---|
| 1 | Dexter inspection and Nour's animated cat | ✅ Done |
| 2 | Nour interface: Electron + React + TypeScript, floating cat window | ⏳ Next |
| 3 | Ollama + Qwen3 4B, the local free brain | ☐ |
| 4 | Claude API: Haiku 5.5 / Sonnet 5.5 router and $5 spending controller | ☐ |
| 5 | Voice: wake word, whisper.cpp, Piper, VAD, push-to-talk | ☐ |
| 6 | Memory: SQLite | ☐ |
| 7 | Mac control: Accessibility, AppleScript, Shortcuts | ☐ |
| 8 | Gmail, Calendar, WhatsApp | ☐ |
| 9 | Translation and task engine | ☐ |
| 10 | Testing, optimisation and Intel (x64) packaging | ☐ |

## Phase 1: Dexter inspection

`Dexter-Mac-arm64.dmg` (Dexter 3.4.1, "AI voice assistant for streamers") was unpacked and read without being run.

- **Build.** Electron, packaged for **Apple Silicon only (arm64)**. It cannot run natively on the Intel target Mac.
- **Brain and voice.** These are remote. The app signs in with Clerk (accounts.dexterai.org), uses Dexter's own backend on Railway, and gets its voice from Inworld. Locally it only runs a wake-word ONNX model and the Silero VAD.
- **Mac access.** A global keyboard hook (`uiohook-napi`) for push-to-talk, AppleScript to control and quit apps, screen capture, camera and microphone. It updates itself automatically.
- **The cat.** Dexter's character is a white cartoon cat with round black sunglasses and a black "dex" T-shirt, delivered as pre-rendered WebP/WebM animations.
- **Assets.** The app is proprietary. Its character art, animations, sounds and name belong to its makers, and nothing in the package grants reuse. **No Dexter code or asset is copied into Nour.**

Nour's cat is therefore an **original design** in the same spirit: a friendly cartoon cat that lives on the desktop. Its look is a brown (or white, or black) cat with forehead tabby stripes and glowing blue eyes. It wears a black T-shirt with a white **"Nx"** outlined in light and tinted futuristic shades that the eyes show through, so expressions stay readable. The shades slide up onto its head when it is happy or asleep, and sit crooked on an error. The colour of the "Nx" and of the glow behind the cat changes with each state.

## Phase 1: Nour's character

Earlier drafts (an original cat, and a redrawn "baby" monkey) were replaced by the user's own design and have been removed from the project.

### Nour Nx: the official character (the user's exact design)

`src/renderer/character/nour-nx.ts` (`<nour-nx>`) is the user's own Nx monkey: a brown monkey standing upright, with round black shades and a black T-shirt with a white "Nx". It is **traced 1:1 from the user's picture** with potrace, so it looks exactly like it, with no restyling. It is split into moving parts: head, legs, tail, and separate sunglasses (the face under them is filled in, so the glasses can come off). At rest the arms are the original traced arms. As soon as an arm moves, it switches to a vector arm in the same style with a real elbow, and poses are solved with 2-link inverse kinematics (`scripts/character/arms.py`), so hands reach the cup, the ear or the chin without cut-out pieces of the picture moving around.

- **9 assistant states:** sleeping, idle, listening (hand to ear), thinking (hand on chin), speaking (mouth follows `level`), working (laptop), success (arms up and jump), error (head scratch, crooked glasses), translating.
- **20 fun actions, in the spirit of Dexter's** (original choreography, no Dexter assets): walk, coffee, glasses (takes them off and cleans them), reading, phone, clipboard, idea, confused, sad, angry, thumbs up, waiting (watch), dance, celebrate, six-seven, wave, portal in and out, fall, entrance.
- **`autoplay`:** an idle Nour plays a random fun action every 20 to 40 seconds. `el.play("coffee")` plays one action and then returns to the previous state.
- **Regenerating:** `scripts/character/` holds the tracer (`parts.py`, `trace2.py`) and the generator (`gen_nx.py`). The reference image itself is not committed.
- **Preview:** `preview/Nour Nx.html`.

### Animation system (v2): frame-by-frame sprites with designed transitions

Nour is **one animated monkey on a transparent canvas**. There are no galleries, thumbnails or preview grids: the sprite sheets are internal assets that load on demand. The old cat, the "baby" monkey and their gallery pages have been removed.

**Frames.** `scripts/sprites/poses.js` defines **23 states**, each with its own movement and expression:

idle, listening, thinking, speaking (plus `speaking_q`, raised brows for questions), working, walking, running, dancing, waving, sleeping, waking (one-shot), celebrating (one-shot), confused, sad, angry, error, success (one-shot), translating, waiting, greeting (one-shot), jumping (one-shot), landing (one-shot) and surprised (one-shot).

**Blender rig.** The frames are rendered by a Blender skeleton rig: the torso bends (with the NxxR shirt), the tail is a 7-bone chain with follow-through, the legs use IK, and the glasses are attached to the head. See [`scripts/blender/README.md`](scripts/blender/README.md).

Frames are rendered at 24 fps from the rig traced 1:1 from the user's picture (`<nour-nx>`). The rig moves its parts independently: head, torso, tail, both legs, and two bendable arms posed with inverse kinematics. It uses easing, overlapping action, squash and stretch, anticipation, and secondary motion on effects.

**Transitions.** Every pose is resolved to a flat vector of numbers, so transition clips are **generated by blending real poses**:

- an **in-clip** grows each state out of a shared NEUTRAL pose;
- **out-clips** from 4 exit points per loop let the state settle back into NEUTRAL while it keeps moving.

Idle's first frame is exactly NEUTRAL, and every neutral frame shares one image. As a result, any state flows into any other: A loop → A out-clip → B in-clip → B loop. In total that is 1,267 frames: `render.cjs` renders them in about 2 minutes, and `pack.py` packs them into 100 small WebP sheets (16 frames or fewer each, about 21 MB, frame 348×423).

**Engine.** `src/renderer/sprite/nour-sprite.ts` (`<nour-sprite>`):

- **Display rate.** It draws at the display rate (60 Hz) with an additive ("lighter") cross-dissolve between neighbouring 24 fps frames, so opacity stays full.
- **Hand-overs.** Clips hand over at frame boundaries; the current frame interpolates into the next clip's first frame, with no skipped in-between.
- **State machine.** One-shots are never cut off. Other states wait for their next exit point and then play out → in. Sleeping always wakes through the waking animation.
- **Expressions while speaking.** Switching between `speaking` and `speaking_q` is frame-synchronised.
- **Lip sync from the speech.** `NourVoice` reports each phrase and each word as the speech engine says it (boundary events), and learns the voice's speed. Each word's letters become timed visemes: rest, m/b/p, ee, small, f/v, mid, wide, oo, oh. Mouth anchors exist for every frame, so Nour can talk in any state. A real audio stream can drive the mouth through `loudness`.
- **Performance.**
  - Sheets decode off the main thread (fetch → `createImageBitmap`) and GPU warm-ups are queued, at most one per frame.
  - Only the core states are preloaded, and unused sheets are evicted after 45 s.
  - Rendering stops when the window or element is hidden, and frames are skipped when nothing changed.
  - Interpolation turns off if the machine can't keep up.
  - With reduced motion, interpolation is off and running, dancing and celebrating are swapped for calmer states.

**Checks.**

- `python3 scripts/sprites/check_seams.py` scans all 92 loop and transition chains for pose jumps: a step much larger than both of its neighbours fails the check.
- The browser test drives the real page through every state and measures the change on screen at every refresh.

**Rebuilding.**

```bash
tsc -p .
node scripts/blender/export_layers.cjs
node scripts/blender/dump_poses.cjs
python scripts/blender/rig_render.py      # Blender's Python (bpy)
node scripts/sprites/render.cjs --blender
python3 scripts/sprites/check_seams.py
python3 scripts/character/check_identity.py   # shirt says exactly NxxR, look unchanged
node scripts/build-preview.mjs
```

The last command writes `preview/Nour/Nour.html` plus `preview/Nour/sprites/`. Add `?transparent` for a floating window.

### Link to Nour's Python server

The monkey page connects to the OpenJarvis server (`jarvis serve`, default `http://127.0.0.1:8000`) over a WebSocket at `/v1/nxxr/companion/ws`. The Python side lives in `src/openjarvis/nxxr/companion.py` and is tested in `tests/nxxr/test_companion.py`.

- **Python → monkey.** `POST /v1/nxxr/companion/state {"state": "dancing"}` and `POST /v1/nxxr/companion/say {"text": "..."}` (the page speaks it with lip-sync). From a script:

  ```python
  from openjarvis.nxxr.companion_client import Nour

  Nour().state("waving", say="Hey!")
  ```
- **Monkey → Python.** Click the monkey and it listens, using the browser's speech recognition. Or press Enter and type. The question goes to Python: the monkey shows `thinking`, the server answers with its engine (Ollama, Claude, ...), using Nour's persona and memories, and the monkey speaks the reply. `POST /v1/nxxr/companion/ask` does the same from Python and returns the text.
- **Page options.** `?server=http://host:port` points at another server, `?key=...` passes an API key if the server has one, and `?offline` disables the link. Without a server, the monkey still works on its own.

## Voice identity

The spec lives in `config/voice-identity.json`. Nour should sound like a young man of 16 to 20: medium pitch, slightly deep and warm, smooth and clear, relaxed, confident and playful. It speaks neutral international English and natural French, and **must be the same recognisable speaker in both languages**. It must never sound elderly, overly deep, robotic or like a butler.

- **Browser app (`nour/nour-ai-app.html`, now).** It prefers a Microsoft Edge *Multilingual* neural voice (Brian, then Andrew), which speaks English and French as one person. It detects the language of each phrase and sets it on that same voice. Without Edge, it uses the most natural young male voice per language (for example Evan or Nathan for English and Thomas for French) at a medium pitch. The old deep, British-butler settings are reset automatically.
- **Nx monkey (`src/renderer/voice/nour-voice.ts`).** `NourVoice` implements the same voice choice as a reusable module, with per-phrase English/French detection, a medium pitch and a relaxed pace. The Nx preview has a *Talk* box: the monkey switches to `speaking`, opens its mouth on each spoken word (from the speech word events, with a natural fallback when a browser sends none), and returns to its previous state when it is done.
- **Desktop app (Phase 5, local and offline).** Piper cannot keep one speaker across English and French. Phase 5 will benchmark XTTS-v2 (cross-lingual from one reference clip) against MeloTTS with an OpenVoice V2 tone-colour converter on the Intel Mac, and keep Piper only as the fast fallback. The reference voice must be one the user has the right to use.

## Development environment (evaluation)

- **This build environment.** A Linux x86_64 container with Node 22, TypeScript 6, Python 3.13, ffmpeg, cmake and Playwright/Chromium. It can build and test the web/React UI, the Python FastAPI backend and the logic (budget controller, router, memory).
- **What needs the Mac or a macOS runner.** Accessibility, AppleScript, Keychain, real microphone and speaker testing, and the signed `.app`. Intel (x64) builds will use GitHub Actions on an Intel macOS runner, plus local testing on the MacBook.
- **Intel MacBook Pro 2020, 16 GB.** Qwen3 4B (Q4) through Ollama uses about 3 GB of RAM and runs on the CPU. Expect a few words per second, so it suits a backup brain and short answers. whisper.cpp `base`/`small` and Piper voices run comfortably on Intel.
- **Accounts the user must create.** An Anthropic API key (console.anthropic.com, with $5 of credit) and a Google Cloud OAuth client for Gmail and Calendar (Phase 8).
- **WhatsApp.** There is no official API for personal accounts. Phase 8 will read and draft through the official WhatsApp Desktop app with macOS Accessibility, always showing the message and only sending after confirmation. Unofficial WhatsApp Web libraries are avoided because they break WhatsApp's terms and can get the account banned.
