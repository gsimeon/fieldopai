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

/**
 * MIME types the `/api/ai/infer` contract accepts. Anything else (notably `image/svg+xml`
 * from a bundled sample asset) must be rejected here rather than sent to the server, where
 * Zod would reject the whole request and surface as an opaque inference failure.
 */
const SUPPORTED_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;
type SupportedImageMime = (typeof SUPPORTED_IMAGE_MIMES)[number];

export function normalizeImageMime(raw: string | undefined): SupportedImageMime | null {
  if (!raw) return null;
  const mime = raw.split(';')[0].trim().toLowerCase();
  if (mime === 'image/jpg') return 'image/jpeg';
  return (SUPPORTED_IMAGE_MIMES as readonly string[]).includes(mime)
    ? (mime as SupportedImageMime)
    : null;
}

/**
 * Sniffs the real container format from the leading magic bytes.
 *
 * `Blob.type` is only a declared header: a root-relative sample path such as
 * `/src/assets/images/x.jpg` can be answered with an HTML document (SPA fallback, a 404 page, or a
 * dev-server transform) while `photo.mimeType` still claims `image/jpeg`. Trusting that claim is
 * what made Gemini reject the request with `INVALID_ARGUMENT: Unable to process input image`.
 */
export function sniffImageMime(bytes: Uint8Array): SupportedImageMime | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  const riff = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  const webp = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
  if (riff === 'RIFF' && webp === 'WEBP') return 'image/webp';
  return null;
}

/**
 * Decodes just the first bytes of a Base64 payload for magic-byte sniffing.
 *
 * The first 16 Base64 characters always decode to 12 bytes, which is enough for JPEG/PNG/WEBP
 * detection and avoids allocating the full (up to 2.5 MB) image in memory.
 */
function decodeBase64Head(base64Data: string): Uint8Array {
  const head = base64Data.replace(/\s+/g, '').slice(0, 16);
  if (!head) return new Uint8Array(0);
  try {
    if (typeof atob === 'function') {
      const binary = atob(head);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes;
    }
    return Uint8Array.from(Buffer.from(head, 'base64'));
  } catch {
    return new Uint8Array(0);
  }
}

/** Re-encodes an arbitrary image blob to a supported format using a canvas. */
async function transcodeBlobToSupportedMime(
  blob: Blob
): Promise<{ mimeType: SupportedImageMime; base64Data: string } | null> {
  if (typeof document === 'undefined') return null;
  try {
    const objectUrl = URL.createObjectURL(blob);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('Unsupported image encoding'));
      element.src = objectUrl;
    });
    try {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      if (!canvas.width || !canvas.height) return null;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      // Flatten onto white: SVG/PNG sources may be transparent, and JPEG has no alpha channel.
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
      const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
      if (!match) return null;
      return { mimeType: 'image/jpeg', base64Data: match[2] };
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch {
    return null;
  }
}

async function resolvePhotoToInlineData(
  photo: InspectionPhoto
): Promise<{ mimeType: SupportedImageMime; base64Data: string; caption?: string } | null> {
  try {
    if (photo.dataUrl.startsWith('data:')) {
      const match = photo.dataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+)(;base64)?,(.*)$/s);
      if (!match) return null;
      const declaredMime = match[1];
      const isBase64 = Boolean(match[2]);

      if (isBase64) {
        const base64Data = match[3];
        if (!base64Data) return null;
        const mimeType = normalizeImageMime(declaredMime);
        if (mimeType) {
          // Confirm the encoded bytes really are that format; a mislabelled payload (e.g. PNG data
          // declared as image/jpeg) is rejected upstream with INVALID_ARGUMENT.
          const actual = sniffImageMime(decodeBase64Head(base64Data));
          if (actual === mimeType) {
            return { mimeType, base64Data, caption: photo.caption };
          }
        }
        const blob = await (await fetch(photo.dataUrl)).blob();
        const converted = await transcodeBlobToSupportedMime(blob);
        if (!converted) return null;
        return { ...converted, caption: photo.caption };
      }

      // Non-base64 data URL (percent-encoded SVG etc.) — decode then transcode.
      const blob = await (await fetch(photo.dataUrl)).blob();
      const converted = await transcodeBlobToSupportedMime(blob);
      if (!converted) return null;
      return { ...converted, caption: photo.caption };
    }

    const sourceUrl = photo.downloadUrl || photo.dataUrl;
    const res = await fetch(sourceUrl);
    if (!res.ok) return null;
    const blob = await res.blob();

    // The fetched bytes are authoritative, never the declared MIME. A root-relative asset path can
    // be answered with an HTML document, and forwarding those bytes as `image/jpeg` is exactly what
    // produced Gemini's "Unable to process input image" (INVALID_ARGUMENT) failure.
    const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    const sniffed = sniffImageMime(head);

    if (!sniffed) {
      // Not a decodable image (e.g. an HTML fallback page): let the canvas decide, and if the
      // browser cannot decode it either, drop the attachment instead of failing the whole task.
      const converted = await transcodeBlobToSupportedMime(blob);
      if (!converted) return null;
      return { ...converted, caption: photo.caption };
    }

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
    return { mimeType: sniffed, base64Data, caption: photo.caption };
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
