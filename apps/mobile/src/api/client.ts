import axios from 'axios';
import { Platform } from 'react-native';
import { deleteStorageItem, getStorageItem, setStorageItem } from '../utils/storage';

// On web (laptop browser), prefer localhost when EXPO_PUBLIC_API_URL is unset or points to a stale LAN IP.
function resolveBaseUrl(): string {
  const configured = process.env.EXPO_PUBLIC_API_URL?.trim();
  if (Platform.OS === 'web') {
    if (configured && /^https?:\/\/(localhost|127\.0\.0\.1|[^/]+\.[^0-9/])/i.test(configured)) {
      return configured;
    }
    return 'http://localhost:5001/api/v1';
  }
  return configured || 'http://192.168.1.39:5001/api/v1';
}

const BASE_URL = resolveBaseUrl();

let onUnauthorized: (() => void | Promise<void>) | null = null;
let refreshPromise: Promise<string> | null = null;
let unauthorizedPromise: Promise<void> | null = null;

export function setUnauthorizedHandler(fn: () => void | Promise<void>) {
  onUnauthorized = fn;
}

export const api = axios.create({
  baseURL: BASE_URL,
  timeout: 15000,
  headers: { 'Content-Type': 'application/json' },
});

// ─── Request interceptor: inject access token ──────────────────────────────────
api.interceptors.request.use(async (config) => {
  const token = await getStorageItem('access_token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

async function refreshAccessToken(): Promise<string> {
  const refreshToken = await getStorageItem('refresh_token');
  if (!refreshToken) throw new Error('No refresh token');

  const res = await axios.post(`${BASE_URL}/auth/refresh`, { refreshToken });
  const { accessToken, refreshToken: newRefreshToken } = res.data as {
    accessToken: string;
    refreshToken: string;
  };

  await setStorageItem('access_token', accessToken);
  await setStorageItem('refresh_token', newRefreshToken);
  return accessToken;
}

// ─── Response interceptor: handle token refresh ────────────────────────────────
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;
    const reqUrl = String(originalRequest?.url ?? '');
    const isAuthRoute = /^\/?auth\/(login|signup|refresh|logout)\b/i.test(reqUrl);
    const isPasswordCheckFailure =
      /^\/?auth\/change-password\b/i.test(reqUrl) &&
      /current password/i.test(String(error.response?.data?.error ?? ''));

    if (
      error.response?.status === 401 &&
      originalRequest &&
      !originalRequest._retry &&
      !originalRequest._skipAuthRefresh &&
      !isAuthRoute &&
      !isPasswordCheckFailure
    ) {
      originalRequest._retry = true;
      try {
        // Share a single in-flight refresh across concurrent 401 responses.
        if (!refreshPromise) {
          refreshPromise = refreshAccessToken().finally(() => {
            refreshPromise = null;
          });
        }
        const accessToken = await refreshPromise;
        originalRequest.headers.Authorization = `Bearer ${accessToken}`;
        return api(originalRequest);
      } catch {
        // Refresh failed — clear tokens and force re-login via auth store (deduplicated)
        if (onUnauthorized) {
          if (!unauthorizedPromise) {
            unauthorizedPromise = Promise.resolve(onUnauthorized()).finally(() => {
              unauthorizedPromise = null;
            });
          }
          await unauthorizedPromise;
        } else {
          await deleteStorageItem('access_token');
          await deleteStorageItem('refresh_token');
          await deleteStorageItem('user');
        }
      }
    }
    return Promise.reject(error);
  }
);

export default api;
