import { deleteObject, getDownloadURL, getMetadata, ref, uploadBytes, uploadString } from 'firebase/storage';
import { storage } from '../firebase/client';
import type {
  InspectionPhoto,
  PhotoSyncSummaryState,
  SyncedPhotoMetadata,
} from '../../types/fieldops';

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
        Boolean(p.downloadUrl && p.downloadUrl.startsWith('https://'))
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

export async function uploadInspectionPhotosToStorage(
  orgId: string,
  inspectionId: string,
  photos: InspectionPhoto[]
): Promise<{
  photos: InspectionPhoto[];
  photoSyncState: PhotoSyncSummaryState;
  uploadedCount: number;
  failedCount: number;
}> {
  if (photos.length === 0) {
    return { photos: [], photoSyncState: 'none', uploadedCount: 0, failedCount: 0 };
  }

  let uploadedCount = 0;
  let failedCount = 0;
  const updatedPhotos: InspectionPhoto[] = [];

  for (const photo of photos) {
    if (photo.uploadState === 'uploaded' && photo.storagePath && photo.downloadUrl) {
      updatedPhotos.push(photo);
      continue;
    }

    const ext = extensionForMime(photo.mimeType || 'image/jpeg');
    const storagePath = `organisations/${orgId}/inspections/${inspectionId}/${photo.id}.${ext}`;
    const storageRef = ref(storage, storagePath);

    try {
      if (!photo.dataUrl) {
        throw new Error('Original local image data is unavailable on this device');
      }
      if (photo.dataUrl.startsWith('data:')) {
        await uploadString(storageRef, photo.dataUrl, 'data_url', {
          contentType: photo.mimeType || 'image/jpeg',
          customMetadata: {
            inspectionId,
            orgId,
            caption: (photo.caption || '').slice(0, 180),
          },
        });
      } else {
        // Static asset path (e.g. /src/assets/images/...) -> fetch blob and upload
        const response = await fetch(photo.dataUrl);
        if (!response.ok) {
          throw new Error(`Unable to read local photo asset (${response.status})`);
        }
        const blob = await response.blob();
        await uploadBytes(storageRef, blob, {
          contentType: blob.type || photo.mimeType || 'image/jpeg',
          customMetadata: {
            inspectionId,
            orgId,
            caption: (photo.caption || '').slice(0, 180),
          },
        });
      }

      const downloadUrl = await getDownloadURL(storageRef);
      uploadedCount += 1;
      updatedPhotos.push({
        ...photo,
        storagePath,
        downloadUrl,
        uploadState: 'uploaded',
        uploadError: undefined,
      });
    } catch (err) {
      // NEVER delete local photo dataUrl on upload failure; mark failed for retry
      failedCount += 1;
      const reason = err instanceof Error ? err.message : 'Firebase Storage upload failed';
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
  };
}

/**
 * Verifies that every photo marked `uploaded` actually has a corresponding object in Firebase Storage.
 * If an object is missing or unreachable, downgrades that photo to `failed` so `synced` is never claimed falsely.
 */
export async function verifyPhotoStorageObjects<
  T extends Pick<InspectionPhoto, 'id' | 'storagePath' | 'downloadUrl' | 'uploadState'>,
>(
  photos: T[],
  checkExists: (storagePath: string) => Promise<boolean> = async (storagePath) => {
    await getMetadata(ref(storage, storagePath));
    return true;
  }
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
      const exists = await checkExists(photo.storagePath);
      if (exists) {
        verified.push(photo);
      } else {
        downgradedCount += 1;
        verified.push({
          ...photo,
          uploadState: 'failed',
        });
      }
    } catch {
      downgradedCount += 1;
      verified.push({
        ...photo,
        uploadState: 'failed',
      });
    }
  }
  return { photos: verified, downgradedCount };
}

/**
 * Deletes a photo object from Firebase Storage idempotently (ignores storage/object-not-found).
 */
export async function deletePhotoFromStorage(storagePath: string): Promise<void> {
  if (!storagePath || !storage) return;
  try {
    await deleteObject(ref(storage, storagePath));
  } catch (err) {
    const code = (err as { code?: string } | null)?.code || '';
    if (code === 'storage/object-not-found') return;
    throw err;
  }
}
