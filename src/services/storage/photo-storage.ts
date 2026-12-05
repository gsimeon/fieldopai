import type {
  InspectionPhoto,
  PhotoSyncSummaryState,
  SyncedPhotoMetadata,
} from '../../types/fieldops';

/**
 * Inline evidence limits.
 *
 * Firebase Storage requires the Blaze (paid) plan, so photographs are carried inside the
 * `/photos/{photoId}` Firestore document instead. Firestore caps a document at 1 MiB, so the
 * Base64 payload must stay comfortably below that after surrounding metadata is added.
 */
export const MAX_INLINE_PHOTO_BASE64_CHARS = 1_100_000;
export const MAX_INLINE_PHOTO_DECODED_BYTES = 800_000;

/**
 * True when a photo's local source is a bundled sample asset rather than a real capture.
 * Sample paths (e.g. `/src/assets/images/...`) only resolve inside a Vite dev/build context and
 * must never be pushed to the cloud as if they were technician evidence.
 */
export function isBundledSamplePhotoSource(src: string): boolean {
  if (!src) return false;
  return src.startsWith('/src/assets/') || src.startsWith('/assets/images/');
}

/** Decoded byte length of a Base64 string, computed without allocating the decoded buffer. */
export function estimateBase64DecodedBytes(base64Data: string): number {
  const clean = base64Data.replace(/\s+/g, '');
  if (!clean) return 0;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.floor((clean.length * 3) / 4) - padding;
}

/**
 * Extracts the Base64 payload from a `data:` URL, or returns the input unchanged when it already
 * looks like raw Base64. Returns null for non-embeddable sources (e.g. a bundled asset path).
 */
export function extractInlinePhotoData(src: string | undefined): string | null {
  if (!src) return null;
  if (src.startsWith('data:')) {
    const match = src.match(/^data:image\/[a-zA-Z0-9+.-]+(;base64)?,(.*)$/s);
    if (!match || !match[1]) return null;
    return match[2] || null;
  }
  if (/^[A-Za-z0-9+/=\s]+$/.test(src) && src.length >= 32) {
    return src.replace(/\s+/g, '');
  }
  return null;
}

export function computePhotoSyncState(
  photos: Array<InspectionPhoto | SyncedPhotoMetadata>
): PhotoSyncSummaryState {
  if (!photos || photos.length === 0) return 'none';
  if (photos.some((p) => p.uploadState === 'failed')) return 'failed';
  if (
    photos.every(
      (p) =>
        p.uploadState === 'uploaded' &&
        Boolean(p.storagePath) &&
        Boolean(
          (p as SyncedPhotoMetadata).photoData ||
            (p.downloadUrl && p.downloadUrl.startsWith('https://'))
        )
    )
  ) {
    return 'synced';
  }
  return 'pending';
}

function extensionForMime(mimeType: string): string {
  if (mimeType === 'image/png') return 'png';
  if (mimeType === 'image/webp') return 'webp';
  return 'jpg';
}

/**
 * Prepares inspection photographs for cloud sync by embedding them in Firestore instead of
 * uploading to Firebase Storage (which requires the Blaze plan).
 *
 * Each photo gets a deterministic `storagePath` (the canonical key used by `firestore.rules`)
 * and its Base64 payload is validated against the 1 MiB Firestore document limit. Nothing here
 * touches the network, so this step cannot fail because a bucket is missing or misconfigured.
 */
