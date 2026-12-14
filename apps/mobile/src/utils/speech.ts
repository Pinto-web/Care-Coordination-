import * as Speech from 'expo-speech';
import type { AppLang } from '../i18n';

/**
 * Speak a clear, calm voice prompt using expo-speech.
 * Uses a slightly slower rate (0.9) for elderly comprehension.
 */
export function speakText(text: string, lang: AppLang = 'en'): void {
  try {
    Speech.stop();
    Speech.speak(text, {
      language: lang === 'ml' ? 'ml-IN' : 'en-IN',
      rate: 0.9,
      pitch: 1.0,
    });
  } catch {
    // Voice output is best-effort and must never crash the UI
  }
}

export function stopSpeaking(): void {
  try {
    Speech.stop();
  } catch {
    /* ignore */
  }
}

export function speakMedicationReminder(
  med: { name: string; dosage: string; mealRelation?: string },
  slot: { slot: string; time: string },
  lang: AppLang = 'en',
): void {
  const meal = med.mealRelation ?? (lang === 'ml' ? 'ഡോക്ടറുടെ നിർദ്ദേശപ്രകാരം' : 'as directed');
  const message =
    lang === 'ml'
      ? `അടുത്ത മരുന്ന്: ${med.name}, ${med.dosage}. സമയം ${slot.time}. ${meal}.`
      : `Your next medicine is ${med.name}, ${med.dosage}, scheduled for ${slot.time} ${slot.slot}. Take ${meal}.`;
  speakText(message, lang);
}
