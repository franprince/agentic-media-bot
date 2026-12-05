# Local Whisper Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Transcribe Telegram voice notes with a whisper.cpp server on the home PC instead of Groq. Gemini transcription stays only for the Google provider, and the user gets a clear reply when transcription is offline.

**Architecture:** A rootless podman quadlet runs `whisper-server` on `127.0.0.1:8178`, at the Groq-shaped path `/v1/audio/transcriptions`. The bot already posts audio to `TRANSCRIPTION_URL`. The code changes are limited to:
- the provider rules in `src/services/transcription.ts`, including a typed "unavailable" error;
- the reply the voice handler builds from that error;
- the startup config check;
- the docs and the 4.49.2 release.

**Tech Stack:** Bun + TypeScript, `bun:test`, grammY, podman quadlets (systemd user units), whisper.cpp (`ghcr.io/ggml-org/whisper.cpp`).

**Spec:** `specs/2026-12-05-local-whisper/spec.md`

## Global Constraints

- Gemini (`google("gemini-1.5-flash")`) is reached **only** when `AI_PROVIDER=google` and no transcription URL resolves. It is never a fallback after a URL fails.
- Every configured URL, whether explicit or derived from `AI_PROVIDER=ollama|openai`, hard-fails. Nothing falls through to another provider.
- The whisper server is published on `127.0.0.1` only. Port `8178`, because 8080 is already in use on this host.
- Server flags: `-l auto` (required; whisper.cpp defaults to English), `--convert`, `--inference-path /v1/audio/transcriptions`.
- Model `ggml-large-v3-turbo-q8_0.bin`. Use `q5_0` only if a 10-second note takes well over ~5 s, and then report both timings.
- Version `4.49.2`, with a `CHANGELOG.md` entry. Run `bun run check:bot-parse` before committing anything that touches `src/bot.ts`. Commits follow Conventional Commits and end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Downloads (container image, model file) need Fran's yes first. Name the file, the source and the size when asking.
- `~/Documentos/media-stack` is a separate repo with someone else's uncommitted work on `feat/concert-song-library`. Edit its README, but do not commit there without asking.
- `.env.local` holds secrets. Never print it. Show changed lines with values masked.

## Review Focus

1. **A connection refused from the local server** (the service is stopped) must produce the offline reply, not a raw `fetch failed` and not a Gemini key hint. Task 1 throws `TranscriptionUnavailableError` on a network error. Task 2 maps it.
2. **A 200 response with no `text` field** (possible if a server answers 200 with an error body) must not fall through to Gemini for non-Google providers. Task 1 has a test for this.
3. **A Google-provider user whose Gemini key is wrong** still gets the existing API-key hint. Task 2 has a test for this.
4. **A voice note from a user whose Telegram language is not `es`** gets the English offline text. A missing `language_code` also gets English. Task 2 has tests for both.
5. **A silent note**, where whisper.cpp returns empty or whitespace text, keeps today's "couldn't hear any speech" path. That path is unchanged and is checked live in Task 5.

---

### Task 1: Transcription provider rules and the unavailable error

**Files:**
- Modify: `src/services/transcription.ts` (`transcribeAudio`, around lines 63–157; `resolveTranscriptionUrl` unchanged)
- Modify: `src/verify-config.ts:314-343` (the "Audio Transcription Provider" check)
- Modify: `src/setup.ts:216-217` (comment only: Gemini applies only to the Google provider)
- Modify: `.env.example:22-23,91-99`, `FUNCTIONAL_SPEC.md:102-111`, `TECHNICAL_SPEC.md:21` and the sentence about voice notes in `TECHNICAL_SPEC.md:83`
- Test: `src/services/__tests__/transcription.test.ts`

**Interfaces:**
- Produces: `export class TranscriptionUnavailableError extends Error`, with `readonly url: string` and `readonly status?: number`. It is thrown when a resolved URL fails in any way: the fetch rejects, the response is not OK, or the response is OK but has no string `text`. The message keeps today's wording (`Transcription API returned status ...`, or the network error's message).
- Produces: `transcribeAudio(audioBuffer, mediaType): Promise<string>`, with the same signature and these rules:
  1. If a URL resolves, use it, and throw `TranscriptionUnavailableError` on any failure.
  2. If no URL resolves and `AI_PROVIDER === "google"`, use Gemini (unchanged code).
  3. If no URL resolves for any other provider, throw a plain `Error` whose message includes `TRANSCRIPTION_URL` and does **not** mention `GOOGLE_GENERATIVE_AI_API_KEY`.

- [ ] **Step 1: Update and add the tests**

