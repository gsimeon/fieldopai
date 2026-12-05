import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { z } from 'zod';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAppCheck } from 'firebase-admin/app-check';
import { getAuth } from 'firebase-admin/auth';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
// Cloud model is configurable so an overloaded or quota-limited model can be swapped without a
// code change (e.g. GEMINI_MODEL="gemini-3.5-flash-lite" in .env).
const CLOUD_MODEL = (process.env.GEMINI_MODEL || '').trim() || 'gemini-4-hydrogen';
/**
 * Free-tier quotas are per-model, so a single overloaded or exhausted model would otherwise
 * break every field task. Each model is tried in order until one serves the request.
 */
const CLOUD_MODEL_FALLBACKS = (
  process.env.GEMINI_MODEL_FALLBACKS || 'gemini-3.5-flash-lite,gemini-2.5-flash'
)
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);
const CLOUD_MODEL_CHAIN = Array.from(new Set([CLOUD_MODEL, ...CLOUD_MODEL_FALLBACKS]));

// Load Firebase projectId from firebase-applet-config.json for zero-IAM verifyIdToken()
let firebaseProjectId = process.env.FIREBASE_PROJECT_ID || '';
try {
  const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
  if (fs.existsSync(cfgPath)) {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: string };
    if (parsed.projectId) {
      firebaseProjectId = parsed.projectId;
    }
  }
} catch {
  // Ignore config read error; handled below
}

const adminApp = getApps().length
  ? getApp()
  : initializeApp(firebaseProjectId ? { projectId: firebaseProjectId } : undefined);
const adminAuth = getAuth(adminApp);
const adminAppCheck = getAppCheck(adminApp);

const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const TRUST_PROXY_HOPS = (() => {
  const raw = process.env.TRUST_PROXY_HOPS;
  if (raw === undefined || raw === '') return 1;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 10) {
    throw new Error(`Invalid TRUST_PROXY_HOPS configuration: ${raw}`);
  }
  return parsed;
})();
const APPCHECK_ENFORCED = IS_PRODUCTION
  ? process.env.APPCHECK_ENFORCED !== 'false'
  : process.env.APPCHECK_ENFORCED === 'true';
const REQUIRE_VERIFIED_EMAIL = IS_PRODUCTION
  ? process.env.REQUIRE_VERIFIED_EMAIL !== 'false'
  : process.env.REQUIRE_VERIFIED_EMAIL === 'true';

function logOperationalEvent(
  level: 'info' | 'warn' | 'error',
  event: string,
  details: Record<string, string | number | boolean | null> = {}
) {
  const payload = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    service: 'fieldops-ai-server',
    event,
    ...details,
  });
  if (level === 'error') {
    console.error(payload);
  } else if (level === 'warn') {
    console.warn(payload);
  } else {
    console.log(payload);
  }
}

function validateStartupConfig() {
  const portValid = Number.isInteger(PORT) && PORT > 0 && PORT <= 65535;
  const geminiConfigured = Boolean(
    process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
  );
  const firebaseConfigured = Boolean(firebaseProjectId);

  if (!portValid) {
    throw new Error(`Invalid PORT environment configuration: ${process.env.PORT}`);
  }
  if (!firebaseConfigured) {
    logOperationalEvent('warn', 'startup.firebase_project_unconfigured', {
      authRequired: true,
    });
  }
  if (!geminiConfigured) {
    logOperationalEvent('warn', 'startup.gemini_key_unconfigured', {
      cloudModel: CLOUD_MODEL,
    });
  }
  if (IS_PRODUCTION && (!APPCHECK_ENFORCED || !REQUIRE_VERIFIED_EMAIL)) {
    logOperationalEvent('warn', 'startup.security_weakened_in_production', {
      appCheckEnforced: APPCHECK_ENFORCED,
      emailVerificationRequired: REQUIRE_VERIFIED_EMAIL,
    });
  }
  logOperationalEvent('info', 'startup.config_validated', {
    port: PORT,
    nodeEnv: process.env.NODE_ENV || 'development',
    firebaseProjectId: firebaseProjectId || null,
    geminiConfigured,
    cloudModel: CLOUD_MODEL,
    trustProxyHops: TRUST_PROXY_HOPS,
    appCheckEnforced: APPCHECK_ENFORCED,
    emailVerificationRequired: REQUIRE_VERIFIED_EMAIL,
  });
}

