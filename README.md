# FieldOps AI

**Intelligent Field Operations. Anywhere.**

FieldOps AI is an offline-first hybrid AI field service web application built for solar installation and maintenance technicians working in unreliable connectivity zones. It combines **Firebase AI Logic Hybrid Inference** (on-device Gemini Nano + cloud Gemini fallback), **IndexedDB** local persistence, **organisation-scoped Cloud Firestore** synchronisation, **Firebase Storage** photographic evidence sync, **Firebase App Check**, and installable **PWA** offline support.

## Core Capabilities

- **Firebase AI Logic Hybrid Inference (`firebase/ai`)**: Supports `ONLY_ON_DEVICE`, `PREFER_ON_DEVICE`, and `ONLY_IN_CLOUD` execution modes via `getAI(app, { backend: new GoogleAIBackend() })`, `getGenerativeModel`, `initializeDeviceModel`, and verified `response.inferenceSource` reporting.
- **Offline-First Field Capture (PWA + IndexedDB)**: Technicians record structured solar inspections, measurements, and compressed camera photographs (`Quick Scan`) completely offline. Records and drafts persist across browser restarts in account-partitioned IndexedDB stores.
- **Organisation-Scoped Multi-Tenant Sync**: Records synchronise to `organisations/{orgId}/inspections`, `workOrders`, `equipment`, and append-only `inferenceLogs` with deterministic IDs, optimistic versioning, and strict zero-cross-organisation Firestore Security Rules.
- **Firebase Storage Photo Sync**: Inspection photographs upload separately to `organisations/{orgId}/inspections/{inspectionId}/...`, tracking Record Sync Status independently from Photo Sync Status and never deleting local images until upload confirmation.
- **Supervisor Governance & Service Reports**: Technicians cannot approve inspections or close work orders requiring supervisor sign-off. Printable and JSON-exportable service reports clearly separate technician observations from preliminary AI guidance.
- **Hybrid Intelligence Control Centre**: Live diagnostics for Chrome Prompt API / Gemini Nano readiness, Firebase AI Logic SDK status, App Check posture, offline field simulation, sync queue telemetry, and a 3-path inference verification workbench.

## Hybrid AI Architecture (Three Explicitly Attributed Engines)

FieldOps AI separates three inference paths and records the configured mode, actual execution source, engine identifier, model label, latency, and fallback reason on every result so cloud output is never misrepresented as on-device execution:

1. **Firebase AI Logic SDK (`firebase/ai`, primary path — `engine: "FIREBASE_AI_LOGIC"`)**:
   Uses `getAI(app, { backend: new GoogleAIBackend() })`, `getGenerativeModel`, and `initializeDeviceModel` across `ONLY_ON_DEVICE`, `PREFER_ON_DEVICE`, and `ONLY_IN_CLOUD` modes, reading `response.inferenceSource` directly from the SDK. If the SDK omits `inferenceSource`, FieldOps AI truthfully labels the result `UNVERIFIED` rather than guessing `ON_DEVICE`.
2. **Chrome Built-in Prompt API Adapter (direct local fallback — `engine: "CHROME_PROMPT_API"`)**:
   Used only if Firebase AI Logic cannot initialise on-device inference while Chrome's `LanguageModel` / Prompt API reports `available`. Results are explicitly attributed to `CHROME_PROMPT_API` rather than `FIREBASE_AI_LOGIC`.
3. **Server-Side Gemini API Endpoint (`/api/ai/infer` — `engine: "SERVER_GEMINI_API"`)**:
   Authenticated Express endpoint verifying Firebase ID tokens, verified email claims, Firebase App Check tokens (fail-closed in production), Zod payload schemas, per-user/per-IP rate limits, and multimodal image budgets (`<= 3` images, `12 MB` JSON limit). Never used in `ONLY_ON_DEVICE` mode.

### Hybrid AI Verification Scenarios

