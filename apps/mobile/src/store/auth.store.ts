import { create } from 'zustand';
import axios from 'axios';
import * as SecureStore from 'expo-secure-store';
import { api } from '../api/client';
import { queryClient } from '../api/queryClient';
import { unregisterPushToken, clearDoseReminders } from '../notifications/push';
import { useCaregiverStore } from './caregiver.store';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: 'patient' | 'caregiver' | 'doctor' | 'hospital_admin';
  patientUsername?: string;
  phone?: string;
  specialization?: string;
  hospital?: string;
  doctorCode?: string;
  relationshipToElderly?: string;
  assignedDoctorEmail?: string;
  assignedDoctorName?: string;
  timezone?: string;
  assignedDoctors?: unknown[];
  diseaseDetails?: unknown[];
}

interface AuthState {
  user: AuthUser | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  setUser: (user: AuthUser, accessToken: string, refreshToken: string) => Promise<void>;
  logout: () => Promise<void>;
  loadFromStorage: () => Promise<void>;
}

let logoutInFlight: Promise<void> | null = null;

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  isLoading: true,
  isAuthenticated: false,

  setUser: async (user, accessToken, refreshToken) => {
    await SecureStore.setItemAsync('access_token', accessToken);
    await SecureStore.setItemAsync('refresh_token', refreshToken);
    await SecureStore.setItemAsync('user', JSON.stringify(user));
    set({ user, isAuthenticated: true, isLoading: false });
  },

  logout: async () => {
    if (logoutInFlight) return logoutInFlight;
    logoutInFlight = (async () => {
      await unregisterPushToken();
      await clearDoseReminders();
      // Best-effort server-side refresh token revocation (direct axios call avoids 401 refresh loops)
      try {
        const [accessToken, refreshToken] = await Promise.all([
          SecureStore.getItemAsync('access_token'),
          SecureStore.getItemAsync('refresh_token'),
        ]);
        if (accessToken) {
          const baseURL = api.defaults.baseURL ?? '';
          await axios.post(
            `${baseURL}/auth/logout`,
            refreshToken ? { refreshToken } : {},
            { headers: { Authorization: `Bearer ${accessToken}` }, timeout: 5000 },
          );
        }
      } catch {
        // Offline or already-expired token — proceed with local cleanup
      }
      queryClient.clear();
      useCaregiverStore.getState().reset();
      await SecureStore.deleteItemAsync('access_token');
      await SecureStore.deleteItemAsync('refresh_token');
      await SecureStore.deleteItemAsync('user');
      set({ user: null, isAuthenticated: false, isLoading: false });
    })().finally(() => {
      logoutInFlight = null;
    });
    return logoutInFlight;
  },

  loadFromStorage: async () => {
    try {
      const userStr = await SecureStore.getItemAsync('user');
      const token = await SecureStore.getItemAsync('access_token');
      if (userStr && token) {
        const user = JSON.parse(userStr) as AuthUser;
        set({ user, isAuthenticated: true, isLoading: false });
      } else {
        set({ isLoading: false });
      }
    } catch {
      set({ isLoading: false });
    }
  },
}));
