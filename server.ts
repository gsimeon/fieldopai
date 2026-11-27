import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const CLOUD_MODEL = 'gemini-4-hydrogen';

function getGenAIClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'Cloud Gemini API key is not configured on the server. Set GEMINI_API_KEY in Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

type AITaskType =
  | 'structure_notes'
  | 'identify_missing'
  | 'generate_checklist'
  | 'cloud_analysis'
  | 'maintenance_report'
  | 'poc_workbench';

const SYSTEM_SAFETY_INSTRUCTION = `You are FieldOps AI, a disciplined solar and electrical field service engineering assistant.
Operational & Safety Rules:
1. Never claim a confirmed or certified electrical fault diagnosis from incomplete field observations.
2. Never instruct a technician to touch, probe, or service energized/live electrical conductors without formal lock-out/tag-out (LOTO) and PPE by a licensed engineer.
3. Explicitly separate technician-recorded observations from AI-generated hypotheses and recommendations.
4. Be concise, technical, and structured for West African & international commercial/residential solar PV, hybrid inverter, and LiFePO4/lead-acid battery systems.
5. Always flag high-voltage DC arc-flash, battery thermal runaway, or insulation breakdown hazards for immediate supervisor escalation.`;

const STRUCTURED_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    summary: {
      type: Type.STRING,
      description: 'Concise engineering summary distinguishing recorded observations from preliminary assessment.',
    },
    equipmentClassification: {
      type: Type.STRING,
      description: 'Normalized equipment subsystem classification.',
    },
    priorityAssessment: {
      type: Type.STRING,
      description: 'Recommended priority level: Low, Medium, High, or Critical.',
    },
    potentialFaultCategories: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Non-definitive candidate fault categories requiring verification.',
    },
    missingInformation: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Critical electrical measurements, error codes, or site details not yet captured.',
    },
    inspectionChecklist: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Safe, ordered, non-live verification steps for the field technician.',
    },
    requiredToolsAndParts: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Diagnostic instruments, PPE, and candidate replacement components.',
    },
    safetyPrecautions: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Mandatory electrical isolation, LOTO, and arc-flash safety precautions.',
    },
    escalationRecommendation: {
      type: Type.STRING,
      description: 'Clear guidance on whether supervisor review or specialist escalation is warranted.',
    },
    confidenceLimitations: {
      type: Type.STRING,
      description: 'Explicit explanation of what cannot be confirmed from current field evidence alone.',
    },
    photoFindings: {
      type: Type.STRING,
      description: 'Visual observations from any attached inspection photographs, or empty string if no photos were supplied.',
    },
  },
  required: [
    'summary',
    'equipmentClassification',
    'priorityAssessment',
    'potentialFaultCategories',
    'missingInformation',
    'inspectionChecklist',
    'requiredToolsAndParts',
    'safetyPrecautions',
    'escalationRecommendation',
    'confidenceLimitations',
    'photoFindings',
  ],
};

function buildTaskPrompt(task: AITaskType, inspectionContext: string, hasPhotos: boolean): string {
  const photoNote = hasPhotos
    ? '\nOne or more field inspection photographs are attached. Include specific visual observations in photoFindings (e.g., conduit routing, LCD error indicators, corrosion, cable lug condition, ventilation clearance) without inventing unreadable digits.'
    : '\nNo photographs were attached for this request; leave photoFindings as an empty string.';

  const taskDirectives: Record<AITaskType, string> = {
    structure_notes:
      'Task: Structure the raw technician field notes into a clean, standardized engineering inspection record and candidate work order fields.',
    identify_missing:
      'Task: Audit the recorded inspection data to identify every critical missing electrical measurement, nameplate detail, environmental condition, or fault log needed before safe troubleshooting.',
    generate_checklist:
      'Task: Produce a safe, step-by-step preliminary field inspection checklist and required diagnostic tools/PPE for a solar technician on site.',
    cloud_analysis:
      'Task: Perform deep cloud engineering enrichment. Cross-reference the reported symptoms, inverter/battery operating behavior, error codes, and attached photographs to deliver root-cause hypotheses, technical documentation checkpoints, and escalation recommendations.',
    maintenance_report:
      'Task: Draft a formal, client- and supervisor-ready maintenance report synthesis covering observed conditions, recommended corrective actions, parts list, outstanding risks, and verification steps.',
    poc_workbench:
      'Task: Analyse the field observation and produce a concise summary, missing measurements to collect, preliminary inspection checklist, and mandatory safety precautions.',
  };

  return `${taskDirectives[task]}${photoNote}\n\n--- TECHNICIAN FIELD RECORD ---\n${inspectionContext}`;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req, res) => {
    const apiKeyPresent = Boolean(
      process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
    );
    res.json({
      status: 'ok',
      cloudModel: CLOUD_MODEL,
      cloudAvailable: apiKeyPresent,
      timestamp: new Date().toISOString(),
    });
  });

  app.post('/api/ai/infer', async (req, res) => {
    const started = performance.now();
    try {
      const { task, inspectionContext, images } = req.body as {
        task?: AITaskType;
        inspectionContext?: string;
        images?: Array<{ mimeType: string; base64Data: string; caption?: string }>;
      };

      if (!inspectionContext || typeof inspectionContext !== 'string' || inspectionContext.trim().length < 5) {
        return res.status(400).json({
          error: 'Inspection observation text must contain at least 5 characters.',
        });
      }

      const validTasks: AITaskType[] = [
        'structure_notes',
        'identify_missing',
        'generate_checklist',
        'cloud_analysis',
        'maintenance_report',
        'poc_workbench',
      ];
      const safeTask: AITaskType = task && validTasks.includes(task) ? task : 'cloud_analysis';
      const safeImages = Array.isArray(images)
        ? images
            .filter(
              (img) =>
                img &&
                typeof img.mimeType === 'string' &&
                typeof img.base64Data === 'string' &&
                img.base64Data.length > 0 &&
                ['image/jpeg', 'image/png', 'image/webp'].includes(img.mimeType)
            )
            .slice(0, 3)
        : [];

      const ai = getGenAIClient();
      const promptText = buildTaskPrompt(
        safeTask,
        inspectionContext.slice(0, 8000),
        safeImages.length > 0
      );

      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
      for (const img of safeImages) {
        parts.push({
          inlineData: {
            mimeType: img.mimeType,
            data: img.base64Data,
          },
        });
        if (img.caption) {
          parts.push({ text: `[Photo caption: ${img.caption.slice(0, 200)}]` });
        }
      }
      parts.push({ text: promptText });

      const response = await ai.models.generateContent({
        model: CLOUD_MODEL,
        contents: { parts },
        config: {
          systemInstruction: SYSTEM_SAFETY_INSTRUCTION,
          responseMimeType: 'application/json',
          responseSchema: STRUCTURED_SCHEMA,
          thinkingConfig: {
            thinkingLevel: safeTask === 'cloud_analysis' ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW,
          },
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        throw new Error('Cloud Gemini model returned an empty response.');
      }

      const structured = JSON.parse(rawText);
      const durationMs = Math.round(performance.now() - started);

      return res.json({
        structured,
        model: CLOUD_MODEL,
        inferenceSource: 'IN_CLOUD',
        durationMs,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      const durationMs = Math.round(performance.now() - started);
      const message = err instanceof Error ? err.message : 'Cloud inference request failed.';
      console.error('[Cloud AI Error]', message);
      return res.status(500).json({
        error: message,
        durationMs,
        timestamp: new Date().toISOString(),
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`FieldOps AI server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
