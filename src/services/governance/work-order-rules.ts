import type { UserRole, WorkOrderStatus } from '../../types/fieldops';

export interface WorkOrderTransitionDecision {
  allowed: boolean;
  reason?: string;
}

const SUPERVISOR_ONLY_STATUSES: ReadonlySet<WorkOrderStatus> = new Set([
  'Under Review',
  'Resolved',
  'Closed',
]);

/**
 * Enforces work-order lifecycle governance consistently across UI and tests.
 * Mirrors Firestore security rules:
 * - Closed work orders are immutable for all roles.
 * - Only supervisors may mark a work order Resolved, Closed, or Under Review (request changes).
 * - Technicians may move Draft/Submitted/Under Review work orders to Submitted or In Progress.
 */
export function canTransitionWorkOrder(
  role: UserRole,
  currentStatus: WorkOrderStatus,
  nextStatus: WorkOrderStatus
): WorkOrderTransitionDecision {
  if (currentStatus === 'Closed') {
    return {
      allowed: false,
      reason: 'Closed work orders are locked against further edits.',
    };
  }

  if (SUPERVISOR_ONLY_STATUSES.has(nextStatus) && role !== 'supervisor') {
    return {
      allowed: false,
      reason:
        'Role restriction: A technician cannot approve, resolve, or close work that requires supervisor sign-off.',
    };
  }

  return { allowed: true };
}
