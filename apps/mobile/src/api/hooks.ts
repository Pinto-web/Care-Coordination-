import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api from './client';
import type { z } from 'zod';
import { sendOrQueue } from '../offline/queue';

// ─── Auth ─────────────────────────────────────────────────────────────────────

export const useLogin = () =>
  useMutation({
    mutationFn: (data: { email: string; password: string }) =>
      api.post('/auth/login', data).then(r => r.data),
  });

export const useSignup = () =>
  useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post('/auth/signup', data).then(r => r.data),
  });

export const useMe = () =>
  useQuery({
    queryKey: ['me'],
    queryFn: () => api.get('/auth/me').then(r => r.data),
    retry: false,
  });

export const useUpdateTimezone = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (timezone: string) =>
      api.patch('/auth/me/timezone', { timezone }).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['me'] });
      qc.invalidateQueries({ queryKey: ['adherence'] });
      qc.invalidateQueries({ queryKey: ['wellness'] });
      qc.invalidateQueries({ queryKey: ['risk'] });
    },
  });
};

// ─── Medications ───────────────────────────────────────────────────────────────

export const useMedications = (patientUsername?: string) =>
  useQuery({
    queryKey: ['medications', patientUsername],
    queryFn: () =>
      api.get('/medications', { params: { patientUsername } }).then(r => r.data),
    enabled: !!patientUsername,
  });

export const useAddMedication = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post('/medications', data).then(r => r.data),
    onSuccess: (_, variables) => {
      const p = variables.patientUsername as string | undefined;
      qc.invalidateQueries({ queryKey: ['medications', p] });
      qc.invalidateQueries({ queryKey: ['adherence'] });
      qc.invalidateQueries({ queryKey: ['patient-dossier'] });
      qc.invalidateQueries({ queryKey: ['my-patients'] });
      qc.invalidateQueries({ queryKey: ['caregiver-patient-detail'] });
    },
  });
};

export const useConfirmIntake = () => {
  const qc = useQueryClient();
  return useMutation({
    // Goes through the offline queue: if the server is unreachable the dose is saved locally and
    // replayed (de-duplicated by client UUID) when the connection returns.
    mutationFn: async ({ id, ...data }: { id: string; slot?: string; nfcTag?: string; confirmationMethod?: string }) => {
      const r = await sendOrQueue<{ message?: string; queued?: boolean }>('dose_confirm', `/medications/${id}/confirm`, data);
      return r.queued
        ? { success: true, queued: true, message: 'No connection — dose saved on this phone and will sync automatically.' }
        : r.data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['medications'] });
      qc.invalidateQueries({ queryKey: ['adherence'] });
      qc.invalidateQueries({ queryKey: ['risk'] });
      qc.invalidateQueries({ queryKey: ['caregiver-patient-detail'] });
    },
  });
};