export async function uploadInspectionPhotosToStorage(
  orgId: string,
  inspectionId: string,
  photos: InspectionPhoto[]
): Promise<{
  photos: InspectionPhoto[];
  photoSyncState: PhotoSyncSummaryState;
  uploadedCount: number;
  failedCount: number;
  /** Photos that are intentionally local-only (sample assets / oversize), not retryable failures. */
  localOnlyCount: number;
}> {
  if (photos.length === 0) {
    return {
      photos: [],
      photoSyncState: 'none',
      uploadedCount: 0,
      failedCount: 0,
      localOnlyCount: 0,
    };
  }

  let uploadedCount = 0;
  let failedCount = 0;
  let localOnlyCount = 0;
  const updatedPhotos: InspectionPhoto[] = [];

  for (const photo of photos) {
    const ext = extensionForMime(photo.mimeType || 'image/jpeg');
    const storagePath = `organisations/${orgId}/inspections/${inspectionId}/${photo.id}.${ext}`;

    if (photo.uploadState === 'uploaded' && photo.storagePath && photo.photoData) {
      updatedPhotos.push(photo);
      continue;
    }

    // A bundled sample asset is a demonstration placeholder, not technician evidence. Pushing it
    // to the cloud would store the wrong picture and misrepresent the inspection, so leave it
    // local-only instead of reporting a failure the technician cannot act on.
    if (photo.dataUrl && isBundledSamplePhotoSource(photo.dataUrl)) {
      localOnlyCount += 1;
      updatedPhotos.push({
        ...photo,
        uploadState: 'local_only',
        uploadError: undefined,
      });
      continue;
    }

    try {
      // Already-uploaded evidence that arrived from the cloud carries no local dataUrl: there is
      // nothing to prepare, and treating it as a failure would block the record forever.
      if (!photo.dataUrl) {
        const alreadySynced = Boolean(photo.storagePath) &&
          (Boolean(photo.photoData) || Boolean(photo.downloadUrl && photo.downloadUrl.startsWith('https://')));
        if (alreadySynced) {
          updatedPhotos.push({ ...photo, uploadState: 'uploaded', uploadError: undefined });
          continue;
        }
        throw new Error('Original local image data is unavailable on this device');
      }

      const inlineData = extractInlinePhotoData(photo.dataUrl);
      if (!inlineData) {
        throw new Error('Original local image data is unavailable on this device');
      }

      const decodedBytes = estimateBase64DecodedBytes(inlineData);
      if (decodedBytes > MAX_INLINE_PHOTO_DECODED_BYTES || inlineData.length > MAX_INLINE_PHOTO_BASE64_CHARS) {
        // Too large to embed: keep it local rather than failing the whole sync forever.
        localOnlyCount += 1;
        updatedPhotos.push({
          ...photo,
          uploadState: 'local_only',
          uploadError: `Photo exceeds the ${Math.round(
            MAX_INLINE_PHOTO_DECODED_BYTES / 1024
          )} KB inline sync limit and stays on this device.`,
        });
        continue;
      }

      uploadedCount += 1;
      updatedPhotos.push({
        ...photo,
        storagePath,
        downloadUrl: '',
        uploadState: 'uploaded',
        uploadError: undefined,
        photoData: inlineData,
        photoBytes: decodedBytes,
      });
    } catch (err) {
      // NEVER delete local photo dataUrl on failure; mark failed so the technician can retry
      failedCount += 1;
      const reason = err instanceof Error ? err.message : 'Photo could not be prepared for sync';
      updatedPhotos.push({
        ...photo,
        uploadState: 'failed',
        uploadError: reason.slice(0, 240),
      });
    }
  }

  return {
    photos: updatedPhotos,
    photoSyncState: computePhotoSyncState(updatedPhotos),
    uploadedCount,
    failedCount,
    localOnlyCount,
  };
}

/**
 * Verifies that every photo marked `uploaded` actually carries inline evidence.
 *
 * With inline storage there is no remote object to probe: the check is that the payload survived
 * preparation and is still within the Firestore document budget. Anything unverifiable is
 * downgraded to `failed` so `synced` is never claimed falsely.
 */
export async function verifyPhotoStorageObjects<
  T extends Pick<InspectionPhoto, 'id' | 'storagePath' | 'downloadUrl' | 'uploadState'> & {
    photoData?: string;
    photoBytes?: number;
  },
>(
  photos: T[],
  checkExists?: (photo: T) => Promise<boolean>
): Promise<{ photos: T[]; downgradedCount: number }> {
  if (!photos || photos.length === 0) {
    return { photos: [], downgradedCount: 0 };
  }
  let downgradedCount = 0;
  const verified: T[] = [];
  for (const photo of photos) {
    if (photo.uploadState !== 'uploaded' || !photo.storagePath) {
      verified.push(photo);
      continue;
    }
    try {
      const exists = checkExists
        ? await checkExists(photo)
        : Boolean(photo.photoData) || Boolean(photo.downloadUrl && photo.downloadUrl.startsWith('https://'));
      if (exists) {
        verified.push(photo);
      } else {
        downgradedCount += 1;
        verified.push({ ...photo, uploadState: 'failed' });
      }
    } catch {
      downgradedCount += 1;
      verified.push({ ...photo, uploadState: 'failed' });
    }
  }
  return { photos: verified, downgradedCount };
}

/**
 * Deleting evidence is a no-op for inline storage: the bytes live in the `/photos/{photoId}`
 * Firestore document, which the sync transaction already prunes. Kept as a stable seam so the
 * sync engine does not need to know which storage backend is active.
 */
export async function deletePhotoFromStorage(storagePath: string): Promise<void> {
  if (!storagePath) return;
}

