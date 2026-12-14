import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';

export type AppLang = 'en' | 'ml';

const STORAGE_KEY = 'medcare_lang';

const STRINGS = {
  en: {
    // Tabs
    tabHome: 'Home',
    tabMeds: 'Medicines',
    tabAdherence: 'History',
    tabWellness: 'Wellness',
    tabProfile: 'Profile',

    // Greetings & status
    goodMorning: 'Good Morning',
    goodAfternoon: 'Good Afternoon',
    goodEvening: 'Good Evening',
    statusAllCaughtUp: 'All caught up for today — great job!',
    statusMedsWaiting: 'You have medicines scheduled today.',
    statusCheckinPending: 'Remember to complete your daily wellness check-in.',
    statusNoMeds: 'No medicines scheduled yet.',

    // Next medicine card
    nextMedicine: 'Next Medicine',
    allDosesTakenTitle: 'All Medicines Taken Today!',
    allDosesTakenSub: 'You have confirmed every scheduled dose for today.',
    takeNow: 'Take Now',
    takingDose: 'Recording…',
    scanBottle: 'Scan Bottle',
    readAloud: 'Read Aloud',
    taken: 'Taken',
    tapToTake: 'Take',
    pillsLeft: 'pills left',
    dosageSchedule: 'Daily Schedule',
    doseConfirmedTitle: 'Dose Confirmed',
    doseSavedOfflineTitle: 'Saved Offline',

    // Summary & Wellness
    todaySummary: "Today's Summary",
    adherence: 'Adherence',
    activeMeds: 'Medicines',
    streak: 'Streak',
    dailyWellness: 'Daily Wellness',
    checkinComplete: 'Wellness check-in complete!',
    checkinPending: 'Daily check-in pending',
    tapForWellness: 'Tap here to share how you feel today',
    myMedications: 'My Medicines',
    noMedsYet: 'No medicines prescribed yet',
    noMedsSub: 'Your doctor will add prescriptions to your account.',
    upcomingMeds: "Today's Medicines",
    seeAll: 'See all',

    // Wellness screen
    wellnessSub: 'Tell us how you feel today',
    howFeeling: 'How are you feeling today?',
    painLevel: 'Pain Level',
    sleepQuality: 'Sleep Last Night',
    appetite: 'Appetite',
    symptoms: 'Any Symptoms? (tap all that apply)',
    additionalNotes: 'Notes for your care team',
    notesPlaceholder: 'Type any notes here…',
    submitCheckin: 'Submit Check-in',
    updateCheckin: 'Update Check-in',
    checkinDoneBanner: "You've completed today's check-in!",

    // Scanner modal
    scanModalTitle: 'Scan Medicine Bottle',
    scanModalSub: 'Point your camera at the QR or barcode on the bottle',
    cameraPermissionPrompt: 'Camera permission is needed to scan medicine bottles.',
    allowCamera: 'Allow Camera',
    wrongBottleTitle: 'Wrong Medicine Bottle',
    wrongBottleBody: 'The scanned code does not match this medicine. Please check the bottle label.',
    scanAgain: 'Scan Again',
    enterCodeManually: 'Or type bottle code manually',
    confirmCode: 'Verify & Take',
    close: 'Close',

    // SOS
    holdForSos: 'Hold for SOS',
    keepHolding: 'Keep holding…',
    sosSub: 'Alerts your caregivers & doctor immediately',
    sosSending: 'Sending SOS…',
    sosSent: 'SOS Sent',
    sosSentSub: 'Your caregivers and doctor have been alerted.',
    sosNotSent: 'SOS NOT sent yet',
    sosTapCancel: 'Tap cancel if this was a mistake.',
    cancel: 'CANCEL',
    callEmergency: 'Call',

    // Profile
    languageTitle: 'Language / ഭാഷ',
    languageSub: 'Choose English or Malayalam for patient screens',
    timezoneTitle: 'Local Timezone',
    timezoneSub: 'Used for accurate medication reminders & daily cutoffs',
    careTeamDoctor: 'Care Team Doctor',
    medicalHistory: 'Medical History',
    signOut: 'Sign Out',
  },
  ml: {
    // Tabs
    tabHome: 'ഹോം',
    tabMeds: 'മരുന്നുകൾ',
    tabAdherence: 'ചരിത്രം',
    tabWellness: 'ആരോഗ്യം',
    tabProfile: 'പ്രൊഫൈൽ',

    // Greetings & status
    goodMorning: 'സുപ്രഭാതം',
    goodAfternoon: 'ശുഭ ഉച്ച',
    goodEvening: 'ശുഭ സായാഹ്നം',
    statusAllCaughtUp: 'ഇന്നത്തെ എല്ലാ കാര്യങ്ങളും പൂർത്തിയായി!',
    statusMedsWaiting: 'ഇന്ന് കഴിക്കേണ്ട മരുന്നുകൾ ബാക്കിയുണ്ട്.',
    statusCheckinPending: 'ഇന്നത്തെ ആരോഗ്യ വിവരങ്ങൾ രേഖപ്പെടുത്താൻ മറക്കരുത്.',
    statusNoMeds: 'ഇതുവരെ മരുന്നുകൾ ചേർത്തിട്ടില്ല.',

    // Next medicine card
    nextMedicine: 'അടുത്ത മരുന്ന്',
    allDosesTakenTitle: 'ഇന്നത്തെ എല്ലാ മരുന്നുകളും കഴിച്ചു!',
    allDosesTakenSub: 'ഇന്നത്തെ എല്ലാ ഡോസുകളും വിജയകരമായി രേഖപ്പെടുത്തി.',
    takeNow: 'ഇപ്പോൾ കഴിച്ചു',
    takingDose: 'രേഖപ്പെടുത്തുന്നു…',
    scanBottle: 'കുപ്പി സ്കാൻ ചെയ്യുക',
    readAloud: 'വായിച്ചു കേൾക്കുക',
    taken: 'കഴിച്ചു',
    tapToTake: 'കഴിച്ചു',
    pillsLeft: 'ഗുളികകൾ ബാക്കി',
    dosageSchedule: 'ദൈനംദിന സമയം',
    doseConfirmedTitle: 'മരുന്ന് രേഖപ്പെടുത്തി',
    doseSavedOfflineTitle: 'ഓഫ്‌ലൈനായി സേവ് ചെയ്തു',

    // Summary & Wellness
    todaySummary: 'ഇന്നത്തെ സംഗ്രഹം',
    adherence: 'കൃത്യത',
    activeMeds: 'മരുന്നുകൾ',
    streak: 'തുടർച്ച',
    dailyWellness: 'ദൈനംദിന ആരോഗ്യം',
    checkinComplete: 'ഇന്നത്തെ ചെക്ക്-ഇൻ പൂർത്തിയായി!',
    checkinPending: 'ഇന്നത്തെ ചെക്ക്-ഇൻ ബാക്കിയാണ്',
    tapForWellness: 'ഇന്ന് എങ്ങനെ തോന്നുന്നു എന്ന് രേഖപ്പെടുത്താൻ ഇവിടെ തൊടുക',
    myMedications: 'എന്റെ മരുന്നുകൾ',
    noMedsYet: 'മരുന്നുകൾ ഒന്നും ചേർത്തിട്ടില്ല',
    noMedsSub: 'നിങ്ങളുടെ ഡോക്ടർ മരുന്നുകൾ ഉടൻ ചേർക്കുന്നതാണ്.',
    upcomingMeds: 'ഇന്നത്തെ മരുന്നുകൾ',
    seeAll: 'എല്ലാം കാണുക',

    // Wellness screen
    wellnessSub: 'ഇന്ന് നിങ്ങൾക്ക് എങ്ങനെ തോന്നുന്നു?',
    howFeeling: 'ഇന്ന് എങ്ങനെയുണ്ട്?',
    painLevel: 'വേദനയുടെ അളവ്',
    sleepQuality: 'ഇന്നലത്തെ ഉറക്കം',
    appetite: 'വിശപ്പ്',
    symptoms: 'ലക്ഷണങ്ങൾ (ഉള്ളവ തിരഞ്ഞെടുക്കുക)',
    additionalNotes: 'ഡോക്ടർക്കും പരിചാരകർക്കുമുള്ള കുറിപ്പ്',
    notesPlaceholder: 'കുറിപ്പുകൾ ഇവിടെ എഴുതുക…',
    submitCheckin: 'രേഖപ്പെടുത്തുക',
    updateCheckin: 'പുതുക്കുക',
    checkinDoneBanner: 'ഇന്നത്തെ ആരോഗ്യ വിവരങ്ങൾ രേഖപ്പെടുത്തിക്കഴിഞ്ഞു!',

    // Scanner modal
    scanModalTitle: 'മരുന്ന് കുപ്പി സ്കാൻ ചെയ്യുക',
    scanModalSub: 'കുപ്പിയിലെ QR അല്ലെങ്കിൽ ബാർകോഡിലേക്ക് ക്യാമറ പിടിക്കുക',
    cameraPermissionPrompt: 'മരുന്ന് കുപ്പി സ്കാൻ ചെയ്യാൻ ക്യാമറ അനുമതി ആവശ്യമാണ്.',
    allowCamera: 'ക്യാമറ അനുവദിക്കുക',
    wrongBottleTitle: 'തെറ്റായ മരുന്ന് കുപ്പി',
    wrongBottleBody: 'സ്കാൻ ചെയ്ത കോഡ് ഈ മരുന്നുമായി പൊരുത്തപ്പെടുന്നില്ല. ദയവായി കുപ്പി വീണ്ടും പരിശോധിക്കുക.',
    scanAgain: 'വീണ്ടും സ്കാൻ ചെയ്യുക',
    enterCodeManually: 'അല്ലെങ്കിൽ കോഡ് നേരിട്ട് ടൈപ്പ് ചെയ്യുക',
    confirmCode: 'പരിശോധിച്ച് രേഖപ്പെടുത്തുക',
    close: 'അടയ്ക്കുക',

    // SOS
    holdForSos: 'SOS അമർത്തിപ്പിടിക്കുക',
    keepHolding: 'അമർത്തിപ്പിടിക്കൂ…',
    sosSub: 'പരിചാരകരെയും ഡോക്ടറെയും ഉടൻ അറിയിക്കും',
    sosSending: 'SOS അയക്കുന്നു…',
    sosSent: 'SOS അയച്ചു',
    sosSentSub: 'നിങ്ങളുടെ പരിചാരകരെയും ഡോക്ടറെയും അറിയിച്ചിട്ടുണ്ട്.',
    sosNotSent: 'SOS ഇതുവരെ പോയിട്ടില്ല',
    sosTapCancel: 'അബദ്ധത്തിൽ അമർത്തിയതാണെങ്കിൽ റദ്ദാക്കുക.',
    cancel: 'റദ്ദാക്കുക',
    callEmergency: 'വിളിക്കുക',

    // Profile
    languageTitle: 'ഭാഷ / Language',
    languageSub: 'ഇംഗ്ലീഷ് അല്ലെങ്കിൽ മലയാളം തിരഞ്ഞെടുക്കുക',
    timezoneTitle: 'സമയമേഖല (Timezone)',
    timezoneSub: 'കൃത്യമായ മരുന്ന് ഓർമ്മപ്പെടുത്തലുകൾക്കായി ഉപയോഗിക്കുന്നു',
    careTeamDoctor: 'നിങ്ങളുടെ ഡോക്ടർ',
    medicalHistory: 'ആരോഗ്യ ചരിത്രം',
    signOut: 'സൈൻ ഔട്ട്',
  },
} as const;