export const useDeleteMedication = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/medications/${id}`).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['medications'] });
      qc.invalidateQueries({ queryKey: ['adherence'] });
      qc.invalidateQueries({ queryKey: ['patient-dossier'] });
      qc.invalidateQueries({ queryKey: ['my-patients'] });
      qc.invalidateQueries({ queryKey: ['caregiver-patient-detail'] });
    },
  });
};

// ─── Adherence ─────────────────────────────────────────────────────────────────

export const useAdherence = (patientUsername?: string) =>
  useQuery({
    queryKey: ['adherence', patientUsername],
    queryFn: () =>
      api.get('/adherence', { params: { patientUsername } }).then(r => r.data),
    enabled: !!patientUsername,
    refetchInterval: 60_000,
  });

// ─── Wellness ──────────────────────────────────────────────────────────────────

export const useWellness = (patientUsername?: string) =>
  useQuery({
    queryKey: ['wellness', patientUsername],
    queryFn: () =>
      api.get('/wellness', { params: { patientUsername } }).then(r => r.data),
    enabled: !!patientUsername,
  });

export const useSubmitWellness = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (data: Record<string, unknown>) => {
      const r = await sendOrQueue<{ message?: string; queued?: boolean }>('checkin', '/wellness', data);
      return r.queued
        ? { success: true, queued: true, message: 'No connection — check-in saved on this phone and will sync automatically.' }
        : r.data;
    },
    onSuccess: (_, variables) => {
      qc.invalidateQueries({ queryKey: ['wellness', variables.patientUsername as string] });
      qc.invalidateQueries({ queryKey: ['risk', variables.patientUsername as string] });
    },
  });
};

// ─── Risk ──────────────────────────────────────────────────────────────────────

export const useRiskAssessment = (patientUsername?: string) =>
  useQuery({
    queryKey: ['risk', patientUsername],
    queryFn: () =>
      api.get('/risk', { params: { patientUsername } }).then(r => r.data),
    enabled: !!patientUsername,
    refetchInterval: 2 * 60_000, // refresh every 2 min
  });

export const useSimulateMissed = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { patientUsername: string }) =>
      api.post('/risk/simulate-missed-event', data).then(r => r.data),
    onSuccess: (_, variables) => {
      qc.invalidateQueries({ queryKey: ['risk', variables.patientUsername] });
      qc.invalidateQueries({ queryKey: ['caregiver-alerts', variables.patientUsername] });
    },
  });
};

// ─── Caregiver Alerts ──────────────────────────────────────────────────────────

export const useCaregiverAlerts = (patientUsername?: string) =>
  useQuery({
    queryKey: ['caregiver-alerts', patientUsername],
    queryFn: () =>
      api.get('/caregiver/alerts', { params: { patientUsername } }).then(r => r.data),
    enabled: !!patientUsername,
    refetchInterval: 30_000,
  });

export const useAcknowledgeAlert = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action?: string }) =>
      api.post(`/caregiver/alerts/${id}/acknowledge`, { action }).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['caregiver-alerts'] });
      qc.invalidateQueries({ queryKey: ['caregiver-patient-detail'] });
      qc.invalidateQueries({ queryKey: ['patient-dossier'] });
    },
  });
};

export type FeedbackLabel = 'acted' | 'not_acted' | 'not_relevant';

export const useResolveAlert = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, note, feedbackLabel }: { id: string; note?: string; feedbackLabel?: FeedbackLabel }) =>
      api.post(`/caregiver/alerts/${id}/resolve`, { note, feedbackLabel }).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['caregiver-alerts'] });
      qc.invalidateQueries({ queryKey: ['sos-active'] });
      qc.invalidateQueries({ queryKey: ['caregiver-patient-detail'] });
      qc.invalidateQueries({ queryKey: ['patient-dossier'] });
      qc.invalidateQueries({ queryKey: ['hospital-overview'] });
    },
  });
};

export const useSubmitAlertFeedback = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, label, note }: { id: string; label: FeedbackLabel; note?: string }) =>
      api.post(`/caregiver/alerts/${id}/feedback`, { label, note }).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['caregiver-alerts'] });
      qc.invalidateQueries({ queryKey: ['caregiver-patient-detail'] });
    },
  });
};

// ─── Hospital ──────────────────────────────────────────────────────────────────

export const useHospitals = () =>
  useQuery({
    queryKey: ['hospitals'],
    queryFn: () => api.get('/hospital/list').then(r => r.data),
  });

export const useDoctors = (hospital?: string, department?: string) =>
  useQuery({
    queryKey: ['doctors', hospital, department],
    queryFn: () =>
      api.get('/hospital/doctors', { params: { hospital, department } }).then(r => r.data),
  });

export const useGenerateDoctorCode = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { hospitalName?: string; specialization?: string }) =>
      api.post('/hospital/generate-code', data).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['doctor-codes'] });
      qc.invalidateQueries({ queryKey: ['audit-logs'] });
    },
  });
};

export const useDoctorCodes = () =>
  useQuery({
    queryKey: ['doctor-codes'],
    queryFn: () => api.get('/hospital/codes').then(r => r.data),
  });

export const useMyPatients = (doctorEmail?: string) =>
  useQuery({
    queryKey: ['my-patients', doctorEmail],
    queryFn: () =>
      api.get('/hospital/my-patients', { params: { doctorEmail } }).then(r => r.data),
    enabled: !!doctorEmail,
  });

export const useSelectDoctor = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post('/hospital/select-doctor', data).then(r => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }),
  });
};

export const useAddDisease = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post('/hospital/patient-disease', data).then(r => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['my-patients'] }),
  });
};

// ─── Medical Info ──────────────────────────────────────────────────────────────

export const useDrugSearch = (query?: string) =>
  useQuery({
    queryKey: ['drug-search', query],
    queryFn: () =>
      api.get('/medical-info/drug-search', { params: { query } }).then(r => r.data),
    enabled: !!query && query.length >= 3,
  });

// ─── SOS ───────────────────────────────────────────────────────────────────────

export interface SosAlert {
  id: string;
  patientUsername: string;
  elderlyName?: string | null;
  title: string;
  message: string;
  acknowledged: boolean;
  acknowledgedAt?: string | null;
  resolvedAt?: string | null;
  locationLat?: number | null;
  locationLng?: number | null;
  createdAt: string;
}

/** Open SOS alerts visible to me. Polled as a fallback when remote push isn't available. */
export const useActiveSos = (enabled = true) =>
  useQuery<SosAlert[]>({
    queryKey: ['sos-active'],
    queryFn: () => api.get('/sos/active').then(r => r.data),
    enabled,
    refetchInterval: 10_000,
    refetchIntervalInBackground: true,
  });

export const useAcknowledgeSos = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post(`/sos/${id}/acknowledge`).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sos-active'] });
      qc.invalidateQueries({ queryKey: ['caregiver-alerts'] });
      qc.invalidateQueries({ queryKey: ['caregiver-patient-detail'] });
      qc.invalidateQueries({ queryKey: ['patient-dossier'] });
      qc.invalidateQueries({ queryKey: ['hospital-overview'] });
    },
  });
};

export const useResolveSos = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, note }: { id: string; note?: string }) =>
      api.post(`/sos/${id}/resolve`, { note }).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sos-active'] });
      qc.invalidateQueries({ queryKey: ['caregiver-alerts'] });
      qc.invalidateQueries({ queryKey: ['caregiver-patient-detail'] });
      qc.invalidateQueries({ queryKey: ['patient-dossier'] });
      qc.invalidateQueries({ queryKey: ['hospital-overview'] });
    },
  });
};

// ─── Care circle ───────────────────────────────────────────────────────────────

export const useLinkCode = (enabled = true) =>
  useQuery<{ linkCode: string }>({
    queryKey: ['link-code'],
    queryFn: () => api.get('/care-circle/link-code').then(r => r.data),
    enabled,
    staleTime: Infinity,
  });

export const useLinkedCaregivers = (enabled = true) =>
  useQuery<Array<{ caregiverId: string; name: string; email: string; relationship?: string | null; linkedAt?: string }>>({
    queryKey: ['linked-caregivers'],
    queryFn: () => api.get('/care-circle/caregivers').then(r => r.data),
    enabled,
  });

export const useRotateLinkCode = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post('/care-circle/link-code/rotate').then(r => r.data as { success: boolean; linkCode: string }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['link-code'] }),
  });
};

export const useRemoveCaregiver = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (caregiverId: string) => api.delete(`/care-circle/caregivers/${encodeURIComponent(caregiverId)}`).then(r => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['linked-caregivers'] }),
  });
};

export const useUpdateCaregiverRelationship = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ caregiverId, relationship }: { caregiverId: string; relationship: string }) =>
      api.patch(`/care-circle/caregivers/${encodeURIComponent(caregiverId)}`, { relationship }).then(r => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['linked-caregivers'] }),
  });
};

export const useLinkedPatients = (enabled = true) =>
  useQuery<Array<{ name: string; patientUsername: string }>>({
    queryKey: ['linked-patients'],
    queryFn: () => api.get('/care-circle/patients').then(r => r.data),
    enabled,
  });

export const useLinkPatient = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => api.post('/care-circle/link', { code }).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['linked-patients'] });
      qc.invalidateQueries({ queryKey: ['caregiver-alerts'] });
      qc.invalidateQueries({ queryKey: ['sos-active'] });
      qc.invalidateQueries({ queryKey: ['caregiver-patient-detail'] });
    },
  });
};

export const useUnlinkPatient = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patientUsername: string) => api.delete(`/care-circle/link/${encodeURIComponent(patientUsername)}`).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['linked-patients'] });
      qc.invalidateQueries({ queryKey: ['caregiver-alerts'] });
      qc.invalidateQueries({ queryKey: ['sos-active'] });
    },
  });
};

// ─── Phase 6B: Doctor Dossier & Caregiver Patient Detail ──────────────────────

export const usePatientDossier = (patientUsername?: string) =>
  useQuery({
    queryKey: ['patient-dossier', patientUsername],
    queryFn: () =>
      api.get(`/hospital/patients/${encodeURIComponent(patientUsername!)}/dossier`).then(r => r.data),
    enabled: !!patientUsername,
  });

export const useAddClinicalNote = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ patientUsername, category, note }: { patientUsername: string; category: string; note: string }) =>
      api.post(`/hospital/patients/${encodeURIComponent(patientUsername)}/notes`, { category, note }).then(r => r.data),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['patient-dossier', vars.patientUsername] });
      qc.invalidateQueries({ queryKey: ['caregiver-patient-detail', vars.patientUsername] });
    },
  });
};

export const useCaregiverPatientDetail = (patientUsername?: string) =>
  useQuery({
    queryKey: ['caregiver-patient-detail', patientUsername],
    queryFn: () =>
      api.get(`/caregiver/patients/${encodeURIComponent(patientUsername!)}/detail`).then(r => r.data),
    enabled: !!patientUsername,
    refetchInterval: 30_000,
  });

// ─── Phase 6C: Hospital Admin Invitations ──────────────────────────────────────

export interface AdminInvitation {
  id: string;
  code: string;
  hospitalName: string;
  invitedEmail?: string | null;
  invitedByEmail?: string | null;
  isUsed: boolean;
  usedByEmail?: string | null;
  usedByName?: string | null;
  expiresAt: string;
  createdAt: string;
  status: 'active' | 'used' | 'expired';
}

export const useAdminInvitations = () =>
  useQuery<AdminInvitation[]>({
    queryKey: ['admin-invitations'],
    queryFn: () => api.get('/hospital/admin-invitations').then(r => r.data),
  });

export const useCreateAdminInvitation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { hospitalName?: string; invitedEmail?: string; expiresInDays?: number }) =>
      api.post('/hospital/admin-invitations', data).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-invitations'] });
      qc.invalidateQueries({ queryKey: ['audit-logs'] });
    },
  });
};

// ─── Phase 11: Hospital Admin Privacy-Safe Overview & Directory ───────────────

export interface HospitalOverview {
  scope: string;
  enrolledPatients: number;
  totalDoctors: number;
  totalHospitals: number;
  today: {
    date: string;
    adherencePct: number;
    takenDoses: number;
    missedDoses: number;
    checkedInPatients: number;
    checkinCompletionPct: number;
  };
  riskDistribution: { LOW: number; MEDIUM: number; HIGH: number; CRITICAL: number };
  openAlerts: { total: number; LOW: number; MEDIUM: number; HIGH: number; CRITICAL: number; activeSos: number };
  privacyNotice: string;
}

export interface PatientDirectoryEntry {
  id: string;
  name: string;
  patientUsername: string | null;
  hospital: string | null;
  assignedDoctorName: string | null;
  timezone: string;
  caregiverCount: number;
  createdAt: string;
}

export const useHospitalOverview = (hospital?: string) =>
  useQuery<HospitalOverview>({
    queryKey: ['hospital-overview', hospital ?? 'all'],
    queryFn: () =>
      api.get('/hospital/overview', { params: hospital && hospital !== 'All' ? { hospital } : undefined }).then(r => r.data),
    refetchInterval: 60_000,
  });

export const useHospitalPatientDirectory = (hospital?: string) =>
  useQuery<PatientDirectoryEntry[]>({
    queryKey: ['hospital-patients-directory', hospital ?? 'all'],
    queryFn: () =>
      api.get('/hospital/patients-directory', { params: hospital && hospital !== 'All' ? { hospital } : undefined }).then(r => r.data),
  });

export const useRevokeAdminInvitation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/hospital/admin-invitations/${encodeURIComponent(id)}`).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-invitations'] });
      qc.invalidateQueries({ queryKey: ['audit-logs'] });
    },
  });
};

