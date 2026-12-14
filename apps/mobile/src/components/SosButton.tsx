import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, Pressable, TouchableOpacity, Animated, Easing, Linking, Vibration, Alert } from 'react-native';
import * as Location from 'expo-location';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../theme';
import { sendOrQueue, subscribeQueue, flushQueue, getPendingSosUuid, cancelQueuedAction } from '../offline/queue';
import { useActiveSos } from '../api/hooks';
import { useAuthStore } from '../store/auth.store';
import { useT } from '../i18n';
import { speakText } from '../utils/speech';

const HOLD_MS = 1500;
const CANCEL_WINDOW_S = 5;
const EMERGENCY_NUMBER = process.env.EXPO_PUBLIC_EMERGENCY_NUMBER ?? '112';

type Phase = 'idle' | 'holding' | 'countdown' | 'sending' | 'sent' | 'notsent';

/** Best-effort location: never blocks or fails the SOS. */
async function bestEffortLocation(): Promise<{ lat?: number; lng?: number }> {
  try {
    const perm = await Location.getForegroundPermissionsAsync();
    if (perm.status !== 'granted') return {};
    const pos = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      new Promise<null>((r) => setTimeout(() => r(null), 4000)),
    ]);
    const p = pos ?? (await Location.getLastKnownPositionAsync());
    return p ? { lat: p.coords.latitude, lng: p.coords.longitude } : {};
  } catch {
    return {};
  }
}

