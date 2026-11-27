import type {
  EquipmentRecord,
  InferenceLogEntry,
  InspectionRecord,
  SyncQueueItem,
  WorkOrderRecord,
} from '../../types/fieldops';

const DB_NAME = 'fieldops_ai_local_v1';
const DB_VERSION = 1;

const STORES = {
  inspections: 'inspections',
  workOrders: 'work_orders',
  equipment: 'equipment',
  inferenceLogs: 'inference_logs',
  syncQueue: 'sync_queue',
  meta: 'meta',
} as const;

type StoreName = (typeof STORES)[keyof typeof STORES];

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const store of Object.values(STORES)) {
        if (!db.objectStoreNames.contains(store)) {
          db.createObjectStore(store, { keyPath: store === 'meta' ? 'key' : 'id' });
        }
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

async function getAllFromStore<T>(storeName: StoreName): Promise<T[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve((req.result as T[]) || []);
    req.onerror = () => reject(req.error);
  });
}

async function putInStore<T>(storeName: StoreName, value: T): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function deleteFromStore(storeName: StoreName, key: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getMetaValue<T>(key: string): Promise<T | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.meta, 'readonly');
    const req = tx.objectStore(STORES.meta).get(key);
    req.onsuccess = () => {
      const row = req.result as { key: string; value: T } | undefined;
      resolve(row ? row.value : null);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function setMetaValue<T>(key: string, value: T): Promise<void> {
  await putInStore(STORES.meta, { key, value });
}

// Seed realistic solar field operations dataset on first visit only
export async function ensureInitialSeedData(): Promise<void> {
  const alreadySeeded = await getMetaValue<boolean>('seeded_v1');
  if (alreadySeeded) return;

  const now = new Date();
  const isoToday = now.toISOString().slice(0, 10);
  const yesterday = new Date(now.getTime() - 86400000).toISOString().slice(0, 10);
  const twoDaysAgo = new Date(now.getTime() - 2 * 86400000).toISOString().slice(0, 10);

  const seedInspections: InspectionRecord[] = [
    {
      id: 'ins_2026_0041',
      reference: 'INS-2026-0041',
      ownerId: 'local_technician',
      orgName: 'Helios Grid Services Nigeria',
      customerName: 'Lekki Cold-Chain Logistics Hub',
      siteName: 'Block B Inverter Room',
      siteLocation: 'Lekki Free Trade Zone, Lagos, Nigeria',
      inspectionDate: isoToday,
      assignedTechnician: 'Chinedu Okafor',
      equipmentCategory: 'Inverter',
      manufacturer: 'SolarEdge / Hybrid Series',
      model: 'SE10K-RWB48 Hybrid 10kW',
      serialNumber: 'SE-NG-884210',
      installationDate: '2024-05-14',
      problemDescription:
        'The inverter keeps shutting down after approximately 20 minutes under commercial refrigeration load. Battery indicator flashes low voltage shortly before shutdown.',
      dateFirstObserved: yesterday,
      operatingConditions: 'Ambient utility room 36°C, peak midday PV load ~7.4 kW, grid supply unstable.',
      errorCodes: 'F04-DC-LOW / BMS-WARN-12',
      observedSymptoms:
        'Inverter LCD illuminates normally on restart, carries load for 18–22 minutes, then trips with audible relay click. Intake louver dust accumulation noticed on right heatsink.',
      measurements: 'AC Output: 229V 50Hz (prior to trip). Battery terminal voltage under load not yet logged with multimeter.',
      actionsPerformed: 'Verified AC main isolator continuity, cleared debris from enclosure intake vent, captured nameplate and combiner box photograph.',
      additionalNotes: 'Site has poor GSM data reception inside concrete utility room. Recorded offline for local triage.',
      photos: [
        {
          id: 'ph_seed_1',
          dataUrl: '/src/assets/images/solar_inverter_fault_1795805231784.jpg',
          mimeType: 'image/jpeg',
          caption: '10kW hybrid inverter wall assembly, DC combiner box, and AC breaker panel',
          capturedAt: now.toISOString(),
        },
      ],
      status: 'submitted',
      syncState: 'pending_sync',
      aiResults: [],
      aiSummary: '',
      lastInferenceSource: 'NONE',
      createdAt: new Date(now.getTime() - 3600000 * 3).toISOString(),
      updatedAt: new Date(now.getTime() - 3600000 * 1).toISOString(),
    },
    {
      id: 'ins_2026_0040',
      reference: 'INS-2026-0040',
      ownerId: 'local_technician',
      orgName: 'Helios Grid Services Nigeria',
      customerName: 'Kano Agro-Processing Clinic',
      siteName: 'North Wing Battery Enclosure',
      siteLocation: 'Bompai Industrial Estate, Kano, Nigeria',
      inspectionDate: yesterday,
      assignedTechnician: 'Amina Yusuf',
      equipmentCategory: 'Battery Bank',
      manufacturer: 'Energy Saver Power',
      model: 'ES-48100 48V 100Ah LiFePO4 (4x Parallel)',
      serialNumber: 'ESP-48100-K221',
      installationDate: '2023-12-10',
      problemDescription:
        'Pack #3 shows state-of-charge drift compared to packs #1, #2, and #4 during overnight discharge cycles.',
      dateFirstObserved: twoDaysAgo,
      operatingConditions: 'Nighttime medical cold-storage load 2.8 kW continuous, rack fan active.',
      errorCodes: 'BMS-CELL-IMBALANCE',
      observedSymptoms:
        'Rack LED readouts measure 53.1V, 53.0V, 53.2V, 53.1V at float charge. Slight warmth felt on Pack #3 negative busbar lug.',
      measurements: 'Busbar float: 53.1V DC; Pack 3 lug temperature: 44°C (other lugs 33–35°C).',
      actionsPerformed: 'Measured individual pack terminal voltages with calibrated multimeter, photographed busbar torque markings.',
      additionalNotes: 'Scheduled torque re-check and BMS firmware balance cycle pending supervisor approval.',
      photos: [
        {
          id: 'ph_seed_2',
          dataUrl: '/src/assets/images/battery_bank_inspection_1795805234481.jpg',
          mimeType: 'image/jpeg',
          caption: '48V 100Ah LiFePO4 4-module rack and DC busbar inspection',
          capturedAt: new Date(now.getTime() - 86400000).toISOString(),
        },
      ],
      status: 'under_review',
      syncState: 'pending_sync',
      aiResults: [],
      aiSummary: '',
      lastInferenceSource: 'NONE',
      createdAt: new Date(now.getTime() - 86400000).toISOString(),
      updatedAt: new Date(now.getTime() - 43200000).toISOString(),
    },
    {
      id: 'ins_2026_0039',
      reference: 'INS-2026-0039',
      ownerId: 'local_technician',
      orgName: 'Helios Grid Services Nigeria',
      customerName: 'Victoria Island Telecom Exchange',
      siteName: 'Main Rooftop Array — Strings 1–12',
      siteLocation: 'Adeola Odeku, Victoria Island, Lagos',
      inspectionDate: twoDaysAgo,
      assignedTechnician: 'Chinedu Okafor',
      equipmentCategory: 'PV Array',
      manufacturer: 'JinkoSolar / Hensel Combiner',
      model: 'Tiger Neo 575W Monocrystalline (48 Panels)',
      serialNumber: 'JKS-VI-STR01-12',
      installationDate: '2024-02-20',
      problemDescription:
        'String 7 DC yield dropped by ~28% compared to adjacent Strings 5 and 6 during clear midday irradiance.',
      dateFirstObserved: twoDaysAgo,
      operatingConditions: 'Clear sky, high solar irradiance, coastal salt-air exposure.',
      errorCodes: 'MPPT2-LOW-CURR',
      observedSymptoms:
        'Visual roof check shows heavy bird soiling on 3 panels in String 7 and mild oxidation near combiner box gland #7.',
      measurements: 'String 6 Voc: 492V / Isc: 13.1A; String 7 Voc: 486V / Isc: 9.4A.',
      actionsPerformed: 'Recorded string open-circuit measurements and inspected DC combiner enclosure seal.',
      additionalNotes: 'Recommend safe isolated cleaning and MC4 connector inspection.',
      photos: [
        {
          id: 'ph_seed_3',
          dataUrl: '/src/assets/images/rooftop_pv_array_1795805231487.jpg',
          mimeType: 'image/jpeg',
          caption: 'Commercial rooftop monocrystalline PV array and 600V DC string combiner box',
          capturedAt: new Date(now.getTime() - 2 * 86400000).toISOString(),
        },
      ],
      status: 'approved',
      syncState: 'local_only',
      aiResults: [],
      aiSummary: '',
      lastInferenceSource: 'NONE',
      createdAt: new Date(now.getTime() - 2 * 86400000).toISOString(),
      updatedAt: new Date(now.getTime() - 86400000).toISOString(),
    },
  ];

  const seedWorkOrders: WorkOrderRecord[] = [
    {
      id: 'wo_2026_0108',
      reference: 'WO-2026-0108',
      inspectionId: 'ins_2026_0041',
      ownerId: 'local_technician',
      orgName: 'Helios Grid Services Nigeria',
      equipmentSummary: 'SE10K-RWB48 Hybrid 10kW Inverter (S/N SE-NG-884210)',
      reportedFault: 'Recurring 20-minute inverter shutdown with low battery voltage warning under load',
      assignedTechnician: 'Chinedu Okafor',
      priority: 'High',
      status: 'Submitted',
      recommendedSteps:
        '1. Isolate AC/DC breakers per LOTO.\n2. Inspect DC battery cable lugs and BMS communication cable.\n3. Log loaded vs no-load battery voltage once safely re-energized.',
      requiredParts: 'CAT III True-RMS Multimeter, Torque Wrench, Thermal Camera, Replacement RJ45 BMS patch lead',
      supervisorNote: '',
      reviewedBy: '',
      syncState: 'pending_sync',
      createdAt: new Date(now.getTime() - 3600000 * 2).toISOString(),
      updatedAt: new Date(now.getTime() - 3600000 * 1).toISOString(),
    },
    {
      id: 'wo_2026_0107',
      reference: 'WO-2026-0107',
      inspectionId: 'ins_2026_0040',
      ownerId: 'local_technician',
      orgName: 'Helios Grid Services Nigeria',
      equipmentSummary: 'ES-48100 48V 100Ah LiFePO4 Battery Rack (S/N ESP-48100-K221)',
      reportedFault: 'Pack #3 busbar terminal warmth (44°C) and cell balance drift',
      assignedTechnician: 'Amina Yusuf',
      priority: 'Medium',
      status: 'Under Review',
      recommendedSteps:
        '1. Isolate rack DC breaker and verify zero current.\n2. Re-terminate and torque Pack #3 negative lug to manufacturer spec.\n3. Monitor BMS cell delta across 2 full charge cycles.',
      requiredParts: 'Calibrated insulated torque wrench, copper anti-oxidant paste, M8 replacement lug hardware',
      supervisorNote: 'Awaiting final supervisor sign-off before scheduling off-peak maintenance window.',
      reviewedBy: 'Engr. Tunde Adeyemi',
      syncState: 'pending_sync',
      createdAt: new Date(now.getTime() - 86400000).toISOString(),
      updatedAt: new Date(now.getTime() - 3600000 * 6).toISOString(),
    },
  ];

  const seedEquipment: EquipmentRecord[] = [
    {
      id: 'eq_se10k_01',
      ownerId: 'local_technician',
      orgName: 'Helios Grid Services Nigeria',
      category: 'Inverter',
      manufacturer: 'SolarEdge / Hybrid Series',
      model: 'SE10K-RWB48 Hybrid 10kW',
      serialNumber: 'SE-NG-884210',
      siteName: 'Block B Inverter Room',
      siteLocation: 'Lekki Free Trade Zone, Lagos',
      customerName: 'Lekki Cold-Chain Logistics Hub',
      installationDate: '2024-05-14',
      status: 'Fault Reported',
      syncState: 'local_only',
      createdAt: new Date(now.getTime() - 10 * 86400000).toISOString(),
      updatedAt: now.toISOString(),
    },
    {
      id: 'eq_es48100_02',
      ownerId: 'local_technician',
      orgName: 'Helios Grid Services Nigeria',
      category: 'Battery Bank',
      manufacturer: 'Energy Saver Power',
      model: 'ES-48100 48V 100Ah LiFePO4 (4x Parallel)',
      serialNumber: 'ESP-48100-K221',
      siteName: 'North Wing Battery Enclosure',
      siteLocation: 'Bompai Industrial Estate, Kano',
      customerName: 'Kano Agro-Processing Clinic',
      installationDate: '2023-12-10',
      status: 'Needs Inspection',
      syncState: 'local_only',
      createdAt: new Date(now.getTime() - 20 * 86400000).toISOString(),
      updatedAt: now.toISOString(),
    },
    {
      id: 'eq_jks_03',
      ownerId: 'local_technician',
      orgName: 'Helios Grid Services Nigeria',
      category: 'PV Array',
      manufacturer: 'JinkoSolar',
      model: 'Tiger Neo 575W Monocrystalline (48 Panels)',
      serialNumber: 'JKS-VI-STR01-12',
      siteName: 'Main Rooftop Array — Strings 1–12',
      siteLocation: 'Victoria Island, Lagos',
      customerName: 'Victoria Island Telecom Exchange',
      installationDate: '2024-02-20',
      status: 'Operational',
      syncState: 'local_only',
      createdAt: new Date(now.getTime() - 30 * 86400000).toISOString(),
      updatedAt: now.toISOString(),
    },
  ];

  const seedQueue: SyncQueueItem[] = [
    {
      id: 'q_ins_2026_0041',
      entityType: 'inspection',
      entityId: 'ins_2026_0041',
      reference: 'INS-2026-0041',
      operation: 'upsert',
      attempts: 0,
      queuedAt: new Date(now.getTime() - 3600000).toISOString(),
    },
    {
      id: 'q_wo_2026_0108',
      entityType: 'work_order',
      entityId: 'wo_2026_0108',
      reference: 'WO-2026-0108',
      operation: 'upsert',
      attempts: 0,
      queuedAt: new Date(now.getTime() - 3500000).toISOString(),
    },
  ];

  for (const ins of seedInspections) await putInStore(STORES.inspections, ins);
  for (const wo of seedWorkOrders) await putInStore(STORES.workOrders, wo);
  for (const eq of seedEquipment) await putInStore(STORES.equipment, eq);
  for (const q of seedQueue) await putInStore(STORES.syncQueue, q);

  await setMetaValue('seeded_v1', true);
}

// CRUD helpers
export const localStore = {
  getInspections: async (): Promise<InspectionRecord[]> => {
    const rows = await getAllFromStore<InspectionRecord>(STORES.inspections);
    return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },
  saveInspection: (item: InspectionRecord) => putInStore(STORES.inspections, item),
  deleteInspection: (id: string) => deleteFromStore(STORES.inspections, id),

  getWorkOrders: async (): Promise<WorkOrderRecord[]> => {
    const rows = await getAllFromStore<WorkOrderRecord>(STORES.workOrders);
    return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },
  saveWorkOrder: (item: WorkOrderRecord) => putInStore(STORES.workOrders, item),
  deleteWorkOrder: (id: string) => deleteFromStore(STORES.workOrders, id),

  getEquipment: async (): Promise<EquipmentRecord[]> => {
    const rows = await getAllFromStore<EquipmentRecord>(STORES.equipment);
    return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },
  saveEquipment: (item: EquipmentRecord) => putInStore(STORES.equipment, item),

  getInferenceLogs: async (): Promise<InferenceLogEntry[]> => {
    const rows = await getAllFromStore<InferenceLogEntry>(STORES.inferenceLogs);
    return rows.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  },
  saveInferenceLog: (entry: InferenceLogEntry) => putInStore(STORES.inferenceLogs, entry),

  getSyncQueue: async (): Promise<SyncQueueItem[]> => {
    const rows = await getAllFromStore<SyncQueueItem>(STORES.syncQueue);
    return rows.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
  },
  enqueueSync: (item: SyncQueueItem) => putInStore(STORES.syncQueue, item),
  removeSyncItem: (id: string) => deleteFromStore(STORES.syncQueue, id),
};