// ─── Phase 14–16: Clinical Safety, Reporting, Quiet Hours, Records & Governance

export type InteractionWarningType =
  | 'DRUG_INTERACTION'
  | 'DUPLICATE_THERAPY'
  | 'ALLERGY_CONFLICT'
  | 'DISEASE_CONTRAINDICATION'
  | 'TIMING_SPACING'
  | 'DOSE_CEILING'
  | 'RENAL_AGE_GUARDRAIL'
  | 'FDA_LABEL_CAUTION';

export interface DrugInteractionWarning {
  severity: 'HIGH' | 'MODERATE';
  type: InteractionWarningType;
  candidateDrug: string;
  conflictingDrug: string;
  summary: string;
  guidance: string;
  recommendedSlot?: 'Morning' | 'Afternoon' | 'Evening' | 'Night';
  conflictingCondition?: string;
  conflictingAllergen?: string;
  labelExcerpt?: string;
  dailyDoseMg?: number;
  maxDailyDoseMg?: number;
  source?: string;
}

export interface InteractionCheckResponse {
  medicationName: string;
  activeCount: number;
  diseaseCount?: number;
  allergyCount?: number;
  normalizedDrug?: {
    rxcui: string | null;
    genericIngredients: string[];
    source: string;
    fromCache: boolean;
  };
  clinicalProfile?: {
    age?: number | null;
    weightKg?: number | null;
    egfr?: number | null;
  } | null;
  hasHighSeverity: boolean;
  hasAllergyConflict?: boolean;
  caregiverBlocked?: boolean;
  requiresOverrideReason?: boolean;
  summaryCounts?: {
    drugInteraction: number;
    duplicateTherapy: number;
    allergy: number;
    disease: number;
    timing: number;
    doseCeiling?: number;
    renalAge?: number;
    fdaLabel?: number;
  };
  warnings: DrugInteractionWarning[];
}