| Scenario | Expected Behaviour |
| --- | --- |
| On-device model available, internet disabled | Local inference succeeds with `ON_DEVICE` / `FORCED_ON_DEVICE` attribution |
| On-device model unavailable, internet available (`PREFER_ON_DEVICE`) | Falls back to cloud with explicit `IN_CLOUD` attribution and fallback notice |
| Both local model and internet unavailable | Clear failure notice; inspection, measurements, and photos stay saved in IndexedDB |
| SDK returns no `inferenceSource` | Result is labelled `UNVERIFIED` (never presented as verified on-device) |
| User selects `ONLY_ON_DEVICE` | Strict local-only enforcement; zero silent cloud fallback |

## Local Setup

1. Install dependencies (Node.js 24 recommended to match CI and `@firebase/*` engine targets):
   ```bash
   npm ci
   ```
2. Copy `.env.example` to `.env` and configure:
   - `GEMINI_API_KEY`: Server-side Gemini API key for `/api/ai/infer` (never exposed to the client bundle).
   - `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`: **Required in production** to activate Firebase App Check (`APPCHECK_ENFORCED` defaults to `true` when `NODE_ENV=production`).
   - `TRUST_PROXY_HOPS`: Reverse-proxy hop count for Express rate limiting (`1` on Cloud Run / AI Studio, `2` behind an extra CDN, `0` for direct local development).
3. Run the development server (Express API + Vite on port `3000`):
   ```bash
   npm run dev
   ```

## Testing & Verification

```bash
npm run lint           # TypeScript strict check (tsc --noEmit)
npm run lint:rules     # Firestore security rules static analysis
npm test               # Vitest automated unit, equipment-linking & sync-recovery suite
npm run test:emulator  # Live Firebase Emulator Firestore & Storage rules suite (requires Java 21+ & firebase-tools)
npm run build          # Production Vite + PWA service worker bundle
```

Before running a live customer pilot, complete every P0 verification case in [`docs/ACCEPTANCE_TEST_PLAN.md`](./docs/ACCEPTANCE_TEST_PLAN.md) (Firebase Emulator rules, offline photo recovery, the 5 Hybrid AI verification scenarios, and physical Android usability checks).

## Data Model & Attribution Semantics

- **Equipment History Linking**: Every inspection requires a mandatory stable `equipmentId` linking directly to `organisations/{orgId}/equipment/{equipmentId}` (enforced in UI creation flows, offline persistence, sync engine, and `firestore.rules`). `EquipmentView` associates inspections strictly by exact `equipmentId` (and work orders strictly by `equipmentId` or linked `inspectionId`) with all site, model, category, and serial fallback heuristics removed; any pre-migration records lacking a valid registered `equipmentId` are listed globally outside individual asset timelines for explicit asset ID assignment.
- **Measurement Attribution (`capturedByUid == inspection.ownerId`)**: In this MVP workflow, each inspection is owned and edited by a single technician (`ownerId`), and `firestore.rules` enforces `m.capturedByUid == data.ownerId` on every structured electrical reading to prevent forged technician attribution. If future releases introduce multi-technician co-editing or reassignment on a single inspection, the attribution rule will be widened to check `isOrgMember(orgId)` + append-only measurement authorship tracking.

## Deployment Checklist

- **Firestore & Storage Rules Consistency**: `storage.rules` references the Firestore database ID (`ai-studio-72e29386-56da-4c30-b3f0-03c47939ade1`) matching `firebase-applet-config.json`. If you deploy to a different Firebase project or database ID, update both `firebase-applet-config.json` and `storage.rules` before deploying rules.
- **Firebase App Check**: Configure `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` for production deployments so client requests supply valid App Check tokens to `/api/ai/infer`.
- **Browser Requirements for On-Device Inference**: Chrome Desktop 139+ with Gemini Nano / Prompt API enabled. On browsers without an active on-device model, FieldOps AI truthfully reports local unavailability, preserves field data offline in IndexedDB, and routes online requests to Cloud AI with explicit `IN_CLOUD` attribution.

## Safety Notice

FieldOps AI provides preliminary engineering triage and documentation assistance only. AI outputs are never a certified electrical fault diagnosis or safety approval. Always follow formal Lock-Out/Tag-Out (LOTO) and PPE procedures before inspecting energized solar PV, inverter, or battery systems.

## License

Licensed under the [Apache License 2.0](./LICENSE).