In `transcription.test.ts`:
- Rename the two tests "silently falls back to Gemini when derived Ollama endpoint returns non-OK / throws" to "hard-fails …". Assert `rejects.toBeInstanceOf(TranscriptionUnavailableError)` and that the `generateText` spy was **not** called.
- Change the explicit-URL hard-fail tests (non-OK, network error) to also assert `toBeInstanceOf(TranscriptionUnavailableError)`. For the non-OK case, assert `status === 500`.
- Add a test, "throws TranscriptionUnavailableError when a 200 response has no text field". Use `mockFetchOk` replaced by a body of `{"error":"bad audio"}`, and assert that the Gemini spy is not called.
- In `describe("transcribeAudio – Gemini fallback (no Whisper provider)")`, set `process.env.AI_PROVIDER = "google"` in `beforeEach`. Restore it afterwards, as the file already does.
- Add a test, "does not use Gemini when AI_PROVIDER is anthropic and no URL is set". It sets `AI_PROVIDER=anthropic`, clears `TRANSCRIPTION_URL`, and keeps `GOOGLE_GENERATIVE_AI_API_KEY` set. It expects a rejection whose message contains `TRANSCRIPTION_URL` and not `GOOGLE_GENERATIVE_AI_API_KEY`, and that the Gemini spy is not called.
- Update "throws a descriptive error listing both configuration options" so that, with no provider set, the message contains `TRANSCRIPTION_URL`.

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `bun test src/services/__tests__/transcription.test.ts`
Expected: FAIL. Fail reasons: `TranscriptionUnavailableError` is not exported, the derived tests still reach Gemini, and the anthropic test reaches Gemini.

- [ ] **Step 3: Implement the rules in `transcription.ts`**

Remove the `isExplicit` distinction: every resolved URL now hard-fails. `resolveTranscriptionUrl` can return just `string | null`, and you can update its doc comment and the one on `transcribeAudio` to match. Put the Gemini block behind `process.env.AI_PROVIDER === "google"`. Keep its missing-key error only in that branch.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `bun test src/services/__tests__/transcription.test.ts`
Expected: PASS, every test.

- [ ] **Step 5: Update the startup check, the setup comment and the docs**

In `verify-config.ts`, the check follows the same three rules:
- URL → `Success: … (url, model)`, as today.
- Google → the Gemini success or warning, as today.
- Otherwise → `Warning: No transcription endpoint configured. Set TRANSCRIPTION_URL (e.g. a local whisper.cpp server).`

Docs:
- `.env.example`: say that voice notes need `TRANSCRIPTION_URL` unless `AI_PROVIDER=google`, and give `http://127.0.0.1:8178/v1/audio/transcriptions` as the local whisper.cpp example. Remove the "> … (Ollama/Gemini)" chain wording.
- `FUNCTIONAL_SPEC.md` items 2–4 and `TECHNICAL_SPEC.md:21`: state that derived endpoints hard-fail and that Gemini is used only for the Google provider with no URL.

- [ ] **Step 6: Run the whole suite**

Run: `bun test src/`
Expected: PASS. The suite currently has 9 transcription tests plus the others, and no new failures elsewhere is the bar.

- [ ] **Step 7: Commit**

```bash
git add src/services/transcription.ts src/services/__tests__/transcription.test.ts src/verify-config.ts src/setup.ts .env.example FUNCTIONAL_SPEC.md TECHNICAL_SPEC.md
git commit -m "fix(transcription): fail on a configured endpoint and use Gemini only for the Google provider"
```

---

### Task 2: Offline reply for voice notes

**Files:**
- Create: `src/bot/voice.ts`
- Modify: `src/bot/messages.ts:317-340` (the catch in `bot.on("message:voice")`)
- Test: `src/bot/__tests__/voice.test.ts`

**Interfaces:**
- Consumes: `TranscriptionUnavailableError` from Task 1.
- Produces: `export function voiceFailureReply(error: unknown, languageCode?: string): string`.
  - For `TranscriptionUnavailableError`, return the offline text in the user's language. `languageCode` is Telegram's `ctx.from.language_code`. Spanish applies when it starts with `"es"`; anything else, or no code, gets English.
    - es: `🎙️ La transcripción de voz no está disponible ahora. Escribime el mensaje, por favor.`
    - en: `🎙️ Voice transcription is offline right now. Please type your message instead.`
  - For anything else, return `❌ *Transcription failed:* <message>`. Apply today's Gemini key hint only when `AI_PROVIDER === "google"` and the message mentions `api key`/`apikey`.

- [ ] **Step 1: Write the failing tests in `voice.test.ts`**