export const useCheckInteractions = () =>
  useMutation({
    mutationFn: (data: {
      patientUsername: string;
      medicationName: string;
      dosage?: string;
      timeSlots?: Array<{ slot: string; time: string }>;
    }) =>
      api.post<InteractionCheckResponse>(
        '/medications/check-interactions',
        data,
      ).then(r => r.data),
  });

export const useUpdateClinicalProfile = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      patientUsername,
      age,
      weightKg,
      egfr,
    }: {
      patientUsername: string;
      age?: number | null;
      weightKg?: number | null;
      egfr?: number | null;
    }) =>
      api.patch(`/hospital/patients/${encodeURIComponent(patientUsername)}/clinical-profile`, {
        age,
        weightKg,
        egfr,
      }).then(r => r.data),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['patient-dossier', vars.patientUsername] });
      qc.invalidateQueries({ queryKey: ['caregiver-patient-detail', vars.patientUsername] });
    },
  });
};

export interface PatientAllergyItem {
  id: string;
  patientId: string;
  allergen: string;
  reaction?: string | null;
  severity: 'Mild' | 'Moderate' | 'Severe';
  notes?: string | null;
  recordedBy?: string | null;
  createdAt: string;
}

export const usePatientAllergies = (patientUsername?: string) =>
  useQuery<PatientAllergyItem[]>({
    queryKey: ['patient-allergies', patientUsername],
    queryFn: () =>
      api.get(`/hospital/patients/${encodeURIComponent(patientUsername!)}/allergies`).then(r => r.data),
    enabled: !!patientUsername,
  });

export const useAddAllergy = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      patientUsername,
      ...data
    }: {
      patientUsername: string;
      allergen: string;
      reaction?: string;
      severity?: 'Mild' | 'Moderate' | 'Severe';
      notes?: string;
    }) =>
      api.post(`/hospital/patients/${encodeURIComponent(patientUsername)}/allergies`, data).then(r => r.data),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['patient-allergies', vars.patientUsername] });
      qc.invalidateQueries({ queryKey: ['patient-dossier', vars.patientUsername] });
      qc.invalidateQueries({ queryKey: ['caregiver-patient-detail', vars.patientUsername] });
    },
  });
};

