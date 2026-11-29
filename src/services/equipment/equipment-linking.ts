import type {
  EquipmentRecord,
  InspectionRecord,
  WorkOrderRecord,
} from '../../types/fieldops';

export const EQUIPMENT_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export function isValidEquipmentId(id: string | undefined | null): id is string {
  return typeof id === 'string' && EQUIPMENT_ID_REGEX.test(id.trim());
}

export interface AmbiguousInspectionCandidate {
  inspection: InspectionRecord;
  reason: string;
}

export interface EquipmentInspectionLinkResult {
  confirmedInspections: InspectionRecord[];
  ambiguousCandidates: AmbiguousInspectionCandidate[];
}

export interface EquipmentWorkOrderLinkResult {
  confirmedWorkOrders: WorkOrderRecord[];
  ambiguousWorkOrders: WorkOrderRecord[];
}

function byInspectionDateDesc(a: InspectionRecord, b: InspectionRecord): number {
  return (b.inspectionDate || b.createdAt).localeCompare(a.inspectionDate || a.createdAt);
}

/**
 * Returns ONLY inspections whose mandatory `equipmentId` strictly matches `assetId`.
 * Performs zero fallback matching by site, model, category, or serial number.
 */
export function getInspectionsForEquipment(
  assetId: string,
  inspections: InspectionRecord[]
): InspectionRecord[] {
  const targetId = assetId.trim();
  if (!isValidEquipmentId(targetId)) return [];

  return inspections
    .filter((ins) => isValidEquipmentId(ins.equipmentId) && ins.equipmentId.trim() === targetId)
    .sort(byInspectionDateDesc);
}

/**
 * Returns pre-migration or orphaned inspections that lack a valid registered `equipmentId`.
 * These records are NEVER guessed or matched to a specific asset by site, model, category,
 * or serial number; an authorised user must explicitly assign an `equipmentId`.
 */
export function getUnassignedInspections(
  inspections: InspectionRecord[],
  registeredEquipmentIds?: Set<string>
): InspectionRecord[] {
  return inspections
    .filter((ins) => {
      const cleanId = (ins.equipmentId || '').trim();
      if (!isValidEquipmentId(cleanId)) return true;
      if (registeredEquipmentIds && !registeredEquipmentIds.has(cleanId)) return true;
      return false;
    })
    .sort(byInspectionDateDesc);
}

/**
 * Associates inspections to a registered solar asset strictly by exact `equipmentId` match.
 * All site/model/category/serial fallback heuristics have been removed to eliminate
 * cross-asset service history inaccuracies.
 */
export function classifyEquipmentInspections(
  asset: EquipmentRecord,
  _allAssets: EquipmentRecord[],
  inspections: InspectionRecord[]
): EquipmentInspectionLinkResult {
  return {
    confirmedInspections: getInspectionsForEquipment(asset.id, inspections),
    ambiguousCandidates: [],
  };
}

/**
 * Associates work orders to a registered solar asset strictly via:
 * - Explicit `workOrder.equipmentId === asset.id`, OR
 * - `workOrder.inspectionId` referencing one of this asset's `equipmentId`-matched inspections.
 * Never performs fuzzy text, model, site, or category matching against `equipmentSummary`.
 */
export function classifyEquipmentWorkOrders(
  asset: EquipmentRecord,
  _allAssets: EquipmentRecord[],
  confirmedInspections: InspectionRecord[],
  workOrders: WorkOrderRecord[]
): EquipmentWorkOrderLinkResult {
  const confirmedInspectionIds = new Set(confirmedInspections.map((i) => i.id));
  const confirmed: WorkOrderRecord[] = [];

  for (const wo of workOrders) {
    const linkedId = (wo.equipmentId || '').trim();
    if (linkedId) {
      if (linkedId === asset.id) {
        confirmed.push(wo);
      }
      continue;
    }

    if (wo.inspectionId && confirmedInspectionIds.has(wo.inspectionId)) {
      confirmed.push(wo);
    }
  }

  confirmed.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return {
    confirmedWorkOrders: confirmed,
    ambiguousWorkOrders: [],
  };
}
