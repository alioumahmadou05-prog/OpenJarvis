# Nour: the Mac app

Nour lives in the menu bar and floats on the desktop as the animated Nx monkey. Say **"Nour"**, click the monkey or press **⌥Space**, then ask.

| Part | How |
|---|---|
| Window | Transparent, frameless, always on top, on every Space. Drag the monkey anywhere; clicks pass through empty pixels |
| Menu bar | Show/hide, talk, listen for "Nour", open at login, budget, settings, quit (no Dock icon) |
| Wake word | Local voice detection plus offline Whisper base (ONNX, bundled) that matches how "Nour" is actually transcribed. Nothing leaves the Mac until Nour is called. Long talk (TV, conversations) is skipped without being transcribed |
| Brain | Claude Haiku 5.5 (`@anthropic-ai/sdk`, effort `low`) with Nour's persona and tools: `open_app`, `open_website`, `set_volume`, `mac_status`. Strict spending cap ($5 by default) |
| Voice | **ElevenLabs** first (`POST /v1/text-to-speech/{voice_id}`, `xi-api-key`; default model `eleven_v4`, falling back to `eleven_multilingual_v2` then `eleven_flash_v2_5`; the voice is picked from the account's `GET /v2/voices`, preferring a young male voice, and can be changed in Settings). Then OpenAI `gpt-4o-mini-tts`, then the free system voice. The mouth follows the real audio level |
| Hearing | OpenAI `gpt-4o-mini-transcribe` for requests when a key is set; otherwise the offline Whisper |
| Keys | Encrypted with Electron `safeStorage` (macOS Keychain). Entered in Settings, never stored in clear text |

## Build

```bash
cd nour/desktop && tsc -p .                     # animation engine
cd app && npm install && ./scripts/fetch-model.sh
npm run prepare-assets                          # copies sprites, engine, ONNX runtime; bundles the ASR
npm start                                       # run locally
npx electron-builder --mac zip --x64 --publish never   # Intel Mac app → dist/Nour-<version>-mac.zip
```

The app is not code-signed. On first launch, macOS asks you to confirm it under System Settings → Privacy & Security → Open Anyway.
