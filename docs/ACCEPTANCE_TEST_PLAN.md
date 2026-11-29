# FieldOps AI — Pilot P0 Acceptance Test Plan

This document defines the release-gating acceptance checks required before piloting **FieldOps AI** with live customer technicians. A passing static CI build (`tsc`, ESLint rules check, Vitest unit suite, Vite build) is necessary but **not sufficient** to mark a pilot ready; every P0 case below must be executed against real Firebase services, offline network conditions, and target field hardware.

---

## 1. Firebase Emulator Security Rules Verification (P0)

**Automated Suite**: `src/tests/emulator/firestore-and-storage.rules.test.ts`  
**Command** (requires Java JDK 21+ and `firebase-tools`):
```bash
npm run test:emulator
```

| ID | Scenario | Expected Pass Criterion |
| --- | --- | --- |
| **SEC-01** | Technician in `org_beta` attempts to read an inspection in `org_alpha` | Firestore returns `PERMISSION_DENIED` |
| **SEC-02** | Non-owning technician in `org_alpha` attempts to read another technician's inspection | Firestore returns `PERMISSION_DENIED` |
| **SEC-03** | Technician attempts to set `status: 'approved'` on their own inspection | Firestore returns `PERMISSION_DENIED` |
| **SEC-04** | Supervisor returns an inspection (`under_review`) and then approves it (`approved`, `approvedByUid == auth.uid`, `approvedAt == request.time`) | Both updates succeed; supervisor can append to `approvalEvents/{eventId}` |
| **SEC-05** | Supervisor attempts to `update` or `delete` an existing `approvalEvents` audit document | Firestore returns `PERMISSION_DENIED` (append-only enforced) |
| **SEC-06** | Technician attempts to update their own `members/{uid}` document to `role: 'supervisor'` | Firestore returns `PERMISSION_DENIED` |
| **SEC-07** | Technician writes a structured measurement with a forged `capturedByUid != ownerId`, or sets `photoSyncState: 'synced'` while a photo lacks `uploadState == 'uploaded'` and an `https://` URL | Firestore returns `PERMISSION_DENIED` |
| **SEC-08** | Owning technician attempts to upload a photo to Firebase Storage **before** the Firestore inspection document exists | Storage returns `PERMISSION_DENIED` (`firestore.exists(...)` enforced) |
| **SEC-09** | Non-owning technician (same org or another org) attempts to upload a photo to an existing inspection path | Storage returns `PERMISSION_DENIED` |
| **SEC-10** | Owning technician uploads a valid `image/jpeg` (`<= 5 MB`) after inspection document exists; invalid MIME type (`application/octet-stream`) is attempted | Valid JPEG succeeds; non-image upload returns `PERMISSION_DENIED` |

---

## 2. Offline-First Sync, Photo Recovery & Account Isolation (P0)

Execute in Chrome / Android Chrome against a real Firebase staging project with Network DevTools or Airplane Mode.

| ID | Precondition & Steps | Pass Criterion |
| --- | --- | --- |
| **OFF-01** | Switch device to Airplane Mode. Create a new inspection linked to a registered equipment asset, record structured measurements (including a `0` reading), attach 2 camera photos, and save. Force-close and reopen the browser. | Inspection, `equipmentId`, measurements, and both local photo previews reload identically from IndexedDB; record status shows `Waiting for connection`. |
| **OFF-02** | Restore connectivity while authenticated. Throttle network to Slow 3G and interrupt connectivity after Photo #1 uploads so Photo #2 fails. | Inspection status shows amber/red **Partially uploaded** (never green `Synchronised`); Photo #1 remains `Uploaded successfully`, Photo #2 shows `Upload failed` with local preview intact. |
| **OFF-03** | Restore stable connectivity and tap **Sync & Retry Photo** on Photo #2. | Photo #1 is skipped (no duplicate upload), Photo #2 uploads, Firestore `photoMetadata` commits, and composite badge transitions to green `Synchronised`. |
| **OFF-04** | Edit the same inspection on Device A (offline) and Device B (online) to trigger an optimistic-lock version conflict (`v1` vs `v2`). Reconnect Device A. | Conflict banner appears with side-by-side field, measurement, and photo diffs. Choosing **Accept Remote Version** restores remote photos/measurements and clears the sync queue; choosing **Keep Local & Re-Queue Sync** rebases onto remote version and publishes `v3`. |
| **OFF-05** | Sign out of Account A and sign in as Account B on the same browser. | Zero inspections, work orders, photos, or sync queue items from Account A appear in Account B's workspace (strict IndexedDB account partitioning). |

---

## 3. Hybrid AI 5-Scenario Live Verification Matrix (P0)

