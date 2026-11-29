import { describe, expect, it } from 'vitest';
import {
  classifyEquipmentInspections,
  classifyEquipmentWorkOrders,
  getInspectionsForEquipment,
  getUnassignedInspections,
  isValidEquipmentId,
} from '../../src/services/equipment/equipment-linking';
import type {
  EquipmentRecord,
  InspectionRecord,
  WorkOrderRecord,
} from '../../src/types/fieldops';

function makeAsset(overrides: Partial<EquipmentRecord> = {}): EquipmentRecord {
  return {
    id: 'eq_inv_1',
    orgId: 'org_1',
    accountScope: 'user_1',
    createdByUid: 'user_1',
    ownerId: 'user_1',
    orgName: 'Helios Grid',
    category: 'Inverter',
    manufacturer: 'SolarEdge',
    model: 'SE10K-RWB48',
    serialNumber: 'SN-1001',
    siteName: 'Block B Inverter Room',
    siteLocation: 'Lagos',
    customerName: 'Lekki Hub',
    installationDate: '2025-01-01',
    status: 'Operational',
    syncState: 'synced',
    version: 1,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeInspection(overrides: Partial<InspectionRecord> = {}): InspectionRecord {
  return {
    id: 'ins_1',
    reference: 'INS-2026-0001',
    orgId: 'org_1',
    accountScope: 'user_1',
    createdByUid: 'user_1',
    ownerId: 'user_1',
    orgName: 'Helios Grid',
    customerName: 'Lekki Hub',
    siteName: 'Block B Inverter Room',
    siteLocation: 'Lagos',
    inspectionDate: '2026-11-28',
    assignedTechnician: 'Chinedu',
    equipmentId: 'eq_inv_1',
    equipmentCategory: 'Inverter',
    manufacturer: 'SolarEdge',
    model: 'SE10K-RWB48',
    serialNumber: '',
    installationDate: '2025-01-01',
    problemDescription: 'Fault logged',
    dateFirstObserved: '2026-11-27',
    operatingConditions: '',
    errorCodes: '',
    observedSymptoms: '',
    measurements: '',
    actionsPerformed: '',
    additionalNotes: '',
    photos: [],
    status: 'submitted',
    syncState: 'synced',
    version: 1,
    aiResults: [],
    aiSummary: '',
    lastInferenceSource: 'NONE',
    createdAt: '2026-11-28T10:00:00Z',
    updatedAt: '2026-11-28T10:00:00Z',
    ...overrides,
  };
}

function makeWorkOrder(overrides: Partial<WorkOrderRecord> = {}): WorkOrderRecord {
  return {
    id: 'wo_1',
    reference: 'WO-2026-0001',
    inspectionId: 'ins_other',
    orgId: 'org_1',
    accountScope: 'user_1',
    createdByUid: 'user_1',
    ownerId: 'user_1',
    orgName: 'Helios Grid',
    equipmentSummary: 'Inverter: SolarEdge SE10K-RWB48',
    reportedFault: 'Overheating',
    assignedTechnician: 'Chinedu',
    priority: 'High',
    status: 'Submitted',
    recommendedSteps: '',
    requiredParts: '',
    supervisorNote: '',
    reviewedBy: '',
    syncState: 'synced',
    version: 1,
    createdAt: '2026-11-28T11:00:00Z',
    updatedAt: '2026-11-28T11:00:00Z',
    ...overrides,
  };
}

describe('Strict EquipmentId-Only Association Logic (Zero Site/Model/Category Fallback)', () => {
  it('validates mandatory equipmentId format and rejects blank or unsafe values', () => {
    expect(isValidEquipmentId('eq_inv_1')).toBe(true);
    expect(isValidEquipmentId('eq-1732800000-ab12')).toBe(true);
    expect(isValidEquipmentId('')).toBe(false);
    expect(isValidEquipmentId('   ')).toBe(false);
    expect(isValidEquipmentId(undefined)).toBe(false);
    expect(isValidEquipmentId(null)).toBe(false);
    expect(isValidEquipmentId('eq/bad/path')).toBe(false);
    expect(isValidEquipmentId('eq with spaces')).toBe(false);
  });

  it('links inspections exclusively by exact equipmentId and prevents cross-asset history conflation for identical models at the same site', () => {
    const inv1 = makeAsset({ id: 'eq_inv_1', serialNumber: 'SN-1001' });
    const inv2 = makeAsset({ id: 'eq_inv_2', serialNumber: 'SN-1002' });
    const allAssets = [inv1, inv2];

    const insForInv1 = makeInspection({
      id: 'ins_inv1',
      equipmentId: 'eq_inv_1',
      serialNumber: 'SN-1001',
    });
    const insForInv2 = makeInspection({
      id: 'ins_inv2',
      equipmentId: 'eq_inv_2',
      serialNumber: 'SN-1002',
    });

    expect(getInspectionsForEquipment(inv1.id, [insForInv1, insForInv2]).map((i) => i.id)).toEqual([
      'ins_inv1',
    ]);
    expect(getInspectionsForEquipment(inv2.id, [insForInv1, insForInv2]).map((i) => i.id)).toEqual([
      'ins_inv2',
    ]);

    const result1 = classifyEquipmentInspections(inv1, allAssets, [insForInv1, insForInv2]);
    expect(result1.confirmedInspections.map((i) => i.id)).toEqual(['ins_inv1']);
    expect(result1.ambiguousCandidates).toEqual([]);
  });

  it('performs zero fallback matching by site, model, category, or serial number when equipmentId is missing', () => {
    const inv1 = makeAsset({ id: 'eq_inv_1', serialNumber: 'SN-1001' });
    const inv2 = makeAsset({ id: 'eq_inv_2', serialNumber: 'SN-1002' });
    const allAssets = [inv1, inv2];

    const unlinkedSameSerial = makeInspection({
      id: 'ins_unlinked_sn',
      equipmentId: '',
      serialNumber: 'SN-1001',
    });
    const unlinkedSameSiteModel = makeInspection({
      id: 'ins_unlinked_model',
      equipmentId: '',
      serialNumber: '',
      model: 'SE10K-RWB48',
    });
    const unlinkedSameSiteCategory = makeInspection({
      id: 'ins_unlinked_cat',
      equipmentId: '',
      serialNumber: '',
      model: 'Different Model',
      equipmentCategory: 'Inverter',
    });

    const allUnlinked = [unlinkedSameSerial, unlinkedSameSiteModel, unlinkedSameSiteCategory];

    expect(getInspectionsForEquipment(inv1.id, allUnlinked)).toEqual([]);
    const res1 = classifyEquipmentInspections(inv1, allAssets, allUnlinked);
    expect(res1.confirmedInspections).toEqual([]);
    expect(res1.ambiguousCandidates).toEqual([]);
  });

  it('isolates pre-migration or orphaned inspections globally via getUnassignedInspections without guessing an asset', () => {
    const registeredIds = new Set(['eq_inv_1', 'eq_inv_2']);
    const linked = makeInspection({ id: 'ins_linked', equipmentId: 'eq_inv_1' });
    const blank = makeInspection({ id: 'ins_blank', equipmentId: '' });
    const orphaned = makeInspection({ id: 'ins_orphan', equipmentId: 'eq_deleted_99' });

    const unassigned = getUnassignedInspections([linked, blank, orphaned], registeredIds);
    expect(unassigned.map((i) => i.id).sort()).toEqual(['ins_blank', 'ins_orphan']);
  });

  it('links work orders strictly via equipmentId or confirmed inspectionId — never via fuzzy summary string matching', () => {
    const inv1 = makeAsset({ id: 'eq_inv_1', serialNumber: 'SN-1001' });
    const inv2 = makeAsset({ id: 'eq_inv_2', serialNumber: 'SN-1002' });
    const allAssets = [inv1, inv2];
    const confirmedIns = [makeInspection({ id: 'ins_inv1', equipmentId: 'eq_inv_1' })];

    const woDirect = makeWorkOrder({ id: 'wo_direct', equipmentId: 'eq_inv_1' });
    const woViaInspection = makeWorkOrder({ id: 'wo_via_ins', inspectionId: 'ins_inv1' });
    const woSummarySerialOnly = makeWorkOrder({
      id: 'wo_sn',
      inspectionId: 'ins_other',
      equipmentSummary: 'SE10K-RWB48 (S/N SN-1001)',
    });
    const woModelOnly = makeWorkOrder({
      id: 'wo_model_only',
      inspectionId: 'ins_other',
      equipmentSummary: 'Inverter: SolarEdge SE10K-RWB48',
    });
    const woOtherAsset = makeWorkOrder({
      id: 'wo_inv2',
      equipmentId: 'eq_inv_2',
      equipmentSummary: 'SE10K-RWB48 (S/N SN-1001)',
    });

    const res = classifyEquipmentWorkOrders(inv1, allAssets, confirmedIns, [
      woDirect,
      woViaInspection,
      woSummarySerialOnly,
      woModelOnly,
      woOtherAsset,
    ]);
    expect(res.confirmedWorkOrders.map((w) => w.id).sort()).toEqual([
      'wo_direct',
      'wo_via_ins',
    ]);
  });
});