export default function SosButton() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const { t, lang } = useT();
  const [phase, setPhase] = useState<Phase>('idle');
  const [secondsLeft, setSecondsLeft] = useState(CANCEL_WINDOW_S);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const progress = useRef(new Animated.Value(0)).current;
  const countdownTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const locationPromise = useRef<Promise<{ lat?: number; lng?: number }> | null>(null);
  const pendingUuid = useRef<string | null>(null);

  const { data: openSos } = useActiveSos();
  const open = openSos?.[0];

  // Ask for location permission up-front so the 5-second window isn't spent on a dialog.
  useEffect(() => { void Location.requestForegroundPermissionsAsync().catch(() => undefined); }, []);

  // Restore any queued offline SOS across app restarts.
  useEffect(() => {
    if (!userId) return;
    void getPendingSosUuid(userId).then((uuid) => {
      if (uuid) {
        pendingUuid.current = uuid;
        setPhase((prev) => (prev === 'idle' ? 'notsent' : prev));
      }
    });
  }, [userId]);

  // A queued SOS that is delivered later flips the UI from "Not sent" to "Sent".
  useEffect(() => subscribeQueue((e) => {
    if (e.type === 'delivered' && e.kind === 'sos' && e.clientUuid === pendingUuid.current) {
      Vibration.vibrate(300);
      setPhase('sent');
    }
    if (e.type === 'dropped' && e.kind === 'sos' && e.clientUuid === pendingUuid.current) {
      setErrorMsg('The server rejected the SOS. Please call for help directly.');
      setPhase('notsent');
    }
  }), []);

  useEffect(() => () => { if (countdownTimer.current) clearInterval(countdownTimer.current); }, []);

  const send = useCallback(async () => {
    setPhase('sending');
    setErrorMsg(null);
    try {
      const loc = await (locationPromise.current ?? Promise.resolve({}));
      const r = await sendOrQueue('sos', '/sos', loc as Record<string, unknown>, userId);
      pendingUuid.current = r.clientUuid;
      setPhase(r.queued ? 'notsent' : 'sent');
      speakText(r.queued ? t('sosNotSent') : t('sosSentSub'), lang);
    } catch (err) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setErrorMsg(msg ?? 'Could not send the SOS.');
      setPhase('notsent');
      speakText(t('sosNotSent'), lang);
    }
  }, [userId, lang]);

  const startCountdown = useCallback(() => {
    locationPromise.current = bestEffortLocation(); // fetch while the cancel window runs
    setSecondsLeft(CANCEL_WINDOW_S);
    setPhase('countdown');
    Vibration.vibrate([0, 400, 200, 400]);
    let left = CANCEL_WINDOW_S;
    countdownTimer.current = setInterval(() => {
      left -= 1;
      setSecondsLeft(left);
      if (left <= 0) {
        if (countdownTimer.current) clearInterval(countdownTimer.current);
        void send();
      }
    }, 1000);
  }, [send]);

  const cancelCountdown = () => {
    if (countdownTimer.current) clearInterval(countdownTimer.current);
    locationPromise.current = null;
    progress.setValue(0);
    setPhase('idle');
  };

  const onPressIn = () => {
    if (phase !== 'idle') return;
    setPhase('holding');
    progress.setValue(0);
    Animated.timing(progress, { toValue: 1, duration: HOLD_MS, easing: Easing.linear, useNativeDriver: false }).start(({ finished }) => {
      if (finished) startCountdown();
    });
  };

  const onPressOut = () => {
    if (phase !== 'holding') return;
    progress.stopAnimation();
    progress.setValue(0);
    setPhase('idle');
  };

  const callEmergency = () => { void Linking.openURL(`tel:${EMERGENCY_NUMBER}`); };
  const reset = () => { progress.setValue(0); pendingUuid.current = null; setErrorMsg(null); setPhase('idle'); };

  // ── An SOS is already open on the server (e.g. after an app restart) ───────────
  if (open && (phase === 'idle' || phase === 'sent')) {
    return (
      <View style={[styles.card, styles.cardSent]} accessibilityLiveRegion="polite">
        <Text style={styles.stateEmoji}>{open.acknowledged ? '✅' : '📡'}</Text>
        <Text style={styles.stateTitle}>{open.acknowledged ? 'A caregiver is responding' : 'SOS sent — help is being notified'}</Text>
        <Text style={styles.stateSub}>
          {open.acknowledged ? 'Your SOS was acknowledged. Stay where you are.' : 'We will keep alerting your caregivers every minute until someone responds.'}
        </Text>
        <TouchableOpacity style={styles.callBtn} onPress={callEmergency} accessibilityRole="button" accessibilityLabel={`Call ${EMERGENCY_NUMBER}`}>
          <Text style={styles.callBtnText}>📞 Call {EMERGENCY_NUMBER}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  if (phase === 'countdown') {
    return (
      <View style={[styles.card, styles.cardCountdown]} accessibilityLiveRegion="assertive">
        <Text style={styles.countNumber}>{secondsLeft}</Text>
        <Text style={styles.stateTitleLight}>{t('sosSending')}</Text>
        <Text style={styles.stateSubLight}>{t('sosTapCancel')}</Text>
        <TouchableOpacity style={styles.cancelBtn} onPress={cancelCountdown} accessibilityRole="button" accessibilityLabel="Cancel SOS">
          <Text style={styles.cancelBtnText}>✋ {t('cancel')}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  if (phase === 'sending') {
    return (
      <View style={[styles.card, styles.cardSending]} accessibilityLiveRegion="polite">
        <Text style={styles.stateEmoji}>📡</Text>
        <Text style={styles.stateTitle}>{t('sosSending')}</Text>
        <Text style={styles.stateSub}>{t('sosSub')}</Text>
      </View>
    );
  }

  if (phase === 'sent') {
    return (
      <View style={[styles.card, styles.cardSent]} accessibilityLiveRegion="polite">
        <Text style={styles.stateEmoji}>✅</Text>
        <Text style={styles.stateTitle}>{t('sosSent')}</Text>
        <Text style={styles.stateSub}>{t('sosSentSub')}</Text>
        <TouchableOpacity style={styles.callBtn} onPress={callEmergency}><Text style={styles.callBtnText}>📞 {t('callEmergency')} {EMERGENCY_NUMBER}</Text></TouchableOpacity>
        <TouchableOpacity onPress={reset}><Text style={styles.linkText}>Dismiss</Text></TouchableOpacity>
      </View>
    );
  }

  if (phase === 'notsent') {
    return (
      <View style={[styles.card, styles.cardFailed]} accessibilityLiveRegion="assertive">
        <Text style={styles.stateEmoji}>⚠️</Text>
        <Text style={[styles.stateTitle, { color: Colors.missedText }]}>{t('sosNotSent')}</Text>
        <Text style={styles.stateSub}>{errorMsg ?? 'No connection. We will keep retrying automatically.'}</Text>
        <TouchableOpacity style={styles.callBtn} onPress={callEmergency} accessibilityRole="button" accessibilityLabel={`Call ${EMERGENCY_NUMBER} now`}>
          <Text style={styles.callBtnText}>📞 {t('callEmergency')} {EMERGENCY_NUMBER}</Text>
        </TouchableOpacity>
        <View style={{ flexDirection: 'row', gap: Spacing.lg, marginTop: Spacing.sm }}>
          <TouchableOpacity onPress={() => { void flushQueue(true); }}><Text style={styles.linkText}>Retry now</Text></TouchableOpacity>
          <TouchableOpacity onPress={() => Alert.alert('Cancel SOS?', 'This will cancel the queued SOS so it is no longer retried.', [
            { text: 'Keep retrying', style: 'cancel' },
            {
              text: 'Dismiss',
              style: 'destructive',
              onPress: () => {
                if (pendingUuid.current) void cancelQueuedAction(pendingUuid.current);
                reset();
              },
            },
          ])}><Text style={styles.linkText}>Dismiss</Text></TouchableOpacity>
        </View>
      </View>
    );
  }

  // idle / holding
  const width = progress.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] });
  return (
    <View style={styles.wrap}>
      <Pressable
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        style={({ pressed }) => [styles.sos, pressed && { transform: [{ scale: 0.97 }] }]}
        accessibilityRole="button"
        accessibilityLabel="SOS emergency button. Press and hold to send an alert."
        accessibilityHint="Hold for one and a half seconds, then you have five seconds to cancel."
      >
        <Animated.View style={[styles.fill, { width }]} />
        <Text style={styles.sosEmoji}>🆘</Text>
        <Text style={styles.sosText}>{phase === 'holding' ? t('keepHolding') : t('holdForSos')}</Text>
        <Text style={styles.sosSub}>{t('sosSub')}</Text>
      </Pressable>
    </View>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  wrap: { marginBottom: Spacing.lg },
  sos: {
    backgroundColor: Colors.emergency, borderRadius: Radius.lg, paddingVertical: Spacing.lg, alignItems: 'center',
    overflow: 'hidden', borderWidth: 1, borderColor: Colors.emergencyDark, ...Shadow.sm,
  },
  fill: { position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: Colors.emergencyDark },
  sosEmoji: { fontSize: 34 },
  sosText: { fontSize: FontSize.xl, fontWeight: '800', color: Colors.white, letterSpacing: 0.3, marginTop: 2 },
  sosSub: { fontSize: FontSize.xs, color: 'rgba(255,255,255,0.88)', marginTop: 2 },

  card: { borderRadius: Radius.lg, padding: Spacing.lg, alignItems: 'center', marginBottom: Spacing.lg, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
  cardCountdown: { backgroundColor: Colors.emergency, borderColor: Colors.emergencyDark },
  cardSending: { backgroundColor: Colors.pendingBg, borderColor: Colors.pendingBorder },
  cardSent: { backgroundColor: Colors.takenBg, borderColor: Colors.takenBorder },
  cardFailed: { backgroundColor: Colors.missedBg, borderWidth: 1.5, borderColor: Colors.missedBorder },
  countNumber: { fontSize: 68, fontWeight: '800', color: Colors.white, lineHeight: 76 },
  stateEmoji: { fontSize: 38 },
  stateTitle: { fontSize: FontSize.xl, fontWeight: '800', color: Colors.textMain, marginTop: 4, textAlign: 'center' },
  stateSub: { fontSize: FontSize.sm, color: Colors.textMuted, marginTop: 4, textAlign: 'center' },
  stateTitleLight: { fontSize: FontSize.xl, fontWeight: '800', color: Colors.white },
  stateSubLight: { fontSize: FontSize.sm, color: 'rgba(255,255,255,0.88)', marginTop: 2 },
  cancelBtn: { marginTop: Spacing.md, backgroundColor: Colors.white, borderRadius: Radius.full, paddingVertical: 14, paddingHorizontal: 48 },
  cancelBtnText: { fontSize: FontSize.lg, fontWeight: '800', color: Colors.emergency },
  callBtn: { marginTop: Spacing.md, backgroundColor: Colors.emergency, borderRadius: Radius.full, paddingVertical: 14, paddingHorizontal: 32 },
  callBtnText: { color: Colors.white, fontSize: FontSize.lg, fontWeight: '800' },
  linkText: { color: Colors.indigo, fontWeight: '700', fontSize: FontSize.md, marginTop: Spacing.sm },
});
