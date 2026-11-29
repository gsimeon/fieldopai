import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Camera,
  Loader2,
  RefreshCw,
  RotateCcw,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { useFieldOps } from '../../context/FieldOpsContext';
import { isValidEquipmentId } from '../../services/equipment/equipment-linking';
import type { EquipmentCategory, InspectionPhoto } from '../../types/fieldops';

interface QuickScanModalProps {
  onClose: () => void;
  onContinueToForm: (photo: InspectionPhoto) => void;
  onQuickSaved: (inspectionId: string) => void;
}

type CameraStage = 'initializing' | 'live' | 'error' | 'preview';

function compressDataUrlFromVideo(video: HTMLVideoElement): string {
  const maxDim = 1280;
  let width = video.videoWidth || 1280;
  let height = video.videoHeight || 720;
  if (width > maxDim || height > maxDim) {
    if (width >= height) {
      height = Math.round((height * maxDim) / width);
      width = maxDim;
    } else {
      width = Math.round((width * maxDim) / height);
      height = maxDim;
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Unable to initialize image capture canvas.');
  ctx.drawImage(video, 0, 0, width, height);
  return canvas.toDataURL('image/jpeg', 0.85);
}

function compressUploadedFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Selected file is not a valid image.'));
      img.onload = () => {
        const maxDim = 1280;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width >= height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function QuickScanModal({
  onClose,
  onContinueToForm,
  onQuickSaved,
}: QuickScanModalProps) {
  const { user, readiness, equipment, createInspection, notify } = useFieldOps();

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [stage, setStage] = useState<CameraStage>('initializing');
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [capturedDataUrl, setCapturedDataUrl] = useState<string | null>(null);
  const [caption, setCaption] = useState('Field equipment quick scan');
  const [selectedEquipmentId, setSelectedEquipmentId] = useState<string>(
    () => equipment[0]?.id || ''
  );
  const [quickSite, setQuickSite] = useState<string>(() => equipment[0]?.siteName || '');
  const [quickCategory, setQuickCategory] = useState<EquipmentCategory>(
    () => equipment[0]?.category || 'Inverter'
  );
  const [quickObservation, setQuickObservation] = useState('');
  const [savingQuick, setSavingQuick] = useState(false);

  useEffect(() => {
    if (!selectedEquipmentId && equipment.length > 0) {
      const first = equipment[0];
      setSelectedEquipmentId(first.id);
      setQuickCategory(first.category);
      if (!quickSite) setQuickSite(first.siteName);
    }
  }, [equipment, quickSite, selectedEquipmentId]);

  const handleSelectAsset = (equipmentId: string) => {
    setSelectedEquipmentId(equipmentId);
    const asset = equipment.find((item) => item.id === equipmentId);
    if (!asset) return;
    setQuickCategory(asset.category);
    setQuickSite(asset.siteName);
  };

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const startCamera = useCallback(
    async (preferredFacing: 'environment' | 'user') => {
      stopCamera();
      setStage('initializing');
      setCameraError(null);

      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        setCameraError(
          'Live browser camera API is unavailable in this environment. Use device camera capture or image upload below.'
        );
        setStage('error');
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: preferredFacing },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
        streamRef.current = stream;
        setStage('live');
        // Attach stream on next frame so video element is mounted
        requestAnimationFrame(() => {
          if (videoRef.current && streamRef.current) {
            videoRef.current.srcObject = streamRef.current;
            videoRef.current.play().catch(() => {});
          }
        });
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.name === 'NotAllowedError'
              ? 'Camera permission was denied. Allow camera access in your browser or use the device camera upload below.'
              : err.name === 'NotFoundError'
                ? 'No camera device was detected on this machine. Use the image capture upload below.'
                : `Unable to start live camera: ${err.message}`
            : 'Unable to access browser camera.';
        setCameraError(msg);
        setStage('error');
      }
    },
    [stopCamera]
  );

  useEffect(() => {
    startCamera(facingMode);
    return () => {
      stopCamera();
    };
  }, [facingMode, startCamera, stopCamera]);

  // Close on Escape key
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        stopCamera();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, stopCamera]);

  const handleCaptureFrame = () => {
    const video = videoRef.current;
    if (!video || video.readyState < 2) {
      notify('warning', 'Camera stream is still focusing. Try capturing again in a moment.');
      return;
    }
    try {
      const dataUrl = compressDataUrlFromVideo(video);
      stopCamera();
      setCapturedDataUrl(dataUrl);
      setStage('preview');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to capture camera frame.');
    }
  };

  const handleFallbackFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressUploadedFile(file);
      stopCamera();
      setCapturedDataUrl(dataUrl);
      if (file.name) {
        setCaption(file.name.replace(/\.[^.]+$/, ''));
      }
      setStage('preview');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not load image.');
    } finally {
      e.target.value = '';
    }
  };

  const handleRetake = () => {
    setCapturedDataUrl(null);
    startCamera(facingMode);
  };

  const buildPhotoObject = (): InspectionPhoto => ({
    id: `ph_scan_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    dataUrl: capturedDataUrl!,
    mimeType: 'image/jpeg',
    caption: caption.trim() || 'Quick Scan field capture',
    capturedAt: new Date().toISOString(),
  });

  const handleContinueToFullForm = () => {
    if (!capturedDataUrl) return;
    stopCamera();
    onContinueToForm(buildPhotoObject());
  };

  const handleInstantSaveAndAnalyse = async () => {
    if (!capturedDataUrl) return;
    const cleanEquipmentId = selectedEquipmentId.trim();
    if (!isValidEquipmentId(cleanEquipmentId)) {
      notify(
        'error',
        'Select a registered equipment asset first, or open Full Inspection Form to register a new unit.'
      );
      return;
    }
    const selectedAsset = equipment.find((item) => item.id === cleanEquipmentId);
    setSavingQuick(true);
    try {
      const photo = buildPhotoObject();
      const today = new Date().toISOString().slice(0, 10);
      const created = await createInspection({
        orgName: user.orgName,
        customerName:
          selectedAsset?.customerName || quickSite.trim() || 'Field Quick Scan Site',
        siteName: quickSite.trim() || selectedAsset?.siteName || 'Rapid Field Capture',
        siteLocation: selectedAsset?.siteLocation || '',
        inspectionDate: today,
        assignedTechnician: user.displayName,
        equipmentId: cleanEquipmentId,
        equipmentCategory: selectedAsset?.category || quickCategory,
        manufacturer: selectedAsset?.manufacturer || '',
        model: selectedAsset?.model || '',
        serialNumber: selectedAsset?.serialNumber || '',
        installationDate: selectedAsset?.installationDate || '',
        problemDescription:
          quickObservation.trim() ||
          `Visual quick scan captured on ${today}. Review attached photograph and log electrical measurements.`,
        dateFirstObserved: today,
        operatingConditions: '',
        errorCodes: '',
        observedSymptoms: quickObservation.trim(),
        measurements: '',
        actionsPerformed: 'Captured photographic evidence via Quick Scan.',
        additionalNotes: readiness.effectiveOnline
          ? 'Created from Dashboard Quick Scan.'
          : 'Created offline from Dashboard Quick Scan; preserved in IndexedDB.',
        photos: [photo],
        status: 'draft',
      });
      stopCamera();
      notify(
        'success',
        `Quick Scan saved as ${created.reference}. Opening AI Assistant for immediate triage.`
      );
      onQuickSaved(created.id);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save Quick Scan draft.');
    } finally {
      setSavingQuick(false);
    }
  };

  const handleClose = () => {
    stopCamera();
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="quick-scan-title"
    >
      <div className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full overflow-hidden flex flex-col max-h-[92vh]">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Camera className="w-4 h-4 text-[#2563EB] shrink-0" />
            <div>
              <h2 id="quick-scan-title" className="text-base font-semibold text-slate-900">
                Quick Scan — Field Camera Capture
              </h2>
              <p className="text-xs text-slate-500">
                Capture inverter displays, wiring faults, or nameplate serials directly into an
                inspection
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close Quick Scan"
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto space-y-5">
          {/* Camera Stage: Initializing / Live / Error */}
          {stage !== 'preview' && (
            <div className="space-y-4">
              <div className="relative aspect-[16/10] bg-slate-900 rounded-lg overflow-hidden border border-slate-200 flex items-center justify-center">
                {stage === 'initializing' && (
                  <div className="text-center text-slate-200 space-y-2 p-6">
                    <Loader2 className="w-6 h-6 animate-spin mx-auto text-blue-400" />
                    <p className="text-sm font-medium">Starting field camera...</p>
                    <p className="text-xs text-slate-400">
                      Grant browser camera permission if prompted
                    </p>
                  </div>
                )}

                {stage === 'live' && (
                  <>
                    <video
                      ref={videoRef}
                      autoPlay
                      playsInline
                      muted
                      className="w-full h-full object-cover"
                    />
                    {/* Crisp optical alignment reticle */}
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-6 border border-white/30 rounded-md"
                    />
                    <div className="absolute top-3 right-3">
                      <button
                        type="button"
                        onClick={() =>
                          setFacingMode((prev) =>
                            prev === 'environment' ? 'user' : 'environment'
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900/75 hover:bg-slate-900 rounded-lg border border-white/15 whitespace-nowrap"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Switch Camera
                      </button>
                    </div>
                  </>
                )}

                {stage === 'error' && (
                  <div className="text-center max-w-md p-6 space-y-3">
                    <AlertTriangle className="w-6 h-6 text-amber-400 mx-auto" />
                    <p className="text-sm font-semibold text-white">
                      Live Camera Stream Unavailable
                    </p>
                    <p className="text-xs text-slate-300 leading-relaxed">{cameraError}</p>
                    <div className="pt-1 flex flex-wrap items-center justify-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => startCamera(facingMode)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-700 hover:bg-slate-600 rounded-lg whitespace-nowrap"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Retry Camera
                      </button>
                      <label className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg cursor-pointer whitespace-nowrap">
                        <Upload className="w-3.5 h-3.5" />
                        Capture / Upload Photo
                        <input
                          type="file"
                          accept="image/*"
                          capture="environment"
                          onChange={handleFallbackFileChange}
                          className="hidden"
                        />
                      </label>
                    </div>
                  </div>
                )}
              </div>

              {/* Capture Actions Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer whitespace-nowrap">
                  <Upload className="w-3.5 h-3.5 text-slate-500" />
                  Upload from Device
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={handleFallbackFileChange}
                    className="hidden"
                  />
                </label>

                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={handleClose}
                    className="px-3.5 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={stage !== 'live'}
                    onClick={handleCaptureFrame}
                    className="inline-flex items-center gap-2 px-5 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <Camera className="w-4 h-4" />
                    Capture Photo
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Review & Dispatch Stage */}
          {stage === 'preview' && capturedDataUrl && (
            <div className="space-y-4">
              <div className="aspect-[16/10] bg-slate-100 rounded-lg overflow-hidden border border-slate-200">
                <img
                  src={capturedDataUrl}
                  alt={caption || 'Captured inspection image'}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-contain bg-slate-900"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1 sm:col-span-2">
                  <span className="text-xs font-semibold text-slate-800">
                    Registered Equipment Asset *
                  </span>
                  {equipment.length > 0 ? (
                    <select
                      value={selectedEquipmentId}
                      onChange={(e) => handleSelectAsset(e.target.value)}
                      required
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white text-slate-900"
                    >
                      <option value="">Select a registered solar asset (required)...</option>
                      {equipment.map((asset) => (
                        <option key={asset.id} value={asset.id}>
                          {asset.category} — {asset.manufacturer} {asset.model} · S/N{' '}
                          {asset.serialNumber || 'Unlogged'} ({asset.siteName})
                        </option>
                      ))}
                    </select>
                  ) : (
                    <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                      No equipment registered yet. Click <strong>Full Inspection Form</strong> below
                      to register the unit and attach this photograph.
                    </p>
                  )}
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Photo Caption</span>
                  <input
                    type="text"
                    value={caption}
                    onChange={(e) => setCaption(e.target.value)}
                    placeholder="e.g. Inverter fault screen F04"
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Equipment Category</span>
                  <select
                    value={quickCategory}
                    onChange={(e) => setQuickCategory(e.target.value as EquipmentCategory)}
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="Inverter">Inverter</option>
                    <option value="Battery Bank">Battery Bank</option>
                    <option value="PV Array">PV Array</option>
                    <option value="Charge Controller">Charge Controller</option>
                    <option value="Distribution Board">Distribution Board</option>
                    <option value="Other">Other</option>
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">
                    Site / Customer (optional override)
                  </span>
                  <input
                    type="text"
                    value={quickSite}
                    onChange={(e) => setQuickSite(e.target.value)}
                    placeholder="e.g. Lekki Block B Inverter Room"
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">
                    Quick Field Note (optional)
                  </span>
                  <input
                    type="text"
                    value={quickObservation}
                    onChange={(e) => setQuickObservation(e.target.value)}
                    placeholder="e.g. Trips after 20 min, low voltage indicator"
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                  />
                </label>
              </div>

              <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={handleRetake}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Retake
                </button>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={handleContinueToFullForm}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg whitespace-nowrap"
                  >
                    Full Inspection Form
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={savingQuick || !isValidEquipmentId(selectedEquipmentId)}
                    onClick={handleInstantSaveAndAnalyse}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 rounded-lg whitespace-nowrap"
                  >
                    <Zap className="w-3.5 h-3.5" />
                    {savingQuick ? 'Saving...' : 'Save Draft & Open AI'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
