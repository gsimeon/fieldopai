import type { AITaskType, InspectionPhoto, StructuredAIOutput } from '../../types/fieldops';
import { validateAndNormalizeAIOutput } from './ai-schemas';

export interface CloudHealthStatus {
  cloudAvailable: boolean;
  cloudModel: string;
  detail: string;
}

export async function checkCloudAIHealth(): Promise<CloudHealthStatus> {
  try {
    const res = await fetch('/api/health', { cache: 'no-store' });
    if (!res.ok) {
      return {
        cloudAvailable: false,
        cloudModel: 'gemini-4-hydrogen',
        detail: `Cloud AI backend responded with HTTP ${res.status}.`,
      };
    }
    const data = (await res.json()) as { cloudAvailable?: boolean; cloudModel?: string };
    return {
      cloudAvailable: Boolean(data.cloudAvailable),
      cloudModel: data.cloudModel || 'gemini-4-hydrogen',
      detail: data.cloudAvailable
        ? `Cloud Gemini (${data.cloudModel || 'gemini-4-hydrogen'}) ready via server API.`
        : 'Server reachable, but GEMINI_API_KEY is not configured in Settings > Secrets.',
    };
  } catch (err) {
    return {
      cloudAvailable: false,
      cloudModel: 'gemini-4-hydrogen',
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
    // Local static asset URL (e.g., /src/assets/images/...)
    const res = await fetch(photo.dataUrl);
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

  const resolvedImages = (
    await Promise.all(photos.slice(0, 3).map((p) => resolvePhotoToInlineData(p)))
  ).filter((img): img is NonNullable<typeof img> => img !== null);

  const response = await fetch('/api/ai/infer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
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
    modelLabel: `Cloud Gemini (${payload.model || 'gemini-4-hydrogen'})`,
  };
}
