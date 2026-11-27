import type {
  AIResultRecord,
  AITaskType,
  ConfiguredInferenceMode,
  InferenceLogEntry,
  InspectionPhoto,
  InspectionRecord,
} from '../../types/fieldops';
import { runChromeOnDeviceInference, probeLocalModelAvailability } from './local-inference';
import { runCloudGeminiInference } from './cloud-inference';

export const AI_TASK_LABELS: Record<AITaskType, string> = {
  structure_notes: 'Structure Inspection Notes',
  identify_missing: 'Identify Missing Information',
  generate_checklist: 'Generate Preliminary Checklist',
  cloud_analysis: 'Cloud Engineering Enrichment',
  maintenance_report: 'Prepare Maintenance Report',
  poc_workbench: 'Hybrid Engine Verification',
};

export function formatInspectionContext(inspection: InspectionRecord): string {
  return [
    `Reference: ${inspection.reference}`,
    `Customer & Site: ${inspection.customerName} — ${inspection.siteName} (${inspection.siteLocation || 'Location not recorded'})`,
    `Inspection Date: ${inspection.inspectionDate}`,
    `Technician: ${inspection.assignedTechnician}`,
    `Equipment: ${inspection.equipmentCategory} | ${inspection.manufacturer} ${inspection.model} | S/N: ${inspection.serialNumber || 'Not recorded'} | Installed: ${inspection.installationDate || 'Unknown'}`,
    `Reported Problem: ${inspection.problemDescription}`,
    `First Observed: ${inspection.dateFirstObserved || 'Not recorded'}`,
    `Operating Conditions: ${inspection.operatingConditions || 'Not recorded'}`,
    `Error Codes: ${inspection.errorCodes || 'None recorded'}`,
    `Technician Observations: ${inspection.observedSymptoms || 'None recorded'}`,
    `Recorded Measurements: ${inspection.measurements || 'None recorded'}`,
    `Actions Already Performed: ${inspection.actionsPerformed || 'None recorded'}`,
    `Additional Notes: ${inspection.additionalNotes || 'None'}`,
    `Photographic Evidence Attached: ${inspection.photos.length} photo(s)`,
  ].join('\n');
}

export interface ExecuteInferenceParams {
  task: AITaskType;
  mode: ConfiguredInferenceMode;
  inspectionContext: string;
  inspectionId: string;
  inspectionReference: string;
  ownerId: string;
  effectiveOnline: boolean;
  photos?: InspectionPhoto[];
}

export interface ExecuteInferenceOutcome {
  result: AIResultRecord;
  logEntry: InferenceLogEntry;
  fallbackNotice?: string;
}

