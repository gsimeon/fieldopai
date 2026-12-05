import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  HardDrive,
  ImagePlus,
  Plus,
  RotateCcw,
  Save,
  SunMedium,
  Trash2,
  X,
} from 'lucide-react';
import { useFieldOps } from '../../context/FieldOpsContext';
import { isValidEquipmentId } from '../../services/equipment/equipment-linking';
import { validateStructuredMeasurements } from '../../services/sync/sync-engine';
import { localStore } from '../../services/storage/indexeddb';
import type { EquipmentCategory, InspectionPhoto } from '../../types/fieldops';
import {
  INSPECTION_DRAFT_KEY,
  useOfflineInspectionDraft,
} from '../../hooks/useOfflineInspectionPersistence';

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

const STEPS = [
  { id: 0, shortLabel: 'Site & Asset', title: 'Site & Equipment' },
  { id: 1, shortLabel: 'Observations', title: 'Reported Problem & Symptoms' },
  { id: 2, shortLabel: 'Measurements', title: 'Electrical Measurements & Notes' },
  { id: 3, shortLabel: 'Photographs', title: 'Photographic Evidence' },
  { id: 4, shortLabel: 'Review', title: 'Review & Save' },
] as const;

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
  const { user, readiness, equipment, addEquipment, createInspection, notify } = useFieldOps();

  const today = new Date().toISOString().slice(0, 10);
  const [step, setStep] = useState<number>(0);
  const [selectedEquipmentId, setSelectedEquipmentId] = useState<string>('');
  const [showQuickRegisterAsset, setShowQuickRegisterAsset] = useState(false);
  const [newAssetCategory, setNewAssetCategory] = useState<EquipmentCategory>('Inverter');
  const [newAssetManufacturer, setNewAssetManufacturer] = useState('');
  const [newAssetModel, setNewAssetModel] = useState('');
  const [newAssetSerial, setNewAssetSerial] = useState('');
  const [newAssetCustomer, setNewAssetCustomer] = useState('');
  const [newAssetSite, setNewAssetSite] = useState('');
  const [newAssetLocation, setNewAssetLocation] = useState('');
  const [registeringAsset, setRegisteringAsset] = useState(false);
  const [quickRegisterError, setQuickRegisterError] = useState<string | null>(null);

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
  const [structuredReadings, setStructuredReadings] = useState<Record<string, string>>({
    batteryVoltage: '',
    pvVoltage: '',
    acVoltage: '',
    batteryCurrent: '',
    ambientTemp: '',
    acLoad: '',
  });
  const [measurementPoint, setMeasurementPoint] = useState('');
  const [measurementCondition, setMeasurementCondition] = useState('');
  const [isDemoData, setIsDemoData] = useState(false);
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
    markDraftCleared,
  } = useOfflineInspectionDraft();

  const appliedRestoreRef = useRef(false);
  // Latches once a save starts so the debounced autosave can never re-create the draft row
  // that the save just committed away.
  const saveStartedRef = useRef(false);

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
    if (restoredDraft.equipmentId) setSelectedEquipmentId(restoredDraft.equipmentId);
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
    setMeasurementPoint(restoredDraft.measurementPoint || '');
    setMeasurementCondition(restoredDraft.measurementCondition || '');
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
    if (!draftLoaded || saveStartedRef.current) return;
    const hasContent =
      Boolean(selectedEquipmentId.trim()) ||
      Boolean(customerName.trim()) ||
      Boolean(siteName.trim()) ||
      Boolean(problemDescription.trim()) ||
      Boolean(observedSymptoms.trim()) ||
      Boolean(measurements.trim()) ||
      photos.length > 0;
    if (!hasContent) return;

    const timer = window.setTimeout(() => {
      if (saveStartedRef.current) return;
      saveDraft({
        customerName,
        siteName,
        siteLocation,
        inspectionDate,
        assignedTechnician,
        equipmentId: selectedEquipmentId.trim(),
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
        measurementPoint,
        measurementCondition,
        actionsPerformed,
        additionalNotes,
        // Photo data URLs are intentionally excluded: they are megabytes of base64 and the
        // record itself already persists them, so drafting them on every keystroke is waste.
      }).catch(() => {});
    }, 450);

    return () => window.clearTimeout(timer);
  }, [
    draftLoaded,
    selectedEquipmentId,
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
    measurementPoint,
    measurementCondition,
    actionsPerformed,
    additionalNotes,
    photos.length,
    saveDraft,
  ]);

  const handleSelectRegisteredEquipment = (equipmentId: string) => {
    setSelectedEquipmentId(equipmentId);
    setValidationError(null);
    const asset = equipment.find((e) => e.id === equipmentId);
    if (!asset) return;
    setCustomerName(asset.customerName || customerName);
    setSiteName(asset.siteName || siteName);
    setSiteLocation(asset.siteLocation || siteLocation);
    setEquipmentCategory(asset.category);
    setManufacturer(asset.manufacturer);
    setModel(asset.model);
    setSerialNumber(asset.serialNumber);
    setInstallationDate(asset.installationDate);
    notify('info', `Loaded asset details for ${asset.manufacturer} ${asset.model}.`);
  };

  const handleQuickRegisterAsset = async () => {
    if (!newAssetManufacturer.trim() || !newAssetModel.trim() || !newAssetSite.trim()) {
      setQuickRegisterError('Manufacturer, model, and site name are required to register an asset.');
      return;
    }
    setQuickRegisterError(null);
    setRegisteringAsset(true);
    try {
      const created = await addEquipment({
        orgName: user.orgName,
        category: newAssetCategory,
        manufacturer: newAssetManufacturer.trim(),
        model: newAssetModel.trim(),
        serialNumber: newAssetSerial.trim(),
        customerName: newAssetCustomer.trim() || customerName.trim() || 'Client Site',
        siteName: newAssetSite.trim(),
        siteLocation: newAssetLocation.trim() || siteLocation.trim(),
        installationDate: installationDate || '',
        status: 'Needs Inspection',
      });
      setSelectedEquipmentId(created.id);
      setCustomerName(created.customerName);
      setSiteName(created.siteName);
      setSiteLocation(created.siteLocation);
      setEquipmentCategory(created.category);
      setManufacturer(created.manufacturer);
      setModel(created.model);
      setSerialNumber(created.serialNumber);
      setShowQuickRegisterAsset(false);
      setNewAssetManufacturer('');
      setNewAssetModel('');
      setNewAssetSerial('');
      setNewAssetCustomer('');
      setNewAssetSite('');
      setNewAssetLocation('');
      setValidationError(null);
      notify(
        'success',
        `Registered ${created.manufacturer} ${created.model} (${created.id}) and linked it to this inspection.`
      );
    } catch (err) {
      setQuickRegisterError(err instanceof Error ? err.message : 'Failed to register asset.');
    } finally {
      setRegisteringAsset(false);
    }
  };

  const handleDiscardDraft = async () => {
    await clearDraft();
    setSelectedEquipmentId('');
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
    setStructuredReadings({
      batteryVoltage: '',
      pvVoltage: '',
      acVoltage: '',
      batteryCurrent: '',
      ambientTemp: '',
      acLoad: '',
    });
    setMeasurementPoint('');
    setMeasurementCondition('');
    setIsDemoData(false);
    setActionsPerformed('');
    setAdditionalNotes('');
    setPhotos([]);
    setRestoredFromDisk(false);
    setStep(0);
    notify('info', 'Local offline draft cleared.');
  };

  const loadSampleScenario = async () => {
    let demoAsset = equipment.find(
      (e) =>
        e.serialNumber.trim().toLowerCase() === 'dy-2025-44109' ||
        (e.model.includes('SUN-12K-SG04LP3-EU') && e.siteName.includes('Main Generator'))
    );
    if (!demoAsset) {
      try {
        demoAsset = await addEquipment({
          orgName: user.orgName,
          category: 'Inverter',
          manufacturer: 'Deye / Hybrid Series',
          model: 'SUN-12K-SG04LP3-EU',
          serialNumber: 'DY-2025-44109',
          customerName: 'Ikeja Solar Cold-Storage Ltd',
          siteName: 'Main Generator & Inverter Bay',
          siteLocation: 'Oba Akran Avenue, Ikeja, Lagos, Nigeria',
          installationDate: '2025-01-18',
          status: 'Fault Reported',
        });
      } catch {
        demoAsset = equipment.find((e) => e.category === 'Inverter') || equipment[0];
      }
    }

    if (demoAsset) {
      setSelectedEquipmentId(demoAsset.id);
    }
    setCustomerName(demoAsset?.customerName || 'Ikeja Solar Cold-Storage Ltd');
    setSiteName(demoAsset?.siteName || 'Main Generator & Inverter Bay');
    setSiteLocation(demoAsset?.siteLocation || 'Oba Akran Avenue, Ikeja, Lagos, Nigeria');
    setEquipmentCategory(demoAsset?.category || 'Inverter');
    setManufacturer(demoAsset?.manufacturer || 'Deye / Hybrid Series');
    setModel(demoAsset?.model || 'SUN-12K-SG04LP3-EU');
    setSerialNumber(demoAsset?.serialNumber || 'DY-2025-44109');
    setInstallationDate(demoAsset?.installationDate || '2025-01-18');
    setProblemDescription(
      'The inverter keeps shutting down after approximately 20 minutes. Battery indicator is showing low voltage under moderate commercial load.'
    );
    setOperatingConditions('Afternoon ambient 37°C, PV generation ~6.1 kW, grid utility absent.');
    setErrorCodes('F13 / DC-LOW-TRIP');
    setObservedSymptoms(
      'Fan ramps to high speed within 10 minutes of restart; battery icon flashes red prior to trip. Technician has not yet recorded battery terminal voltage under load.'
    );
    setMeasurements('No-load inverter DC reading: 49.4V; AC load ~5.8 kW before trip.');
    setStructuredReadings({
      batteryVoltage: '49.4',
      pvVoltage: '320',
      acVoltage: '230',
      batteryCurrent: '42',
      ambientTemp: '37',
      acLoad: '5.8',
    });
    setMeasurementPoint('DC busbar & inverter terminals');
    setMeasurementCondition('Under 5.8 kW load (grid absent)');
    setIsDemoData(true);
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
    setStep(4);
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
    setIsDemoData(true);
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
    const cleanEquipmentId = selectedEquipmentId.trim();
    const boundAsset = equipment.find((item) => item.id === cleanEquipmentId);
    if (!isValidEquipmentId(cleanEquipmentId) || !boundAsset) {
      setValidationError(
        'Select or register a valid solar equipment asset record before saving this inspection so service history stays strictly linked by Equipment ID.'
      );
      setStep(0);
      return;
    }

    if (status === 'submitted') {
      if (!customerName.trim() || !siteName.trim()) {
        setValidationError('Customer name and site name are required before submitting.');
        setStep(0);
        return;
      }
      if (!problemDescription.trim()) {
        setValidationError('Reported problem description is required before submitting.');
        setStep(1);
        return;
      }
    } else {
      const hasAnyField =
        Boolean(customerName.trim()) ||
        Boolean(siteName.trim()) ||
        Boolean(problemDescription.trim()) ||
        Boolean(observedSymptoms.trim()) ||
        Boolean(measurements.trim()) ||
        photos.length > 0;
      if (!hasAnyField) {
        setValidationError('Enter at least a site, observation, or photograph to save a draft.');
        return;
      }
    }

    setValidationError(null);
    const readingCapturedAt = new Date().toISOString();
    const structuredMeasurements = [
      { key: 'batteryVoltage', label: 'Battery Voltage', unit: 'V' },
      { key: 'pvVoltage', label: 'PV Input Voltage', unit: 'V' },
      { key: 'acVoltage', label: 'AC Output Voltage', unit: 'V' },
      { key: 'batteryCurrent', label: 'Battery Current', unit: 'A' },
      { key: 'ambientTemp', label: 'Ambient Temperature', unit: '°C' },
      { key: 'acLoad', label: 'AC Load', unit: 'kW' },
    ]
      .filter((item) => structuredReadings[item.key]?.trim())
      .map((item) => ({
        label: item.label,
        value: structuredReadings[item.key].trim(),
        unit: item.unit,
        point: measurementPoint.trim(),
        condition: measurementCondition.trim(),
        capturedAt: readingCapturedAt,
        capturedByUid: user.uid,
      }));

    const measurementValidation = validateStructuredMeasurements(structuredMeasurements);
    if (!measurementValidation.valid) {
      setValidationError(measurementValidation.errors[0]);
      setStep(2);
      return;
    }

    setSaving(true);
    // Latch immediately: stops the pending 450 ms autosave from re-writing the draft row
    // while/after this save removes it.
    saveStartedRef.current = true;
    try {

      const contextSuffix = [measurementPoint.trim(), measurementCondition.trim()]
        .filter(Boolean)
        .join(' — ');
      const formattedStructured = structuredMeasurements
        .map((m) => `${m.label}: ${m.value} ${m.unit}`)
        .join('; ');
      const combinedMeasurements = [
        formattedStructured
          ? `${formattedStructured}${contextSuffix ? ` (${contextSuffix})` : ''}`
          : '',
        measurements.trim(),
      ]
        .filter(Boolean)
        .join(' | ');

      const created = await createInspection({
        orgName: user.orgName,
        customerName: customerName.trim() || boundAsset.customerName || 'Draft Customer Site',
        siteName: siteName.trim() || boundAsset.siteName,
        siteLocation: siteLocation.trim() || boundAsset.siteLocation,
        inspectionDate,
        assignedTechnician: assignedTechnician.trim() || user.displayName,
        equipmentId: boundAsset.id,
        equipmentCategory: equipmentCategory || boundAsset.category,
        manufacturer: manufacturer.trim() || boundAsset.manufacturer,
        model: model.trim() || boundAsset.model,
        serialNumber: serialNumber.trim() || boundAsset.serialNumber,
        installationDate: installationDate || boundAsset.installationDate,
        problemDescription:
          problemDescription.trim() || 'Draft inspection saved in progress — fault notes pending.',
        dateFirstObserved,
        operatingConditions: operatingConditions.trim(),
        errorCodes: errorCodes.trim(),
        observedSymptoms: observedSymptoms.trim(),
        measurements: combinedMeasurements,
        structuredMeasurements,
        isDemoData,
        actionsPerformed: actionsPerformed.trim(),
        additionalNotes: additionalNotes.trim(),
        photos,
        status,
      });

      // The record and the draft removal are committed together in one IndexedDB transaction,
      // so there is no second write to wait on here.
      await localStore.saveInspectionAndClearDraft(created, INSPECTION_DRAFT_KEY, markDraftCleared);

      notify(
        'success',
        readiness.effectiveOnline
          ? `Inspection ${created.reference} saved on this device and queued for cloud synchronisation.`
          : `Inspection ${created.reference} saved on this device (waiting for connection).`
      );
      onCreated(created.id);
    } catch (err) {
      // Save did not commit: re-arm the autosave so in-progress notes stay protected.
      saveStartedRef.current = false;
      setValidationError(err instanceof Error ? err.message : 'Failed to save inspection locally.');
    } finally {
      setSaving(false);
    }
  };

  const hasBoundAsset = Boolean(
    isValidEquipmentId(selectedEquipmentId) &&
      equipment.some((item) => item.id === selectedEquipmentId.trim())
  );

  const stepComplete = [
    Boolean(hasBoundAsset && customerName.trim() && siteName.trim()),
    Boolean(problemDescription.trim()),
    Boolean(measurements.trim() || actionsPerformed.trim() || additionalNotes.trim()),
    photos.length > 0,
    Boolean(hasBoundAsset && customerName.trim() && siteName.trim() && problemDescription.trim()),
  ];

  return (
    <div className="max-w-4xl space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 mb-2 min-h-[36px]"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Inspections
          </button>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            New Field Inspection
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Step {step + 1} of {STEPS.length}: {STEPS[step].title}. Works completely offline.
          </p>
        </div>

        <button
          type="button"
          onClick={loadSampleScenario}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[44px] text-xs font-semibold text-[#0F766E] bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg transition-colors whitespace-nowrap self-start sm:self-end"
        >
          Fill Solar Demo Scenario
        </button>
      </div>

      {/* Progressive Step Navigator */}
      <nav aria-label="Inspection Capture Steps" className="bg-white border border-slate-200 rounded-xl p-2">
        <ol className="grid grid-cols-5 gap-1.5">
          {STEPS.map((s) => {
            const isCurrent = step === s.id;
            const isDone = stepComplete[s.id] && s.id !== 4;
            return (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => {
                    setValidationError(null);
                    setStep(s.id);
                  }}
                  aria-current={isCurrent ? 'step' : undefined}
                  className={`w-full min-h-[48px] px-2 py-2 rounded-lg text-left transition-colors flex flex-col sm:flex-row items-center sm:items-center justify-center sm:justify-start gap-1.5 ${
                    isCurrent
                      ? 'bg-[#2563EB] text-white'
                      : isDone
                        ? 'bg-emerald-50/70 text-emerald-900 hover:bg-emerald-50'
                        : 'text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <span
                    className={`w-5 h-5 rounded-full text-[11px] font-mono font-semibold flex items-center justify-center shrink-0 ${
                      isCurrent
                        ? 'bg-white/20 text-white'
                        : isDone
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {isDone && !isCurrent ? <Check className="w-3 h-3" /> : s.id + 1}
                  </span>
                  <span className="text-[11px] sm:text-xs font-medium truncate max-w-full">
                    {s.shortLabel}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>

      {/* Auto-Saved Draft Indicator */}
      {lastDraftSavedAt && (
        <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-700">
          <div className="flex items-center gap-2">
            <HardDrive className="w-3.5 h-3.5 text-[#0F766E] shrink-0" />
            <span>
              {restoredFromDisk
                ? 'Resumed draft saved on this device.'
                : 'Auto-saved in-progress draft on this device.'}{' '}
              <span className="font-mono tabular-nums text-slate-500">
                ({new Date(lastDraftSavedAt).toLocaleTimeString()})
              </span>
            </span>
          </div>
          <button
            type="button"
            onClick={handleDiscardDraft}
            className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-red-700 whitespace-nowrap min-h-[32px]"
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

      {/* STEP 1 — Site & Equipment */}
      {step === 0 && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
          <div>
            <h2 className="text-base font-semibold text-slate-900">1. Site &amp; Equipment</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Identify the customer site and solar asset. Pick from the register to pre-fill details.
            </p>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <span className="text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5">
                  <SunMedium className="w-3.5 h-3.5 text-[#0F766E]" />
                  Registered Equipment Asset *
                </span>
                <p className="text-[11px] text-slate-500">
                  Required on every inspection to bind service history to the exact physical unit.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setQuickRegisterError(null);
                  setNewAssetCategory(equipmentCategory);
                  setNewAssetCustomer((prev) => prev || customerName);
                  setNewAssetSite((prev) => prev || siteName);
                  setNewAssetLocation((prev) => prev || siteLocation);
                  setShowQuickRegisterAsset((open) => !open);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] text-xs font-semibold text-[#2563EB] bg-white hover:bg-blue-50 border border-blue-200 rounded-lg whitespace-nowrap"
              >
                {showQuickRegisterAsset ? (
                  <>
                    <X className="w-3.5 h-3.5" />
                    Cancel New Asset
                  </>
                ) : (
                  <>
                    <Plus className="w-3.5 h-3.5" />
                    Register New Asset
                  </>
                )}
              </button>
            </div>

            {equipment.length > 0 ? (
              <select
                value={selectedEquipmentId}
                onChange={(e) => handleSelectRegisteredEquipment(e.target.value)}
                required
                aria-label="Registered Equipment Asset"
                className={`w-full px-3 py-2.5 min-h-[44px] text-sm border rounded-lg bg-white text-slate-900 ${
                  !selectedEquipmentId ? 'border-amber-300' : 'border-slate-200'
                }`}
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
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
                No solar assets are registered yet. Register the unit below to generate its mandatory
                Equipment ID.
              </p>
            )}

            {selectedEquipmentId && (
              <div className="text-[11px] text-teal-800 pt-0.5">
                Bound to Equipment ID:{' '}
                <span className="font-mono font-semibold">{selectedEquipmentId}</span>
              </div>
            )}

            {showQuickRegisterAsset && (
              <div className="bg-white border border-blue-200 rounded-lg p-4 space-y-3">
                <div className="text-xs font-semibold text-slate-900">
                  Quick-Register Solar Asset (Works Offline)
                </div>
                {quickRegisterError && (
                  <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-2.5 py-1.5">
                    {quickRegisterError}
                  </p>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-700">Category</span>
                    <select
                      value={newAssetCategory}
                      onChange={(e) => setNewAssetCategory(e.target.value as EquipmentCategory)}
                      className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-md bg-white"
                    >
                      {CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-700">Serial Number</span>
                    <input
                      type="text"
                      value={newAssetSerial}
                      onChange={(e) => setNewAssetSerial(e.target.value)}
                      placeholder="Nameplate S/N"
                      className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-md font-mono"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-700">Manufacturer *</span>
                    <input
                      type="text"
                      value={newAssetManufacturer}
                      onChange={(e) => setNewAssetManufacturer(e.target.value)}
                      placeholder="e.g. Deye, SolarEdge, Victron"
                      className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-md"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-700">Model *</span>
                    <input
                      type="text"
                      value={newAssetModel}
                      onChange={(e) => setNewAssetModel(e.target.value)}
                      placeholder="e.g. SUN-12K-SG04LP3-EU"
                      className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-md"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-700">Customer Name</span>
                    <input
                      type="text"
                      value={newAssetCustomer}
                      onChange={(e) => setNewAssetCustomer(e.target.value)}
                      placeholder="e.g. Lekki Cold-Chain Hub"
                      className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-md"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-700">Site Name *</span>
                    <input
                      type="text"
                      value={newAssetSite}
                      onChange={(e) => setNewAssetSite(e.target.value)}
                      placeholder="e.g. Block B Inverter Room"
                      className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-md"
                    />
                  </label>
                  <label className="block space-y-1 sm:col-span-2">
                    <span className="text-[11px] font-medium text-slate-700">Site Location</span>
                    <input
                      type="text"
                      value={newAssetLocation}
                      onChange={(e) => setNewAssetLocation(e.target.value)}
                      placeholder="Address, industrial estate, or GPS coordinates"
                      className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-md"
                    />
                  </label>
                </div>
                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setShowQuickRegisterAsset(false)}
                    className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={registeringAsset}
                    onClick={handleQuickRegisterAsset}
                    className="px-3.5 py-1.5 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 rounded-md"
                  >
                    {registeringAsset ? 'Registering...' : 'Register & Select Asset'}
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Customer Name *</span>
              <input
                type="text"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="e.g. Lekki Cold-Chain Logistics Hub"
                className="w-full px-3 py-2.5 min-h-[44px] text-sm border border-slate-200 rounded-lg"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Site Name *</span>
              <input
                type="text"
                value={siteName}
                onChange={(e) => setSiteName(e.target.value)}
                placeholder="e.g. Block B Inverter Room"
                className="w-full px-3 py-2.5 min-h-[44px] text-sm border border-slate-200 rounded-lg"
              />
            </label>
            <label className="block space-y-1.5 md:col-span-2">
              <span className="text-xs font-medium text-slate-700">Site Location</span>
              <input
                type="text"
                value={siteLocation}
                onChange={(e) => setSiteLocation(e.target.value)}
                placeholder="Address, industrial estate, or GPS coordinates"
                className="w-full px-3 py-2.5 min-h-[44px] text-sm border border-slate-200 rounded-lg"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Inspection Date</span>
              <input
                type="date"
                value={inspectionDate}
                onChange={(e) => setInspectionDate(e.target.value)}
                className="w-full px-3 py-2.5 min-h-[44px] text-sm border border-slate-200 rounded-lg font-mono"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Assigned Technician</span>
              <input
                type="text"
                value={assignedTechnician}
                onChange={(e) => setAssignedTechnician(e.target.value)}
                className="w-full px-3 py-2.5 min-h-[44px] text-sm border border-slate-200 rounded-lg"
              />
            </label>
          </div>

          <div className="pt-4 border-t border-slate-100 grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Equipment Category</span>
              <select
                value={equipmentCategory}
                onChange={(e) => setEquipmentCategory(e.target.value as EquipmentCategory)}
                className="w-full px-3 py-2.5 min-h-[44px] text-sm border border-slate-200 rounded-lg bg-white"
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
                className="w-full px-3 py-2.5 min-h-[44px] text-sm border border-slate-200 rounded-lg"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Model</span>
              <input
                type="text"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="e.g. SE10K-RWB48 Hybrid 10kW"
                className="w-full px-3 py-2.5 min-h-[44px] text-sm border border-slate-200 rounded-lg"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Serial Number</span>
              <input
                type="text"
                value={serialNumber}
                onChange={(e) => setSerialNumber(e.target.value)}
                placeholder="Nameplate S/N"
                className="w-full px-3 py-2.5 min-h-[44px] text-sm border border-slate-200 rounded-lg font-mono"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Installation Date (if known)</span>
              <input
                type="date"
                value={installationDate}
                onChange={(e) => setInstallationDate(e.target.value)}
                className="w-full px-3 py-2.5 min-h-[44px] text-sm border border-slate-200 rounded-lg font-mono"
              />
            </label>
          </div>
        </section>
      )}

      {/* STEP 2 — Observations */}
      {step === 1 && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              2. Reported Problem &amp; Field Observations
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Preserved verbatim as primary technician evidence, separate from AI suggestions.
            </p>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Problem Description *</span>
            <textarea
              rows={4}
              value={problemDescription}
              onChange={(e) => setProblemDescription(e.target.value)}
              placeholder="Describe the fault, timing, shutdown frequency, and load behavior..."
              className="w-full px-3 py-2.5 text-sm border border-slate-200 rounded-lg"
            />
          </label>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Date First Observed</span>
              <input
                type="date"
                value={dateFirstObserved}
                onChange={(e) => setDateFirstObserved(e.target.value)}
                className="w-full px-3 py-2.5 min-h-[44px] text-sm border border-slate-200 rounded-lg font-mono"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Error Codes</span>
              <input
                type="text"
                value={errorCodes}
                onChange={(e) => setErrorCodes(e.target.value)}
                placeholder="e.g. F13 / DC-LOW"
                className="w-full px-3 py-2.5 min-h-[44px] text-sm border border-slate-200 rounded-lg font-mono"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Operating Conditions</span>
              <input
                type="text"
                value={operatingConditions}
                onChange={(e) => setOperatingConditions(e.target.value)}
                placeholder="Ambient temp, load kW, weather"
                className="w-full px-3 py-2.5 min-h-[44px] text-sm border border-slate-200 rounded-lg"
              />
            </label>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Observed Symptoms</span>
            <textarea
              rows={4}
              value={observedSymptoms}
              onChange={(e) => setObservedSymptoms(e.target.value)}
              placeholder="Visual, thermal, or audible indicators observed directly on site..."
              className="w-full px-3 py-2.5 text-sm border border-slate-200 rounded-lg"
            />
          </label>
        </section>
      )}

      {/* STEP 3 — Measurements & Actions */}
      {step === 2 && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              3. Electrical Measurements &amp; Actions Taken
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Record safe readings taken with calibrated instruments and non-live actions completed.
              Leave unused fields blank; enter <span className="font-mono font-semibold">0</span>{' '}
              when a measured reading is actually zero.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 p-3.5 bg-slate-50 border border-slate-200 rounded-lg">
            {[
              { key: 'batteryVoltage', label: 'Battery Voltage', unit: 'V', placeholder: '49.4' },
              { key: 'pvVoltage', label: 'PV Input Voltage', unit: 'V', placeholder: '320' },
              { key: 'acVoltage', label: 'AC Output Voltage', unit: 'V', placeholder: '230' },
              { key: 'batteryCurrent', label: 'Battery Current', unit: 'A', placeholder: '42' },
              { key: 'ambientTemp', label: 'Ambient Temperature', unit: '°C', placeholder: '37' },
              { key: 'acLoad', label: 'AC Load', unit: 'kW', placeholder: '5.8' },
            ].map((field) => {
              const rawVal = structuredReadings[field.key] || '';
              const trimmed = rawVal.trim();
              const liveError = trimmed
                ? validateStructuredMeasurements([
                    {
                      label: field.label,
                      value: trimmed,
                      unit: field.unit,
                      point: measurementPoint.trim(),
                      condition: measurementCondition.trim(),
                    },
                  ]).fieldErrors[field.label]
                : undefined;
              return (
                <label key={field.key} className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">
                    {field.label} ({field.unit})
                  </span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={rawVal}
                    onChange={(e) =>
                      setStructuredReadings((prev) => ({
                        ...prev,
                        [field.key]: e.target.value,
                      }))
                    }
                    placeholder={field.placeholder}
                    aria-invalid={Boolean(liveError)}
                    className={`w-full px-3 py-2 min-h-[44px] text-sm border rounded-md bg-white font-mono ${
                      liveError
                        ? 'border-red-400 text-red-900 focus:outline-none focus:ring-2 focus:ring-red-200'
                        : 'border-slate-200 text-slate-900'
                    }`}
                  />
                  {liveError && (
                    <span className="block text-[11px] text-red-700 leading-snug">
                      {liveError}
                    </span>
                  )}
                </label>
              );
            })}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">Measurement Point</span>
                <input
                  type="text"
                  value={measurementPoint}
                  onChange={(e) => setMeasurementPoint(e.target.value)}
                  placeholder="e.g. DC busbar terminals, String 1 combiner"
                  className="w-full px-3 py-2.5 min-h-[44px] text-sm border border-slate-200 rounded-lg"
                />
              </label>
              <div className="flex flex-wrap gap-1.5">
                {[
                  'DC busbar terminals',
                  'Battery bank terminals',
                  'PV string combiner',
                  'Inverter AC output',
                ].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setMeasurementPoint(preset)}
                    className="px-2.5 py-1 min-h-[32px] text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded border border-slate-200"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-1.5">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">Operating Condition</span>
                <input
                  type="text"
                  value={measurementCondition}
                  onChange={(e) => setMeasurementCondition(e.target.value)}
                  placeholder="e.g. Under load (5.8 kW), No-load / at rest, Peak sun"
                  className="w-full px-3 py-2.5 min-h-[44px] text-sm border border-slate-200 rounded-lg"
                />
              </label>
              <div className="flex flex-wrap gap-1.5">
                {['Under load', 'No-load / at rest', 'Peak solar irradiance', 'Grid absent'].map(
                  (preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setMeasurementCondition(preset)}
                      className="px-2.5 py-1 min-h-[32px] text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded border border-slate-200"
                    >
                      {preset}
                    </button>
                  )
                )}
              </div>
            </div>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Recorded Measurements</span>
            <textarea
              rows={4}
              value={measurements}
              onChange={(e) => setMeasurements(e.target.value)}
              placeholder="DC battery voltage (no-load / under load), PV string Voc, AC output voltage/frequency, enclosure temperature..."
              className="w-full px-3 py-2.5 text-sm border border-slate-200 rounded-lg font-mono"
            />
          </label>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Actions Already Performed</span>
              <textarea
                rows={3}
                value={actionsPerformed}
                onChange={(e) => setActionsPerformed(e.target.value)}
                placeholder="Safe isolation checks, vent cleaning, breaker verification..."
                className="w-full px-3 py-2.5 text-sm border border-slate-200 rounded-lg"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Additional Field Notes</span>
              <textarea
                rows={3}
                value={additionalNotes}
                onChange={(e) => setAdditionalNotes(e.target.value)}
                placeholder="Connectivity conditions, customer constraints, follow-up access..."
                className="w-full px-3 py-2.5 text-sm border border-slate-200 rounded-lg"
              />
            </label>
          </div>
        </section>
      )}

      {/* STEP 4 — Photographic Evidence */}
      {step === 3 && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">4. Photographic Evidence</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Compressed and stored on this device immediately; uploads to Firebase Storage when
                connected and inspected by Cloud Gemini vision.
              </p>
            </div>
            <label className="inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[44px] text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg cursor-pointer whitespace-nowrap">
              <Camera className="w-4 h-4" />
              Capture or Upload Photo
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                capture="environment"
                multiple
                onChange={handleFileUpload}
                className="hidden"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span>Or attach sample solar photo:</span>
            {SAMPLE_SOLAR_PHOTOS.map((sample) => (
              <button
                key={sample.label}
                type="button"
                onClick={() => handleAddSamplePhoto(sample)}
                className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors"
              >
                <ImagePlus className="w-3.5 h-3.5" />
                {sample.label}
              </button>
            ))}
          </div>

          {photos.length === 0 ? (
            <div className="border border-dashed border-slate-300 rounded-xl p-8 text-center text-xs text-slate-500">
              No photographs attached yet. You can skip this step and add photos later, or attach
              inverter/battery/combiner evidence above.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 pt-1">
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
                          prev.map((p) =>
                            p.id === photo.id ? { ...p, caption: e.target.value } : p
                          )
                        )
                      }
                      placeholder="Photo caption..."
                      className="flex-1 min-w-0 text-xs px-2.5 py-1.5 min-h-[36px] border border-slate-200 rounded"
                    />
                    <button
                      type="button"
                      onClick={() => setPhotos((prev) => prev.filter((p) => p.id !== photo.id))}
                      aria-label="Remove photograph"
                      className="p-2 text-slate-500 hover:text-red-600 min-h-[36px] min-w-[36px] flex items-center justify-center"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* STEP 5 — Review & Submit */}
      {step === 4 && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">5. Review Field Record</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Confirm recorded facts before saving and launching Hybrid AI analysis.
            </p>
          </div>

          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm bg-slate-50 border border-slate-200 rounded-xl p-4">
            <div>
              <dt className="text-xs text-slate-500">Customer &amp; Site</dt>
              <dd className="font-semibold text-slate-900 mt-0.5">
                {customerName || 'Not entered'} — {siteName || 'Not entered'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Equipment &amp; Asset ID</dt>
              <dd className="font-medium text-slate-900 mt-0.5">
                {equipmentCategory}
                {manufacturer || model ? ` · ${manufacturer} ${model}` : ''}
                {serialNumber ? ` (S/N ${serialNumber})` : ''}
              </dd>
              <dd
                className={`font-mono text-[11px] mt-0.5 ${
                  selectedEquipmentId ? 'text-teal-700' : 'text-red-700 font-semibold'
                }`}
              >
                {selectedEquipmentId
                  ? `ID: ${selectedEquipmentId}`
                  : 'Required: select or register an asset in Step 1'}
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs text-slate-500">Reported Problem</dt>
              <dd className="text-slate-900 mt-0.5 leading-relaxed">
                {problemDescription || 'Not entered (required to submit)'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Error Codes &amp; Measurements</dt>
              <dd className="font-mono text-xs text-slate-800 mt-0.5">
                {errorCodes || 'No error codes'} · {measurements || 'No measurements yet'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Photographic Evidence</dt>
              <dd className="font-mono text-xs text-slate-800 mt-0.5">
                {photos.length} photo{photos.length === 1 ? '' : 's'} attached
              </dd>
            </div>
          </dl>

          <div className="flex items-center gap-2.5 text-xs text-slate-700 bg-blue-50/60 border border-blue-200 rounded-lg px-4 py-3">
            <HardDrive className="w-4 h-4 text-[#0F766E] shrink-0" />
            <span>
              {readiness.effectiveOnline
                ? 'Saves immediately on this device and queues Cloud Firestore + Firebase Storage synchronisation.'
                : 'Offline: saves safely on this device (waiting for connection) without losing any notes or photos.'}
            </span>
          </div>
        </section>
      )}

      {/* Persistent Bottom Step & Draft Action Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={step === 0}
            onClick={() => {
              setValidationError(null);
              setStep((s) => Math.max(0, s - 1));
            }}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 min-h-[44px] text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 disabled:opacity-40 border border-slate-200 rounded-lg whitespace-nowrap"
          >
            <ChevronLeft className="w-4 h-4" />
            Previous
          </button>

          <button
            type="button"
            disabled={saving}
            onClick={() => handleSave('draft')}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 min-h-[44px] text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            Save Draft
          </button>
        </div>

        <div className="flex items-center justify-end gap-2">
          {step < STEPS.length - 1 ? (
            <button
              type="button"
              onClick={() => {
                setValidationError(null);
                setStep((s) => Math.min(STEPS.length - 1, s + 1));
              }}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-5 py-2.5 min-h-[44px] text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg whitespace-nowrap"
            >
              Next: {STEPS[step + 1].shortLabel}
              <ChevronRight className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              disabled={saving}
              onClick={() => handleSave('submitted')}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 min-h-[44px] text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 rounded-lg whitespace-nowrap"
            >
              {saving ? 'Saving...' : 'Save & Open AI Assistant'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
