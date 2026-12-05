# Local Whisper: transcribe voice notes on the home PC

Date: 2026-12-05 · Version: 4.49.2 (planned) · Status: Done — 4.49.2 (2026-12-05)

## Problem

Voice notes already work. `bot.on("message:voice")` in `src/bot/messages.ts`
downloads the Telegram audio. `transcribeAudio` in
`src/services/transcription.ts` posts it to `TRANSCRIPTION_URL`, and the bot
handles the returned text as a typed message. The live bot points
`TRANSCRIPTION_URL` at Groq (`whisper-large-v3-turbo`), so every voice note
leaves the house.

Fran wants voice notes transcribed on this PC. This is the first step in growing
the media bot into a home bot. The Claude API cannot do it: current Claude
models take text and images, not audio (Anthropic's models overview, checked
2026-12-05). A speech-to-text step in front of the model has to stay.

## Goals

1. Voice notes are transcribed by a Whisper server on this PC, not by Groq.
2. Spanish transcription is as good as today's: the same `large-v3-turbo`
   model.
3. When the local server is down, the user gets a clear message, and the
   audio is not sent anywhere else.
4. The bot's transcription code no longer reaches for Gemini unless the bot's
   chat provider is Google.

## Non-goals

- Voice replies (text to speech).
- A Whisper line in `/status` or the proxy dashboard.
- The shopping list. It is waiting on how Fran wants to use it.
- Removing Groq from the bot. `AI_MODEL_FALLBACKS` still uses it for chat.

## Anti-goals

- Audio leaving the PC because the local server is down, a fallback chain or a
  default kicked in.
- Exposing the Whisper server beyond the PC. It accepts uploads and runs ffmpeg
  on them, and upstream warns against exposing it.

## Approaches

| Approach | Trade-off | Decision |
|---|---|---|
| whisper.cpp server in a podman container | Small (C++, ~1 GB RAM with the model). It runs like Frigate and Home Assistant already do. `--inference-path` and `--convert` make it a drop-in for the Groq URL and Telegram's OGG/Opus. The official image is built with `GGML_NATIVE=OFF`, so CPU speed must be measured | **Chosen** (Fran, 2026-12-05) |
| Speaches (faster-whisper, OpenAI-compatible) | An exact OpenAI API match and a bit faster on CPU. But a Python image of several GB, and models are managed through its own API | Rejected: more moving parts for the same result |
| Whisper inside the bot process | No extra service, but native add-ons in a prebuilt Bun bundle, and a Whisper crash takes the bot down | Rejected |

## Design

### The service (outside this repo)

- A rootless podman quadlet, `~/.config/containers/systemd/whisper.container`,
  run as `whisper.service` (user unit), `Restart=always`, started at boot like
  the visitor-alerts quadlets.
- Image: `ghcr.io/ggml-org/whisper.cpp`, pinned to a release tag or digest, not
  the floating `main`. The runtime image includes ffmpeg.
- Published on `127.0.0.1` only. The bot runs on the host (`bun bot.js`), so
  loopback is enough. No auth, because nothing else can reach it.
- Server flags: `--host 0.0.0.0` inside the container (the port mapping limits
  it to loopback), `--inference-path /v1/audio/transcriptions`, `--convert`,
  `-l auto`, `-m` the model, and a thread count for the i7-11700K (8 cores; 8
  threads to start).
  - **`-l auto` is required.** whisper.cpp defaults to English and would then
    transcribe Spanish badly. Groq auto-detects today, so this keeps current
    behavior.
- Model: `ggml-large-v3-turbo-q8_0.bin` (Hugging Face `ggerganov/whisper.cpp`),
  stored on the host and mounted read-only. The data folder follows the
  media-stack layout (`~/Documentos/media-stack/whisper/`).
- Documented in `~/Documentos/media-stack/README.md`'s service table (port,
  unit, data path). That repo has uncommitted work on another branch: edit
  the README there, but ask Fran before committing.

### Bot configuration

In `~/Documentos/media-stack/bot/.env.local`:

