# Record

**From filling out forms to simply expressing problems.**

Record is an evidence-first, AI-assisted problem reporting and response coordination web application built for the **Death to Dashboards (Dev + AI/ML)** hackathon challenge. Instead of forcing people through rigid multi-page forms, Record lets reporters describe an issue naturally using text, voice input, photos/documents, and location context—then uses Google Gemini multimodal analysis and a controlled adaptive React UI to structure a neutral, reviewable, trackable incident report.

[![React](https://img.shields.io/badge/React-18.3-149eca?logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Express](https://img.shields.io/badge/Express-4.21-000000?logo=express&logoColor=white)](https://expressjs.com/)
[![Google Gemini](https://img.shields.io/badge/Gemini_API-@google/genai-4285F4?logo=google&logoColor=white)](https://ai.google.dev/)
[![SQLite](https://img.shields.io/badge/SQLite-node:sqlite-003B57?logo=sqlite&logoColor=white)](https://nodejs.org/api/sqlite.html)

**Repository:** [https://github.com/mrsantanu21/Devs](https://github.com/mrsantanu21/Devs)

---

## Table of Contents

- [Visual Overview](#visual-overview)
- [Project Overview](#project-overview)
- [The Problem](#the-problem)
- [The Solution](#the-solution)
- [Key Features](#key-features)
- [Innovation and Technical Differentiation](#innovation-and-technical-differentiation)
- [System Architecture](#system-architecture)
- [Technology Stack](#technology-stack)
- [How the Application Works](#how-the-application-works)
- [Installation and Local Setup](#installation-and-local-setup)
- [Environment Variables](#environment-variables)
- [Testing and Verification](#testing-and-verification)
- [Current Limitations](#current-limitations)
- [Future Roadmap](#future-roadmap)
- [Project Impact and Applicability](#project-impact-and-applicability)
- [Author and Project Information](#author-and-project-information)

---

## Visual Overview

| Welcome & Intake Selection (`/`) | Natural-Language Reporting (`/report`) |
| :---: | :---: |
| ![Record Welcome Screen](docs/screenshots/record-home.png) | ![Record Reporting Workspace](docs/screenshots/record-reporting.png) |
| *Home screen introducing the two intake paths and an illustrative adaptive flow.* | *Text-first composer with voice dictation, photo/document upload, and location controls.* |

**Rapid Evidence-First Reporting (`/report/rapid`):**

<img src="docs/screenshots/record-evidence-first.png" alt="Record Rapid Evidence-First Reporting" width="760" />

*Photo-first reporting mode where reporters capture or upload visual evidence first so Gemini can inspect the scene and draft a structured report.*

---

## Project Overview

Record is a full-stack web application that bridges the gap between how people naturally describe real-world problems and how response teams need structured data to act on them.

Conventional reporting systems force users to navigate complex dropdowns, guess internal categories, and copy details across disconnected fields before they can even attach a photo. Record reverses that flow: a reporter can start by typing a plain-language description, speaking via browser voice recognition, or uploading photo evidence first. The backend processes that context with Google Gemini and returns a strictly validated set of contextual follow-up components rendered through a deterministic React component registry. Before anything is saved, the reporter reviews and edits the structured summary, submits the report, and receives a unique tracking code (`REC-...`) to follow coordinator updates.

---

## The Problem

Traditional incident and issue reporting workflows create friction for both reporters and coordinators:

- **Rigid form structures:** Static forms ask the same generic questions regardless of whether the issue is a downed power line, a facilities leak, or a software outage.
- **Repetitive manual categorization:** Reporters are expected to know internal categories, severity tiers, and routing labels upfront.
- **Difficulty communicating problems:** In urgent or stressful situations, translating a visual or physical problem into formal field-by-field text slows down submission.
- **Disconnected evidence:** Photos and documents are often treated as an afterthought at the end of a form rather than primary context that shapes what follow-up questions are needed.
- **Unnecessary interaction steps:** Users are forced through irrelevant fields that could be inferred or skipped when visual or textual context already answers them.

---

## The Solution

Record replaces static, form-first intake with an adaptive, evidence-first workflow:

- **Natural-language reporting:** Reporters describe what happened in plain language on `/report` without selecting forms or schemas first.
- **Evidence-first photo reporting:** On `/report/rapid`, reporters can upload photos or supporting documents immediately and let Gemini inspect the visual evidence alongside minimal text.
- **Voice-assisted input & GPS location:** Browser Web Speech API dictation and Geolocation API coordinates (`src/lib/voiceAndGeo.ts`) reduce typing friction on supported HTTPS/localhost contexts.
- **Gemini multimodal context analysis:** The backend sends the description, location, and base64-encoded image attachments to Gemini, returning category classification, urgency assessment, observable facts vs. uncertainties, safety notices, and 1–6 contextual follow-up prompts.
- **Controlled Adaptive UI rendering:** Follow-up prompts map to a fixed, type-safe registry of React components (`AdaptiveRegistry.tsx`)—never raw AI-generated HTML or executable code.
- **Human-in-the-loop review & manual fallback:** Reporters review, edit, and confirm every field on `/report/preview` before submission. If Gemini is unavailable or unconfigured, users can switch directly to manual reporting without losing their draft.

---

## Key Features

### Fully Implemented

| Feature | What It Does | Supporting Implementation |
| :--- | :--- | :--- |
| **Natural-Language & Rapid Evidence Intake** | Supports both text-first (`/report`) and photo-first (`/report/rapid`) reporting with up to 5 MB image/document uploads and magic-byte validation. | `ReportingWorkspace.tsx`, `RapidEvidenceReporting.tsx`, `multer` + `validateImageContent()` in `server/app.ts` |
| **Gemini Multimodal Analysis & Structuring** | Analyzes text + uploaded images to infer category, urgency, observable facts, visible hazards, uncertainties, safety notices, and contextual follow-ups; synthesizes final structured draft. | `server/services/geminiService.ts`, `@google/genai`, `shared/schemas.ts` |
| **Resilient AI Service Layer** | Protects Gemini calls with exponential-backoff retries (`Retry-After` aware), a circuit breaker, error classification, secret redaction in logs, and one-click manual fallback on the client. | `server/services/retry.ts`, `circuitBreaker.ts`, `geminiErrors.ts` |
| **Controlled Adaptive UI Registry** | Dynamically renders 10 pre-built, accessible UI components (`location_confirmation`, `single_choice_chips`, `multiple_choice_chips`, `safety_risk_cards`, `short_text`, `multiline_text`, `datetime`, `image_upload`, `attachment_upload`, `voice_input`). | `src/components/AdaptiveRegistry.tsx`, `AdaptiveConversation.tsx` |
| **Human-in-the-Loop Preview & Submission** | Lets reporters review and edit AI-generated title, category, urgency, summary, location, occurrence time, and attachments before creating a persistent record. | `src/pages/ReportPreview.tsx`, `POST /api/incidents` |
| **Tracking, Local History & Review-Lock Deletion** | Generates unique `REC-...` tracking codes, maintains status timelines, tracks submitted codes in browser `localStorage` (`/my-reports`), and allows reporters to delete reports only while `Submitted` and not `review_locked`. | `ReportTracking.tsx`, `MyReports.tsx`, `server/db.ts` |
| **Coordinator Triage Workspace** | Protected by `COORDINATOR_ACCESS_CODE`; supports searching/filtering all reports, updating status (`Submitted`, `Under Review`, `In Progress`, `Resolved`, `Closed`), adding public or internal notes, viewing attachments, and deleting reports. | `src/pages/CoordinatorWorkspace.tsx`, `server/app.ts` |
| **Authorized Attachment Serving** | Restricts `GET /api/attachments/:id` to unattached draft uploads, valid coordinator credentials, or requests supplying the matching incident tracking code. | `server/app.ts` |
| **Notification Center & Audio Alerts** | Synthesizes Web Audio API alerts (`SUCCESS`, `NEW_REPORT`, `STATUS_UPDATE`, `WARNING`) with coordinator-managed global sound preferences persisted in SQLite (`app_settings`), plus light/dark theme toggle. | `src/lib/soundManager.ts`, `NotificationContext.tsx`, `ThemeContext.tsx` |

### Partially Implemented / Environment-Dependent

- **Voice Dictation & Browser Geolocation:** Implemented in `src/lib/voiceAndGeo.ts` using the browser `SpeechRecognition` / `webkitSpeechRecognition` and `navigator.geolocation` APIs. Requires a secure context (`HTTPS` or `localhost`) and browser support; falls back gracefully to manual text entry when unsupported.
- **Persistent Single-Node Storage:** Express serves `./dist` alongside `/api/*`, backed by `node:sqlite` (`DATABASE_PATH`) and local upload storage (`UPLOADS_DIR`). Production deployments require a persistent volume/disk (configured out of the box in `docker-compose.yml` and `render.yaml`) rather than ephemeral container storage.

---

## Innovation and Technical Differentiation

Record is not a generic chatbot wrapper bolted onto a CRUD form. Its architecture treats AI as a **structured, untrusted-until-validated intake assistant** operating inside strict deterministic boundaries:

1. **Evidence-First Multimodal Grounding:** Photos uploaded early in the flow are passed directly to Gemini as `inlineData`, with prompts explicitly separating `observedFromImage` (directly visible facts) and `visibleHazards` from `uncertainties`—reducing hallucinated details.
2. **Schema-Enforced AI Outputs:** Every Gemini response is parsed and validated against strict Zod schemas (`AiAnalysisResponseSchema`, `AiStructuredReportSchema` in `shared/schemas.ts`) before reaching the client.
3. **Controlled Component Registry (`AdaptiveRegistry`):** Gemini selects from 10 predefined component types (`AdaptiveComponentTypeSchema`). The frontend maps each type to a vetted React component in `REGISTRY` (`src/components/AdaptiveRegistry.tsx`). **No AI-generated HTML, CSS, or JavaScript is ever evaluated or rendered.**
4. **Human-in-the-Loop Accountability:** AI-generated titles, summaries, categories, and urgency levels are presented as editable drafts on `/report/preview`. The user explicitly confirms and submits the final record, and `aiSource` (`gemini` vs. `manual`) is recorded in the database.

```text
User Input & Evidence (Text / Voice / Images / GPS)
        │
        ▼
Gemini Multimodal Processing (server/services/geminiService.ts)
        │  [Retry + Circuit Breaker + Secret Redaction]
        ▼
Structured JSON Response
        │
        ▼
Zod Schema Validation (shared/schemas.ts)
        │
        ▼
Controlled React Rendering (AdaptiveRegistry.tsx — 10 vetted components)
        │
        ▼
Human Review & Editing (ReportPreview.tsx)
        │
        ▼
SQLite Persistence & Tracking (server/db.ts → REC-... tracking code)
```

---

## System Architecture

```mermaid
flowchart LR
    subgraph Client ["Frontend (React 18 + Vite + Tailwind)"]
        UI["Pages: Home, Report, Rapid, Conversation, Preview, Track, Coordinator"]
        Reg["AdaptiveRegistry (10 Vetted Components)"]
        ApiClient["src/lib/api.ts (REST Client)"]
        UI --> Reg
        UI --> ApiClient
    end

    subgraph Server ["Backend (Node.js + Express 4)"]
        Routes["Express API (server/app.ts)"]
        Upload["Multer + Magic-Byte Validator"]
        Zod["Zod Validation (shared/schemas.ts)"]
        AI["GeminiService + Retry + CircuitBreaker"]
        Routes --> Upload
        Routes --> Zod
        Routes --> AI
    end

    subgraph Storage ["Local Persistence & External AI"]
        DB[("SQLite (node:sqlite WAL)")]
        Disk[("Local Disk (./uploads)")]
        Gemini["Google Gemini API (@google/genai)"]
    end

    ApiClient -- "HTTP / JSON & FormData" --> Routes
    Routes --> DB
    Upload --> Disk
    AI -- "HTTPS (GEMINI_API_KEY)" --> Gemini
```

- **Frontend (`src/`):** React 18 SPA with React Router v6, Context providers (`ReportContext`, `NotificationContext`, `ThemeContext`), and Tailwind CSS. In development, Vite proxies `/api` and `/uploads` to `http://localhost:3001`.
- **Backend (`server/`):** Express 4 application (`server/app.ts`) instantiated by `server/index.ts`, which also serves static assets from `./dist` when present.
- **Validation Layer (`shared/schemas.ts`):** Shared Zod schemas validating API payloads, AI outputs, adaptive component definitions, and sound preferences across both client and server.
- **AI Integration (`server/ai.ts`, `server/services/`):** Wraps `@google/genai` with configurable retries, timeouts, circuit breaking, error classification, and secret redaction.
- **Database (`server/db.ts`):** Uses Node's built-in `node:sqlite` (`DatabaseSync`) with WAL mode and foreign keys enabled across 5 tables: `incidents`, `attachments`, `status_history`, `internal_notes`, and `app_settings`.
- **File Upload Handling:** `multer.diskStorage` writes validated files (max 5 MB) to `UPLOADS_DIR` (`./uploads`), and `GET /api/attachments/:id` enforces authorization before serving files.
- **Coordinator Workspace (`/coordinator`):** Authenticated via `X-Coordinator-Code` header / `?coordinatorCode=` query parameter against `COORDINATOR_ACCESS_CODE`.

---

## Technology Stack

| Layer | Technology | Version | Purpose |
| :--- | :--- | :--- | :--- |
| **Frontend UI** | React, React DOM | `^18.3.1` | Component-based UI and state management |
| **Routing** | React Router DOM | `^6.28.0` | Client-side navigation across reporting, tracking, and coordinator views |
| **Styling** | Tailwind CSS, PostCSS, Autoprefixer | `^3.4.16` | Utility-first responsive styling and light/dark theming |
| **Build Tooling** | Vite, `@vitejs/plugin-react` | `^6.0.5` | Dev server with `/api` proxy and production bundling (`dist/`) |
| **Backend API** | Express, CORS | `^4.21.2` | REST API server, security headers, and static `dist/` serving |
| **File Uploads** | Multer | `^1.4.5-lts.1` | Multipart form-data upload handling (5 MB cap) |
| **AI SDK** | `@google/genai` | `^1.0.0` | Server-side Google Gemini multimodal text and image analysis |
| **Validation** | Zod | `^3.24.1` | Runtime request, response, and AI schema validation |
| **Database** | Node.js `node:sqlite` | Built-in (Node >= 22.5) | Embedded SQLite persistence with WAL mode and transactions |
| **Language & Runtime** | TypeScript, `tsx`, `concurrently` | `^5.7.2` / `^4.19.2` | End-to-end TypeScript, dev server watcher, and Node test runner |

---

## How the Application Works

1. **Choose an Intake Path (`/`):** From the home page, a user starts either a standard natural-language report (`/report`) or a photo-first rapid evidence report (`/report/rapid`).
2. **Provide Problem Context & Evidence (`/report` or `/report/rapid`):** The user enters a description (or dictates via voice), optionally attaches photos/documents (`POST /api/uploads`), and optionally provides location context.
3. **Gemini Multimodal Analysis (`/api/ai/analyze`):** The backend sends the description, location, and any uploaded images to Gemini, returning a validated `AiAnalysisResponse` with category, urgency, visual observations, safety notice (when relevant), and 1–6 adaptive follow-up components.
4. **Adaptive Follow-Up Conversation (`/report/conversation`):** `AdaptiveComponentRenderer` renders the returned components. Users can also override the detected category to regenerate tailored follow-up questions.
5. **Structured Synthesis & Human Review (`/report/preview`):** Calling `/api/ai/structure` synthesizes the user's answers and evidence into a neutral `AiStructuredReport`. The user reviews and edits any field before clicking submit (`POST /api/incidents`).
6. **Confirmation & Tracking (`/report/success/:code`, `/track/:code`, `/my-reports`):** The backend stores the report in SQLite, links attachments, generates a `REC-...` tracking code, and logs initial status history. Reporters can track status updates or delete eligible `Submitted` reports before coordinator review locks them.
7. **Coordinator Triage (`/coordinator`):** Coordinators sign in with `COORDINATOR_ACCESS_CODE` to inspect all reports, view attachments, change statuses, add internal notes, configure global sound notifications, or delete reports.

---

## Installation and Local Setup

### Prerequisites

- **Node.js >= 22.5** (required for built-in `node:sqlite`; verified locally on `v25.6.1`)
- **npm** (verified on `11.9.0`)
- A **Google Gemini API key** (optional for manual-only testing; required for AI analysis endpoints)

### Setup Steps

1. **Clone the repository:**
   ```bash
   git clone https://github.com/mrsantanu21/Devs.git
   cd Devs
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Configure environment variables:**
   Copy `.env.example` to `.env` and set your local values (never commit `.env`):
   ```bash
   cp .env.example .env
   ```

4. **Database & uploads initialization:**
   No manual migration step is required locally. On startup, `server/index.ts` automatically initializes the SQLite database at `DATABASE_PATH` (default `./data/record.db`) and creates `UPLOADS_DIR` (default `./uploads`).

5. **Run in development mode (frontend + backend concurrently):**
   ```bash
   npm run dev
   ```
   - **Frontend (Vite):** `http://localhost:5173`
   - **Backend API (Express):** `http://localhost:3001`

   You can also run them separately:
   ```bash
   npm run dev:server
   npm run dev:client
   ```

6. **Build, typecheck, test, and run production server:**
   ```bash
   npm run typecheck
   npm test
   npm run build
   npm start
   ```

   For Docker, Docker Compose, Render, Railway, and split-origin deployment instructions, see [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md).

### Branch & Pull Request Workflow

- `main` — Stable integration branch (protected; merge via Pull Requests only).
- `feature/reporting-ui` — Frontend, Stitch UI, and reporting interface.
- `feature/ai-processing` — Gemini AI integration, multimodal analysis, and schema validation.
- `feature/incident-tracking` — Express APIs, SQLite database, uploads, and tracking/coordinator workflows.

See [CONTRIBUTING.md](./CONTRIBUTING.md) for the three-developer workflow and Pull Request guidelines.

---

## Environment Variables

All secrets—especially `GEMINI_API_KEY`—are read exclusively on the backend (`server/`) and are never exposed to the Vite frontend bundle.

| Variable | Purpose | Required | Default |
| :--- | :--- | :--- | :--- |
| `GEMINI_API_KEY` | Google Gemini API key for `/api/ai/*` endpoints | Yes (for AI features; manual fallback works without it) | — |
| `GEMINI_MODEL` | Gemini model identifier | No | `gemini-3.5-flash-lite` |
| `COORDINATOR_ACCESS_CODE` | Access code required to unlock `/coordinator` and coordinator APIs | Recommended | `RECORD-COORD-2026` |
| `NODE_ENV` | Runtime mode (`development` or `production`) | No | `development` |
| `HOST` | Bind address for Express server | No | `0.0.0.0` |
| `PORT` | Express server listening port | No | `3001` |
| `DATABASE_PATH` | Path to SQLite database file | No | `./data/record.db` |
| `UPLOADS_DIR` | Directory for uploaded attachments | No | `./uploads` |
| `CORS_ORIGIN` | Comma-separated allowed CORS origins (or `*`) | No | `*` |
| `TRUST_PROXY` | Express `trust proxy` hop count (`false` or number) | No | `1` |
| `VITE_API_URL` | Optional API base URL for split-origin frontend builds | No | `""` (same-origin) |
| `RATE_LIMIT_ENABLED` | Enable built-in API rate limiting (`true` / `false`) | No | `true` |
| `RATE_LIMIT_WINDOW_MS` | Fixed window duration in ms for AI/upload rate limiters | No | `60000` |
| `RATE_LIMIT_AI_MAX` | Max requests per window per IP for `/api/ai/*` | No | `30` |
| `RATE_LIMIT_UPLOAD_MAX` | Max requests per window per IP for `/api/uploads` | No | `30` |
| `RATE_LIMIT_AUTH_MAX` | Max attempts per 15-min window for `/api/coordinator/verify` | No | `20` |
| `GEMINI_MAX_RETRIES` | Max retry attempts for transient Gemini errors (`1–5`) | No | `3` |
| `GEMINI_RETRY_INITIAL_DELAY_MS` | Initial retry backoff delay in ms (`0–10000`) | No | `500` |
| `GEMINI_RETRY_MAX_DELAY_MS` | Maximum retry backoff delay in ms (`100–60000`) | No | `8000` |
| `GEMINI_TIMEOUT_MS` | Gemini request timeout config in ms (`500–60000`) | No | `15000` |
| `GEMINI_CIRCUIT_THRESHOLD` | Consecutive failures before opening circuit breaker (`1–20`) | No | `5` |
| `GEMINI_CIRCUIT_RECOVERY_MS` | Circuit breaker recovery window in ms (`1000–300000`) | No | `30000` |

---

## Testing and Verification

The project includes 52 automated tests executed via Node's built-in test runner (`npm test` → `tsx --test server/tests/*.test.ts`).

| Test File | Scope & Coverage |
| :--- | :--- |
| `server/tests/api.test.ts` | Integration tests against real Express + `node:sqlite` + Multer: health check, missing API key `503` behavior, upload validation, attachment authorization, coordinator auth, SQLite persistence across restarts, and review-lock deletion lifecycle. |
| `server/tests/geminiService.test.ts` | Unit tests for `GeminiService` using a **mocked** `clientFactory`: text & multimodal `inlineData` calls, Zod validation failures, retry/backoff, `Retry-After` handling, circuit breaker open/half-open/close transitions, and secret redaction. |
| `server/tests/reportDraft.test.ts` | Unit tests for location synchronization and preserving user answers/attachments during category override regeneration. |
| `server/tests/soundManager.test.ts` | Unit tests for Web Audio `SoundManager` preferences, autoplay unlock gating, deduplication, and overlap handling. |
| `server/tests/voiceAndUpload.test.ts` | Unit tests for browser voice error mapping, insecure HTTP context warnings, and client-side upload file validation. |

**Latest Verified Run (`npm test`):** `52` passed, `0` failed.
**Testing Limitations:** Gemini SDK calls in `geminiService.test.ts` are mocked; live Gemini API calls, physical camera/microphone capture, and real device GPS acquisition are not covered by the automated test suite.

---

## Current Limitations

- **Live Gemini API Verification:** Automated tests mock `@google/genai`; end-to-end live Gemini accuracy and latency depend on a valid `GEMINI_API_KEY` and external API availability.
- **Hardware & Browser-Dependent Inputs:** Voice dictation (`SpeechRecognition`) and GPS (`navigator.geolocation`) require HTTPS (or `localhost`) and browser support, and have not been automated against physical hardware.
- **Authentication Model:** Coordinator access relies on a single shared `COORDINATOR_ACCESS_CODE` (with a development fallback in `server/app.ts`) rather than per-user accounts/JWTs.
- **Single-Instance Persistence:** SQLite (`node:sqlite`) and local disk uploads (`UPLOADS_DIR`) scale cleanly on a single persistent volume (`docker-compose.yml`, `render.yaml`, `railway.json`), but multi-replica horizontal scaling would require migrating to managed PostgreSQL and shared object storage.

---

## Future Roadmap

- Optional adapter for managed PostgreSQL and object storage (e.g., Cloudflare R2 or S3) to enable multi-replica horizontal scaling.
- Replace the shared coordinator access code with role-based authentication and audit logs.
- Support live status push updates (Server-Sent Events or WebSockets) between coordinator actions and reporter tracking pages.

---

## Project Impact and Applicability

Record's evidence-first, adaptive intake model is applicable to any domain where non-expert users need to report real-world issues quickly and accurately:

- **Public infrastructure & municipal 311 reporting:** Potholes, downed power lines, streetlighting outages, and water leaks captured with photo + GPS context.
- **Campus & facilities maintenance:** Classroom equipment failures, building hazards, and custodial requests without forcing students or staff to guess maintenance codes.
- **Workplace & industrial safety:** Near-miss and hazard reporting where visual evidence and immediate safety notices matter.
- **Community & environmental reporting:** Localized flooding, illegal dumping, or utility disruptions.

*(These represent potential application domains for the architecture, not active deployments or partnerships.)*

---

## Author and Project Information

- **Author:** Santanu Dey (per repository Git history)
- **Repository:** [https://github.com/mrsantanu21/Devs](https://github.com/mrsantanu21/Devs)
- **Team Collaboration Model:** Structured for a 3-developer workflow (`feature/reporting-ui`, `feature/ai-processing`, `feature/incident-tracking`) as documented in [CONTRIBUTING.md](./CONTRIBUTING.md).