- `"offline reply in Spanish for an es-AR user"`: `voiceFailureReply(new TranscriptionUnavailableError("fetch failed", "http://127.0.0.1:8178/…"), "es-AR")` equals the es text.
- `"offline reply in English for en and for a missing language code"`: two assertions, with `"en"` and with `undefined`.
- `"generic failure keeps the message"`: `voiceFailureReply(new Error("boom"), "es")` equals `"❌ *Transcription failed:* boom"`.
- `"Gemini key hint only for the Google provider"`: with `AI_PROVIDER=google`, `new Error("API key not valid")` gives text containing `GOOGLE_GENERATIVE_AI_API_KEY`. With `AI_PROVIDER=anthropic`, the same error gives text that does not contain it. Restore the environment afterwards.

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `bun test src/bot/__tests__/voice.test.ts`
Expected: FAIL, "Cannot find module '../voice'".

- [ ] **Step 3: Implement `voiceFailureReply` in `src/bot/voice.ts` and use it in the handler**

In `messages.ts`, replace the `msg` / `usingCustomTranscription` block with:

```ts
const reply = voiceFailureReply(error, ctx.from.language_code);
```

Keep `console.error("Failed to transcribe voice note:", error)`. Keep the `editMessageText` call, with its `ctx.reply` fallback, but use `reply`. Send it without `parse_mode`, as the handler does today.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `bun test src/bot/__tests__/voice.test.ts src/bot/__tests__/messages.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/bot/voice.ts src/bot/__tests__/voice.test.ts src/bot/messages.ts
git commit -m "feat(bot): tell the user when voice transcription is offline"
```

---

### Task 3: Release 4.49.2

**Files:**
- Modify: `package.json` (`"version": "4.49.2"`), `CHANGELOG.md` (new `## [4.49.2] - 2026-12-05` section at the top), `specs/INDEX.md` (status `Done — \`4.49.2\``, set after Task 5 passes), and the `Status:` line of `spec.md`

- [ ] **Step 1: Write the CHANGELOG entry**

The repo writes changelog entries as plain, specific prose. Use a `### Changed` section with entries for:
- configured transcription endpoints now always hard-fail;
- Gemini transcription applies only to the Google provider;
- the offline reply for voice notes;
- whisper.cpp at `127.0.0.1:8178` as the documented local setup.

- [ ] **Step 2: Check the build and run the full test suite**

Run: `bun run check:bot-parse && bun test src/`
Expected: the bundle builds, and every test passes.

- [ ] **Step 3: Commit**

```bash
git add package.json CHANGELOG.md
git commit -m "docs: describe local Whisper transcription and release 4.49.2"
```

---

### Task 4: whisper.cpp service on the host

This task is independent of Tasks 1–3 and can run first or in parallel. It writes no files in this repo.

**Files:**
- Create: `~/.config/containers/systemd/whisper.container`
- Create: `~/Documentos/media-stack/whisper/models/ggml-large-v3-turbo-q8_0.bin` (download)
- Modify: `~/Documentos/media-stack/README.md` (service table: `Whisper (whisper.cpp) | Local voice-note transcription for the bot | 127.0.0.1:8178 | Podman quadlet (whisper.service)`, plus the data path)

**Interfaces:**
- Produces: `POST http://127.0.0.1:8178/v1/audio/transcriptions`, which takes a multipart `file` (any ffmpeg-readable audio) and returns `{"text": "..."}`. Task 5 depends on this.

- [ ] **Step 1: Ask Fran before downloading**

Ask for approval to download two things:
- the image `ghcr.io/ggml-org/whisper.cpp:main` from GitHub Container Registry (about 1 GB);
- `ggml-large-v3-turbo-q8_0.bin` from `huggingface.co/ggerganov/whisper.cpp` (about 0.9 GB).

Before asking, check the image size with `skopeo inspect docker://ghcr.io/ggml-org/whisper.cpp:main`.

- [ ] **Step 2: Pull the image, pin its digest, and confirm the server binary exists**

```bash
podman pull ghcr.io/ggml-org/whisper.cpp:main
podman image inspect ghcr.io/ggml-org/whisper.cpp:main --format '{{.Digest}}'
podman run --rm --entrypoint ls ghcr.io/ggml-org/whisper.cpp:main /app/build/bin
```
Expected: a `sha256:` digest, and `whisper-server` in the listing. If the binary is missing, stop and report: the image layout has changed.

- [ ] **Step 3: Download the model**

```bash
mkdir -p ~/Documentos/media-stack/whisper/models
curl -fL -o ~/Documentos/media-stack/whisper/models/ggml-large-v3-turbo-q8_0.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q8_0.bin
```
Expected: a file of about 0.9 GB.

- [ ] **Step 4: Write `whisper.container`**

Pin the image by the digest from Step 2. The image's entrypoint is `bash -c`, so `Exec` is one quoted string.