/**
 * Pulls the HTTP status out of a @google/genai error. The SDK surfaces the provider status on
 * `status` for some error shapes and only inside a JSON-encoded `message` for others, so both
 * are inspected. Never rethrown — only used to classify the failure.
 */
function extractProviderStatus(err: unknown): number | null {
  const direct = (err as { status?: unknown } | null)?.status;
  if (typeof direct === 'number' && direct >= 400 && direct <= 599) return direct;
  const message = err instanceof Error ? err.message : '';
  const fromJson = message.match(/"code"\s*:\s*(\d{3})/);
  if (fromJson) return Number(fromJson[1]);
  if (/RESOURCE_EXHAUSTED|quota/i.test(message)) return 429;
  if (/UNAVAILABLE/i.test(message)) return 503;
  return null;
}

/** Models that rejected `thinkingConfig`; remembered so we stop paying a failed round-trip. */
const modelsWithoutThinkingSupport = new Set<string>();

function isThinkingUnsupported(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /thinking level is not supported|thinking.*not supported/i.test(message);
}

/** True when the model itself is saturated/missing, so the same model is not worth retrying. */
function isModelSaturated(err: unknown): boolean {
  const status = extractProviderStatus(err);
  if (status === 429 || status === 503 || status === 404) return true;
  const message = err instanceof Error ? err.message : String(err);
  return /UNAVAILABLE|RESOURCE_EXHAUSTED|NOT_FOUND|high demand|quota/i.test(message);
}

/** Strips anything that could look like a credential before a reason reaches logs or clients. */
function redactSecrets(message: string): string {
  return message
    .replace(/\bAIza[0-9A-Za-z_-]{10,}/g, '[redacted-key]')
    .replace(/([?&](?:key|api_key)=)[^&\s]+/gi, '$1[redacted]');
}

function getGenAIClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('CLOUD_KEY_UNCONFIGURED');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      // JSON mode (responseMimeType/responseSchema) and thinkingConfig are only enabled on the
      // v1beta surface. The SDK defaults to v1, where these requests fail with
      // "JSON mode is not enabled for api version v1" — so pin v1beta explicitly.
      apiVersion: 'v1beta',
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Strict request validation schema — deliberate total payload budget:
// 3 images * 2.5 MB decoded * ~1.37 Base64 expansion ≈ 10.28 MB + JSON & text headroom < 12 MB parser limit.
const MAX_IMAGES_PER_REQUEST = 3;
const MAX_DECODED_IMAGE_BYTES = 2.5 * 1024 * 1024;
const MAX_BASE64_IMAGE_CHARS = Math.ceil(MAX_DECODED_IMAGE_BYTES * 1.37);
const EXPRESS_JSON_BODY_LIMIT = '12mb';
const SUPPORTED_INFER_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const InferRequestSchema = z.object({
  task: z
    .enum([
      'structure_notes',
      'identify_missing',
      'generate_checklist',
      'cloud_analysis',
      'maintenance_report',
      'poc_workbench',
    ])
    .default('cloud_analysis'),
  inspectionContext: z
    .string()
    .trim()
    .min(5, 'Inspection observation text must contain at least 5 characters.')
    .max(8000, 'Inspection observation text exceeds the 8,000-character limit.'),
  images: z
    .array(
      z.object({
        // Images outside the supported MIME contract are dropped before validation (see the
        // /api/ai/infer handler) so one unusable attachment can never fail a whole text task.
        mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
        base64Data: z
          .string()
          .min(16)
          .max(MAX_BASE64_IMAGE_CHARS, 'Image payload exceeds 2.5 MB limit.')
          .regex(/^[A-Za-z0-9+/=\s]+$/, 'Invalid base64 image encoding.'),
        caption: z.string().max(200).optional(),
      })
    )
    .max(MAX_IMAGES_PER_REQUEST, `At most ${MAX_IMAGES_PER_REQUEST} photographs can be analysed per request.`)
    .optional()
    .default([]),
});

type AITaskType = z.infer<typeof InferRequestSchema>['task'];

// In-memory sliding-window rate limiter (per verified user + per client IP)
class SlidingWindowRateLimiter {
  private buckets = new Map<string, number[]>();

  check(key: string, maxRequests: number, windowMs: number): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const cutoff = now - windowMs;
    const timestamps = (this.buckets.get(key) || []).filter((ts) => ts > cutoff);