export type TranslationKey = keyof typeof STRINGS.en;

interface LanguageState {
  lang: AppLang;
  loaded: boolean;
  setLang: (lang: AppLang) => Promise<void>;
  toggleLang: () => Promise<void>;
  loadLang: () => Promise<void>;
}

export const useLanguageStore = create<LanguageState>((set, get) => ({
  lang: 'en',
  loaded: false,

  setLang: async (lang) => {
    set({ lang, loaded: true });
    try {
      await AsyncStorage.setItem(STORAGE_KEY, lang);
    } catch {
      /* ignore storage errors */
    }
  },

  toggleLang: async () => {
    const next: AppLang = get().lang === 'en' ? 'ml' : 'en';
    await get().setLang(next);
  },

  loadLang: async () => {
    try {
      const saved = await AsyncStorage.getItem(STORAGE_KEY);
      if (saved === 'en' || saved === 'ml') {
        set({ lang: saved, loaded: true });
        return;
      }
    } catch {
      /* ignore */
    }
    set({ loaded: true });
  },
}));

export function useT() {
  const { lang, setLang, toggleLang } = useLanguageStore();
  const dict = STRINGS[lang];
  const t = (key: TranslationKey): string => dict[key] ?? STRINGS.en[key];
  return { lang, setLang, toggleLang, t };
}
