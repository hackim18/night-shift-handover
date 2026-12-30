# Night-Shift Handover Service

Automated 07:00 morning front-desk handover service that ingests structured PMS events (`events`) and messy multilingual free-text relief logs (`proseText`), reconciles multi-night threads, and produces an action-first, source-grounded handover for hotel morning managers.

Built with **Node.js 22 + Express + TypeScript + Zod** on the backend, **React 19 + Vite + Plain CSS** for the browser view, and a **hybrid deterministic + Gemini (`gemini-3.5-flash-lite`) pipeline**.

## Live Deployment

- **Browser View:** `https://handover.hackimdev.com/`
- **API Endpoint:** `POST https://handover.hackimdev.com/handover`
- **Health Check:** `GET https://handover.hackimdev.com/health`

## Architecture Overview

1. **Stage A — Deterministic Validation & Preprocessing (`src/validator.ts`, `src/preprocessor.ts`)**
   - Rejects malformed JSON, non-existent calendar dates (blocks JS `Date` rollover like `2026-02-30`), invalid/offset-less ISO timestamps, invalid timezones, and wrong field types with HTTP `400` JSON.
   - Supports both fixed UTC offsets (`+08:00`, `Z`) and IANA timezones (`Asia/Singapore`).
   - Short-circuits empty feeds and empty-after-cutoff feeds with HTTP `200` + explicit `warnings` (zero LLM calls).
   - Sorts events chronologically by epoch timestamp (immune to out-of-order arrays), enforces strict `07:00` shift cutoff in `hotel.timezone`, tags `[THIS_SHIFT]` vs `[PRIOR_NIGHT]`, flags post-midnight relative-date wording (`hasPostMidnightRelativeDate`), and chunks `proseText` verbatim with section-header year inference.
2. **Stage B — Extraction, Translation & Thread Reconciliation (`src/geminiClient.ts`)**
   - Calls Gemini REST `v1beta` (`x-goog-api-key`, `temperature: 0`, strict OpenAPI `responseSchema`) with exponential backoff retries on `429`/`503` and optional fallback model (`GEMINI_FALLBACK_MODEL`).
   - Treats all event descriptions and prose logs as untrusted operational data (prompt-injection defense) and returns HTTP `502`/`503` on generation failure (never a fake `200` empty handover).
3. **Stage C — Code-Owned Grounding & Invariants (`src/handoverService.ts`)**
   - Strips hallucinated `refs`, drops ungrounded items, and builds `sources` **100% verbatim in TypeScript** from the original input (the LLM never authors `sources`).
   - Enforces deterministic shift-window state invariants (`newly_resolved` with all `PRIOR_NIGHT` refs -> `resolved_earlier`; all `THIS_SHIFT` refs -> `new_tonight`).
   - Runs a 3-layer **Coverage Guard** so omitted active (`unresolved`/`pending`/`open`) events get safe neutral fallbacks and completely unreferenced prose logs emit an explicit warning.
   - Sorts deterministically: `act -> pending -> fyi`, then `still_open -> new_tonight -> newly_resolved -> resolved_earlier`.

## Local Setup

```bash
npm install
npm --prefix client install
cp .env.example .env
# Add your GEMINI_API_KEY in .env
```

### Run Development

```bash
# Terminal 1 (Backend on :3000)
npm run dev:server

# Terminal 2 (Vite React UI on :5173, proxied to :3000)
npm run dev:client
```

### Build, Typecheck & Test

```bash
npm run typecheck
npm test
npm run build
npm start   # Serves built API + React SPA on http://localhost:3000
```

## Example `curl` Commands

### 1. Minimal Empty Feed Check (Returns Warning)

```bash
curl -sS -X POST https://handover.hackimdev.com/handover \
  -H 'Content-Type: application/json' \
  -d '{
    "hotel": { "id": "lumen-sg", "name": "Lumen Boutique Hotel", "timezone": "+08:00" },
    "events": [],
    "proseText": "",
    "morningDate": "2026-05-30"
  }' | jq .
```

### 2. Full Sample Dataset (`data/events.json` + `data/night-logs.md`)

Run from the repository root for either `2026-05-29` or `2026-05-30`:

```bash
node -e '
  const fs = require("fs");
  const e = JSON.parse(fs.readFileSync("./data/events.json", "utf8"));
  const proseText = fs.readFileSync("./data/night-logs.md", "utf8");
  process.stdout.write(JSON.stringify({
    hotel: e.hotel,
    events: e.events,
    proseText,
    morningDate: "2026-05-30"
  }));
' | curl -sS -X POST https://handover.hackimdev.com/handover \
  -H 'Content-Type: application/json' \
  --data-binary @- | jq .
```

### 3. Validation Error Check (HTTP `400`)

```bash
curl -i -X POST https://handover.hackimdev.com/handover \
  -H 'Content-Type: application/json' \
  -d '{ malformed json'
```

## Environment Variables

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `GEMINI_API_KEY` | Yes | — | Google AI Studio API key (sent via `x-goog-api-key` header) |
| `GEMINI_MODEL` | No | `gemini-3.5-flash-lite` | Primary Gemini model |
| `GEMINI_FALLBACK_MODEL` | No | `gemini-3.5-flash` | Fallback model used only on persistent `429` |
| `GEMINI_THINKING_BUDGET` | No | unset | Optional thinking budget (ignored for `-lite` models) |
| `PORT` | No | `3000` | Local HTTP port |