- `TRANSCRIPTION_URL=http://127.0.0.1:<port>/v1/audio/transcriptions`
- Remove `TRANSCRIPTION_API_KEY`, so the Groq key is no longer sent to the
  local server. Comment out the old Groq lines rather than deleting them, as the
  file already does for Ollama.
- `TRANSCRIPTION_MODEL` stays harmless. whisper.cpp ignores the field.

Because the URL is explicit, `transcribeAudio` already treats a failure as a
hard error and never falls through to Gemini. That gives goal 3 without new
fallback logic.

### Bot code (this repo)

1. **Gemini only for Google users.** In `transcribeAudio`, use the Gemini 1.5
   Flash fallback only when `AI_PROVIDER=google`. In every other case, a missing
   or failed endpoint throws an error that names `TRANSCRIPTION_URL`.
   `verify-config.ts`'s "Audio Transcription Provider" check says the same.
   - Fran confirmed this on 2026-12-05. It replaces the first approved
     version, which removed the fallback outright. The repo supports `AI_PROVIDER=google`
     for other self-hosters (see `2026-08-02-generic-distribution-onboarding`),
     and `setup.ts` offers the Google key for transcription. Keeping it for
     Google users only still guarantees this bot never calls Gemini.
2. **A clear message when transcription is down.** The voice handler's catch
   currently rewrites errors into a Gemini API-key hint. When the endpoint is
   unreachable or returns an error, the reply should say voice transcription is
   offline and the user can type instead. Log the real error as today.
3. Update `.env.example` and the docs that describe transcription
   (`TECHNICAL_SPEC.md`, `FUNCTIONAL_SPEC.md` if it mentions Gemini for voice)
   to name a local whisper.cpp server as the documented setup.
4. Tests for the new branching in `transcribeAudio` (Google vs. not, explicit
   URL failure) and for the offline message.
5. Release as `4.49.2`, with a `CHANGELOG.md` entry, as the repo does.

### Deploy

Build `dist/bot.js` and copy it to `~/Documentos/media-stack/bot/` by hand. The
deploy script also rebuilds proxy-ui. Then restart `agentic-media-bot.service`.

## Done means

- `whisper.service` is running, bound to `127.0.0.1` only (check with `ss -ltn`).
- A Spanish voice note sent on Telegram is transcribed correctly, and the
  journal shows `Sending audio to transcription API: http://127.0.0.1:...`.
  Groq is not called for it.
- A 10-second note's transcription takes a few seconds. Record the measured
  time. If it is well over ~5 s, try `q5_0` and report both numbers.
- With `whisper.service` stopped, a voice note gets the "offline" reply, and
  typed messages still work.
- Tests pass, `bun run check:bot-parse` passes if `src/bot.ts` changed, and the
  `CHANGELOG.md` entry exists.

## Left to the builder

- Port number (pick one that is free; 8080 is common, so check first).
- Exact image tag or digest, and thread count after measuring.
- Wording of the offline reply. It should match the bot's existing tone and
  answer in the user's language if the handler can tell.

## Rollout result

- Live on 2026-12-05 via `whisper.service` (127.0.0.1:8178, image pinned by digest, `ggml-large-v3-turbo-q8_0.bin`, `-t 8`).
- A 2.5 s Spanish note ("Agregá huevos a la lista de compras.") was transcribed correctly in about 13.6 s end to end, with Groq not called.
- With the server stopped, the bot raised `TranscriptionUnavailableError` and sent the offline reply, while typed messages kept working.
- Speed misses the ~5 s target. The CPU takes 11–12 s for a 6.2 s clip because whisper always encodes a 30 s window. `-fa` and `-t 16` made no difference. `-ac 768` was faster (6–8.6 s) but truncates notes longer than ~15 s, so it was rejected. The Vulkan build on the UHD 750 took about 40 s and was rejected. q5_0 has not been tried.
- Review rulings: an unset `AI_PROVIDER` counts as Google for transcription; 4xx and offline replies are not distinguished.