Verify on **Chrome Desktop 139+ with Gemini Nano enabled** AND on a **standard mobile browser without local Gemini Nano** using the Hybrid Control Centre and Inspection Detail views. Check that the **engine** (`FIREBASE_AI_LOGIC`, `CHROME_PROMPT_API`, `SERVER_GEMINI_API`) and **execution source** (`ON_DEVICE`, `FORCED_ON_DEVICE`, `IN_CLOUD`, `FORCED_IN_CLOUD`, `UNVERIFIED`, `FAILED`) match reality in every case.

| ID | Mode & Environment | Pass Criterion |
| --- | --- | --- |
| **AI-01** | `PREFER_ON_DEVICE` or `ONLY_ON_DEVICE`, Gemini Nano `available`, internet **disabled** | Inference completes offline; badge and audit log record `ON_DEVICE` or `FORCED_ON_DEVICE` with accurate engine attribution and latency. |
| **AI-02** | `PREFER_ON_DEVICE`, Gemini Nano `unavailable`, internet **available** | Router falls back cleanly to Cloud Gemini; UI displays explicit fallback notice and `IN_CLOUD` attribution (never `ON_DEVICE`). |
| **AI-03** | `PREFER_ON_DEVICE`, Gemini Nano `unavailable`, internet **disabled** | Clear failure notice explains why inference did not run; technician observations, measurements, and photos remain untouched in IndexedDB. |
| **AI-04** | Firebase AI Logic SDK omits `response.inferenceSource` (verified in unit test + inspect raw SDK response) | Output is labelled `UNVERIFIED` (never upgraded to `ON_DEVICE`). |
| **AI-05** | `ONLY_ON_DEVICE`, Gemini Nano `unavailable`, internet **available** | Request fails closed locally with zero network requests to `/api/ai/infer` or cloud Gemini endpoints. |

---

## 4. Physical Android Field Usability Checklist (P0 Before Field Rollout)

Test on at least one mid-range Android handset (e.g., 4–6 GB RAM) installed as a PWA on the home screen:

- [ ] **Outdoor Sunlight Readability**: Status badges, numeric electrical readings, and error banners remain legible outdoors at high screen brightness.
- [ ] **One-Handed Touch Targets**: Step buttons, measurement presets, camera capture, and photo retry controls are easily tappable without accidental adjacent presses (`>= 44 px` primary targets).
- [ ] **Denied Camera Permission**: Denying browser camera access surfaces a clear error and still allows file-picker image selection and text-only inspection submission.
- [ ] **Low Storage / Large Photo Batch**: Capturing 6 high-resolution camera photos compresses images (`<= 1024 px` JPEG) cleanly without crashing the tab or exceeding IndexedDB quota.
- [ ] **App Restart Mid-Draft**: Leaving the New Inspection Form half-filled, swiping the PWA closed, and reopening restores the draft including the selected `equipmentId` link and captured photos.
- [ ] **Printable / Exported Service Report**: Print preview (`A4`) wraps long customer/site addresses cleanly without clipping and visibly separates Technician Observations from Preliminary AI Guidance.

---

## 5. Legacy Embedded-Array Migration Policy

- **Legacy records**: Inspections written before commit `0b72f4a` stored `structuredMeasurements` and `photoMetadata` directly as arrays on the parent `organisations/{orgId}/inspections/{inspectionId}` document.
- **Read-time compatibility**: `fetchRemoteInspectionSnapshot` and `pullRemoteRecordsForOrganisation` read `/measurements` and `/photos` subcollections first, falling back to legacy embedded arrays only when the subcollections are empty.
- **Lazy migration on owner sync**: Any subsequent owner sync writes measurements to `/measurements/m_XX` and photos to `/photos/{photoId}` inside the Firestore transaction and resets the parent doc's embedded `structuredMeasurements` and `photoMetadata` arrays to `[]`, preventing duplicate records.
- **Retirement gate**: Legacy read fallback may be retired only after all active staging/production inspections have been migrated or archived and verified with zero empty-subcollection legacy records remaining.

---

## 6. Pilot Release Execution Record

Record actual staging and Android device test runs below before inviting external pilot customers.

| Case ID | Date | Environment / Firebase Project | Device & Browser | Tester | Status | Evidence / Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `SEC-01`..`SEC-10` | 2026-11-29 | `demo-fieldops-rules-test` (Emulator) | Local JDK 21 + GitHub CI | Automated | **PASS** | 12/12 emulator tests passing |
| `OFF-01` | _Pending_ | | | | | |
| `OFF-02` | _Pending_ | | | | | |
| `OFF-03` | _Pending_ | | | | | |
| `OFF-04` | _Pending_ | | | | | |
| `OFF-05` | _Pending_ | | | | | |
| `AI-01` | _Pending_ | | | | | |
| `AI-02` | _Pending_ | | | | | |
| `AI-03` | _Pending_ | | | | | |
| `AI-04` | _Pending_ | | | | | |
| `AI-05` | _Pending_ | | | | | |
| `AND-01` (Checklist) | _Pending_ | | | | | |
