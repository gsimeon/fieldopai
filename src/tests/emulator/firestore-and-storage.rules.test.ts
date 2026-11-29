import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import firebase from 'firebase/compat/app';
import 'firebase/compat/firestore';
import 'firebase/compat/storage';

const PROJECT_ID = 'demo-fieldops-rules-test';
const ORG_A = 'org_alpha';
const ORG_B = 'org_beta';
const SUP_A = 'uid_sup_alpha';
const SUP_B = 'uid_sup_beta';
const TECH_A1 = 'uid_tech_alpha_1';
const TECH_A2 = 'uid_tech_alpha_2';
const TECH_B1 = 'uid_tech_beta_1';

function buildValidInspectionPayload(overrides: Record<string, unknown> = {}) {
  const now = firebase.firestore.FieldValue.serverTimestamp();
  return {
    id: 'ins_test_001',
    reference: 'INS-2026-0001',
    orgId: ORG_A,
    ownerId: TECH_A1,
    orgName: 'Alpha Solar Services',
    customerName: 'Lekki Cold-Chain Hub',
    siteName: 'Block B Inverter Room',
    siteLocation: 'Lagos',
    inspectionDate: '2026-11-28',
    assignedTechnician: 'Chinedu Okafor',
    equipmentId: 'eq_inv_001',
    equipmentCategory: 'Inverter',
    manufacturer: 'SolarEdge',
    model: 'SE10K-RWB48',
    serialNumber: 'SE-884210',
    installationDate: '2024-05-14',
    problemDescription: 'Inverter shuts down after 20 minutes under refrigeration load.',
    dateFirstObserved: '2026-11-27',
    operatingConditions: '36C ambient, 7.2 kW load',
    errorCodes: 'F04-DC-LOW',
    observedSymptoms: 'Relay click prior to shutdown',
    measurements: 'Battery Voltage: 49.4 V',
    structuredMeasurements: [],
    isDemoData: false,
    actionsPerformed: 'Verified AC isolator continuity',
    additionalNotes: 'Captured offline',
    photoCount: 0,
    photoMetadata: [],
    photoCaptions: [],
    photoStoragePaths: [],
    photoDownloadUrls: [],
    photoSyncState: 'none',
    status: 'submitted',
    version: 1,
    aiSummary: '',
    lastInferenceSource: 'NONE',
    approvedByUid: '',
    approvedAt: null,
    reviewNote: '',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function buildValidWorkOrderPayload(overrides: Record<string, unknown> = {}) {
  const now = firebase.firestore.FieldValue.serverTimestamp();
  return {
    id: 'wo_test_001',
    reference: 'WO-2026-0001',
    inspectionId: 'ins_test_001',
    equipmentId: 'eq_inv_001',
    orgId: ORG_A,
    ownerId: TECH_A1,
    orgName: 'Alpha Solar Services',
    equipmentSummary: 'Inverter: SolarEdge SE10K-RWB48',
    reportedFault: 'DC busbar under-voltage trip under load',
    assignedTechnician: 'Chinedu Okafor',
    priority: 'High',
    status: 'Submitted',
    recommendedSteps: 'Isolate DC breaker and re-torque battery busbar lugs.',
    requiredParts: 'Torque wrench, insulated PPE',
    supervisorNote: '',
    reviewedBy: '',
    reviewedByUid: '',
    version: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('Firebase Emulator Security Rules — RBAC, Inspection Ownership & Storage Permissions', () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    const firestoreRules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
    const rawStorageRules = readFileSync(resolve(process.cwd(), 'storage.rules'), 'utf8');
    const appletConfig = JSON.parse(
      readFileSync(resolve(process.cwd(), 'firebase-applet-config.json'), 'utf8')
    ) as { firestoreDatabaseId: string };

    // Verify production storage.rules targets the named Firestore database ID, then map
    // to (default) inside the local emulator harness for cross-service firestore.get/exists calls.
    expect(rawStorageRules).toContain(`/databases/${appletConfig.firestoreDatabaseId}/documents/`);
    const emulatorStorageRules = rawStorageRules.replaceAll(
      `/databases/${appletConfig.firestoreDatabaseId}/documents/`,
      '/databases/(default)/documents/'
    );

    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        host: '127.0.0.1',
        port: 8080,
        rules: firestoreRules,
      },
      storage: {
        host: '127.0.0.1',
        port: 9199,
        rules: emulatorStorageRules,
      },
    });
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await testEnv.clearStorage();

    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      const ts = firebase.firestore.Timestamp.now();

      await db.doc(`organisations/${ORG_A}`).set({
        id: ORG_A,
        name: 'Alpha Solar Services',
        createdByUid: SUP_A,
        createdAt: ts,
        updatedAt: ts,
      });
      await db.doc(`organisations/${ORG_A}/members/${SUP_A}`).set({
        uid: SUP_A,
        orgId: ORG_A,
        displayName: 'Engr. Tunde Adeyemi',
        role: 'supervisor',
        joinedAt: ts,
        updatedAt: ts,
      });
      await db.doc(`organisations/${ORG_A}/members/${TECH_A1}`).set({
        uid: TECH_A1,
        orgId: ORG_A,
        displayName: 'Chinedu Okafor',
        role: 'technician',
        joinedAt: ts,
        updatedAt: ts,
      });
      await db.doc(`organisations/${ORG_A}/members/${TECH_A2}`).set({
        uid: TECH_A2,
        orgId: ORG_A,
        displayName: 'Amina Yusuf',
        role: 'technician',
        joinedAt: ts,
        updatedAt: ts,
      });
      await db.doc(`organisations/${ORG_A}/equipment/eq_inv_001`).set({
        id: 'eq_inv_001',
        orgId: ORG_A,
        ownerId: TECH_A1,
        orgName: 'Alpha Solar Services',
        category: 'Inverter',
        manufacturer: 'SolarEdge',
        model: 'SE10K-RWB48',
        serialNumber: 'SE-884210',
        siteName: 'Block B Inverter Room',
        siteLocation: 'Lagos',
        customerName: 'Lekki Cold-Chain Hub',
        installationDate: '2024-05-14',
        status: 'Operational',
        version: 1,
        createdAt: ts,
        updatedAt: ts,
      });

      await db.doc(`organisations/${ORG_B}`).set({
        id: ORG_B,
        name: 'Beta Microgrid Ltd',
        createdByUid: SUP_B,
        createdAt: ts,
        updatedAt: ts,
      });
      await db.doc(`organisations/${ORG_B}/members/${SUP_B}`).set({
        uid: SUP_B,
        orgId: ORG_B,
        displayName: 'Engr. Kemi Balogun',
        role: 'supervisor',
        joinedAt: ts,
        updatedAt: ts,
      });
      await db.doc(`organisations/${ORG_B}/members/${TECH_B1}`).set({
        uid: TECH_B1,
        orgId: ORG_B,
        displayName: 'Musa Ibrahim',
        role: 'technician',
        joinedAt: ts,
        updatedAt: ts,
      });
      await db.doc(`organisations/${ORG_B}/equipment/eq_beta_001`).set({
        id: 'eq_beta_001',
        orgId: ORG_B,
        ownerId: TECH_B1,
        orgName: 'Beta Microgrid Ltd',
        category: 'Inverter',
        manufacturer: 'Victron',
        model: 'MultiPlus-II',
        serialNumber: 'VIC-99102',
        siteName: 'Kano Microgrid',
        siteLocation: 'Kano',
        customerName: 'Kano Agro Hub',
        installationDate: '2025-01-10',
        status: 'Operational',
        version: 1,
        createdAt: ts,
        updatedAt: ts,
      });
    });
  });

  afterAll(async () => {
    await testEnv?.cleanup();
  });

  describe('Role-Based Access Control (RBAC)', () => {
    it('denies unauthenticated and unverified-email users from reading or writing org records', async () => {
      const unauth = testEnv.unauthenticatedContext();
      const unverified = testEnv.authenticatedContext(TECH_A1, { email_verified: false });

      await assertFails(
        unauth
          .firestore()
          .doc(`organisations/${ORG_A}/inspections/ins_unauth`)
          .set(buildValidInspectionPayload({ id: 'ins_unauth' }))
      );
      await assertFails(
        unverified
          .firestore()
          .doc(`organisations/${ORG_A}/inspections/ins_unverified`)
          .set(buildValidInspectionPayload({ id: 'ins_unverified' }))
      );
      await assertFails(unauth.firestore().doc(`organisations/${ORG_A}`).get());
      await assertFails(unverified.firestore().doc(`organisations/${ORG_A}`).get());
    });

    it('denies a technician from escalating their own role to supervisor', async () => {
      const techA1 = testEnv.authenticatedContext(TECH_A1, { email_verified: true });

      await assertFails(
        techA1.firestore().doc(`organisations/${ORG_A}/members/${TECH_A1}`).update({
          role: 'supervisor',
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        })
      );
    });

    it('restricts invite creation strictly to organisation supervisors', async () => {
      const techA1 = testEnv.authenticatedContext(TECH_A1, { email_verified: true });
      const supA = testEnv.authenticatedContext(SUP_A, { email_verified: true });
      const futureTs = firebase.firestore.Timestamp.fromMillis(Date.now() + 86_400_000);

      const invitePayload = (uid: string) => ({
        code: 'INV_ALPHA_2026',
        orgId: ORG_A,
        orgName: 'Alpha Solar Services',
        role: 'technician',
        createdByUid: uid,
        maxUses: 5,
        useCount: 0,
        active: true,
        expiresAt: futureTs,
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      });

      await assertFails(
        techA1
          .firestore()
          .doc(`organisations/${ORG_A}/invites/INV_ALPHA_2026`)
          .set(invitePayload(TECH_A1))
      );

      await assertSucceeds(
        supA
          .firestore()
          .doc(`organisations/${ORG_A}/invites/INV_ALPHA_2026`)
          .set(invitePayload(SUP_A))
      );
    });

    it('denies technicians from approving inspections or appending approvalEvents, while allowing supervisors', async () => {
      const techA1 = testEnv.authenticatedContext(TECH_A1, { email_verified: true });
      const supA = testEnv.authenticatedContext(SUP_A, { email_verified: true });
      const supB = testEnv.authenticatedContext(SUP_B, { email_verified: true });
      const insPath = `organisations/${ORG_A}/inspections/ins_test_001`;

      await assertSucceeds(techA1.firestore().doc(insPath).set(buildValidInspectionPayload()));

      // Same-org supervisor can read technician's inspection; cross-org supervisor is denied
      await assertSucceeds(supA.firestore().doc(insPath).get());
      await assertFails(supB.firestore().doc(insPath).get());

      // Technician cannot approve their own inspection
      await assertFails(
        techA1.firestore().doc(insPath).update({
          status: 'approved',
          approvedByUid: TECH_A1,
          approvedAt: firebase.firestore.FieldValue.serverTimestamp(),
          version: 2,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        })
      );

      // Technician cannot forge an approvalEvent
      await assertFails(
        techA1
          .firestore()
          .doc(`${insPath}/approvalEvents/evt_v2_approved`)
          .set({
            id: 'evt_v2_approved',
            inspectionId: 'ins_test_001',
            orgId: ORG_A,
            decision: 'approved',
            actorUid: TECH_A1,
            note: 'Self-approved',
            createdAt: firebase.firestore.FieldValue.serverTimestamp(),
          })
      );

      // Supervisor can return for review and then approve with server timestamp
      await assertSucceeds(
        supA.firestore().doc(insPath).update({
          status: 'under_review',
          reviewNote: 'Please verify battery lug torque before final sign-off.',
          version: 2,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        })
      );
      await assertSucceeds(
        supA.firestore().doc(insPath).update({
          status: 'approved',
          approvedByUid: SUP_A,
          approvedAt: firebase.firestore.FieldValue.serverTimestamp(),
          reviewNote: 'Verified and approved.',
          version: 3,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        })
      );

      // Supervisor can append an approvalEvent audit entry; updates/deletes are forbidden for everyone
      const eventRef = supA.firestore().doc(`${insPath}/approvalEvents/evt_v3_approved`);
      await assertSucceeds(
        eventRef.set({
          id: 'evt_v3_approved',
          inspectionId: 'ins_test_001',
          orgId: ORG_A,
          decision: 'approved',
          actorUid: SUP_A,
          note: 'Verified and approved.',
          createdAt: firebase.firestore.FieldValue.serverTimestamp(),
        })
      );
      await assertFails(eventRef.update({ note: 'Tampered note' }));
      await assertFails(eventRef.delete());
    });

    it('denies technicians from closing work orders while permitting supervisor sign-off closure', async () => {
      const techA1 = testEnv.authenticatedContext(TECH_A1, { email_verified: true });
      const supA = testEnv.authenticatedContext(SUP_A, { email_verified: true });
      const woPath = `organisations/${ORG_A}/workOrders/wo_test_001`;

      await assertSucceeds(techA1.firestore().doc(woPath).set(buildValidWorkOrderPayload()));

      // Technician cannot close work order
      await assertFails(
        techA1.firestore().doc(woPath).update({
          status: 'Closed',
          supervisorNote: 'Self closed',
          reviewedBy: 'Chinedu Okafor',
          reviewedByUid: TECH_A1,
          version: 2,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        })
      );

      // Supervisor can close work order with mandatory review metadata
      await assertSucceeds(
        supA.firestore().doc(woPath).update({
          status: 'Closed',
          supervisorNote: 'Verified DC busbar voltage under full load.',
          reviewedBy: 'Engr. Tunde Adeyemi',
          reviewedByUid: SUP_A,
          version: 2,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        })
      );
    });

    it('enforces equipment register RBAC across members, supervisors, and cross-organisation users', async () => {
      const techA1 = testEnv.authenticatedContext(TECH_A1, { email_verified: true });
      const techA2 = testEnv.authenticatedContext(TECH_A2, { email_verified: true });
      const supA = testEnv.authenticatedContext(SUP_A, { email_verified: true });
      const techB1 = testEnv.authenticatedContext(TECH_B1, { email_verified: true });
      const eqPath = `organisations/${ORG_A}/equipment/eq_inv_002`;
      const now = firebase.firestore.FieldValue.serverTimestamp();

      await assertSucceeds(
        techA1.firestore().doc(eqPath).set({
          id: 'eq_inv_002',
          orgId: ORG_A,
          ownerId: TECH_A1,
          orgName: 'Alpha Solar Services',
          category: 'Inverter',
          manufacturer: 'SolarEdge',
          model: 'SE10K-RWB48',
          serialNumber: 'SE-884210',
          siteName: 'Block B Inverter Room',
          siteLocation: 'Lagos',
          customerName: 'Lekki Cold-Chain Hub',
          installationDate: '2024-05-14',
          status: 'Operational',
          version: 1,
          createdAt: now,
          updatedAt: now,
        })
      );

      // Same-org peer can read; cross-org technician is denied
      await assertSucceeds(techA2.firestore().doc(eqPath).get());
      await assertFails(techB1.firestore().doc(eqPath).get());

      // Technician cannot delete equipment; only supervisor can
      await assertFails(techA1.firestore().doc(eqPath).delete());
      await assertSucceeds(supA.firestore().doc(eqPath).delete());
    });

    it('enforces strict PII isolation on /users/{userId} profiles', async () => {
      const techA1 = testEnv.authenticatedContext(TECH_A1, { email_verified: true });
      const supA = testEnv.authenticatedContext(SUP_A, { email_verified: true });
      const now = firebase.firestore.FieldValue.serverTimestamp();

      await assertSucceeds(
        techA1.firestore().doc(`users/${TECH_A1}`).set({
          uid: TECH_A1,
          email: 'chinedu@alphasolar.test',
          displayName: 'Chinedu Okafor',
          defaultOrgId: ORG_A,
          orgName: 'Alpha Solar Services',
          createdAt: now,
          updatedAt: now,
        })
      );

      await assertSucceeds(techA1.firestore().doc(`users/${TECH_A1}`).get());
      // Even same-org supervisor cannot read another user's private PII doc or list /users
      await assertFails(supA.firestore().doc(`users/${TECH_A1}`).get());
      await assertFails(supA.firestore().collection('users').get());
    });
  });

  describe('Inspection Ownership & Mandatory equipmentId Integrity', () => {
    it('enforces strict inspection ownership within and across organisations', async () => {
      const techA1 = testEnv.authenticatedContext(TECH_A1, { email_verified: true });
      const techA2 = testEnv.authenticatedContext(TECH_A2, { email_verified: true });
      const techB1 = testEnv.authenticatedContext(TECH_B1, { email_verified: true });
      const insPath = `organisations/${ORG_A}/inspections/ins_test_001`;

      await assertSucceeds(techA1.firestore().doc(insPath).set(buildValidInspectionPayload()));

      // Owner can read and update their own non-approved inspection
      await assertSucceeds(techA1.firestore().doc(insPath).get());
      await assertSucceeds(
        techA1.firestore().doc(insPath).update({
          additionalNotes: 'Updated lug torque notes offline.',
          version: 2,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        })
      );

      // Same-org non-owner technician is denied reading and updating
      await assertFails(techA2.firestore().doc(insPath).get());
      await assertFails(
        techA2.firestore().doc(insPath).update({
          additionalNotes: 'Unauthorized peer edit',
          version: 3,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        })
      );

      // Cross-org technician is denied reading and creating into ORG_A
      await assertFails(techB1.firestore().doc(insPath).get());
      await assertFails(
        techB1
          .firestore()
          .doc(`organisations/${ORG_A}/inspections/ins_cross_org`)
          .set(buildValidInspectionPayload({ id: 'ins_cross_org', ownerId: TECH_B1 }))
      );

      // Owner cannot reassign ownership (ownerId) or tamper with immutable isDemoData flag
      await assertFails(
        techA1.firestore().doc(insPath).update({
          ownerId: TECH_A2,
          version: 3,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        })
      );
      await assertFails(
        techA1.firestore().doc(insPath).update({
          isDemoData: true,
          version: 3,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        })
      );
    });

    it('locks approved inspections against further technician edits and restricts delete to owner drafts', async () => {
      const techA1 = testEnv.authenticatedContext(TECH_A1, { email_verified: true });
      const supA = testEnv.authenticatedContext(SUP_A, { email_verified: true });
      const draftPath = `organisations/${ORG_A}/inspections/ins_draft_001`;
      const submittedPath = `organisations/${ORG_A}/inspections/ins_sub_001`;

      // Owner can delete their own draft inspection
      await assertSucceeds(
        techA1
          .firestore()
          .doc(draftPath)
          .set(buildValidInspectionPayload({ id: 'ins_draft_001', status: 'draft' }))
      );
      await assertSucceeds(techA1.firestore().doc(draftPath).delete());

      // Owner cannot delete a submitted inspection, nor edit once approved
      await assertSucceeds(
        techA1
          .firestore()
          .doc(submittedPath)
          .set(buildValidInspectionPayload({ id: 'ins_sub_001', status: 'submitted' }))
      );
      await assertFails(techA1.firestore().doc(submittedPath).delete());

      await assertSucceeds(
        supA.firestore().doc(submittedPath).update({
          status: 'approved',
          approvedByUid: SUP_A,
          approvedAt: firebase.firestore.FieldValue.serverTimestamp(),
          reviewNote: 'Final sign-off',
          version: 2,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        })
      );
      await assertFails(
        techA1.firestore().doc(submittedPath).update({
          additionalNotes: 'Post-approval tampering attempt',
          version: 3,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        })
      );
    });

    it('rejects inspection creation when mandatory equipmentId is missing, blank, or malformed', async () => {
      const techA1 = testEnv.authenticatedContext(TECH_A1, { email_verified: true });

      // Blank equipmentId denied
      await assertFails(
        techA1
          .firestore()
          .doc(`organisations/${ORG_A}/inspections/ins_blank_eq`)
          .set(buildValidInspectionPayload({ id: 'ins_blank_eq', equipmentId: '' }))
      );

      // Malformed equipmentId with path separator denied
      await assertFails(
        techA1
          .firestore()
          .doc(`organisations/${ORG_A}/inspections/ins_bad_eq`)
          .set(buildValidInspectionPayload({ id: 'ins_bad_eq', equipmentId: 'eq/bad/id' }))
      );

      // Syntactically valid but unregistered equipmentId in ORG_A denied
      await assertFails(
        techA1
          .firestore()
          .doc(`organisations/${ORG_A}/inspections/ins_unregistered_eq`)
          .set(buildValidInspectionPayload({ id: 'ins_unregistered_eq', equipmentId: 'eq_nonexistent_999' }))
      );

      // Cross-org equipmentId (registered in ORG_B, not ORG_A) denied
      await assertFails(
        techA1
          .firestore()
          .doc(`organisations/${ORG_A}/inspections/ins_cross_org_eq`)
          .set(buildValidInspectionPayload({ id: 'ins_cross_org_eq', equipmentId: 'eq_beta_001' }))
      );

      // Omitted equipmentId denied
      const missingEqPayload = buildValidInspectionPayload({ id: 'ins_missing_eq' }) as Record<
        string,
        unknown
      >;
      delete missingEqPayload.equipmentId;
      await assertFails(
        techA1
          .firestore()
          .doc(`organisations/${ORG_A}/inspections/ins_missing_eq`)
          .set(missingEqPayload)
      );
    });

    it('validates every measurement and photo subcollection item independently and rejects embedded bypasses', async () => {
      const techA1 = testEnv.authenticatedContext(TECH_A1, { email_verified: true });
      const insId = 'ins_subcol_001';
      const insPath = `organisations/${ORG_A}/inspections/${insId}`;

      // Embedded non-empty structuredMeasurements or photoMetadata on parent doc is rejected
      await assertFails(
        techA1
          .firestore()
          .doc(`organisations/${ORG_A}/inspections/ins_embedded_meas`)
          .set(
            buildValidInspectionPayload({
              id: 'ins_embedded_meas',
              structuredMeasurements: [
                {
                  label: 'Battery Voltage',
                  value: '49.4',
                  unit: 'V',
                  point: 'DC busbar',
                  condition: 'Under load',
                  capturedAt: '2026-11-28T10:15:00Z',
                  capturedByUid: SUP_A,
                },
              ],
            })
          )
      );

      await assertSucceeds(techA1.firestore().doc(insPath).set(buildValidInspectionPayload({ id: insId })));

      // First measurement valid -> succeeds
      await assertSucceeds(
        techA1.firestore().doc(`${insPath}/measurements/m_00`).set({
          label: 'Battery Voltage',
          value: '49.4',
          unit: 'V',
          point: 'DC busbar',
          condition: 'Under load',
          capturedAt: '2026-11-28T10:15:00Z',
          capturedByUid: TECH_A1,
        })
      );

      // Second measurement with forged capturedByUid -> fails
      await assertFails(
        techA1.firestore().doc(`${insPath}/measurements/m_01`).set({
          label: 'AC Output Voltage',
          value: '229.5',
          unit: 'V',
          point: 'AC breaker',
          condition: 'Nominal',
          capturedAt: '2026-11-28T10:16:00Z',
          capturedByUid: SUP_A,
        })
      );

      // Second measurement with valid attribution -> succeeds
      await assertSucceeds(
        techA1.firestore().doc(`${insPath}/measurements/m_01`).set({
          label: 'AC Output Voltage',
          value: '229.5',
          unit: 'V',
          point: 'AC breaker',
          condition: 'Nominal',
          capturedAt: '2026-11-28T10:16:00Z',
          capturedByUid: TECH_A1,
        })
      );

      // First photo uploaded with valid storagePath + https downloadUrl -> succeeds
      await assertSucceeds(
        techA1.firestore().doc(`${insPath}/photos/ph_1`).set({
          id: 'ph_1',
          caption: 'Inverter panel',
          mimeType: 'image/jpeg',
          capturedAt: '2026-11-28T10:15:00Z',
          storagePath: `organisations/${ORG_A}/inspections/${insId}/ph_1.jpg`,
          downloadUrl: 'https://firebasestorage.googleapis.com/v0/b/test/o/ph_1.jpg',
          uploadState: 'uploaded',
        })
      );

      // Second photo claiming uploaded without downloadUrl -> fails
      await assertFails(
        techA1.firestore().doc(`${insPath}/photos/ph_2`).set({
          id: 'ph_2',
          caption: 'Battery terminals',
          mimeType: 'image/jpeg',
          capturedAt: '2026-11-28T10:16:00Z',
          storagePath: `organisations/${ORG_A}/inspections/${insId}/ph_2.jpg`,
          downloadUrl: '',
          uploadState: 'uploaded',
        })
      );

      // Second photo with cross-inspection storagePath -> fails
      await assertFails(
        techA1.firestore().doc(`${insPath}/photos/ph_2`).set({
          id: 'ph_2',
          caption: 'Battery terminals',
          mimeType: 'image/jpeg',
          capturedAt: '2026-11-28T10:16:00Z',
          storagePath: `organisations/${ORG_A}/inspections/other_ins/ph_2.jpg`,
          downloadUrl: 'https://firebasestorage.googleapis.com/v0/b/test/o/ph_2.jpg',
          uploadState: 'uploaded',
        })
      );

      // Second valid photo -> succeeds
      await assertSucceeds(
        techA1.firestore().doc(`${insPath}/photos/ph_2`).set({
          id: 'ph_2',
          caption: 'Battery terminals',
          mimeType: 'image/jpeg',
          capturedAt: '2026-11-28T10:16:00Z',
          storagePath: `organisations/${ORG_A}/inspections/${insId}/ph_2.jpg`,
          downloadUrl: 'https://firebasestorage.googleapis.com/v0/b/test/o/ph_2.jpg',
          uploadState: 'uploaded',
        })
      );

      // Owner can delete measurement/photo on non-approved inspection; peer tech cannot
      const techA2 = testEnv.authenticatedContext(TECH_A2, { email_verified: true });
      await assertFails(techA2.firestore().doc(`${insPath}/measurements/m_01`).delete());
      await assertFails(techA2.firestore().doc(`${insPath}/photos/ph_2`).delete());
      await assertSucceeds(techA1.firestore().doc(`${insPath}/measurements/m_01`).delete());
      await assertSucceeds(techA1.firestore().doc(`${insPath}/photos/ph_2`).delete());

      // Supervisor can approve inspection with existing child measurements/photos without touching child docs
      const supA = testEnv.authenticatedContext(SUP_A, { email_verified: true });
      await assertSucceeds(
        supA.firestore().doc(insPath).update({
          status: 'approved',
          approvedByUid: SUP_A,
          approvedAt: firebase.firestore.FieldValue.serverTimestamp(),
          reviewNote: 'Approved with existing subcollection evidence.',
          version: 2,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        })
      );

      // Once approved, technician cannot edit or delete remaining measurement/photo docs
      await assertFails(
        techA1.firestore().doc(`${insPath}/measurements/m_00`).update({ value: '50.0' })
      );
      await assertFails(techA1.firestore().doc(`${insPath}/measurements/m_00`).delete());
      await assertFails(techA1.firestore().doc(`${insPath}/photos/ph_1`).delete());
    });
  });

  describe('Storage Bucket Permissions', () => {
    it('enforces default-deny, inspection doc existence, owner/supervisor access, content type, and supervisor-only deletion', async () => {
      const techA1 = testEnv.authenticatedContext(TECH_A1, { email_verified: true });
      const techA1Unverified = testEnv.authenticatedContext(TECH_A1, { email_verified: false });
      const techA2 = testEnv.authenticatedContext(TECH_A2, { email_verified: true });
      const supA = testEnv.authenticatedContext(SUP_A, { email_verified: true });
      const techB1 = testEnv.authenticatedContext(TECH_B1, { email_verified: true });
      const supB = testEnv.authenticatedContext(SUP_B, { email_verified: true });

      const sampleJpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
      const photoPath = `organisations/${ORG_A}/inspections/ins_storage_001/ph_001.jpg`;

      const putPhoto = (
        ctx: ReturnType<RulesTestEnvironment['authenticatedContext']>,
        path: string,
        contentType: string,
        bytes: Uint8Array = sampleJpegBytes
      ) => Promise.resolve(ctx.storage().ref(path).put(bytes, { contentType }));

      // 1) Arbitrary outside-scope path is denied (default-deny)
      await assertFails(putPhoto(techA1, 'public/unscoped.jpg', 'image/jpeg'));

      // 2) Uploading before the Firestore inspection document exists is denied
      await assertFails(putPhoto(techA1, photoPath, 'image/jpeg'));

      // 3) Create the Firestore inspection document owned by TECH_A1
      await assertSucceeds(
        techA1
          .firestore()
          .doc(`organisations/${ORG_A}/inspections/ins_storage_001`)
          .set(buildValidInspectionPayload({ id: 'ins_storage_001' }))
      );

      // 4) Unverified user, non-owner same-org technician, and cross-org users are denied uploading
      await assertFails(putPhoto(techA1Unverified, photoPath, 'image/jpeg'));
      await assertFails(putPhoto(techA2, photoPath, 'image/jpeg'));
      await assertFails(putPhoto(techB1, photoPath, 'image/jpeg'));
      await assertFails(putPhoto(supB, photoPath, 'image/jpeg'));

      // 5) Owning technician uploading a valid JPEG succeeds
      await assertSucceeds(putPhoto(techA1, photoPath, 'image/jpeg'));

      // 6) Read access: owning technician & same-org supervisor allowed; unverified, peer tech & cross-org denied
      await assertSucceeds(techA1.storage().ref(photoPath).getMetadata());
      await assertSucceeds(supA.storage().ref(photoPath).getMetadata());
      await assertFails(techA1Unverified.storage().ref(photoPath).getMetadata());
      await assertFails(techA2.storage().ref(photoPath).getMetadata());
      await assertFails(techB1.storage().ref(photoPath).getMetadata());
      await assertFails(supB.storage().ref(photoPath).getMetadata());

      // 7) Invalid contentType, disallowed file extension, and >5 MB payload are denied
      await assertFails(
        putPhoto(
          techA1,
          `organisations/${ORG_A}/inspections/ins_storage_001/ph_bad_mime.jpg`,
          'application/octet-stream'
        )
      );
      await assertFails(
        putPhoto(
          techA1,
          `organisations/${ORG_A}/inspections/ins_storage_001/payload.exe`,
          'image/jpeg'
        )
      );
      const oversizedBytes = new Uint8Array(5 * 1024 * 1024 + 64);
      await assertFails(
        putPhoto(
          techA1,
          `organisations/${ORG_A}/inspections/ins_storage_001/ph_oversized.jpg`,
          'image/jpeg',
          oversizedBytes
        )
      );

      // 8) Delete access: peer tech & cross-org supervisor denied; owner allowed while non-approved; locked after approval (supervisor still allowed)
      await assertFails(techA2.storage().ref(photoPath).delete());
      await assertFails(supB.storage().ref(photoPath).delete());
      await assertSucceeds(techA1.storage().ref(photoPath).delete());

      // Re-upload photo, then approve inspection -> owner can no longer delete; supervisor can
      await assertSucceeds(putPhoto(techA1, photoPath, 'image/jpeg'));
      await assertSucceeds(
        supA.firestore().doc(`organisations/${ORG_A}/inspections/ins_storage_001`).update({
          status: 'approved',
          approvedByUid: SUP_A,
          approvedAt: firebase.firestore.FieldValue.serverTimestamp(),
          reviewNote: 'Approved evidence locked.',
          version: 2,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        })
      );
      await assertFails(techA1.storage().ref(photoPath).delete());
      await assertSucceeds(supA.storage().ref(photoPath).delete());
    });
  });
});
