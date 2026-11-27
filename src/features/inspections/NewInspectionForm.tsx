import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Camera, HardDrive, ImagePlus, RotateCcw, Save, Trash2 } from 'lucide-react';
import { useFieldOps } from '../../context/FieldOpsContext';
import type { EquipmentCategory, InspectionPhoto } from '../../types/fieldops';
import { useOfflineInspectionDraft } from '../../hooks/useOfflineInspectionPersistence';

interface NewInspectionFormProps {
  initialPhotos?: InspectionPhoto[];
  onCancel: () => void;
  onCreated: (inspectionId: string) => void;
}

const CATEGORIES: EquipmentCategory[] = [
  'Inverter',
  'Battery Bank',
  'PV Array',
  'Charge Controller',
  'Distribution Board',
  'Other',
];

const SAMPLE_SOLAR_PHOTOS = [
  {
    label: 'Hybrid Inverter & Combiner Box',
    url: '/src/assets/images/solar_inverter_fault_1795805231784.jpg',
    caption: '10kW hybrid inverter wall assembly with DC combiner and AC breaker panel',
  },
  {
    label: '48V LiFePO4 Battery Rack',
    url: '/src/assets/images/battery_bank_inspection_1795805234481.jpg',
    caption: 'Rack-mounted 48V 100Ah LiFePO4 battery bank and DC busbar terminals',
  },
  {
    label: 'Rooftop Solar PV Array',
    url: '/src/assets/images/rooftop_pv_array_1795805231487.jpg',
    caption: 'Commercial monocrystalline rooftop PV array and DC string combiner box',
  },
];

