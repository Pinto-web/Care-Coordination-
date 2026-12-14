import { create } from 'zustand';

interface CaregiverState {
  selectedPatient: string;
  setSelectedPatient: (patientUsername: string) => void;
  reset: () => void;
}

export const useCaregiverStore = create<CaregiverState>((set) => ({
  selectedPatient: '',
  setSelectedPatient: (selectedPatient) => set({ selectedPatient }),
  reset: () => set({ selectedPatient: '' }),
}));
