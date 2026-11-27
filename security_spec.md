# FieldOps AI — Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Default Deny**: All unspecified Firestore paths are denied by default (`match /{document=**} { allow read, write: if false; }`).
2. **Verified Identity**: All authenticated reads/writes require `request.auth != null && request.auth.token.email_verified == true`.
3. **PII Isolation (`users/{userId}`)**: Email addresses and profile data can only be read by the document owner (`request.auth.uid == userId`) or the verified bootstrapped admin. Non-admins cannot self-assign `role: "supervisor"` on create or escalate their role on update.
4. **Ownership Integrity**: Every inspection, work order, equipment item, and inference log MUST set `ownerId == request.auth.uid` on creation; `ownerId` and `createdAt` are strictly immutable after creation.
5. **Supervisor Closure Boundary (`work_orders`)**: Technicians cannot transition a work order to `status == "Closed"` or modify `supervisorNote` / `reviewedBy`. Only a verified supervisor/admin can close or approve a work order.
6. **Terminal State Locking**: Once an `inspection` reaches `status == "approved"` or a `work_order` reaches `status == "Closed"`, non-admin updates are rejected.
7. **Temporal Integrity & Bounded Payloads**: `createdAt == request.time` on create, `updatedAt == request.time` on update, every string has explicit `.size()` bounds, arrays are strictly bounded (`photoCaptions.size() <= 20`), and all document IDs satisfy `^[a-zA-Z0-9_\-]+$` with length <= 128.
8. **Query Enforcement**: Every `allow list` validates `resource.data.ownerId == request.auth.uid || isBootstrappedAdmin()` directly without `get()` lookups.

## 2. The Dirty Dozen Adversarial Payloads
1. **Unverified Email Write**: Authenticated user with `email_verified: false` creating an inspection -> `PERMISSION_DENIED`.
2. **Owner Spoofing**: Technician A creates an inspection with `ownerId: "technician-b"` -> `PERMISSION_DENIED`.
3. **Shadow Field Injection**: Create inspection with extra field `isVerified: true` -> `PERMISSION_DENIED`.
4. **Role Self-Escalation**: New user creates `/users/{uid}` with `role: "supervisor"` -> `PERMISSION_DENIED`.
5. **PII Cross-Read**: User A attempts `get` on `/users/user-b` -> `PERMISSION_DENIED`.
6. **Technician Work Order Closure**: Technician attempts to update work order `status` to `"Closed"` -> `PERMISSION_DENIED`.
7. **Terminal State Tampering**: Technician attempts to edit an `approved` inspection -> `PERMISSION_DENIED`.
8. **Immutable Field Mutation**: Technician attempts to change `createdAt` or `ownerId` on update -> `PERMISSION_DENIED`.
9. **Client Timestamp Forgery**: Create inspection with client-supplied past timestamp `createdAt != request.time` -> `PERMISSION_DENIED`.
10. **ID Poisoning**: Create document at `/inspections/invalid$$id` or > 128 chars -> `PERMISSION_DENIED`.
11. **Oversized String / Resource Exhaustion**: Create inspection with 5,000-character `problemDescription` (exceeds 2,000 cap) -> `PERMISSION_DENIED`.
12. **Audit Log Tampering**: User attempts to update an existing `/inference_logs/{logId}` entry -> `PERMISSION_DENIED`.
