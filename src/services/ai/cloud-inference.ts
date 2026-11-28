import type { AITaskType, InspectionPhoto, StructuredAIOutput } from '../../types/fieldops';
import { getAppCheckTokenSafe, getFirebaseIdTokenSafe } from '../firebase/client';
import { validateAndNormalizeAIOutput } from './ai-schemas';

export interface CloudHealthStatus {
  cloudAvailable: boolean;
  cloudModel: string;
  appCheckEnforced: boolean;
  detail: string;
}

export async function checkCloudAIHealth(): Promise<CloudHealthStatus> {
  try {
    const res = await fetch('/api/health', { cache: 'no-store' });
    if (!res.ok) {
      return {
        cloudAvailable: false,
        cloudModel: 'gemini-4-hydrogen',
        appCheckEnforced: false,
        detail: `Cloud AI backend responded with HTTP ${res.status}.`,
      };
    }
    const data = (await res.json()) as {
      cloudAvailable?: boolean;
      cloudModel?: string;
      appCheckEnforced?: boolean;
    };
    return {
      cloudAvailable: Boolean(data.cloudAvailable),
      cloudModel: data.cloudModel || 'gemini-4-hydrogen',
      appCheckEnforced: Boolean(data.appCheckEnforced),
      detail: data.cloudAvailable
        ? `Authenticated server Gemini (${data.cloudModel || 'gemini-4-hydrogen'}) ready as fallback.`
        : 'Server reachable, but GEMINI_API_KEY is not configured in Settings > Secrets.',
    };
  } catch (err) {
    return {
      cloudAvailable: false,
      cloudModel: 'gemini-4-hydrogen',
      appCheckEnforced: false,
      detail:
        err instanceof Error
          ? `Cloud AI unreachable: ${err.message}`
          : 'Cloud AI backend is currently unreachable.',
    };
  }
}

async function resolvePhotoToInlineData(
  photo: InspectionPhoto
): Promise<{ mimeType: string; base64Data: string; caption?: string } | null> {
  try {
    if (photo.dataUrl.startsWith('data:')) {
      const match = photo.dataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
      if (!match) return null;
      return {
        mimeType: match[1],
        base64Data: match[2],
        caption: photo.caption,
      };
    }
    const sourceUrl = photo.downloadUrl || photo.dataUrl;
    const res = await fetch(sourceUrl);
    if (!res.ok) return null;
    const blob = await res.blob();
    const mimeType = blob.type || photo.mimeType || 'image/jpeg';
    const base64Data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = String(reader.result || '');
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : '');
      };
      reader.onerror = () => reject(new Error('Failed to read image blob'));
      reader.readAsDataURL(blob);
    });
    if (!base64Data) return null;
    return { mimeType, base64Data, caption: photo.caption };
  } catch {
    return null;
  }
}

export async function runCloudGeminiInference(
  task: AITaskType,
  inspectionContext: string,
  photos: InspectionPhoto[] = []
): Promise<{
  output: StructuredAIOutput;
  durationMs: number;
  modelLabel: string;
}> {
  const started = performance.now();

  const idToken = await getFirebaseIdTokenSafe();
  if (!idToken) {
    throw new Error(
      'Sign in with Google to run authenticated Cloud AI enrichment.'
    );
  }

  const appCheckToken = await getAppCheckTokenSafe();
  const resolvedImages = (
    await Promise.all(photos.slice(0, 3).map((p) => resolvePhotoToInlineData(p)))
  ).filter((img): img is NonNullable<typeof img> => img !== null);

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${idToken}`,
  };
  if (appCheckToken) {
    headers['X-Firebase-AppCheck'] = appCheckToken;
  }

  const response = await fetch('/api/ai/infer', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      task,
      inspectionContext,
      images: resolvedImages,
    }),
  });

  const payload = (await response.json().catch(() => ({}))) as {
    structured?: unknown;
    model?: string;
    durationMs?: number;
    error?: string;
  };

  if (!response.ok) {
    throw new Error(
      payload.error || `Cloud Gemini request failed with status ${response.status}.`
    );
  }

  const output = validateAndNormalizeAIOutput(payload.structured);
  return {
    output,
    durationMs: payload.durationMs ?? Math.round(performance.now() - started),
    modelLabel: `Server Gemini API (${payload.model || 'gemini-4-hydrogen'})`,
  };
}
