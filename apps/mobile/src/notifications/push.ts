import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import { Platform, Vibration } from 'react-native';
import axios from 'axios';
import { getStorageItem } from '../utils/storage';
import api from '../api/client';

let lastRegisteredToken: string | null = null;

/**
 * Notification channels (Android). `sos` is max-importance and bypasses Do-Not-Disturb;
 * `clinical` is for doctor HIGH/EMERGENCY alerts; `caregiver` for care alerts; `reminders`
 * for the local medication reminders (these work offline).
 */
export async function setupNotifications() {
  if (Platform.OS === 'web') return;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });

  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('sos', {
      name: 'SOS emergencies',
      importance: Notifications.AndroidImportance.MAX,
      bypassDnd: true,
      vibrationPattern: [0, 800, 400, 800, 400, 800],
      lightColor: '#9F2B2B',
      sound: 'default',
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    });
    await Notifications.setNotificationChannelAsync('clinical', {
      name: 'Clinical alerts',
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 400, 200, 400],
    });
    await Notifications.setNotificationChannelAsync('caregiver', {
      name: 'Care alerts',
      importance: Notifications.AndroidImportance.DEFAULT,
    });
    await Notifications.setNotificationChannelAsync('digest', {
      name: 'Care digest summaries',
      importance: Notifications.AndroidImportance.LOW,
      enableVibrate: false,
    });
    await Notifications.setNotificationChannelAsync('reminders', {
      name: 'Medication reminders',
      importance: Notifications.AndroidImportance.HIGH,
    });
  }
}

/**
 * Ask permission and register this device's Expo push token with the backend.
 * Returns the token, or null when unavailable (denied permission, simulator, or Expo Go on Android
 * SDK 53+, which no longer supports remote push — a development build is required there).
 */
export async function registerForPush(): Promise<string | null> {
  if (Platform.OS === 'web') return null;
  try {
    const existing = await Notifications.getPermissionsAsync();
    let status = existing.status;
    if (status !== 'granted') status = (await Notifications.requestPermissionsAsync()).status;
    if (status !== 'granted') return null;

    const projectId =
      (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId ??
      (Constants as unknown as { easConfig?: { projectId?: string } }).easConfig?.projectId;
    const token = (await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined)).data;
    await api.post('/notifications/token', { expoToken: token, platform: Platform.OS });
    lastRegisteredToken = token;
    return token;
  } catch (err) {
    console.log('[push] remote push unavailable:', (err as Error).message);
    return null;
  }
}

/** Remove this device's push token from the backend on logout so signed-out phones stop getting alerts. */
export async function unregisterPushToken(): Promise<void> {
  const token = lastRegisteredToken;
  lastRegisteredToken = null;
  if (Platform.OS === 'web') return;
  try {
    // Use raw axios with current access token so an already-expired token never re-enters api's 401 interceptor.
    const accessToken = await getStorageItem('access_token');
    if (!accessToken) return;
    const baseURL = api.defaults.baseURL ?? '';
    await axios.delete(`${baseURL}/notifications/token`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      data: token ? { expoToken: token } : {},
      timeout: 5000,
    });
  } catch { /* best effort on logout */ }
}

/** Cancel all local daily medication reminders on logout. */
export async function clearDoseReminders(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    await Promise.all(
      scheduled
        .filter((n) => String(n.identifier).startsWith('dose-'))
        .map((n) => Notifications.cancelScheduledNotificationAsync(n.identifier)),
    );
  } catch { /* best effort */ }
}

/** "08:00 AM" → { hour, minute } */
export function parseTime(time: string): { hour: number; minute: number } | null {
  const m = /^\s*(\d{1,2}):(\d{2})\s*(AM|PM)?\s*$/i.exec(time);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2]);
  const mer = m[3]?.toUpperCase();
  if (mer === 'PM' && hour < 12) hour += 12;
  if (mer === 'AM' && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

interface ReminderMed {
  name: string;
  dosage: string;
  active?: boolean;
  timeSlots?: Array<{ slot: string; time: string }>;
}

/** Replace all scheduled dose reminders with daily local notifications (no network needed). */
export async function scheduleDoseReminders(meds: ReminderMed[]) {
  if (Platform.OS === 'web') return 0;
  try {
    const perm = await Notifications.getPermissionsAsync();
    if (perm.status !== 'granted') return 0;

    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    await Promise.all(
      scheduled
        .filter((n) => String(n.identifier).startsWith('dose-'))
        .map((n) => Notifications.cancelScheduledNotificationAsync(n.identifier)),
    );

    let count = 0;
    for (const med of meds.filter((m) => m.active !== false)) {
      for (const ts of med.timeSlots ?? []) {
        const t = parseTime(ts.time);
        if (!t) continue;
        await Notifications.scheduleNotificationAsync({
          identifier: `dose-${med.name}-${ts.slot}`.replace(/\s+/g, '_'),
          content: {
            title: '💊 Time for your medicine',
            body: `${med.name} ${med.dosage} — ${ts.slot} dose`,
            data: { type: 'DOSE_REMINDER' },
            sound: 'default',
          },
          trigger: { type: Notifications.SchedulableTriggerInputTypes.DAILY, hour: t.hour, minute: t.minute, channelId: 'reminders' },
        });
        count++;
      }
    }
    return count;
  } catch (err) {
    console.log('[push] could not schedule reminders:', (err as Error).message);
    return 0;
  }
}

/** Foreground fallback (used when remote push isn't available, e.g. Expo Go): alert + vibrate on a newly seen SOS. */
export async function alertLocalSos(title: string, body: string) {
  if (Platform.OS === 'web') return;
  Vibration.vibrate([0, 800, 400, 800, 400, 800]);
  try {
    await Notifications.scheduleNotificationAsync({
      content: { title, body, data: { type: 'SOS' }, sound: 'default', priority: Notifications.AndroidNotificationPriority.MAX },
      trigger: Platform.OS === 'android' ? { channelId: 'sos', seconds: 1 } as Notifications.NotificationTriggerInput : null,
    });
  } catch { /* best effort */ }
}
