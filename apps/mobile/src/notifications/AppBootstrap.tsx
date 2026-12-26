import { useEffect } from 'react';
import { Platform } from 'react-native';
import { useRouter } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { useAuthStore } from '../store/auth.store';
import { useMedications } from '../api/hooks';
import { queryClient } from '../api/queryClient';
import { startQueue, subscribeQueue } from '../offline/queue';
import { useLanguageStore } from '../i18n';
import { setupNotifications, registerForPush, scheduleDoseReminders } from './push';

/**
 * Mounted once under the auth state. For a logged-in user it:
 *  - restores the saved English/Malayalam language preference,
 *  - starts the offline retry queue (bound to that user),
 *  - sets up notification channels + registers the Expo push token,
 *  - (patients) schedules local dose reminders, which work with no network,
 *  - routes taps on SOS notifications to the right screen.
 */
export default function AppBootstrap() {
  const user = useAuthStore((s) => s.user);
  const loadLang = useLanguageStore((s) => s.loadLang);
  const router = useRouter();
  const isPatient = user?.role === 'patient';
  const { data: meds } = useMedications(isPatient ? user?.patientUsername : undefined);

  useEffect(() => {
    void loadLang();
  }, [loadLang]);

  useEffect(() => {
    if (!user) return;
    const stop = startQueue(user.id);
    const unsubDelivered = subscribeQueue((e) => {
      if (e.type !== 'delivered') return;
      if (e.kind === 'dose_confirm') {
        void queryClient.invalidateQueries({ queryKey: ['medications'] });
        void queryClient.invalidateQueries({ queryKey: ['adherence'] });
        void queryClient.invalidateQueries({ queryKey: ['risk'] });
        void queryClient.invalidateQueries({ queryKey: ['caregiver-patient-detail'] });
      } else if (e.kind === 'checkin') {
        void queryClient.invalidateQueries({ queryKey: ['wellness'] });
        void queryClient.invalidateQueries({ queryKey: ['risk'] });
      } else if (e.kind === 'sos') {
        void queryClient.invalidateQueries({ queryKey: ['sos-active'] });
        void queryClient.invalidateQueries({ queryKey: ['sos'] });
      }
    });
    void (async () => {
      await setupNotifications();
      await registerForPush();
    })();
    return () => {
      unsubDelivered();
      stop();
    };
  }, [user?.id]);

  useEffect(() => {
    if (isPatient && Array.isArray(meds)) void scheduleDoseReminders(meds);
  }, [isPatient, meds]);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const sub = Notifications.addNotificationResponseReceivedListener((resp) => {
      const data = resp.notification.request.content.data as { type?: string } | undefined;
      if (data?.type === 'SOS' && user) {
        if (user.role === 'caregiver') router.push('/(caregiver)/alerts' as never);
        else if (user.role === 'doctor') router.push('/(doctor)/' as never);
      }
    });
    return () => sub.remove();
  }, [user?.role]);

  return null;
}