export const useDeleteAllergy = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ patientUsername, id }: { patientUsername: string; id: string }) =>
      api.delete(`/hospital/patients/${encodeURIComponent(patientUsername)}/allergies/${encodeURIComponent(id)}`).then(r => r.data),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['patient-allergies', vars.patientUsername] });
      qc.invalidateQueries({ queryKey: ['patient-dossier', vars.patientUsername] });
      qc.invalidateQueries({ queryKey: ['caregiver-patient-detail', vars.patientUsername] });
    },
  });
};

export const useSnoozeDose = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, slot, minutes = 30 }: { id: string; slot: string; minutes?: number }) =>
      api.post(`/medications/${id}/snooze`, { slot, minutes }).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['adherence'] });
      qc.invalidateQueries({ queryKey: ['medications'] });
    },
  });
};

export const useSkipDose = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, slot, reason }: { id: string; slot: string; reason: string }) =>
      api.post(`/medications/${id}/skip`, { slot, reason }).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['adherence'] });
      qc.invalidateQueries({ queryKey: ['medications'] });
      qc.invalidateQueries({ queryKey: ['risk'] });
    },
  });
};

export const useFetchClinicalReport = () =>
  useMutation({
    mutationFn: (patientUsername: string) =>
      api.get<{ summaryText: string; printableHtml: string; generatedAt: string }>(
        `/hospital/patients/${encodeURIComponent(patientUsername)}/clinical-report`,
      ).then(r => r.data),
  });

export interface NotificationPreferences {
  quietHoursEnabled: boolean;
  quietHoursStart: number;
  quietHoursEnd: number;
  digestIntervalMinutes: number;
  timezone: string;
  safetyNotice: string;
}

export const useNotificationPreferences = () =>
  useQuery<NotificationPreferences>({
    queryKey: ['notification-preferences'],
    queryFn: () => api.get('/notifications/preferences').then(r => r.data),
  });

export const useUpdateNotificationPreferences = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<Pick<NotificationPreferences, 'quietHoursEnabled' | 'quietHoursStart' | 'quietHoursEnd' | 'digestIntervalMinutes'>>) =>
      api.patch('/notifications/preferences', data).then(r => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notification-preferences'] }),
  });
};

export interface MlMetricsResponse {
  status: 'online' | 'offline' | 'ml_service_not_configured';
  eligibleFeedbackCount: number;
  error?: string;
  ml: {
    model_loaded: boolean;
    model_version: string;
    algorithm?: string;
    feature_count?: number;
    trained_at?: string | null;
    live_metrics?: {
      accuracy?: number;
      macro_f1?: number;
      send_recall?: number;
      send_to_defer_rate?: number;
      brier_score?: number;
      ece?: number;
      feedback_samples_used?: number;
    } | null;
    live_telemetry?: {
      requests_total: number;
      strategy_counts: { SEND: number; GROUP: number; DEFER: number };
      strategy_shares: { SEND: number; GROUP: number; DEFER: number };
      clinical_guardrail_overrides: number;
      low_confidence_fallbacks: number;
      latency_ms: { p50: number; p95: number; window_size: number };
    } | null;
    training_evaluation?: {
      test_metrics?: {
        macro_f1?: number;
        send_recall?: number;
        send_to_defer_rate?: number;
        brier_score?: number;
        ece?: number;
      };
      inference_latency?: { p95_ms?: number };
    } | null;
  } | null;
}

export const useMlMetrics = (enabled = true) =>
  useQuery<MlMetricsResponse>({
    queryKey: ['ml-metrics'],
    queryFn: () => api.get('/caregiver/ml/metrics').then(r => r.data),
    enabled,
    staleTime: 30_000,
  });

export const useRetrainMl = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post('/caregiver/ml/retrain').then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['audit-logs'] });
      qc.invalidateQueries({ queryKey: ['ml-metrics'] });
    },
  });
};

export interface AppointmentItem {
  id: string;
  patientUsername: string;
  title: string;
  doctorName?: string | null;
  location?: string | null;
  scheduledAt: string;
  notes?: string | null;
  status: 'scheduled' | 'completed' | 'cancelled';
}

export const useAppointments = (patientUsername?: string) =>
  useQuery<AppointmentItem[]>({
    queryKey: ['appointments', patientUsername],
    queryFn: () => api.get('/records/appointments', { params: { patientUsername } }).then(r => r.data),
    enabled: !!patientUsername,
  });

export const useCreateAppointment = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { patientUsername: string; title: string; doctorName?: string; location?: string; scheduledAt: string; notes?: string }) =>
      api.post('/records/appointments', data).then(r => r.data),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['appointments', vars.patientUsername] });
      qc.invalidateQueries({ queryKey: ['patient-dossier', vars.patientUsername] });
      qc.invalidateQueries({ queryKey: ['caregiver-patient-detail', vars.patientUsername] });
    },
  });
};

export const useUpdateAppointment = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...data }: { id: string; status?: 'scheduled' | 'completed' | 'cancelled'; notes?: string }) =>
      api.patch(`/records/appointments/${encodeURIComponent(id)}`, data).then(r => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['appointments'] }),
  });
};

