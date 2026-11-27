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

## Local Setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` and configure:
   - `GEMINI_API_KEY`: Server-side Gemini API key for the authenticated `/api/ai/infer` cloud fallback endpoint (never exposed to the client bundle).
   - `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` *(optional)*: Public reCAPTCHA Enterprise site key to activate Firebase App Check in production.
3. Run the development server (Express API + Vite on port `3000`):
   ```bash
   npm run dev
   ```

## Testing & Verification

```bash
npm run lint        # TypeScript strict check (tsc --noEmit)
npm run lint:rules  # Firestore security rules static analysis
npm test            # Vitest automated unit suite
npm run build       # Production Vite + PWA service worker bundle
```

## Browser Requirements for On-Device Inference

On-device inference via Firebase AI Logic (`ONLY_ON_DEVICE` / `PREFER_ON_DEVICE`) uses Chrome's built-in Gemini Nano Prompt API (Chrome Desktop 139+ with Prompt API enabled). On browsers or devices without an active on-device model, FieldOps AI truthfully reports the local availability state and either retains inspections offline in IndexedDB or routes online requests to Cloud AI with explicit `IN_CLOUD` attribution.

## Safety Notice

FieldOps AI provides preliminary engineering triage and documentation assistance only. AI outputs are never a certified electrical fault diagnosis or safety approval. Always follow formal Lock-Out/Tag-Out (LOTO) and PPE procedures before inspecting energized solar PV, inverter, or battery systems.

## License

Licensed under the [Apache License 2.0](./LICENSE).
