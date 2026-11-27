# FieldOps AI — Organisation-Scoped Firestore Security Specification

## Tenant Isolation & Role Model
- **Zero Cross-Organisation Access**: Every operational collection (`inspections`, `workOrders`, `equipment`, `inferenceLogs`) lives under `organisations/{orgId}/...` and requires verified membership in `organisations/{orgId}/members/{request.auth.uid}`.
- **No Hardcoded Privilege Escalation**: Supervisor rights are verified strictly from `organisations/{orgId}/members/{request.auth.uid}.role == 'supervisor'`, scoped solely to that `orgId`. Creating a new organisation atomically binds its creator (`createdByUid == request.auth.uid`) as `supervisor` via `getAfter` batch verification.
- **PII Isolation**: `users/{userId}` is strictly owner-only (`request.auth.uid == userId`).

## Access Matrix

| Collection | `get` | `list` | `create` | `update` | `delete` |
|---|---|---|---|---|---|
| `users/{userId}` | Owner only | Denied | Owner only (verified email, `createdAt == request.time`) | Owner only (`displayName`, `orgName`, `defaultOrgId`, `updatedAt`) | Denied |
| `organisations/{orgId}` | Verified org member | Creator (`createdByUid == uid`) | Verified user creating own org | Org supervisor only (`name`, `updatedAt`) | Denied |
| `organisations/{orgId}/members/{userId}` | Self or org supervisor | Org supervisor | Atomic org creator bootstrap OR org supervisor | Org supervisor (immutable `uid`, `orgId`, `joinedAt`) | Org supervisor (cannot delete self) |
| `organisations/{orgId}/inspections/{id}` | Owner or org supervisor | Owner or org supervisor (within `orgId`) | Org member (`ownerId == uid`, `status in ['draft','submitted']`, `version == 1`) | Owner (non-approved, `draft`/`submitted`) OR org supervisor (status transitions) | Owner (draft only) |
| `organisations/{orgId}/workOrders/{id}` | Owner or org supervisor | Owner or org supervisor (within `orgId`) | Org member (`ownerId == uid`, `status in ['Draft','Submitted']`, empty supervisor fields) | Owner (non-closed, cannot set `Resolved`/`Closed` or supervisor fields) OR org supervisor | Owner (`Draft` only) |
| `organisations/{orgId}/equipment/{id}` | Org member | Org member (within `orgId`) | Org member (`ownerId == uid`) | Owner or org supervisor | Owner or org supervisor |
| `organisations/{orgId}/inferenceLogs/{id}` | Owner or org supervisor | Owner or org supervisor (within `orgId`) | Org member (`ownerId == uid`, append-only) | Denied (`false`) | Denied (`false`) |