export const useDeleteAppointment = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/records/appointments/${encodeURIComponent(id)}`).then(r => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['appointments'] }),
  });
};

export interface PatientDocumentItem {
  id: string;
  patientUsername: string;
  title: string;
  category: string;
  mimeType: string;
  fileUrl?: string | null;
  notes?: string | null;
  uploadedByName?: string | null;
  hasInlineContent: boolean;
  createdAt: string;
}

export const useDocuments = (patientUsername?: string) =>
  useQuery<PatientDocumentItem[]>({
    queryKey: ['documents', patientUsername],
    queryFn: () => api.get('/records/documents', { params: { patientUsername } }).then(r => r.data),
    enabled: !!patientUsername,
  });

export const useCreateDocument = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { patientUsername: string; title: string; category?: string; fileUrl?: string; notes?: string }) =>
      api.post('/records/documents', data).then(r => r.data),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['documents', vars.patientUsername] });
      qc.invalidateQueries({ queryKey: ['patient-dossier', vars.patientUsername] });
      qc.invalidateQueries({ queryKey: ['caregiver-patient-detail', vars.patientUsername] });
    },
  });
};

export const useDeleteDocument = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/records/documents/${encodeURIComponent(id)}`).then(r => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['documents'] }),
  });
};

export interface AuditLogEntry {
  id: string;
  actorId?: string | null;
  actorName?: string | null;
  actorEmail?: string | null;
  actorRole?: string | null;
  action: string;
  resourceType?: string | null;
  resourceId?: string | null;
  ipAddress?: string | null;
  createdAt: string;
}

export const useAuditLogs = (action?: string, enabled = true) =>
  useQuery<AuditLogEntry[]>({
    queryKey: ['audit-logs', action ?? 'all'],
    queryFn: () =>
      api.get('/hospital/audit-logs', { params: action && action !== 'All' ? { action, limit: 100 } : { limit: 100 } }).then(r => r.data),
    enabled,
  });

export interface RiskTrendPoint {
  date: string;
  label: string;
  taken: number;
  missed: number;
  skipped: number;
  adherencePct: number | null;
  mood: string | null;
  painLevel: number | null;
  bpSystolic: number | null;
  bpDiastolic: number | null;
  bloodGlucose: number | null;
  spo2: number | null;
  heartRate: number | null;
}

export interface RiskTrendsResponse {
  patientUsername: string;
  days: number;
  startDate: string;
  endDate: string;
  summary: {
    avgAdherencePct: number | null;
    totalTaken: number;
    totalMissed: number;
    checkinDays: number;
    avgPainLevel: number | null;
    latestVitals: {
      date: string;
      bpSystolic: number | null;
      bpDiastolic: number | null;
      bloodGlucose: number | null;
      spo2: number | null;
      heartRate: number | null;
      painLevel: number | null;
    } | null;
  };
  points: RiskTrendPoint[];
}

export const useRiskTrends = (patientUsername?: string, days: 7 | 14 | 30 = 14) =>
  useQuery<RiskTrendsResponse>({
    queryKey: ['risk-trends', patientUsername, days],
    queryFn: () =>
      api.get('/risk/trends', { params: { patientUsername, days } }).then(r => r.data),
    enabled: !!patientUsername,
    staleTime: 30_000,
  });

export interface VisitSummaryResponse {
  generatedAt: string;
  patient: {
    name: string;
    patientUsername: string | null;
    phone: string | null;
    hospital: string | null;
    assignedDoctorName: string | null;
    age: number | null;
    weightKg: number | null;
    egfr: number | null;
  };
  adherence30d: {
    startDate: string;
    endDate: string;
    taken: number;
    missed: number;
    skipped: number;
    adherencePct: number | null;
  };
  activeMedications: Array<{
    id: string;
    name: string;
    dosage: string;
    category: string | null;
    mealRelation: string | null;
    criticality: string | null;
    pillsRemaining: number | null;
    prescribedByDoctor: string;
    overrideReason: string | null;
    timeSlots: Array<{ slot: string; time: string }>;
  }>;
  allergies: Array<{ allergen: string; reaction: string | null; severity: string | null }>;
  conditions: Array<{ diseaseName: string; severity: string | null; notes: string | null; diagnosedByDoctor: string | null }>;
  latestRisk: {
    riskLevel: string;
    riskScore: number | null;
    riskFactors: string[] | null;
    recommendation: string | null;
    evaluatedAt: string;
  } | null;
  recentVitals: Array<{
    date: string;
    mood: string | null;
    painLevel: number | null;
    symptoms: string[];
    bpSystolic: number | null;
    bpDiastolic: number | null;
    bloodGlucose: number | null;
    spo2: number | null;
    heartRate: number | null;
  }>;
  upcomingAppointments: Array<{
    id: string;
    title: string;
    doctorName: string | null;
    location: string | null;
    scheduledAt: string;
  }>;
  recentClinicalNotes: Array<{
    id: string;
    category: string;
    note: string;
    authorName: string | null;
    createdAt: string;
  }>;
}

export const useFetchVisitSummary = () =>
  useMutation({
    mutationFn: (patientUsername: string) =>
      api.get<VisitSummaryResponse>('/records/visit-summary', { params: { patientUsername } }).then(r => r.data),
  });