function compressImageFile(file: File): Promise<{ dataUrl: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read selected image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Selected file is not a valid image.'));
      img.onload = () => {
        const maxDim = 1024;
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
          resolve({ dataUrl: String(reader.result), mimeType: file.type || 'image/jpeg' });
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        resolve({ dataUrl, mimeType: 'image/jpeg' });
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function NewInspectionForm({
  initialPhotos,
  onCancel,
  onCreated,
}: NewInspectionFormProps) {
  const { user, readiness, createInspection, notify } = useFieldOps();

  const today = new Date().toISOString().slice(0, 10);
  const [customerName, setCustomerName] = useState('');
  const [siteName, setSiteName] = useState('');
  const [siteLocation, setSiteLocation] = useState('');
  const [inspectionDate, setInspectionDate] = useState(today);
  const [assignedTechnician, setAssignedTechnician] = useState(user.displayName);

  const [equipmentCategory, setEquipmentCategory] = useState<EquipmentCategory>('Inverter');
  const [manufacturer, setManufacturer] = useState('');
  const [model, setModel] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const [installationDate, setInstallationDate] = useState('');

  const [problemDescription, setProblemDescription] = useState('');
  const [dateFirstObserved, setDateFirstObserved] = useState(today);
  const [operatingConditions, setOperatingConditions] = useState('');
  const [errorCodes, setErrorCodes] = useState('');

  const [observedSymptoms, setObservedSymptoms] = useState('');
  const [measurements, setMeasurements] = useState('');
  const [actionsPerformed, setActionsPerformed] = useState('');
  const [additionalNotes, setAdditionalNotes] = useState('');

  const [photos, setPhotos] = useState<InspectionPhoto[]>(() => initialPhotos ?? []);
  const [saving, setSaving] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [restoredFromDisk, setRestoredFromDisk] = useState(false);

  const {
    restoredDraft,
    draftLoaded,
    lastDraftSavedAt,
    saveDraft,
    clearDraft,
  } = useOfflineInspectionDraft();

  const appliedRestoreRef = useRef(false);

  // Restore any interrupted offline draft from IndexedDB after browser restart
  useEffect(() => {
    if (!draftLoaded || appliedRestoreRef.current) return;
    appliedRestoreRef.current = true;
    if (!restoredDraft) return;
    setCustomerName(restoredDraft.customerName || '');
    setSiteName(restoredDraft.siteName || '');
    setSiteLocation(restoredDraft.siteLocation || '');
    if (restoredDraft.inspectionDate) setInspectionDate(restoredDraft.inspectionDate);
    if (restoredDraft.assignedTechnician) setAssignedTechnician(restoredDraft.assignedTechnician);
    if (restoredDraft.equipmentCategory) setEquipmentCategory(restoredDraft.equipmentCategory);
    setManufacturer(restoredDraft.manufacturer || '');
    setModel(restoredDraft.model || '');
    setSerialNumber(restoredDraft.serialNumber || '');
    setInstallationDate(restoredDraft.installationDate || '');
    setProblemDescription(restoredDraft.problemDescription || '');
    if (restoredDraft.dateFirstObserved) setDateFirstObserved(restoredDraft.dateFirstObserved);
    setOperatingConditions(restoredDraft.operatingConditions || '');
    setErrorCodes(restoredDraft.errorCodes || '');
    setObservedSymptoms(restoredDraft.observedSymptoms || '');
    setMeasurements(restoredDraft.measurements || '');
    setActionsPerformed(restoredDraft.actionsPerformed || '');
    setAdditionalNotes(restoredDraft.additionalNotes || '');
    if (initialPhotos && initialPhotos.length > 0) {
      const merged = [...initialPhotos, ...(restoredDraft.photos || [])];
      const deduped = Array.from(new Map(merged.map((p) => [p.id, p])).values()).slice(0, 6);
      setPhotos(deduped);
    } else if (restoredDraft.photos?.length) {
      setPhotos(restoredDraft.photos);
    }
    setRestoredFromDisk(true);
  }, [draftLoaded, initialPhotos, restoredDraft]);

  // Debounced auto-save to IndexedDB so in-progress offline edits survive browser restarts
  useEffect(() => {
    if (!draftLoaded) return;
    const hasContent =
      Boolean(customerName.trim()) ||
      Boolean(siteName.trim()) ||
      Boolean(problemDescription.trim()) ||
      Boolean(observedSymptoms.trim()) ||
      Boolean(measurements.trim()) ||
      photos.length > 0;
    if (!hasContent) return;

    const timer = window.setTimeout(() => {
      saveDraft({
        customerName,
        siteName,
        siteLocation,
        inspectionDate,
        assignedTechnician,
        equipmentCategory,
        manufacturer,
        model,
        serialNumber,
        installationDate,
        problemDescription,
        dateFirstObserved,
        operatingConditions,
        errorCodes,
        observedSymptoms,
        measurements,
        actionsPerformed,
        additionalNotes,
        photos,
      }).catch(() => {});
    }, 450);

    return () => window.clearTimeout(timer);
  }, [
    draftLoaded,
    customerName,
    siteName,
    siteLocation,
    inspectionDate,
    assignedTechnician,
    equipmentCategory,
    manufacturer,
    model,
    serialNumber,
    installationDate,
    problemDescription,
    dateFirstObserved,
    operatingConditions,
    errorCodes,
    observedSymptoms,
    measurements,
    actionsPerformed,
    additionalNotes,
    photos,
    saveDraft,
  ]);

  const handleDiscardDraft = async () => {
    await clearDraft();
    setCustomerName('');
    setSiteName('');
    setSiteLocation('');
    setManufacturer('');
    setModel('');
    setSerialNumber('');
    setInstallationDate('');
    setProblemDescription('');
    setOperatingConditions('');
    setErrorCodes('');
    setObservedSymptoms('');
    setMeasurements('');
    setActionsPerformed('');
    setAdditionalNotes('');
    setPhotos([]);
    setRestoredFromDisk(false);
    notify('info', 'Local offline draft cleared.');
  };

  const loadSampleScenario = () => {
    setCustomerName('Ikeja Solar Cold-Storage Ltd');
    setSiteName('Main Generator & Inverter Bay');
    setSiteLocation('Oba Akran Avenue, Ikeja, Lagos, Nigeria');
    setEquipmentCategory('Inverter');
    setManufacturer('Deye / Hybrid Series');
    setModel('SUN-12K-SG04LP3-EU');
    setSerialNumber('DY-2025-44109');
    setInstallationDate('2025-01-18');
    setProblemDescription(
      'The inverter keeps shutting down after approximately 20 minutes. Battery indicator is showing low voltage under moderate commercial load.'
    );
    setOperatingConditions('Afternoon ambient 37°C, PV generation ~6.1 kW, grid utility absent.');
    setErrorCodes('F13 / DC-LOW-TRIP');
    setObservedSymptoms(
      'Fan ramps to high speed within 10 minutes of restart; battery icon flashes red prior to trip. Technician has not yet recorded battery terminal voltage under load.'
    );
    setMeasurements('No-load inverter DC reading: 49.4V; AC load ~5.8 kW before trip.');
    setActionsPerformed('Verified AC output breaker closed and inspected enclosure airflow clearances.');
    setAdditionalNotes('Captured offline at remote site with zero cellular signal.');
    setPhotos([
      {
        id: `ph_${Date.now()}`,
        dataUrl: SAMPLE_SOLAR_PHOTOS[0].url,
        mimeType: 'image/jpeg',
        caption: SAMPLE_SOLAR_PHOTOS[0].caption,
        capturedAt: new Date().toISOString(),
      },
    ]);
    setValidationError(null);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    try {
      const added: InspectionPhoto[] = [];
      for (const file of files.slice(0, 4)) {
        const compressed = await compressImageFile(file);
        added.push({
          id: `ph_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          dataUrl: compressed.dataUrl,
          mimeType: compressed.mimeType,
          caption: file.name.replace(/\.[^.]+$/, ''),
          capturedAt: new Date().toISOString(),
        });
      }
      setPhotos((prev) => [...prev, ...added].slice(0, 6));
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to process uploaded photograph.');
    } finally {
      e.target.value = '';
    }
  };

  const handleAddSamplePhoto = (sample: (typeof SAMPLE_SOLAR_PHOTOS)[number]) => {
    setPhotos((prev) => [
      ...prev.slice(0, 5),
      {
        id: `ph_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        dataUrl: sample.url,
        mimeType: 'image/jpeg',
        caption: sample.caption,
        capturedAt: new Date().toISOString(),
      },
    ]);
  };

  const handleSave = async (status: 'draft' | 'submitted') => {
    if (!customerName.trim() || !siteName.trim() || !problemDescription.trim()) {
      setValidationError(
        'Customer name, site name, and reported problem description are required before saving.'
      );
      return;
    }
    setValidationError(null);
    setSaving(true);
    try {
      const created = await createInspection({
        orgName: user.orgName,
        customerName: customerName.trim(),
        siteName: siteName.trim(),
        siteLocation: siteLocation.trim(),
        inspectionDate,
        assignedTechnician: assignedTechnician.trim() || user.displayName,
        equipmentCategory,
        manufacturer: manufacturer.trim(),
        model: model.trim(),
        serialNumber: serialNumber.trim(),
        installationDate,
        problemDescription: problemDescription.trim(),
        dateFirstObserved,
        operatingConditions: operatingConditions.trim(),
        errorCodes: errorCodes.trim(),
        observedSymptoms: observedSymptoms.trim(),
        measurements: measurements.trim(),
        actionsPerformed: actionsPerformed.trim(),
        additionalNotes: additionalNotes.trim(),
        photos,
        status,
      });

      await clearDraft();

      notify(
        'success',
        readiness.effectiveOnline
          ? `Inspection ${created.reference} saved locally and queued for cloud synchronisation.`
          : `Inspection ${created.reference} saved offline to this device (IndexedDB) and queued for Firestore sync.`
      );
      onCreated(created.id);
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : 'Failed to save inspection locally.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-4xl space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 mb-2"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Inspections
          </button>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            New Field Inspection
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Structured capture works completely offline. Records are persisted immediately in IndexedDB.
          </p>
        </div>

        <button
          type="button"
          onClick={loadSampleScenario}
          className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-[#0F766E] bg-teal-50 hover:bg-teal-100 rounded-lg transition-colors whitespace-nowrap self-start sm:self-end"
        >
          Fill Solar Demo Scenario
        </button>
      </div>

      {lastDraftSavedAt && (
        <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
          <div className="flex items-center gap-2">
            <HardDrive className="w-3.5 h-3.5 text-[#0F766E] shrink-0" />
            <span>
              {restoredFromDisk
                ? 'Restored in-progress draft from IndexedDB.'
                : 'Auto-saved in-progress draft to IndexedDB.'}{' '}
              <span className="font-mono tabular-nums text-slate-500">
                ({new Date(lastDraftSavedAt).toLocaleTimeString()})
              </span>
            </span>
          </div>
          <button
            type="button"
            onClick={handleDiscardDraft}
            className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-red-700 whitespace-nowrap"
          >
            <RotateCcw className="w-3 h-3" />
            Discard Draft
          </button>
        </div>
      )}

      {validationError && (
        <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-sm text-red-800">
          {validationError}
        </div>
      )}

      {/* Section 1 — Site Information */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">1. Site Information</h2>
          <p className="text-xs text-slate-500 mt-0.5">Customer facility and assigned technician details</p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Customer Name *</span>
            <input
              type="text"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="e.g. Lekki Cold-Chain Logistics Hub"
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Site Name *</span>
            <input
              type="text"
              value={siteName}
              onChange={(e) => setSiteName(e.target.value)}
              placeholder="e.g. Block B Inverter Room"
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </label>
          <label className="block space-y-1.5 md:col-span-2">
            <span className="text-xs font-medium text-slate-700">Site Location</span>
            <input
              type="text"
              value={siteLocation}
              onChange={(e) => setSiteLocation(e.target.value)}
              placeholder="Address, industrial estate, or GPS coordinates"
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Inspection Date</span>
            <input
              type="date"
              value={inspectionDate}
              onChange={(e) => setInspectionDate(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Assigned Technician</span>
            <input
              type="text"
              value={assignedTechnician}
              onChange={(e) => setAssignedTechnician(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </label>
        </div>
      </section>

      {/* Section 2 — Equipment Information */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">2. Equipment Information</h2>
          <p className="text-xs text-slate-500 mt-0.5">Nameplate specifications and asset serial tracking</p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Equipment Category</span>
            <select
              value={equipmentCategory}
              onChange={(e) => setEquipmentCategory(e.target.value as EquipmentCategory)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
            >
              {CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Manufacturer</span>
            <input
              type="text"
              value={manufacturer}
              onChange={(e) => setManufacturer(e.target.value)}
              placeholder="e.g. SolarEdge, Victron, Deye, Felicity"
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Model</span>
            <input
              type="text"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="e.g. SE10K-RWB48 Hybrid 10kW"
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Serial Number</span>
            <input
              type="text"
              value={serialNumber}
              onChange={(e) => setSerialNumber(e.target.value)}
              placeholder="Nameplate S/N"
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Installation Date (if known)</span>
            <input
              type="date"
              value={installationDate}
              onChange={(e) => setInstallationDate(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono"
            />
          </label>
        </div>
      </section>

      {/* Section 3 — Reported Problem */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">3. Reported Problem</h2>
          <p className="text-xs text-slate-500 mt-0.5">Fault behavior reported by the site operator</p>
        </div>
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-700">Problem Description *</span>
          <textarea
            rows={3}
            value={problemDescription}
            onChange={(e) => setProblemDescription(e.target.value)}
            placeholder="Describe the fault, timing, and load behavior..."
            className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
          />
        </label>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Date First Observed</span>
            <input
              type="date"
              value={dateFirstObserved}
              onChange={(e) => setDateFirstObserved(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Error Codes</span>
            <input
              type="text"
              value={errorCodes}
              onChange={(e) => setErrorCodes(e.target.value)}
              placeholder="e.g. F04-DC-LOW"
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Operating Conditions</span>
            <input
              type="text"
              value={operatingConditions}
              onChange={(e) => setOperatingConditions(e.target.value)}
              placeholder="Ambient temp, load kW, weather"
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </label>
        </div>
      </section>

      {/* Section 4 — Technician Observations */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">4. Technician Observations</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Preserved verbatim as primary field evidence separate from AI recommendations
          </p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Observed Symptoms</span>
            <textarea
              rows={3}
              value={observedSymptoms}
              onChange={(e) => setObservedSymptoms(e.target.value)}
              placeholder="Visual, thermal, or audible indicators observed on site..."
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Measurements</span>
            <textarea
              rows={3}
              value={measurements}
              onChange={(e) => setMeasurements(e.target.value)}
              placeholder="DC/AC voltage, current, irradiance, enclosure temperature..."
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Actions Already Performed</span>
            <textarea
              rows={2}
              value={actionsPerformed}
              onChange={(e) => setActionsPerformed(e.target.value)}
              placeholder="Safe isolation checks, vent cleaning, breaker verification..."
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Additional Notes</span>
            <textarea
              rows={2}
              value={additionalNotes}
              onChange={(e) => setAdditionalNotes(e.target.value)}
              placeholder="Connectivity notes, customer constraints, follow-up access..."
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </label>
        </div>
      </section>

      {/* Section 5 — Photographic Evidence */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">5. Photographic Evidence</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Compressed and stored locally in IndexedDB; analysed by Cloud Gemini multimodal vision
            </p>
          </div>
          <label className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer whitespace-nowrap">
            <Camera className="w-4 h-4 text-[#2563EB]" />
            Upload Photograph
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              onChange={handleFileUpload}
              className="hidden"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
          <span>Or attach sample site photo:</span>
          {SAMPLE_SOLAR_PHOTOS.map((sample) => (
            <button
              key={sample.label}
              type="button"
              onClick={() => handleAddSamplePhoto(sample)}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors"
            >
              <ImagePlus className="w-3 h-3" />
              {sample.label}
            </button>
          ))}
        </div>

        {photos.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 pt-2">
            {photos.map((photo) => (
              <div
                key={photo.id}
                className="border border-slate-200 rounded-lg overflow-hidden bg-slate-50"
              >
                <div className="aspect-[4/3] bg-slate-100 overflow-hidden">
                  <img
                    src={photo.dataUrl}
                    alt={photo.caption || 'Inspection photograph'}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="p-2.5 flex items-center gap-2 bg-white border-t border-slate-200">
                  <input
                    type="text"
                    value={photo.caption}
                    onChange={(e) =>
                      setPhotos((prev) =>
                        prev.map((p) => (p.id === photo.id ? { ...p, caption: e.target.value } : p))
                      )
                    }
                    placeholder="Photo caption..."
                    className="flex-1 min-w-0 text-xs px-2 py-1 border border-slate-200 rounded"
                  />
                  <button
                    type="button"
                    onClick={() => setPhotos((prev) => prev.filter((p) => p.id !== photo.id))}
                    aria-label="Remove photograph"
                    className="p-1.5 text-slate-400 hover:text-red-600"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Section 6 — Save and Analyse */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-2.5 text-xs text-slate-600">
          <HardDrive className="w-4 h-4 text-[#0F766E] shrink-0" />
          <span>
            {readiness.effectiveOnline
              ? 'Saves immediately to local device storage and queues Cloud Firestore sync.'
              : 'Offline Mode: saves safely on this device without internet connectivity.'}
          </span>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            disabled={saving}
            onClick={() => handleSave('draft')}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg transition-colors whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            Save Draft
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => handleSave('submitted')}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap"
          >
            Save &amp; Open AI Assistant
          </button>
        </div>
      </section>
    </div>
  );
}