    if (timestamps.length >= maxRequests) {
      const oldest = timestamps[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      this.buckets.set(key, timestamps);
      return { allowed: false, retryAfterSec };
    }

    timestamps.push(now);
    this.buckets.set(key, timestamps);
    if (this.buckets.size > 5000) {
      // Prevent unbounded memory growth
      for (const [k, v] of this.buckets.entries()) {
        if (v.every((ts) => ts <= cutoff)) this.buckets.delete(k);
      }
    }
    return { allowed: true, retryAfterSec: 0 };
  }
}

const rateLimiter = new SlidingWindowRateLimiter();
const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const USER_LIMIT = 20;
const IP_LIMIT = 40;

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
      description:
        'Concise engineering summary distinguishing recorded observations from preliminary assessment.',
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
      description:
        'Visual observations from any attached inspection photographs, or empty string if no photos were supplied.',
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

async function verifyBearerToken(req: Request): Promise<{ uid: string; emailVerified: boolean } | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token || token.length > 8192) {
    return null;
  }
  try {
    // verifyIdToken without checkRevoked uses Google public keys (no IAM permissions needed)
    const decoded = await adminAuth.verifyIdToken(token);
    return {
      uid: decoded.uid,
      emailVerified: Boolean(decoded.email_verified),
    };
  } catch {
    return null;
  }
}

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  app.set('trust proxy', TRUST_PROXY_HOPS);
  app.use(express.json({ limit: EXPRESS_JSON_BODY_LIMIT }));

  // Basic hardening headers for API responses
  app.use('/api', (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    const apiKeyPresent = Boolean(
      process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
    );
    res.json({
      status: 'ok',
      cloudModel: CLOUD_MODEL,
      cloudAvailable: apiKeyPresent,
      authRequired: true,
      appCheckEnforced: APPCHECK_ENFORCED,
      emailVerificationRequired: REQUIRE_VERIFIED_EMAIL,
      firebaseProjectId: firebaseProjectId || null,
      timestamp: new Date().toISOString(),
    });
  });

  app.post('/api/ai/infer', async (req: Request, res: Response) => {
    const started = performance.now();

    // 1. IP-level rate limiting before token verification to prevent DoS
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const ipCheck = rateLimiter.check(`ip:${clientIp}`, IP_LIMIT, WINDOW_MS);
    if (!ipCheck.allowed) {
      logOperationalEvent('warn', 'ai_infer.rate_limited_ip', {
        retryAfterSec: ipCheck.retryAfterSec,
      });
      res.setHeader('Retry-After', String(ipCheck.retryAfterSec));
      return res.status(429).json({
        error: 'Too many cloud inference requests from this network. Please retry shortly.',
      });
    }

    // 2. Verify Firebase ID Token (required for all cloud inference requests)
    const verifiedUser = await verifyBearerToken(req);
    if (!verifiedUser) {
      logOperationalEvent('warn', 'ai_infer.auth_rejected', {
        hasAuthHeader: Boolean(req.headers.authorization),
      });
      return res.status(401).json({
        error: 'Authentication required. Sign in with Google to run Cloud AI enrichment.',
      });
    }

    if (REQUIRE_VERIFIED_EMAIL && !verifiedUser.emailVerified) {
      logOperationalEvent('warn', 'ai_infer.unverified_email_rejected', {
        uid: verifiedUser.uid,
      });
      return res.status(403).json({
        error: 'A verified email address is required to run Cloud AI enrichment.',
      });
    }

    // 2b. Verify Firebase App Check token (enforced when APPCHECK_ENFORCED=true)
    const appCheckHeader = req.header('X-Firebase-AppCheck');
    let appCheckVerified = false;
    if (appCheckHeader) {
      try {
        await adminAppCheck.verifyToken(appCheckHeader);
        appCheckVerified = true;
      } catch {
        logOperationalEvent('warn', 'ai_infer.appcheck_invalid', {
          uid: verifiedUser.uid,
          enforced: APPCHECK_ENFORCED,
        });
        if (APPCHECK_ENFORCED) {
          return res.status(401).json({
            error: 'Invalid Firebase App Check attestation token.',
          });
        }
      }
    } else if (APPCHECK_ENFORCED) {
      logOperationalEvent('warn', 'ai_infer.appcheck_missing', {
        uid: verifiedUser.uid,
      });
      return res.status(401).json({
        error: 'Firebase App Check attestation token is required.',
      });
    }

    // 3. Per-user rate limiting
    const userCheck = rateLimiter.check(`uid:${verifiedUser.uid}`, USER_LIMIT, WINDOW_MS);
    if (!userCheck.allowed) {
      logOperationalEvent('warn', 'ai_infer.rate_limited_user', {
        uid: verifiedUser.uid,
        retryAfterSec: userCheck.retryAfterSec,
      });
      res.setHeader('Retry-After', String(userCheck.retryAfterSec));
      return res.status(429).json({
        error: 'Cloud AI rate limit reached for your account. Wait briefly or use On-Device AI.',
      });
    }

    // 4. Strict Zod payload validation
    //
    // Attachments outside the supported image contract (e.g. an SVG sample asset) are dropped
    // first: a text task like `structure_notes` must never fail because of one unusable
    // photograph. The client already transcodes, so this is defence in depth.
    const rawBody = req.body as { images?: unknown } | null | undefined;
    const sanitizedBody =
      rawBody && Array.isArray(rawBody.images)
        ? {
            ...rawBody,
            images: rawBody.images.filter((img: unknown) => {
              const mime = (img as { mimeType?: unknown } | null)?.mimeType;
              return (
                typeof mime === 'string' &&
                SUPPORTED_INFER_IMAGE_MIMES.has(mime.split(';')[0].trim().toLowerCase())
              );
            }),
          }
        : rawBody;

    const parsedBody = InferRequestSchema.safeParse(sanitizedBody);
    if (!parsedBody.success) {
      const firstIssue = parsedBody.error.issues[0];
      const path = firstIssue?.path?.join('.');
      const reason = firstIssue?.message || 'Invalid cloud inference payload.';
      logOperationalEvent('warn', 'ai_infer.invalid_payload', {
        uid: verifiedUser.uid,
        task: typeof (rawBody as { task?: unknown } | null)?.task === 'string'
          ? String((rawBody as { task?: unknown }).task)
          : null,
        field: path || null,
      });
      return res.status(400).json({
        error: path ? `${reason} (field: ${path})` : reason,
      });
    }

    const { task, inspectionContext, images } = parsedBody.data;

    try {
      const ai = getGenAIClient();
      const promptText = buildTaskPrompt(task, inspectionContext, images.length > 0);

      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> =
        [];
      for (const img of images) {
        parts.push({
          inlineData: {
            mimeType: img.mimeType,
            data: img.base64Data,
          },
        });
        if (img.caption) {
          parts.push({ text: `[Photo caption: ${img.caption}]` });
        }
      }
      parts.push({ text: promptText });

      // Try each model in the chain. Quota/overload and unsupported-thinking errors are handled
      // here so one saturated model never fails the technician's request outright.
      let response: Awaited<ReturnType<typeof ai.models.generateContent>> | null = null;
      let servedModel = CLOUD_MODEL;
      let lastError: unknown = null;

      type AttemptMode = 'thinking' | 'no-thinking' | 'plain-json';
      const buildConfig = (mode: AttemptMode) => ({
        systemInstruction: SYSTEM_SAFETY_INSTRUCTION,
        ...(mode === 'plain-json'
          ? { responseMimeType: 'application/json' as const }
          : {
              responseMimeType: 'application/json' as const,
              responseSchema: STRUCTURED_SCHEMA,
            }),
        ...(mode === 'thinking'
          ? {
              thinkingConfig: {
                thinkingLevel: task === 'cloud_analysis' ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW,
              },
            }
          : {}),
      });

      for (const model of CLOUD_MODEL_CHAIN) {
        // Degrade the request shape before giving up on this model: some models reject
        // thinkingConfig or a strict responseSchema with a 400 even though the payload is valid.
        const modes: AttemptMode[] = modelsWithoutThinkingSupport.has(model)
          ? ['no-thinking', 'plain-json']
          : ['thinking', 'no-thinking', 'plain-json'];

        let modelSucceeded = false;
        for (const mode of modes) {
          try {
            response = await ai.models.generateContent({
              model,
              contents: { parts },
              config: buildConfig(mode),
            });
            modelSucceeded = true;
            servedModel = model;
            if (mode === 'no-thinking') modelsWithoutThinkingSupport.add(model);
            break;
          } catch (attemptError) {
            lastError = attemptError;
            if (isThinkingUnsupported(attemptError) && mode === 'thinking') {
              modelsWithoutThinkingSupport.add(model);
            }
            // A saturated or missing model will not improve with a different config.
            if (isModelSaturated(attemptError)) break;
          }
        }

        if (modelSucceeded) {
          if (model !== CLOUD_MODEL) {
            logOperationalEvent('warn', 'ai_infer.model_fallback_used', {
              requestedModel: CLOUD_MODEL,
              servedModel: model,
            });
          }
          break;
        }

        logOperationalEvent('warn', 'ai_infer.model_unavailable', {
          model,
          providerStatus: extractProviderStatus(lastError) ?? null,
          // Provider messages are safe to surface (no keys/stack traces) and are the only way
          // to tell a schema/thinking rejection apart from quota or capacity pressure.
          providerMessage:
            lastError instanceof Error
              ? redactSecrets(lastError.message.replace(/\s+/g, ' ')).slice(0, 240)
              : null,
        });
      }

      if (!response) {
        throw lastError ?? new Error('All configured Gemini models were unavailable.');
      }

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        return res.status(502).json({
          error: 'Cloud AI service returned an empty response. Please retry.',
          durationMs: Math.round(performance.now() - started),
        });
      }

      const structured = JSON.parse(rawText);
      const durationMs = Math.round(performance.now() - started);

      logOperationalEvent('info', 'ai_infer.completed', {
        uid: verifiedUser.uid,
        task,
        imageCount: images.length,
        model: servedModel,
        appCheckVerified,
        durationMs,
      });

      return res.json({
        structured,
        model: servedModel,
        inferenceSource: 'IN_CLOUD',
        durationMs,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      const durationMs = Math.round(performance.now() - started);
      const rawMessage = err instanceof Error ? err.message : 'Unknown error';
      const providerStatus = extractProviderStatus(err);
      const isQuota = providerStatus === 429 || /quota|rate limit|RESOURCE_EXHAUSTED/i.test(rawMessage);
      const isUnavailable =
        providerStatus === 503 || /UNAVAILABLE|overloaded|high demand/i.test(rawMessage);

      logOperationalEvent('error', 'ai_infer.failed', {
        uid: verifiedUser.uid,
        task,
        durationMs,
        errorCode:
          rawMessage === 'CLOUD_KEY_UNCONFIGURED'
            ? 'CLOUD_KEY_UNCONFIGURED'
            : isQuota
              ? 'PROVIDER_QUOTA_EXHAUSTED'
              : isUnavailable
                ? 'PROVIDER_UNAVAILABLE'
                : 'UPSTREAM_ERROR',
        providerStatus: providerStatus ?? null,
        providerMessage: redactSecrets(rawMessage.replace(/\s+/g, ' ')).slice(0, 240),
      });

      if (rawMessage === 'CLOUD_KEY_UNCONFIGURED') {
        return res.status(503).json({
          error: 'Cloud Gemini service is not configured on this server.',
          durationMs,
          timestamp: new Date().toISOString(),
        });
      }

      // A quota/billing limit and a capacity spike need completely different operator action,
      // so say which one it is instead of the old catch-all "failed temporarily" message.
      if (isQuota) {
        return res.status(429).json({
          error:
            `Cloud Gemini quota exhausted for model "${CLOUD_MODEL}" on this API key. ` +
            'Raise the plan/billing limit or switch models; on-device inference and your saved record are unaffected.',
          errorCode: 'PROVIDER_QUOTA_EXHAUSTED',
          durationMs,
          timestamp: new Date().toISOString(),
        });
      }

      if (isUnavailable) {
        return res.status(503).json({
          error:
            `Cloud Gemini model "${CLOUD_MODEL}" is temporarily overloaded by the provider. ` +
            'Retry shortly, or use on-device inference; your local inspection record is unaffected.',
          errorCode: 'PROVIDER_UNAVAILABLE',
          durationMs,
          timestamp: new Date().toISOString(),
        });
      }

      // Sanitized upstream reason. Provider error text contains no credentials and is the only
      // way for an operator to tell a schema rejection from a model/capacity problem.
      const sanitizedReason = redactSecrets(rawMessage.replace(/\s+/g, ' ')).slice(0, 200);
      return res.status(502).json({
        error: `Cloud AI inference failed. Your local inspection record is unaffected.${sanitizedReason ? ` (${sanitizedReason})` : ''}`,
        errorCode: 'UPSTREAM_ERROR',
        reason: sanitizedReason,
        durationMs,
        timestamp: new Date().toISOString(),
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: { server: httpServer },
      },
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

  validateStartupConfig();

  httpServer.listen(PORT, '0.0.0.0', () => {
    logOperationalEvent('info', 'server.listening', {
      url: `http://0.0.0.0:${PORT}`,
    });
  });
}

startServer();