// ─── Phase 21: Claiming, Handoffs, Proactive Forecast, Safety Queue & Label Parser ──

export const useClaimAlert = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, note }: { id: string; note?: string }) =>
      api.post(`/caregiver/alerts/${encodeURIComponent(id)}/claim`, { note }).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['caregiver-alerts'] });
      qc.invalidateQueries({ queryKey: ['caregiver-patient-detail'] });
    },
  });
};

export interface CareHandoffItem {
  id: string;
  patientUsername: string;
  authorName: string;
  authorRole: string;
  message: string;
  createdAt: string;
}

export const useCareHandoffs = (patientUsername?: string) =>
  useQuery<CareHandoffItem[]>({
    queryKey: ['care-handoffs', patientUsername],
    queryFn: () => api.get('/caregiver/handoffs', { params: { patientUsername } }).then(r => r.data),
    enabled: !!patientUsername,
  });

export const usePostCareHandoff = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { patientUsername: string; message: string }) =>
      api.post('/caregiver/handoffs', data).then(r => r.data),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['care-handoffs', vars.patientUsername] });
    },
  });
};

export interface RiskForecastResponse {
  patientUsername: string;
  asOfDate: string;
  urgentRefillsCount: number;
  refillForecast: Array<{
    medicationId: string;
    name: string;
    dosage: string;
    pillsRemaining: number;
    dailyDoses: number;
    daysUntilRunOut: number;
    estimatedRunOutDate: string;
    urgency: 'CRITICAL' | 'SOON' | 'OK';
  }>;
  adherenceRisk48h: {
    riskProbability: number;
    riskLevel: 'LOW' | 'MODERATE' | 'HIGH';
    horizonHours: number;
    source: 'ml-service' | 'local-fallback';
    topDrivers: Array<{ factor: string; label: string; weight: number }>;
    recommendedAction: string;
  };
}

export const useRiskForecast = (patientUsername?: string) =>
  useQuery<RiskForecastResponse>({
    queryKey: ['risk-forecast', patientUsername],
    queryFn: () => api.get('/risk/forecast', { params: { patientUsername } }).then(r => r.data),
    enabled: !!patientUsername,
    staleTime: 30_000,
  });

export interface DoctorSafetyQueueItem {
  patientId: string;
  patientName: string;
  patientUsername: string;
  age?: number | null;
  egfr?: number | null;
  activeMedicationCount: number;
  polypharmacy: boolean;
  priorityScore: number;
  flags: string[];
  unreviewedOtcMedications: Array<{
    id: string;
    name: string;
    dosage: string;
    prescribedByDoctor: string;
    createdAt: string;
  }>;
  unreviewedSideEffects?: Array<{
    id: string;
    symptom: string;
    severity: 'Mild' | 'Moderate' | 'Severe';
    linkedMedicationName?: string | null;
    isRecentMedChange: boolean;
    createdAt: string;
  }>;
  safetyWarnings: Array<{
    medicationId: string;
    medicationName: string;
    type: string;
    severity: string;
    summary: string;
  }>;
}

export const useDoctorSafetyQueue = (enabled = true) =>
  useQuery<{ totalFlagged: number; items: DoctorSafetyQueueItem[] }>({
    queryKey: ['doctor-safety-queue'],
    queryFn: () => api.get('/hospital/safety-queue').then(r => r.data),
    enabled,
    staleTime: 30_000,
  });

export const useVerifyMedication = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, note }: { id: string; note?: string }) =>
      api.post(`/medications/${encodeURIComponent(id)}/verify`, { note }).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['doctor-safety-queue'] });
      qc.invalidateQueries({ queryKey: ['medications'] });
      qc.invalidateQueries({ queryKey: ['patient-dossier'] });
    },
  });
};

export interface ParseLabelResponse {
  parsed: {
    medicationName: string;
    dosage: string;
    timeSlots: Array<{ slot: 'Morning' | 'Afternoon' | 'Evening' | 'Night'; time: string }>;
    mealRelation: 'Before Meal' | 'After Meal' | 'With Meal' | 'Empty Stomach' | 'Anytime';
    pillsCount: number | null;
    confidence: 'high' | 'medium' | 'low';
    rawTokensDetected: string[];
  };
  safety: {
    hasHighSeverity: boolean;
    warnings: DrugInteractionWarning[];
    normalizedDrug?: { genericIngredients?: string[] };
    caregiverBlocked?: boolean;
    requiresOverrideReason?: boolean;
  } | null;
}

export const useParseMedicationLabel = () =>
  useMutation({
    mutationFn: (data: { patientUsername: string; labelText: string }) =>
      api.post<ParseLabelResponse>('/medications/parse-label', data).then(r => r.data),
  });

// ─── Phase 22: Emergency Medical ID & Side-Effect Quick Reporter ─────────────