```ini
[Unit]
Description=whisper.cpp transcription server (bot voice notes, local only)

[Container]
Image=ghcr.io/ggml-org/whisper.cpp@sha256:<digest>
ContainerName=whisper
PublishPort=127.0.0.1:8178:8178
Volume=%h/Documentos/media-stack/whisper/models:/models:ro,Z
Exec="whisper-server -m /models/ggml-large-v3-turbo-q8_0.bin --host 0.0.0.0 --port 8178 --inference-path /v1/audio/transcriptions --convert -l auto -t 8"

[Service]
Restart=always

[Install]
WantedBy=default.target
```

- [ ] **Step 5: Start it and check that it listens only on loopback**

```bash
systemctl --user daemon-reload && systemctl --user start whisper.service
systemctl --user is-active whisper.service
ss -ltn | grep 8178
```
Expected: `active`, and only `127.0.0.1:8178` listening (no `0.0.0.0` or `*`). The model load takes a few seconds, so check `journalctl --user -u whisper -n 20` for the server's listening line.

- [ ] **Step 6: Transcribe a Spanish sample and time it**

Make a 10-second Spanish OGG/Opus clip, the same format as Telegram. `SCRATCH` is the session's scratchpad directory.

```bash
espeak-ng -v es -w "$SCRATCH/es.wav" "Hola, agregá leche, huevos y pan a la lista de compras, y avisame cuando termine la descarga de la película."
ffmpeg -y -i "$SCRATCH/es.wav" -c:a libopus "$SCRATCH/es.ogg"
curl -s -w '\n%{time_total}s\n' -F file=@"$SCRATCH/es.ogg" -F model=whisper-large-v3-turbo \
  http://127.0.0.1:8178/v1/audio/transcriptions
```
Expected: `{"text": ...}` with recognizable Spanish (synthetic speech, so small errors are fine), and a total time noted down. If it is well over ~5 s, run the same test with `ggml-large-v3-turbo-q5_0.bin` after asking Fran for that download too. Record both times, and keep q8 unless q5 is clearly faster.

- [ ] **Step 7: Enable the service at boot and document it**

Quadlets are enabled through `[Install]` on `daemon-reload`. Confirm with `systemctl --user is-enabled whisper.service`, where `generated` is fine. Add the row to the media-stack README, and leave that repo uncommitted unless Fran says otherwise.

---

### Task 5: Switch the bot over and deploy

**Interfaces:**
- Consumes: Task 3's released code and Task 4's endpoint.

- [ ] **Step 1: Back up `.env.local` and switch transcription**

Copy `~/Documentos/media-stack/bot/.env.local` to `.env.local.bak-<timestamp>`. Then:
- Set `TRANSCRIPTION_URL=http://127.0.0.1:8178/v1/audio/transcriptions`.
- Comment out the Groq `TRANSCRIPTION_URL` and `TRANSCRIPTION_API_KEY` lines with a dated note, the way the file already keeps the old Ollama lines.
- Leave `GROQ_API_KEY` and `AI_MODEL_FALLBACKS` alone.

Show the change as a diff with values masked.

- [ ] **Step 2: Build and deploy the bundle**

```bash
cd ~/Documentos/repos/agentic-media-bot
cp ~/Documentos/media-stack/bot/bot.js ~/Documentos/media-stack/bot/bot.js.bak-$(date +%Y%m%d-%H%M%S)
bun build src/bot.ts --target bun --external media-tools --outfile dist/bot.js
cp dist/bot.js ~/Documentos/media-stack/bot/bot.js
systemctl --user restart agentic-media-bot.service
```
First check that the build command matches `scripts/deploy-to-media-stack.sh`. That script also rebuilds proxy-ui, which this change doesn't need.

Expected: the journal shows `Success: Explicit TRANSCRIPTION_URL configured (http://127.0.0.1:8178/…)` and the bot starts normally.

- [ ] **Step 3: Live checks with Fran**

Ask Fran to send:
1. A Spanish voice note. Expected: a correct transcript and a normal reply. The journal shows `Sending audio to transcription API: http://127.0.0.1:8178/...`, and no request goes to Groq for transcription.
2. With `systemctl --user stop whisper.service`, another voice note. Expected: the Spanish offline reply, while a typed message still gets a normal answer. Restart the service afterwards and confirm it is `active`.
3. Optionally, a few seconds of silence. Expected: "I couldn't hear any speech in that voice message."

- [ ] **Step 4: Close the spec**

Set `spec.md`'s status and the `specs/INDEX.md` row to `Done — 4.49.2`. Add the measured transcription time to `spec.md` under "Done means". Commit it with `docs(specs): record local Whisper rollout`. Update the `agentic-media-bot-llm` memory: transcription is now local whisper.cpp on 8178, the Groq transcription lines are commented out, and the Groq key is kept for chat fallbacks.
