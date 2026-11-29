import type {
  AIResultRecord,
  AITaskType,
  ConfiguredInferenceMode,
  InferenceEngine,
  InferenceLogEntry,
  InspectionPhoto,
  InspectionRecord,
  VerifiedInferenceSource,
} from '../../types/fieldops';
import type { runFirebaseAILogicInference } from './firebase-ai-logic';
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
  orgId: string;
  accountScope: string;
  effectiveOnline: boolean;
  photos?: InspectionPhoto[];
}

export interface ExecuteInferenceOutcome {
  result: AIResultRecord;
  logEntry: InferenceLogEntry;
  fallbackNotice?: string;
}

export interface InferenceDependencies {
  runFirebaseAI: typeof runFirebaseAILogicInference;
  runChromeLocal: typeof runChromeOnDeviceInference;
  probeLocal: typeof probeLocalModelAvailability;
  runServerCloud: typeof runCloudGeminiInference;
}

const DEFAULT_DEPS: InferenceDependencies = {
  runFirebaseAI: async (...args) => {
    const mod = await import('./firebase-ai-logic');
    return mod.runFirebaseAILogicInference(...args);
  },
  runChromeLocal: runChromeOnDeviceInference,
  probeLocal: probeLocalModelAvailability,
  runServerCloud: runCloudGeminiInference,
};

function buildOutcome(params: {
  resultId: string;
  logId: string;
  task: AITaskType;
  taskLabel: string;
  mode: ConfiguredInferenceMode;
  actualSource: Exclude<VerifiedInferenceSource, 'NONE' | 'FAILED'>;
  rawSdkSource?: string;
  engine: InferenceEngine;
  modelLabel: string;
  durationMs: number;
  output: AIResultRecord['output'];
  ownerId: string;
  orgId: string;
  accountScope: string;
  inspectionId: string;
  inspectionReference: string;
  fallbackNotice?: string;
}): ExecuteInferenceOutcome {
  const timestamp = new Date().toISOString();
  const result: AIResultRecord = {
    id: params.resultId,
    task: params.task,
    taskLabel: params.taskLabel,
    configuredMode: params.mode,
    actualSource: params.actualSource,
    rawSdkSource: params.rawSdkSource,
    engine: params.engine,
    modelLabel: params.modelLabel,
    durationMs: params.durationMs,
    timestamp,
    output: params.output,
    savedToInspection: false,
    technicianEdited: false,
  };
  const fallbackOccurred = Boolean(
    params.fallbackNotice ||
      (params.mode === 'PREFER_ON_DEVICE' &&
        (params.actualSource === 'IN_CLOUD' || params.actualSource === 'FORCED_IN_CLOUD'))
  );
  const fallbackReason = params.fallbackNotice
    ? params.fallbackNotice.slice(0, 320)
    : fallbackOccurred
      ? 'On-device model unavailable; routed to Cloud Gemini.'
      : '';
  const logEntry: InferenceLogEntry = {
    id: params.logId,
    orgId: params.orgId,
    accountScope: params.accountScope,
    ownerId: params.ownerId,
    inspectionId: params.inspectionId,
    inspectionReference: params.inspectionReference,
    task: params.task,
    taskLabel: params.taskLabel,
    configuredMode: params.mode,
    actualSource: params.actualSource,
    rawSdkSource: params.rawSdkSource,
    engine: params.engine,
    modelLabel: params.modelLabel,
    status: 'completed',
    durationMs: params.durationMs,
    fallbackOccurred,
    fallbackReason,
    errorMessage: '',
    timestamp,
    syncedToCloud: false,
  };
  return { result, logEntry, fallbackNotice: params.fallbackNotice };
}