export async function executeHybridInference(
  params: ExecuteInferenceParams
): Promise<ExecuteInferenceOutcome> {
  const {
    task,
    mode,
    inspectionContext,
    inspectionId,
    inspectionReference,
    ownerId,
    effectiveOnline,
    photos = [],
  } = params;

  if (!inspectionContext || inspectionContext.trim().length < 5) {
    throw new Error('Please enter at least 5 characters of inspection observations before running AI analysis.');
  }

  const started = performance.now();
  const taskLabel = AI_TASK_LABELS[task];
  const logId = `log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const resultId = `ai_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  try {
    // Path 1: Strict On-Device (Never falls back to cloud)
    if (mode === 'ONLY_ON_DEVICE') {
      const localRes = await runChromeOnDeviceInference(task, inspectionContext);
      const timestamp = new Date().toISOString();
      const result: AIResultRecord = {
        id: resultId,
        task,
        taskLabel,
        configuredMode: mode,
        actualSource: 'FORCED_ON_DEVICE',
        modelLabel: localRes.modelLabel,
        durationMs: localRes.durationMs,
        timestamp,
        output: localRes.output,
        savedToInspection: false,
        technicianEdited: false,
      };
      const logEntry: InferenceLogEntry = {
        id: logId,
        ownerId,
        inspectionId,
        inspectionReference,
        task,
        taskLabel,
        configuredMode: mode,
        actualSource: 'FORCED_ON_DEVICE',
        modelLabel: localRes.modelLabel,
        status: 'completed',
        durationMs: localRes.durationMs,
        errorMessage: '',
        timestamp,
        syncedToCloud: false,
      };
      return { result, logEntry };
    }

    // Path 2: Strict Cloud (Requires connectivity)
    if (mode === 'ONLY_IN_CLOUD') {
      if (!effectiveOnline) {
        throw new Error(
          'Device is offline. Strict Cloud AI requests require internet connectivity. Switch to On-Device mode or save locally to enrich once online.'
        );
      }
      const cloudRes = await runCloudGeminiInference(task, inspectionContext, photos);
      const timestamp = new Date().toISOString();
      const result: AIResultRecord = {
        id: resultId,
        task,
        taskLabel,
        configuredMode: mode,
        actualSource: 'FORCED_IN_CLOUD',
        modelLabel: cloudRes.modelLabel,
        durationMs: cloudRes.durationMs,
        timestamp,
        output: cloudRes.output,
        savedToInspection: false,
        technicianEdited: false,
      };
      const logEntry: InferenceLogEntry = {
        id: logId,
        ownerId,
        inspectionId,
        inspectionReference,
        task,
        taskLabel,
        configuredMode: mode,
        actualSource: 'FORCED_IN_CLOUD',
        modelLabel: cloudRes.modelLabel,
        status: 'completed',
        durationMs: cloudRes.durationMs,
        errorMessage: '',
        timestamp,
        syncedToCloud: false,
      };
      return { result, logEntry };
    }

    // Path 3: Hybrid (PREFER_ON_DEVICE — try real local model first, transparent fallback to Cloud)
    const probe = await probeLocalModelAvailability();
    if (probe.availability === 'available') {
      try {
        const localRes = await runChromeOnDeviceInference(task, inspectionContext);
        const timestamp = new Date().toISOString();
        const result: AIResultRecord = {
          id: resultId,
          task,
          taskLabel,
          configuredMode: mode,
          actualSource: 'ON_DEVICE',
          modelLabel: localRes.modelLabel,
          durationMs: localRes.durationMs,
          timestamp,
          output: localRes.output,
          savedToInspection: false,
          technicianEdited: false,
        };
        const logEntry: InferenceLogEntry = {
          id: logId,
          ownerId,
          inspectionId,
          inspectionReference,
          task,
          taskLabel,
          configuredMode: mode,
          actualSource: 'ON_DEVICE',
          modelLabel: localRes.modelLabel,
          status: 'completed',
          durationMs: localRes.durationMs,
          errorMessage: '',
          timestamp,
          syncedToCloud: false,
        };
        return { result, logEntry };
      } catch (localErr) {
        if (!effectiveOnline) {
          throw new Error(
            `On-device inference failed while offline (${localErr instanceof Error ? localErr.message : 'unknown error'}). Cloud fallback unavailable without internet.`
          );
        }
        const cloudRes = await runCloudGeminiInference(task, inspectionContext, photos);
        const timestamp = new Date().toISOString();
        const result: AIResultRecord = {
          id: resultId,
          task,
          taskLabel,
          configuredMode: mode,
          actualSource: 'IN_CLOUD',
          modelLabel: cloudRes.modelLabel,
          durationMs: cloudRes.durationMs,
          timestamp,
          output: cloudRes.output,
          savedToInspection: false,
          technicianEdited: false,
        };
        const logEntry: InferenceLogEntry = {
          id: logId,
          ownerId,
          inspectionId,
          inspectionReference,
          task,
          taskLabel,
          configuredMode: mode,
          actualSource: 'IN_CLOUD',
          modelLabel: cloudRes.modelLabel,
          status: 'completed',
          durationMs: cloudRes.durationMs,
          errorMessage: '',
          timestamp,
          syncedToCloud: false,
        };
        return {
          result,
          logEntry,
          fallbackNotice: 'Local inference error triggered transparent fallback to Cloud Gemini.',
        };
      }
    }

    // Local model not ready -> check connectivity for transparent Cloud fallback
    if (!effectiveOnline) {
      throw new Error(
        `Local AI is not ready on this device (${probe.availability}) and the device is offline. Your inspection data remains safely stored locally; request Cloud AI once connectivity returns.`
      );
    }

    const cloudRes = await runCloudGeminiInference(task, inspectionContext, photos);
    const timestamp = new Date().toISOString();
    const result: AIResultRecord = {
      id: resultId,
      task,
      taskLabel,
      configuredMode: mode,
      actualSource: 'IN_CLOUD',
      modelLabel: cloudRes.modelLabel,
      durationMs: cloudRes.durationMs,
      timestamp,
      output: cloudRes.output,
      savedToInspection: false,
      technicianEdited: false,
    };
    const logEntry: InferenceLogEntry = {
      id: logId,
      ownerId,
      inspectionId,
      inspectionReference,
      task,
      taskLabel,
      configuredMode: mode,
      actualSource: 'IN_CLOUD',
      modelLabel: cloudRes.modelLabel,
      status: 'completed',
      durationMs: cloudRes.durationMs,
      errorMessage: '',
      timestamp,
      syncedToCloud: false,
    };
    return {
      result,
      logEntry,
      fallbackNotice: `Local model state was "${probe.availability}" — transparently routed to Cloud Gemini and recorded as IN_CLOUD.`,
    };
  } catch (err) {
    const durationMs = Math.round(performance.now() - started);
    const errorMessage = err instanceof Error ? err.message : 'Inference request failed.';
    const failedLog: InferenceLogEntry = {
      id: logId,
      ownerId,
      inspectionId,
      inspectionReference,
      task,
      taskLabel,
      configuredMode: mode,
      actualSource: 'FAILED',
      modelLabel: mode === 'ONLY_ON_DEVICE' ? 'Chrome On-Device' : 'Hybrid / Cloud Router',
      status: 'failed',
      durationMs,
      errorMessage: errorMessage.slice(0, 500),
      timestamp: new Date().toISOString(),
      syncedToCloud: false,
    };
    const wrapped = new Error(errorMessage) as Error & { failedLog?: InferenceLogEntry };
    wrapped.failedLog = failedLog;
    throw wrapped;
  }
}
