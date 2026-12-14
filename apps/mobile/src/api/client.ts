import axios from 'axios';
import * as SecureStore from 'expo-secure-store';

// Fallback uses LAN IP so physical Android devices can reach the server.
const BASE_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://192.168.1.39:5001/api/v1';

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
  const token = await SecureStore.getItemAsync('access_token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

async function refreshAccessToken(): Promise<string> {
  const refreshToken = await SecureStore.getItemAsync('refresh_token');
  if (!refreshToken) throw new Error('No refresh token');

  const res = await axios.post(`${BASE_URL}/auth/refresh`, { refreshToken });
  const { accessToken, refreshToken: newRefreshToken } = res.data as {
    accessToken: string;
    refreshToken: string;
  };

  await SecureStore.setItemAsync('access_token', accessToken);
  await SecureStore.setItemAsync('refresh_token', newRefreshToken);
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
          await SecureStore.deleteItemAsync('access_token');
          await SecureStore.deleteItemAsync('refresh_token');
          await SecureStore.deleteItemAsync('user');
        }
      }
    }
    return Promise.reject(error);
  }
);

export default api;
