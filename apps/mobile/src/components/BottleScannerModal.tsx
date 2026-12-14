import React, { useEffect, useState } from 'react';
import {
  Modal, View, Text, StyleSheet, TouchableOpacity, TextInput, Vibration,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../theme';
import { useT } from '../i18n';
import { speakText } from '../utils/speech';

interface BottleScannerModalProps {
  visible: boolean;
  medName?: string;
  slot?: string;
  expectedCode?: string;
  onClose: () => void;
  onVerified: (scannedCode: string) => void;
}

export default function BottleScannerModal({
  visible,
  medName,
  slot,
  expectedCode,
  onClose,
  onVerified,
}: BottleScannerModalProps) {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { t, lang } = useT();
  const [permission, requestPermission] = useCameraPermissions();
  const [scanned, setScanned] = useState(false);
  const [mismatchMsg, setMismatchMsg] = useState<string | null>(null);
  const [manualCode, setManualCode] = useState('');

  useEffect(() => {
    if (visible) {
      setScanned(false);
      setMismatchMsg(null);
      setManualCode('');
    }
  }, [visible]);

  const validateAndAccept = (raw: string) => {
    const code = raw.trim();
    if (!code) return;
    setScanned(true);
    if (expectedCode && code.toLowerCase() !== expectedCode.trim().toLowerCase()) {
      Vibration.vibrate([0, 250, 120, 250]);
      setMismatchMsg(`${t('wrongBottleBody')}\nExpected: ${expectedCode} • Scanned: ${code}`);
      speakText(t('wrongBottleBody'), lang);
      return;
    }
    Vibration.vibrate(120);
    onVerified(code);
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>📷 {t('scanModalTitle')}</Text>
              {medName && (
                <Text style={styles.medMeta}>
                  {medName}{slot ? ` • ${slot}` : ''}
                </Text>
              )}
            </View>
            <TouchableOpacity style={styles.closeBtn} onPress={onClose} accessibilityRole="button" accessibilityLabel={t('close')}>
              <Text style={styles.closeBtnText}>✕</Text>
            </TouchableOpacity>
          </View>

          <Text style={styles.sub}>{t('scanModalSub')}</Text>

          {/* Camera viewport */}
          <View style={styles.cameraBox}>
            {!permission ? (
              <Text style={styles.permText}>…</Text>
            ) : !permission.granted ? (
              <View style={styles.permWrap}>
                <Text style={styles.permText}>{t('cameraPermissionPrompt')}</Text>
                <TouchableOpacity
                  style={styles.permBtn}
                  onPress={() => { void requestPermission(); }}
                  accessibilityRole="button"
                >
                  <Text style={styles.permBtnText}>{t('allowCamera')}</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <CameraView
                style={StyleSheet.absoluteFill}
                facing="back"
                barcodeScannerSettings={{
                  barcodeTypes: ['qr', 'code128', 'code39', 'ean13', 'ean8', 'upc_a', 'upc_e'],
                }}
                onBarcodeScanned={scanned ? undefined : (e) => validateAndAccept(e.data)}
              />
            )}
            <View pointerEvents="none" style={styles.reticle} />
          </View>

          {/* Mismatch warning */}
          {mismatchMsg && (
            <View style={styles.errorBox}>
              <Text style={styles.errorTitle}>⚠️ {t('wrongBottleTitle')}</Text>
              <Text style={styles.errorText}>{mismatchMsg}</Text>
              <TouchableOpacity
                style={styles.retryBtn}
                onPress={() => { setScanned(false); setMismatchMsg(null); }}
              >
                <Text style={styles.retryBtnText}>🔄 {t('scanAgain')}</Text>
              </TouchableOpacity>
            </View>
          )}

          {/* Manual bottle-code entry fallback */}
          <Text style={styles.manualLabel}>{t('enterCodeManually')}</Text>
          <View style={styles.manualRow}>
            <TextInput
              style={styles.manualInput}
              value={manualCode}
              onChangeText={setManualCode}
              placeholder={expectedCode ? `e.g. ${expectedCode}` : 'NFC-001'}
              placeholderTextColor={Colors.textLight}
              autoCapitalize="characters"
            />
            <TouchableOpacity
              style={[styles.verifyBtn, !manualCode.trim() && { opacity: 0.5 }]}
              disabled={!manualCode.trim()}
              onPress={() => validateAndAccept(manualCode)}
            >
              <Text style={styles.verifyBtnText}>{t('confirmCode')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.7)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: Colors.card,
    borderTopLeftRadius: Radius.lg,
    borderTopRightRadius: Radius.lg,
    padding: Spacing.lg,
    paddingBottom: Spacing.xxl,
    ...Shadow.lg,
  },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: Spacing.xs },
  title: { fontSize: FontSize.xl, fontWeight: '800', color: Colors.textMain },
  medMeta: { fontSize: FontSize.md, color: Colors.tealDark, fontWeight: '700', marginTop: 2 },
  sub: { fontSize: FontSize.sm, color: Colors.textMuted, marginBottom: Spacing.md },
  closeBtn: {
    width: 40, height: 40, borderRadius: 20, backgroundColor: Colors.subtle,
    alignItems: 'center', justifyContent: 'center',
  },
  closeBtnText: { fontSize: 18, fontWeight: '800', color: Colors.textMain },
  cameraBox: {
    height: 220, borderRadius: Radius.lg, overflow: 'hidden', backgroundColor: Colors.black,
    alignItems: 'center', justifyContent: 'center', marginBottom: Spacing.md,
  },
  reticle: {
    width: 170, height: 110, borderWidth: 2, borderColor: 'rgba(255,255,255,0.85)', borderRadius: Radius.md,
  },
  permWrap: { padding: Spacing.lg, alignItems: 'center' },
  permText: { color: Colors.white, fontSize: FontSize.md, textAlign: 'center', marginBottom: Spacing.md },
  permBtn: { backgroundColor: Colors.teal, borderRadius: Radius.full, paddingHorizontal: 24, paddingVertical: 12 },
  permBtnText: { color: Colors.white, fontWeight: '800', fontSize: FontSize.md },
  errorBox: {
    backgroundColor: Colors.missedBg, borderRadius: Radius.md, padding: Spacing.md,
    borderWidth: 1.5, borderColor: Colors.missedBorder, marginBottom: Spacing.md,
  },
  errorTitle: { fontSize: FontSize.md, fontWeight: '800', color: Colors.missedText },
  errorText: { fontSize: FontSize.sm, color: Colors.missedText, marginTop: 4 },
  retryBtn: {
    marginTop: Spacing.sm, backgroundColor: Colors.card, borderRadius: Radius.full,
    borderWidth: 1, borderColor: Colors.missedBorder,
    paddingVertical: 10, alignItems: 'center',
  },
  retryBtnText: { color: Colors.missedText, fontWeight: '800', fontSize: FontSize.sm },
  manualLabel: { fontSize: FontSize.sm, fontWeight: '700', color: Colors.textMuted, marginBottom: Spacing.xs },
  manualRow: { flexDirection: 'row', gap: Spacing.sm },
  manualInput: {
    flex: 1, borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.md,
    paddingHorizontal: Spacing.md, paddingVertical: 12, fontSize: FontSize.md, color: Colors.textMain,
    backgroundColor: Colors.subtle,
  },
  verifyBtn: {
    backgroundColor: Colors.teal, borderRadius: Radius.md, paddingHorizontal: Spacing.md,
    justifyContent: 'center', alignItems: 'center',
  },
  verifyBtnText: { color: Colors.white, fontWeight: '800', fontSize: FontSize.sm },
});