export async function executeHybridInference(
  params: ExecuteInferenceParams,
  deps: InferenceDependencies = DEFAULT_DEPS
): Promise<ExecuteInferenceOutcome> {
  const {
    task,
    mode,
    inspectionContext,
    inspectionId,
    inspectionReference,
    ownerId,
    orgId,
    accountScope,
    effectiveOnline,
    photos = [],
  } = params;

  if (!inspectionContext || inspectionContext.trim().length < 5) {
    throw new Error(
      'Please enter at least 5 characters of inspection observations before running AI analysis.'
    );
  }

  const started = performance.now();
  const taskLabel = AI_TASK_LABELS[task];
  const logId = `log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const resultId = `ai_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  try {
    // PATH 1: STRICT ON-DEVICE (Never falls back to cloud under any circumstance)
    if (mode === 'ONLY_ON_DEVICE') {
      const photoOmittedNote =
        photos.length > 0
          ? 'Attached inspection photographs were not analysed by on-device text inference; run Cloud AI when online for visual analysis.'
          : undefined;
      try {
        const fbRes = await deps.runFirebaseAI('ONLY_ON_DEVICE', task, inspectionContext, []);
        return buildOutcome({
          resultId,
          logId,
          task,
          taskLabel,
          mode,
          actualSource: fbRes.actualSource,
          rawSdkSource: fbRes.sdkInferenceSource ?? 'undefined',
          engine: 'FIREBASE_AI_LOGIC',
          modelLabel: fbRes.modelLabel,
          durationMs: fbRes.durationMs,
          output: fbRes.output,
          ownerId,
          orgId,
          accountScope,
          inspectionId,
          inspectionReference,
          fallbackNotice:
            fbRes.actualSource === 'UNVERIFIED'
              ? 'Firebase AI Logic completed, but the SDK did not report a verified execution source (recorded as UNVERIFIED).'
              : photoOmittedNote,
        });
      } catch (fbLocalErr) {
        // Attempt direct Chrome Prompt API if Firebase AI adapter failed while local model is ready
        const probe = await deps.probeLocal();
        if (probe.availability === 'available') {
          const localRes = await deps.runChromeLocal(task, inspectionContext);
          return buildOutcome({
            resultId,
            logId,
            task,
            taskLabel,
            mode,
            actualSource: 'FORCED_ON_DEVICE',
            engine: 'CHROME_PROMPT_API',
            modelLabel: localRes.modelLabel,
            durationMs: localRes.durationMs,
            output: localRes.output,
            ownerId,
            orgId,
            accountScope,
            inspectionId,
            inspectionReference,
            fallbackNotice: [
              'Executed strictly on-device via Chrome Prompt API after Firebase AI Logic local adapter error.',
              photoOmittedNote,
            ]
              .filter(Boolean)
              .join(' '),
          });
        }
        throw new Error(
          `Strict on-device inference unavailable (${probe.availability}): ${
            fbLocalErr instanceof Error ? fbLocalErr.message : 'No on-device model ready.'
          }`
        );
      }
    }

    // PATH 2: STRICT CLOUD (Requires connectivity; never silently reports on-device)
    if (mode === 'ONLY_IN_CLOUD') {
      if (!effectiveOnline) {
        throw new Error(
          'Device is offline. Strict Cloud AI requests require internet connectivity. Switch to On-Device mode or save locally to enrich once online.'
        );
      }
      try {
        const fbRes = await deps.runFirebaseAI('ONLY_IN_CLOUD', task, inspectionContext, photos);
        return buildOutcome({
          resultId,
          logId,
          task,
          taskLabel,
          mode,
          actualSource: fbRes.actualSource,
          rawSdkSource: fbRes.sdkInferenceSource ?? 'undefined',
          engine: 'FIREBASE_AI_LOGIC',
          modelLabel: fbRes.modelLabel,
          durationMs: fbRes.durationMs,
          output: fbRes.output,
          ownerId,
          orgId,
          accountScope,
          inspectionId,
          inspectionReference,
          fallbackNotice:
            fbRes.actualSource === 'UNVERIFIED'
              ? 'Firebase AI Logic completed, but the SDK did not report a verified execution source (recorded as UNVERIFIED).'
              : undefined,
        });
      } catch (fbCloudErr) {
        const cloudRes = await deps.runServerCloud(task, inspectionContext, photos);
        const reason = fbCloudErr instanceof Error ? fbCloudErr.message : 'Firebase AI Logic cloud call unavailable';
        return buildOutcome({
          resultId,
          logId,
          task,
          taskLabel,
          mode,
          actualSource: 'FORCED_IN_CLOUD',
          rawSdkSource: 'server_gemini_api_fallback',
          engine: 'SERVER_GEMINI_API',
          modelLabel: cloudRes.modelLabel,
          durationMs: cloudRes.durationMs,
          output: cloudRes.output,
          ownerId,
          orgId,
          accountScope,
          inspectionId,
          inspectionReference,
          fallbackNotice: `Firebase AI Logic cloud endpoint was unavailable (${reason.slice(0, 120)}); completed via authenticated server Gemini API.`,
        });
      }
    }

    // PATH 3: HYBRID (PREFER_ON_DEVICE via Firebase AI Logic SDK)
    if (!effectiveOnline) {
      // Never attempt cloud while offline; attempt strict on-device only
      const probe = await deps.probeLocal();
      if (probe.availability !== 'available') {
        throw new Error(
          `Local AI is not ready on this device (${probe.availability}) and the device is offline. Your inspection data remains safely stored locally; request Cloud AI once connectivity returns.`
        );
      }
      const photoOmittedNote =
        photos.length > 0
          ? 'Attached inspection photographs were not analysed while offline; run Cloud AI once online for visual inspection.'
          : undefined;
      try {
        const fbLocal = await deps.runFirebaseAI('ONLY_ON_DEVICE', task, inspectionContext, []);
        const resolvedSource =
          fbLocal.actualSource === 'FORCED_ON_DEVICE' ? 'ON_DEVICE' : fbLocal.actualSource;
        const unverifiedNote =
          resolvedSource === 'UNVERIFIED'
            ? 'Firebase AI Logic completed offline, but the SDK did not report a verified execution source (recorded as UNVERIFIED).'
            : undefined;
        return buildOutcome({
          resultId,
          logId,
          task,
          taskLabel,
          mode,
          actualSource: resolvedSource,
          rawSdkSource: fbLocal.sdkInferenceSource ?? 'undefined',
          engine: 'FIREBASE_AI_LOGIC',
          modelLabel: fbLocal.modelLabel,
          durationMs: fbLocal.durationMs,
          output: fbLocal.output,
          ownerId,
          orgId,
          accountScope,
          inspectionId,
          inspectionReference,
          fallbackNotice: [unverifiedNote, photoOmittedNote].filter(Boolean).join(' ') || undefined,
        });
      } catch {
        const localRes = await deps.runChromeLocal(task, inspectionContext);
        return buildOutcome({
          resultId,
          logId,
          task,
          taskLabel,
          mode,
          actualSource: 'ON_DEVICE',
          rawSdkSource: 'chrome_prompt_api_fallback',
          engine: 'CHROME_PROMPT_API',
          modelLabel: localRes.modelLabel,
          durationMs: localRes.durationMs,
          output: localRes.output,
          ownerId,
          orgId,
          accountScope,
          inspectionId,
          inspectionReference,
          fallbackNotice: [
            'Executed offline via Chrome Prompt API after Firebase AI Logic local adapter error.',
            photoOmittedNote,
          ]
            .filter(Boolean)
            .join(' '),
        });
      }
    }

    // Online + PREFER_ON_DEVICE: Primary path is Firebase AI Logic Hybrid SDK
    try {
      const fbHybrid = await deps.runFirebaseAI(
        'PREFER_ON_DEVICE',
        task,
        inspectionContext,
        photos
      );
      return buildOutcome({
        resultId,
        logId,
        task,
        taskLabel,
        mode,
        actualSource: fbHybrid.actualSource,
        rawSdkSource: fbHybrid.sdkInferenceSource ?? 'undefined',
        engine: 'FIREBASE_AI_LOGIC',
        modelLabel: fbHybrid.modelLabel,
        durationMs: fbHybrid.durationMs,
        output: fbHybrid.output,
        ownerId,
        orgId,
        accountScope,
        inspectionId,
        inspectionReference,
        fallbackNotice:
          fbHybrid.actualSource === 'IN_CLOUD'
            ? 'Firebase AI Logic hybrid router selected cloud execution because the on-device model was unavailable (recorded as IN_CLOUD).'
            : fbHybrid.actualSource === 'UNVERIFIED'
              ? 'Firebase AI Logic completed, but the SDK did not report a verified execution source (recorded as UNVERIFIED).'
              : undefined,
      });
    } catch (fbHybridErr) {
      // If Firebase AI Logic cloud backend isn't enabled yet in Firebase Console, fall back transparently to authenticated server Gemini API
      const probe = await deps.probeLocal();
      if (probe.availability === 'available') {
        try {
          const localRes = await deps.runChromeLocal(task, inspectionContext);
          return buildOutcome({
            resultId,
            logId,
            task,
            taskLabel,
            mode,
            actualSource: 'ON_DEVICE',
            rawSdkSource: 'chrome_prompt_api_fallback',
            engine: 'CHROME_PROMPT_API',
            modelLabel: localRes.modelLabel,
            durationMs: localRes.durationMs,
            output: localRes.output,
            ownerId,
            orgId,
            accountScope,
            inspectionId,
            inspectionReference,
            fallbackNotice:
              'Executed on-device via Chrome Prompt API after Firebase AI Logic hybrid adapter error (not Firebase AI Logic).',
          });
        } catch {
          // Proceed to authenticated server cloud fallback below
        }
      }

      const cloudRes = await deps.runServerCloud(task, inspectionContext, photos);
      const reason =
        fbHybridErr instanceof Error
          ? fbHybridErr.message
          : 'Firebase AI Logic hybrid backend unavailable';
      return buildOutcome({
        resultId,
        logId,
        task,
        taskLabel,
        mode,
        actualSource: 'IN_CLOUD',
        rawSdkSource: 'server_gemini_api_fallback',
        engine: 'SERVER_GEMINI_API',
        modelLabel: cloudRes.modelLabel,
        durationMs: cloudRes.durationMs,
        output: cloudRes.output,
        ownerId,
        orgId,
        accountScope,
        inspectionId,
        inspectionReference,
        fallbackNotice: `Local model state "${probe.availability}" and Firebase AI Logic cloud fallback unavailable (${reason.slice(0, 110)}) — transparently routed to authenticated server Gemini API (recorded as IN_CLOUD).`,
      });
    }
  } catch (err) {
    const durationMs = Math.round(performance.now() - started);
    const errorMessage = err instanceof Error ? err.message : 'Inference request failed.';
    const failedLog: InferenceLogEntry = {
      id: logId,
      orgId,
      accountScope,
      ownerId,
      inspectionId,
      inspectionReference,
      task,
      taskLabel,
      configuredMode: mode,
      actualSource: 'FAILED',
      engine: mode === 'ONLY_ON_DEVICE' ? 'FIREBASE_AI_LOGIC' : 'SERVER_GEMINI_API',
      modelLabel:
        mode === 'ONLY_ON_DEVICE'
          ? 'Firebase AI Logic (On-Device)'
          : 'Firebase AI Logic / Hybrid Router',
      status: 'failed',
      durationMs,
      fallbackOccurred: false,
      fallbackReason: errorMessage.slice(0, 320),
      errorMessage: errorMessage.slice(0, 500),
      timestamp: new Date().toISOString(),
      syncedToCloud: false,
    };
    const wrapped = new Error(errorMessage) as Error & { failedLog?: InferenceLogEntry };
    wrapped.failedLog = failedLog;
    throw wrapped;
  }
}
