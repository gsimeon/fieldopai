import { describe, expect, it } from 'vitest';
import {
  buildLocalOnlyDemoCopy,
  countClaimableGuestRecords,
  filterRecordsByAccountScope,
  isDemoOrSeedRecord,
  LOCAL_GUEST_ORG_ID,
  LOCAL_GUEST_SCOPE,
} from '../../src/services/storage/indexeddb';
import {
  assertVersionMatch,
  buildDeterministicOrgId,
  buildSyncQueueKey,
  SyncConflictError,
} from '../../src/services/sync/sync-engine';

describe('Shared-device account partitioning & sync queue deduplication', () => {
  it('isolates User A local records from User B on a shared tablet', () => {
    const records = [
      { id: 'ins_1', accountScope: 'uid_alice' },
      { id: 'ins_2', accountScope: 'uid_bob' },
      { id: 'ins_3', accountScope: LOCAL_GUEST_SCOPE },
    ];

    expect(filterRecordsByAccountScope(records, 'uid_alice').map((r) => r.id)).toEqual(['ins_1']);
    expect(filterRecordsByAccountScope(records, 'uid_bob').map((r) => r.id)).toEqual(['ins_2']);
    expect(filterRecordsByAccountScope(records, LOCAL_GUEST_SCOPE).map((r) => r.id)).toEqual([
      'ins_3',
    ]);
  });

  it('counts only local_guest records as claimable and never another authenticated user', () => {
    const records = [
      { id: 'ins_1', accountScope: 'uid_alice' },
      { id: 'ins_2', accountScope: LOCAL_GUEST_SCOPE },
      { id: 'ins_3', accountScope: LOCAL_GUEST_SCOPE },
    ];

    expect(countClaimableGuestRecords(records)).toBe(2);
  });

  it('creates duplicate-safe deterministic sync queue keys', () => {
    const first = buildSyncQueueKey('inspection', 'ins_2026_0041');
    const second = buildSyncQueueKey('inspection', 'ins_2026_0041');
    const workOrder = buildSyncQueueKey('work_order', 'ins_2026_0041');

    expect(first).toBe('q_inspection_ins_2026_0041');
    expect(first).toBe(second);
    expect(first).not.toBe(workOrder);
  });

  it('builds valid organisation IDs matching Firestore isValidId regex', () => {
    const orgId = buildDeterministicOrgId('AbC-123_xyz!@#');
    expect(orgId).toMatch(/^[a-zA-Z0-9_-]+$/);
    expect(orgId).toBe('org_AbC-123_xyz');
  });

  it('detects sync conflicts when remote version is newer OR older than local base version', () => {
    expect(() => assertVersionMatch('inspection', 'ins_1', 3, 3)).not.toThrow();

    expect(() => assertVersionMatch('inspection', 'ins_1', 2, 4)).toThrow(SyncConflictError);
    expect(() => assertVersionMatch('inspection', 'ins_1', 5, 3)).toThrow(SyncConflictError);
  });

  it('flags seeded demo records as never-syncable while leaving real field records syncable', () => {
    // Seed inspections have no equipmentId, so Firestore rules reject them (equipment existence check).
    expect(isDemoOrSeedRecord({ equipmentId: '' })).toBe(true);
    expect(isDemoOrSeedRecord({ equipmentId: '   ' })).toBe(true);
    expect(isDemoOrSeedRecord({ isDemoData: true, equipmentId: 'eq_se10k_01' })).toBe(true);
    expect(isDemoOrSeedRecord({ equipmentId: 'eq_se10k_01' })).toBe(false);
  });

  it('moves demo records into a signed-in account as local-only copies that are never queued', () => {
    const demo = {
      id: 'ins_2026_0041',
      orgId: LOCAL_GUEST_ORG_ID,
      accountScope: LOCAL_GUEST_SCOPE,
      createdByUid: LOCAL_GUEST_SCOPE,
      ownerId: LOCAL_GUEST_SCOPE,
      equipmentId: '',
      syncState: 'pending_sync',
    };

    const claimed = buildLocalOnlyDemoCopy(demo, 'uid_tech_1', 'org_uid_tech_1', 'Helios Grid');

    expect(claimed.accountScope).toBe('uid_tech_1');
    expect(claimed.orgId).toBe('org_uid_tech_1');
    expect(claimed.ownerId).toBe('uid_tech_1');
    expect(claimed.syncState).toBe('local_only');
    expect(claimed.id).toBe('ins_2026_0041');
  });
});
