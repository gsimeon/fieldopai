export type UserRole = 'technician' | 'supervisor';

export type EquipmentCategory =
  | 'Inverter'
  | 'Battery Bank'
  | 'PV Array'
  | 'Charge Controller'
  | 'Distribution Board'
  | 'Other';

export type InspectionStatus = 'draft' | 'submitted' | 'under_review' | 'approved';

export type SyncState = 'synced' | 'pending_sync' | 'sync_failed' | 'local_only' | 'conflict';

export type PhotoUploadState = 'local_only' | 'uploading' | 'uploaded' | 'failed';

export type PhotoSyncSummaryState = 'none' | 'pending' | 'metadata_pending' | 'synced' | 'failed';

export type WorkOrderPriority = 'Low' | 'Medium' | 'High' | 'Critical';

export type WorkOrderStatus =
  | 'Draft'
  | 'Submitted'
  | 'Under Review'
  | 'In Progress'
  | 'Resolved'
  | 'Closed';

export type ConfiguredInferenceMode =
  | 'ONLY_ON_DEVICE'
  | 'PREFER_ON_DEVICE'
  | 'ONLY_IN_CLOUD';

export type VerifiedInferenceSource =
  | 'NONE'
  | 'ON_DEVICE'
  | 'IN_CLOUD'
  | 'FORCED_ON_DEVICE'
  | 'FORCED_IN_CLOUD'
  | 'UNVERIFIED'
  | 'FAILED';

export type InferenceEngine =
  | 'FIREBASE_AI_LOGIC'
  | 'CHROME_PROMPT_API'
  | 'SERVER_GEMINI_API';

export type AITaskType =
  | 'structure_notes'
  | 'identify_missing'
  | 'generate_checklist'
  | 'cloud_analysis'
  | 'maintenance_report'
  | 'poc_workbench';

export interface StructuredAIOutput {
  summary: string;
  equipmentClassification: string;
  priorityAssessment: WorkOrderPriority | 'Unclassified';
  potentialFaultCategories: string[];
  missingInformation: string[];
  inspectionChecklist: string[];
  requiredToolsAndParts: string[];
  safetyPrecautions: string[];
  escalationRecommendation: string;
  confidenceLimitations: string;
  photoFindings: string;
}

export interface AIResultRecord {
  id: string;
  task: AITaskType;
  taskLabel: string;
  configuredMode: ConfiguredInferenceMode;
  actualSource: Exclude<VerifiedInferenceSource, 'NONE' | 'FAILED'>;
  rawSdkSource?: string;
  engine: InferenceEngine;
  modelLabel: string;
  durationMs: number;
  timestamp: string;
  output: StructuredAIOutput;
  savedToInspection: boolean;
  technicianEdited: boolean;
}

export interface InspectionPhoto {
  id: string;
  dataUrl: string;
  mimeType: string;
  caption: string;
  capturedAt: string;
  storagePath?: string;
  downloadUrl?: string;
  uploadState?: PhotoUploadState;
  uploadError?: string;
  /** Base64 evidence embedded for cloud sync when no object bucket is available. */
  photoData?: string;
  /** Decoded byte size of `photoData`. */
  photoBytes?: number;
}

export interface SyncedPhotoMetadata {
  id: string;
  caption: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  capturedAt: string;
  storagePath: string;
  downloadUrl: string;
  uploadState: PhotoUploadState;
  /**
   * Base64 image payload, present when evidence is stored inline in Firestore instead of a
   * cloud bucket (Firebase Storage requires the Blaze plan). `downloadUrl` stays `https:`-only
   * for rule compatibility, so this is the authoritative remote copy of the bytes.
   */
  photoData?: string;
  /** Approximate decoded byte size of `photoData`, used to enforce the Firestore free-tier budget. */
  photoBytes?: number;
}

export interface StructuredMeasurement {
  label: string;
  value: string;
  unit: string;
  point?: string;
  condition?: string;
  capturedAt?: string;
  capturedByUid?: string;
}

export interface RemoteInspectionSnapshot {
  id: string;
  reference: string;
  orgId: string;
  ownerId: string;
  orgName: string;
  customerName: string;
  siteName: string;
  siteLocation: string;
  inspectionDate: string;
  assignedTechnician: string;
  equipmentId: string;
  equipmentCategory: EquipmentCategory;
  manufacturer: string;
  model: string;
  serialNumber: string;
  installationDate: string;
  problemDescription: string;
  dateFirstObserved: string;
  operatingConditions: string;
  errorCodes: string;
  observedSymptoms: string;
  measurements: string;
  structuredMeasurements: StructuredMeasurement[];
  isDemoData: boolean;
  actionsPerformed: string;
  additionalNotes: string;
  photos: InspectionPhoto[];
  photoSyncState?: PhotoSyncSummaryState;
  status: InspectionStatus;
  approvedByUid: string;
  approvedAt: string;
  reviewNote: string;
  version: number;
  aiSummary: string;
  lastInferenceSource: Exclude<VerifiedInferenceSource, 'FAILED'>;
  createdAt: string;
  updatedAt: string;
}