export interface MedicalIdResponse {
  patient: {
    name: string;
    patientUsername: string | null;
    phone: string | null;
    hospital: string | null;
    assignedDoctorName: string | null;
    age: number | null;
    weightKg: number | null;
    egfr: number | null;
    bloodGroup: string | null;
    emergencyContactName: string | null;
    emergencyContactPhone: string | null;
    emergencyContactRelation: string | null;
    medicalIdNotes: string | null;
  };
  allergies: Array<{ id: string; allergen: string; reaction: string | null; severity: string | null }>;
  conditions: Array<{ id: string; diseaseName: string; severity: string | null }>;
  criticalMedications: Array<{ id: string; name: string; dosage: string; criticality: string | null; category: string | null }>;
  activeMedicationsCount: number;
}

export const useMedicalId = (patientUsername?: string) =>
  useQuery<MedicalIdResponse>({
    queryKey: ['medical-id', patientUsername],
    queryFn: () => api.get('/records/medical-id', { params: { patientUsername } }).then(r => r.data),
    enabled: !!patientUsername,
  });

export const useUpdateMedicalId = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      patientUsername?: string;
      bloodGroup?: string | null;
      emergencyContactName?: string | null;
      emergencyContactPhone?: string | null;
      emergencyContactRelation?: string | null;
      medicalIdNotes?: string | null;
    }) => api.patch('/records/medical-id', data).then(r => r.data),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['medical-id', vars.patientUsername] });
      qc.invalidateQueries({ queryKey: ['medical-id'] });
    },
  });
};

export interface SideEffectReportItem {
  id: string;
  patientUsername: string;
  reportedByRole: string;
  symptom: string;
  severity: 'Mild' | 'Moderate' | 'Severe';
  linkedMedicationId?: string | null;
  linkedMedicationName?: string | null;
  isRecentMedChange: boolean;
  notes?: string | null;
  reviewedByDoctor?: string | null;
  reviewedAt?: string | null;
  createdAt: string;
}

export const useSideEffects = (patientUsername?: string) =>
  useQuery<SideEffectReportItem[]>({
    queryKey: ['side-effects', patientUsername],
    queryFn: () => api.get('/medications/side-effects', { params: { patientUsername } }).then(r => r.data),
    enabled: !!patientUsername,
  });

export const useReportSideEffect = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      patientUsername?: string;
      symptom: string;
      severity: 'Mild' | 'Moderate' | 'Severe';
      medicationId?: string;
      notes?: string;
    }) => api.post('/medications/side-effects', data).then(r => r.data),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['side-effects', vars.patientUsername] });
      qc.invalidateQueries({ queryKey: ['side-effects'] });
      qc.invalidateQueries({ queryKey: ['doctor-safety-queue'] });
      qc.invalidateQueries({ queryKey: ['caregiver-alerts'] });
    },
  });
};

export const useReviewSideEffect = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post(`/medications/side-effects/${encodeURIComponent(id)}/review`).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['doctor-safety-queue'] });
      qc.invalidateQueries({ queryKey: ['side-effects'] });
    },
  });
};

// ─── Phase 23: Unified Refill Shopping List & Share Safe Location ────────────

export interface RefillShoppingItem {
  medicationId: string;
  patientUsername: string;
  patientName: string;
  medicationName: string;
  dosage: string;
  pillsRemaining: number;
  dailyDoses: number;
  daysUntilRunOut: number;
  estimatedRunOutDate: string;
  suggestedRestockQty: number;
  urgency: 'CRITICAL' | 'SOON' | 'UPCOMING';
}

export const useCaregiverRefillList = (enabled = true) =>
  useQuery<{ totalItems: number; criticalCount: number; items: RefillShoppingItem[] }>({
    queryKey: ['caregiver-refill-list'],
    queryFn: () => api.get('/caregiver/refill-list').then(r => r.data),
    enabled,
    staleTime: 30_000,
  });

export const useQuickRestockMedication = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, amount }: { id: string; amount: number }) =>
      api.post(`/medications/${encodeURIComponent(id)}/refill`, { amount }).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['caregiver-refill-list'] });
      qc.invalidateQueries({ queryKey: ['medications'] });
      qc.invalidateQueries({ queryKey: ['risk-forecast'] });
      qc.invalidateQueries({ queryKey: ['care-handoffs'] });
    },
  });
};

export interface SafeCheckinItem {
  id: string;
  patientUsername: string;
  label: string;
  latitude?: number | null;
  longitude?: number | null;
  accuracyMeters?: number | null;
  note?: string | null;
  createdAt: string;
}

export const useSafeLocations = (patientUsername?: string) =>
  useQuery<SafeCheckinItem[]>({
    queryKey: ['safe-locations', patientUsername],
    queryFn: () => api.get('/caregiver/safe-location', { params: { patientUsername } }).then(r => r.data),
    enabled: !!patientUsername,
    staleTime: 30_000,
  });

export const useShareSafeLocation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      patientUsername?: string;
      label: string;
      latitude?: number | null;
      longitude?: number | null;
      accuracyMeters?: number | null;
      note?: string;
    }) => api.post('/caregiver/safe-location', data).then(r => r.data),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['safe-locations', vars.patientUsername] });
      qc.invalidateQueries({ queryKey: ['safe-locations'] });
    },
  });
};

export const useChangePassword = () =>
  useMutation({
    mutationFn: (data: { currentPassword: string; newPassword: string }) =>
      api.post<{ success: boolean; message: string; accessToken: string; refreshToken: string }>('/auth/change-password', data).then(r => r.data),
  });
