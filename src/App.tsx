import { lazy, Suspense, useState } from 'react';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { FieldOpsProvider, useFieldOps } from './context/FieldOpsContext';
import { AppShell, type NavSection } from './components/layout/AppShell';
import type { InspectionPhoto } from './types/fieldops';
import { DashboardView } from './features/dashboard/DashboardView';

const InspectionsListView = lazy(() =>
  import('./features/inspections/InspectionsListView').then((m) => ({
    default: m.InspectionsListView,
  }))
);
const NewInspectionForm = lazy(() =>
  import('./features/inspections/NewInspectionForm').then((m) => ({
    default: m.NewInspectionForm,
  }))
);
const InspectionDetailView = lazy(() =>
  import('./features/inspections/InspectionDetailView').then((m) => ({
    default: m.InspectionDetailView,
  }))
);
const HybridControlCentreView = lazy(() =>
  import('./features/hybrid-control/HybridControlCentreView').then((m) => ({
    default: m.HybridControlCentreView,
  }))
);
const WorkOrdersView = lazy(() =>
  import('./features/work-orders/WorkOrdersView').then((m) => ({
    default: m.WorkOrdersView,
  }))
);
const EquipmentView = lazy(() =>
  import('./features/equipment/EquipmentView').then((m) => ({
    default: m.EquipmentView,
  }))
);
const ServiceReportsView = lazy(() =>
  import('./features/reports/ServiceReportsView').then((m) => ({
    default: m.ServiceReportsView,
  }))
);
const SettingsView = lazy(() =>
  import('./features/settings/SettingsView').then((m) => ({
    default: m.SettingsView,
  }))
);

function RouteLoadingFallback() {
  return (
    <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
      <p className="text-xs font-medium text-slate-600">Loading workspace view...</p>
    </div>
  );
}

function FieldOpsWorkspace() {
  const { ready, inspections } = useFieldOps();
  const [section, setSection] = useState<NavSection>('dashboard');
  const [selectedInspectionId, setSelectedInspectionId] = useState<string | null>(null);
  const [reportInspectionId, setReportInspectionId] = useState<string | null>(null);
  const [pendingScanPhotos, setPendingScanPhotos] = useState<InspectionPhoto[]>([]);

  const selectedInspection =
    inspections.find((i) => i.id === selectedInspectionId) || inspections[0] || null;

  const openInspection = (id: string) => {
    setSelectedInspectionId(id);
    setSection('inspection_detail');
  };

  const openReport = (id: string) => {
    setReportInspectionId(id);
    setSection('reports');
  };

  const handleQuickScanToForm = (photo: InspectionPhoto) => {
    setPendingScanPhotos([photo]);
    setSection('new_inspection');
  };

  const handleNavigate = (target: NavSection) => {
    if (target !== 'new_inspection') {
      setPendingScanPhotos([]);
    }
    setSection(target);
  };

  const breadcrumbMap: Record<NavSection, string> = {
    dashboard: 'Operations Overview',
    inspections: 'Inspections',
    new_inspection: 'Inspections / New Capture',
    inspection_detail: selectedInspection
      ? `Inspections / ${selectedInspection.reference}`
      : 'Inspection Details',
    work_orders: 'Work Orders',
    equipment: 'Equipment Register',
    hybrid_control: 'Hybrid Intelligence Control Centre',
    reports: 'Service Reports',
    settings: 'Workspace Settings',
  };

  if (!ready) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
        <div className="text-center space-y-2">
          <p className="text-sm font-semibold text-slate-900">FieldOps AI</p>
          <p className="text-xs text-slate-500">
            Loading offline IndexedDB repository and probing AI readiness...
          </p>
        </div>
      </div>
    );
  }

  return (
    <AppShell
      activeSection={section}
      breadcrumb={breadcrumbMap[section]}
      onNavigate={handleNavigate}
    >
      {section === 'dashboard' && (
        <DashboardView
          onNavigate={handleNavigate}
          onOpenInspection={openInspection}
          onQuickScanToForm={handleQuickScanToForm}
        />
      )}

      <Suspense fallback={<RouteLoadingFallback />}>
        {section === 'inspections' && (
          <InspectionsListView
            onNewInspection={() => {
              setPendingScanPhotos([]);
              setSection('new_inspection');
            }}
            onOpenInspection={openInspection}
          />
        )}

        {section === 'new_inspection' && (
          <NewInspectionForm
            initialPhotos={pendingScanPhotos}
            onCancel={() => {
              setPendingScanPhotos([]);
              setSection('inspections');
            }}
            onCreated={(id) => {
              setPendingScanPhotos([]);
              openInspection(id);
            }}
          />
        )}

        {section === 'inspection_detail' && selectedInspection && (
          <InspectionDetailView
            inspection={selectedInspection}
            onBack={() => setSection('inspections')}
            onOpenReport={openReport}
            onWorkOrderCreated={() => setSection('work_orders')}
          />
        )}

        {section === 'work_orders' && <WorkOrdersView />}

        {section === 'equipment' && <EquipmentView />}

        {section === 'hybrid_control' && <HybridControlCentreView />}

        {section === 'reports' && (
          <ServiceReportsView initialInspectionId={reportInspectionId} />
        )}

        {section === 'settings' && <SettingsView />}
      </Suspense>
    </AppShell>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <FieldOpsProvider>
        <FieldOpsWorkspace />
      </FieldOpsProvider>
    </ErrorBoundary>
  );
}