export interface InspectionRecord {
  id: string;
  reference: string;
  orgId: string;
  accountScope: string;
  createdByUid: string;
  ownerId: string;
  orgName: string;
  customerName: string;
  siteName: string;
  siteLocation: string;
  inspectionDate: string;
  assignedTechnician: string;
  equipmentId: string;
  equipmentCategory: EquipmentCategory;
  manufacturer: string;
  model: string;
  serialNumber: string;
  installationDate: string;
  problemDescription: string;
  dateFirstObserved: string;
  operatingConditions: string;
  errorCodes: string;
  observedSymptoms: string;
  measurements: string;
  structuredMeasurements?: StructuredMeasurement[];
  isDemoData?: boolean;
  actionsPerformed: string;
  additionalNotes: string;
  photos: InspectionPhoto[];
  photoSyncState?: PhotoSyncSummaryState;
  status: InspectionStatus;
  approvedByUid?: string;
  approvedAt?: string;
  reviewNote?: string;
  syncState: SyncState;
  syncError?: string;
  version: number;
  aiResults: AIResultRecord[];
  aiSummary: string;
  lastInferenceSource: Exclude<VerifiedInferenceSource, 'FAILED'>;
  createdAt: string;
  updatedAt: string;
}

export type Inspection = InspectionRecord;

export interface WorkOrderRecord {
  id: string;
  reference: string;
  inspectionId: string;
  equipmentId?: string;
  orgId: string;
  accountScope: string;
  createdByUid: string;
  ownerId: string;
  orgName: string;
  equipmentSummary: string;
  reportedFault: string;
  assignedTechnician: string;
  priority: WorkOrderPriority;
  status: WorkOrderStatus;
  recommendedSteps: string;
  requiredParts: string;
  supervisorNote: string;
  reviewedBy: string;
  reviewedByUid?: string;
  syncState: SyncState;
  syncError?: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface EquipmentRecord {
  id: string;
  orgId: string;
  accountScope: string;
  createdByUid: string;
  ownerId: string;
  orgName: string;
  category: EquipmentCategory;
  manufacturer: string;
  model: string;
  serialNumber: string;
  siteName: string;
  siteLocation: string;
  customerName: string;
  installationDate: string;
  status: 'Operational' | 'Needs Inspection' | 'Fault Reported' | 'Decommissioned';
  syncState: SyncState;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface InferenceLogEntry {
  id: string;
  orgId: string;
  accountScope: string;
  ownerId: string;
  inspectionId: string;
  inspectionReference: string;
  task: AITaskType;
  taskLabel: string;
  configuredMode: ConfiguredInferenceMode;
  actualSource: VerifiedInferenceSource;
  rawSdkSource?: string;
  engine: InferenceEngine;
  modelLabel: string;
  status: 'completed' | 'failed';
  durationMs: number;
  fallbackOccurred?: boolean;
  fallbackReason?: string;
  errorMessage: string;
  timestamp: string;
  syncedToCloud: boolean;
}

export interface SyncQueueItem {
  id: string;
  orgId: string;
  accountScope: string;
  entityType: 'inspection' | 'work_order' | 'equipment' | 'inference_log' | 'storage_photo';
  entityId: string;
  reference: string;
  operation: 'upsert' | 'delete';
  storagePath?: string;
  attempts: number;
  lastError?: string;
  queuedAt: string;
}

export type LocalModelAvailability =
  | 'checking'
  | 'available'
  | 'downloadable'
  | 'downloading'
  | 'unavailable'
  | 'unsupported_browser';

export type AppCheckStatus = 'active' | 'debug' | 'unconfigured' | 'error';

export interface EnvironmentReadiness {
  browserName: string;
  chromeVersion: number | null;
  meetsChromeMinimum: boolean;
  firebaseAiLogicReady: boolean;
  firebaseAiLogicDetail: string;
  appCheckStatus: AppCheckStatus;
  appCheckDetail: string;
  appCheckEnforced: boolean;
  storageBucket: string;
  localAvailability: LocalModelAvailability;
  localDownloadProgress: number | null;
  localDetail: string;
  cloudApiReachable: boolean;
  cloudModelName: string;
  cloudDetail: string;
  firebaseConnected: boolean;
  firebaseProjectId: string;
  navigatorOnline: boolean;
  offlineOverride: boolean;
  effectiveOnline: boolean;
  lastCheckedAt: string;
}

export interface UserProfileRecord {
  uid: string;
  displayName: string;
  email: string;
  orgId: string;
  orgName: string;
  role: UserRole;
  isAuthenticated: boolean;
}
