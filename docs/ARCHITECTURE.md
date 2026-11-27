# FieldOps AI — Technical Architecture

## 1. Hybrid AI Inference Architecture

FieldOps AI integrates the official **Firebase AI Logic Hybrid Inference SDK** (`firebase/ai`) as its primary routing layer (`src/services/ai/firebase-ai-logic.ts` and `src/services/ai/inference-router.ts`):

1. **SDK Initialization**: `getAI(firebaseApp, { backend: new GoogleAIBackend() })` with `getGenerativeModel` configured for `InferenceMode.ONLY_ON_DEVICE`, `InferenceMode.PREFER_ON_DEVICE`, and `InferenceMode.ONLY_IN_CLOUD`.
2. **Device Model Preparation**: `model.initializeDeviceModel(onDownloadProgress)` triggers and tracks on-device model preparation directly from the Hybrid Control Centre.
3. **Truthful Source Attribution**: Every response inspects `result.response.inferenceSource` (`ON_DEVICE` vs `IN_CLOUD`) and records both `actualSource` and `engine` (`FIREBASE_AI_LOGIC`, `CHROME_PROMPT_API`, or `SERVER_GEMINI_API`) in local and Firestore audit logs.
4. **Hardened Server Fallback (`server.ts`)**: When Firebase AI Logic cloud endpoints are not yet enabled in a developer's Firebase project, online cloud requests fall back transparently to `POST /api/ai/infer`, which enforces:
   - Firebase ID Token verification via `firebase-admin/auth` `verifyIdToken()` (`401` on unauthenticated calls).
   - Sliding-window rate limiting per verified UID (20 req / 15 min) and per IP (40 req / 15 min).
   - Strict Zod payload validation (max 8,000 chars context, max 3 images, allowlisted MIME types, 2.5 MB per image cap).
   - Sanitized error responses with `GEMINI_API_KEY` held strictly server-side.

## 2. Multi-Tenant Organisation Isolation (Firestore)

All operational documents are scoped strictly under `organisations/{orgId}`:

- `users/{userId}` — Private user profile (owner-only read/write).
- `organisations/{orgId}` — Tenant root document.
- `organisations/{orgId}/members/{userId}` — Authoritative role (`technician` | `supervisor`). Creating a new organisation atomically writes the organisation and the creator's `supervisor` membership inside a Firestore `writeBatch`, verified in rules via `getAfter(...)`.
- `organisations/{orgId}/inspections/{inspectionId}`
- `organisations/{orgId}/workOrders/{workOrderId}`
- `organisations/{orgId}/equipment/{equipmentId}`
- `organisations/{orgId}/inferenceLogs/{logId}` (append-only; updates and deletes denied)

Supervisors can list, review, approve inspections, and close work orders **exclusively** within organisations where their membership document has `role == 'supervisor'`.

## 3. Offline Persistence, Shared-Device Partitioning & Photo Sync

- **PWA App Shell**: `vite-plugin-pwa` caches static assets (`js`, `css`, `html`, `svg`, `png`, `woff2`) and provides an in-app install button (`PWAInstallButton`).
- **Account-Partitioned IndexedDB (`fieldops_ai_local_v2`)**: Every local record carries `accountScope`, `orgId`, `createdByUid`, and an integer `version`. Switching accounts on a shared tablet never silently reassigns User A's unsynchronised inspections to User B. Offline guest records (`local_guest`) can only be imported into an authenticated organisation via an explicit user action.
- **Separate Record vs Photo Sync**: `src/services/storage/photo-storage.ts` uploads inspection photographs to `organisations/{orgId}/inspections/{inspectionId}/{photoId}.{ext}` in Firebase Storage, stores resulting `storagePath` and `downloadUrl` references on the Firestore inspection document, and preserves local copies until upload confirmation.

## 4. Firebase App Check

`src/services/firebase/client.ts` initializes `initializeAppCheck` with `ReCaptchaEnterpriseProvider` whenever `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` is provided. Local debug mode is gated strictly to `import.meta.env.DEV && VITE_FIREBASE_APPCHECK_DEBUG === 'true'` with no hardcoded debug tokens committed to source control.
