// ─── Input Types ─────────────────────────────────────────────────────────────

export type MedicationCriticality = 'low' | 'medium' | 'high' | 'critical';
export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type AlertSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type AlertStrategy = 'SEND' | 'GROUP' | 'DEFER';

export interface AdherenceLogInput {
  medicationId: string;
  medicationName: string;
  slot: string;
  date: string;
  status: 'taken' | 'missed' | 'pending' | 'skipped';
  criticality?: MedicationCriticality;
}

export interface MedicationInput {
  id: string;
  name: string;
  criticality: MedicationCriticality;
  pillsRemaining: number;
  refillThreshold: number;
  active: boolean;
}

export interface WellnessInput {
  mood?: string;
  painLevel?: number;
  symptoms?: string[];
  bpSystolic?: number | null;
  bpDiastolic?: number | null;
  bloodGlucose?: number | null;
  spo2?: number | null;
  heartRate?: number | null;
}

export type InteractionSeverity = 'HIGH' | 'MODERATE';

export type InteractionWarningType =
  | 'DRUG_INTERACTION'
  | 'DUPLICATE_THERAPY'
  | 'ALLERGY_CONFLICT'
  | 'DISEASE_CONTRAINDICATION'
  | 'TIMING_SPACING'
  | 'DOSE_CEILING'
  | 'RENAL_AGE_GUARDRAIL'
  | 'FDA_LABEL_CAUTION';

export type TimeSlotName = 'Morning' | 'Afternoon' | 'Evening' | 'Night';

export interface MedicationSlotInput {
  slot: TimeSlotName;
  time?: string;
}

export interface ActiveMedicationSafetyInput {
  name: string;
  dosage?: string | null;
  genericIngredients?: string[];
  timeSlots?: MedicationSlotInput[];
}

export interface PatientDiseaseInput {
  diseaseName: string;
  severity?: string | null;
}

export interface PatientAllergyInput {
  allergen: string;
  reaction?: string | null;
  severity?: string | null;
}

export interface PatientClinicalProfileInput {
  age?: number | null;
  weightKg?: number | null;
  egfr?: number | null;
}

export interface FdaLabelContextInput {
  drugInteractionsText?: string | null;
  contraindicationsText?: string | null;
  boxedWarningText?: string | null;
  source?: string;
}

export interface MedicationSafetyInput {
  candidateDrug: string;
  candidateDosage?: string | null;
  candidateGenericIngredients?: string[];
  candidateTimeSlots?: MedicationSlotInput[];
  activeMedications: Array<string | ActiveMedicationSafetyInput>;
  diseases?: Array<string | PatientDiseaseInput>;
  allergies?: Array<string | PatientAllergyInput>;
  clinicalProfile?: PatientClinicalProfileInput | null;
  fdaLabel?: FdaLabelContextInput | null;
}

export interface DrugInteractionWarning {
  severity: InteractionSeverity;
  type: InteractionWarningType;
  candidateDrug: string;
  conflictingDrug: string;
  summary: string;
  guidance: string;
  recommendedSlot?: TimeSlotName;
  conflictingCondition?: string;
  conflictingAllergen?: string;
  labelExcerpt?: string;
  dailyDoseMg?: number;
  maxDailyDoseMg?: number;
  source?: string;
}

export interface MedicationSafetyResult {
  hasHighSeverity: boolean;
  hasAllergyConflict: boolean;
  summaryCounts: {
    drugInteraction: number;
    duplicateTherapy: number;
    allergy: number;
    disease: number;
    timing: number;
    doseCeiling: number;
    renalAge: number;
    fdaLabel: number;
  };
  warnings: DrugInteractionWarning[];
}

export interface RiskEngineInput {
  patientUsername: string;
  todayLogs: AdherenceLogInput[];
  medications: MedicationInput[];
  todayCheckin: WellnessInput | null;
  currentHour: number; // 0-23
  today: string; // YYYY-MM-DD
  /** Rolling 72-hour missed-dose count across today + previous 2 days (Phase 9 multi-day context). */
  missedDosesLast72h?: number;
  /** Consecutive calendar days with a missed daily wellness check-in (Phase 9 multi-day context). */
  consecutiveMissedCheckinDays?: number;
}

// ─── Output Types ─────────────────────────────────────────────────────────────

export interface TriggeredRule {
  ruleId: string;
  description: string;
  weight: number;
}

export interface RiskEngineResult {
  riskLevel: RiskLevel;
  riskScore: number;
  riskFactors: string[];
  recommendation: string;
  missedDosesCount: number;
  criticalMedicationMissed: boolean;
  missedCheckin: boolean;
  triggeredRules: TriggeredRule[];
}

export interface AlertDecision {
  strategy: AlertStrategy;
  severity: AlertSeverity;
  reason: string;
}

// ─── Risk Engine ──────────────────────────────────────────────────────────────

/**
 * Deterministic rule-based risk assessment engine.
 *
 * Rules (in priority order):
 *  R9 — Critical vital signs (SpO2 < 92%, BP >= 180/120, Glucose < 70 or >= 300, HR < 45 or > 130) → CRITICAL (score 98)
 *  R1 — Critical medication missed AND (check-in missed OR acute/unwell check-in)                  → CRITICAL (score 95)
 *  R2 — Critical medication missed                                                                 → HIGH     (score 80)
 *  R3 — 2+ medications missed today AND check-in missed                                            → HIGH     (score 75)
 *  R10— Elevated/borderline vital signs (SpO2 92-94%, BP >= 150/95 or < 90, Glucose >= 200, HR)   → HIGH     (score 74)
 *  R4 — Wellness check-in reports Poor mood, pain ≥ 7, or acute symptom                            → HIGH     (score 70)
 *  R7 — Multi-day pattern: 3+ missed doses in last 72 hours                                        → HIGH     (score 72)
 *  R8 — Multi-day pattern: 2+ consecutive days of missed daily check-ins                           → HIGH     (score 70)
 *  R5 — 1+ medication missed today OR check-in overdue                                             → MEDIUM   (score 45)
 *  R6 — All doses taken and checked in                                                             → LOW      (score 12)
 *
 * This function is PURE — no side effects, no DB calls, no network.
 * Returns full explanation of which rules fired.
 */
export function evaluateRisk(input: RiskEngineInput): RiskEngineResult {
  const {
    patientUsername,
    todayLogs,
    medications,
    todayCheckin,
    currentHour,
    missedDosesLast72h = 0,
    consecutiveMissedCheckinDays = 0,
  } = input;

  const missedLogs = todayLogs.filter(l => l.status === 'missed');
  const missedDosesCount = missedLogs.length;

  // Check if any missed dose involves a high/critical medication
  let criticalMedicationMissed = false;
  for (const log of missedLogs) {
    const med = medications.find(m => m.id === log.medicationId);
    const crit = med?.criticality ?? log.criticality;
    if (crit === 'high' || crit === 'critical') {
      criticalMedicationMissed = true;
      break;
    }
  }

  // Check-in is considered "missed" if it's past noon and no check-in has been submitted
  const missedCheckin = !todayCheckin && currentHour >= 12;

  // Multi-day rolling context triggers (Phase 9)
  const effectiveMissed72h = Math.max(missedDosesLast72h, missedDosesCount);
  const sustainedMissedPattern = effectiveMissed72h >= 3;
  const repeatedMissedCheckins = consecutiveMissedCheckinDays >= 2;

  // Wellness alert conditions
  const hasHighPain = (todayCheckin?.painLevel ?? 0) >= 7;
  const hasUnwellMood = todayCheckin?.mood === 'Poor';
  const hasAcuteSymptom = (todayCheckin?.symptoms ?? []).some(s =>
    /shortness|chest|dizziness|faint|fall|severe/i.test(s)
  );
  const hasUnwellCheckin = hasHighPain || hasUnwellMood || hasAcuteSymptom;

  // Vitals threshold evaluation (R9 Critical / R10 High)
  const criticalVitalFactors: string[] = [];
  const elevatedVitalFactors: string[] = [];
  const sys = todayCheckin?.bpSystolic ?? null;
  const dia = todayCheckin?.bpDiastolic ?? null;
  const glu = todayCheckin?.bloodGlucose ?? null;
  const spo2 = todayCheckin?.spo2 ?? null;
  const hr = todayCheckin?.heartRate ?? null;

  if (spo2 !== null && spo2 < 92) {
    criticalVitalFactors.push(`Critically low oxygen saturation (SpO₂ ${spo2}%)`);
  } else if (spo2 !== null && spo2 <= 94) {
    elevatedVitalFactors.push(`Borderline oxygen saturation (SpO₂ ${spo2}%)`);
  }
  if ((sys !== null && sys >= 180) || (dia !== null && dia >= 120)) {
    criticalVitalFactors.push(`Hypertensive crisis blood pressure (${sys ?? '?'}/${dia ?? '?'} mmHg)`);
  } else if ((sys !== null && sys >= 150) || (dia !== null && dia >= 95)) {
    elevatedVitalFactors.push(`Elevated blood pressure (${sys ?? '?'}/${dia ?? '?'} mmHg)`);
  } else if (sys !== null && sys < 90) {
    elevatedVitalFactors.push(`Low systolic blood pressure (${sys}/${dia ?? '?'} mmHg)`);
  }
  if (glu !== null && glu < 70) {
    criticalVitalFactors.push(`Severe hypoglycemia (Blood Glucose ${glu} mg/dL)`);
  } else if (glu !== null && glu >= 300) {
    criticalVitalFactors.push(`Severe hyperglycemia (Blood Glucose ${glu} mg/dL)`);
  } else if (glu !== null && glu >= 200) {
    elevatedVitalFactors.push(`Elevated blood glucose (${glu} mg/dL)`);
  }
  if (hr !== null && (hr < 45 || hr > 130)) {
    criticalVitalFactors.push(`Critical resting heart rate (${hr} bpm)`);
  } else if (hr !== null && (hr < 50 || hr > 110)) {
    elevatedVitalFactors.push(`Abnormal resting heart rate (${hr} bpm)`);
  }

  const hasCriticalVitals = criticalVitalFactors.length > 0;
  const hasElevatedVitals = elevatedVitalFactors.length > 0;

  const triggeredRules: TriggeredRule[] = [];
  let riskLevel: RiskLevel = 'LOW';
  let riskScore = 12;
  const riskFactors: string[] = [];

  const pushWellnessFactors = () => {
    if (hasHighPain) riskFactors.push(`High pain level reported (${todayCheckin?.painLevel}/10)`);
    if (hasUnwellMood) riskFactors.push('Poor mood reported in daily check-in');
    if (hasAcuteSymptom) riskFactors.push('Acute symptom reported (chest/dizziness/fall)');
  };

  // ── Rule R9: Critical vital signs → CRITICAL (score 98) ────────────────────
  if (hasCriticalVitals) {
    riskLevel = 'CRITICAL';
    riskScore = 98;
    riskFactors.push(...criticalVitalFactors);
    if (criticalMedicationMissed) riskFactors.push('Critical prescription dose missed');
    if (hasUnwellCheckin) pushWellnessFactors();
    triggeredRules.push({
      ruleId: 'R9',
      description: `Critical vital sign threshold breached: ${criticalVitalFactors.join('; ')}`,
      weight: 98,
    });
  }
  // ── Rule R1: Critical missed + (Check-in missed OR Acute/Unwell check-in) → CRITICAL ──
  else if (criticalMedicationMissed && (missedCheckin || hasUnwellCheckin)) {
    riskLevel = 'CRITICAL';
    riskScore = 95;
    riskFactors.push('Critical prescription dose missed');
    if (missedCheckin) riskFactors.push('Missed daily wellness check-in');
    if (hasUnwellCheckin) pushWellnessFactors();
    triggeredRules.push({
      ruleId: 'R1',
      description: hasUnwellCheckin
        ? 'Critical medication missed AND acute wellness concern reported'
        : 'Critical medication missed AND daily check-in overdue past noon',
      weight: 95,
    });
    if (hasUnwellCheckin) {
      triggeredRules.push({
        ruleId: 'R4',
        description: 'Wellness check-in reports severe pain or acute symptom or poor mood',
        weight: 70,
      });
    }
  }
  // ── Rule R2: Critical missed alone → HIGH ──────────────────────────────────
  else if (criticalMedicationMissed) {
    riskLevel = 'HIGH';
    riskScore = 80;
    riskFactors.push('High-criticality prescription missed');
    triggeredRules.push({
      ruleId: 'R2',
      description: 'High- or critical-criticality medication missed',
      weight: 80,
    });
    if (hasElevatedVitals) {
      riskFactors.push(...elevatedVitalFactors);
      triggeredRules.push({
        ruleId: 'R10',
        description: `Elevated/abnormal vital sign reported: ${elevatedVitalFactors.join('; ')}`,
        weight: 74,
      });
    }
    if (sustainedMissedPattern) {
      riskFactors.push(`${effectiveMissed72h} missed medication doses over the last 72 hours`);
      triggeredRules.push({
        ruleId: 'R7',
        description: `Sustained medication non-adherence (${effectiveMissed72h} missed doses in 72 hours)`,
        weight: 72,
      });
    }
    if (repeatedMissedCheckins) {
      riskFactors.push(`${consecutiveMissedCheckinDays} consecutive days without a wellness check-in`);
      triggeredRules.push({
        ruleId: 'R8',
        description: `Repeated unresponsiveness (${consecutiveMissedCheckinDays} consecutive missed daily check-ins)`,
        weight: 70,
      });
    }
  }
  // ── Rule R3: Multiple missed + check-in missed → HIGH ──────────────────────
  else if (missedDosesCount >= 2 && missedCheckin) {
    riskLevel = 'HIGH';
    riskScore = 75;
    riskFactors.push(`${missedDosesCount} scheduled medications missed`, 'Daily wellness check-in overdue');
    triggeredRules.push({
      ruleId: 'R3',
      description: 'Multiple missed schedule windows AND check-in overdue',
      weight: 75,
    });
    if (hasElevatedVitals) {
      riskFactors.push(...elevatedVitalFactors);
      triggeredRules.push({
        ruleId: 'R10',
        description: `Elevated/abnormal vital sign reported: ${elevatedVitalFactors.join('; ')}`,
        weight: 74,
      });
    }
    if (sustainedMissedPattern) {
      riskFactors.push(`${effectiveMissed72h} missed medication doses over the last 72 hours`);
      triggeredRules.push({
        ruleId: 'R7',
        description: `Sustained medication non-adherence (${effectiveMissed72h} missed doses in 72 hours)`,
        weight: 72,
      });
    }
    if (repeatedMissedCheckins) {
      riskFactors.push(`${consecutiveMissedCheckinDays} consecutive days without a wellness check-in`);
      triggeredRules.push({
        ruleId: 'R8',
        description: `Repeated unresponsiveness (${consecutiveMissedCheckinDays} consecutive missed daily check-ins)`,
        weight: 70,
      });
    }
  }
  // ── Rule R10: Elevated/borderline vital signs → HIGH ──────────────────────
  else if (hasElevatedVitals) {
    riskLevel = 'HIGH';
    riskScore = 74;
    riskFactors.push(...elevatedVitalFactors);
    if (hasUnwellCheckin) pushWellnessFactors();
    if (missedDosesCount >= 1) riskFactors.push(`${missedDosesCount} scheduled medication(s) missed`);
    triggeredRules.push({
      ruleId: 'R10',
      description: `Elevated/abnormal vital sign reported: ${elevatedVitalFactors.join('; ')}`,
      weight: 74,
    });
  }
  // ── Rule R4: Unwell wellness report → HIGH ─────────────────────────────────
  else if (hasUnwellCheckin) {
    riskLevel = 'HIGH';
    riskScore = 70;
    pushWellnessFactors();
    if (missedDosesCount >= 1) riskFactors.push(`${missedDosesCount} scheduled medication(s) missed`);
    triggeredRules.push({
      ruleId: 'R4',
      description: 'Wellness check-in reports severe pain or acute symptom or poor mood',
      weight: 70,
    });
  }
  // ── Rules R7 / R8: Multi-day rolling context patterns → HIGH ───────────────
  else if (sustainedMissedPattern || repeatedMissedCheckins) {
    riskLevel = 'HIGH';
    riskScore = sustainedMissedPattern && repeatedMissedCheckins ? 78 : sustainedMissedPattern ? 72 : 70;
    if (sustainedMissedPattern) {
      riskFactors.push(`${effectiveMissed72h} missed medication doses over the last 72 hours`);
      triggeredRules.push({
        ruleId: 'R7',
        description: `Sustained medication non-adherence (${effectiveMissed72h} missed doses in 72 hours)`,
        weight: 72,
      });
    }
    if (repeatedMissedCheckins) {
      riskFactors.push(`${consecutiveMissedCheckinDays} consecutive days without a wellness check-in`);
      triggeredRules.push({
        ruleId: 'R8',
        description: `Repeated unresponsiveness (${consecutiveMissedCheckinDays} consecutive missed daily check-ins)`,
        weight: 70,
      });
    }
  }
  // ── Rule R5: Any missed dose or overdue check-in → MEDIUM ──────────────────
  else if (missedDosesCount >= 1 || missedCheckin) {
    riskLevel = 'MEDIUM';
    riskScore = 45;
    if (missedDosesCount >= 1) riskFactors.push(`${missedDosesCount} scheduled medication(s) missed`);
    if (missedCheckin) riskFactors.push('Daily wellness check-in pending past noon');
    triggeredRules.push({
      ruleId: 'R5',
      description: 'At least one missed dose or overdue daily check-in',
      weight: 45,
    });
  }
  // ── Rule R6: Everything normal → LOW ───────────────────────────────────────
  else {
    riskLevel = 'LOW';
    riskScore = 12;
    riskFactors.push(
      todayLogs.some(l => l.status === 'taken')
        ? 'All scheduled doses taken on time'
        : 'No missed doses recorded today'
    );
    if (todayCheckin) riskFactors.push(`Daily wellness check-in completed (${todayCheckin.mood ?? 'Good'})`);
    triggeredRules.push({
      ruleId: 'R6',
      description: 'All doses taken and wellness check-in submitted with no concerns',
      weight: 0,
    });
  }

  // ── Build recommendation text ───────────────────────────────────────────────
  let recommendation: string;
  switch (riskLevel) {
    case 'CRITICAL':
      recommendation = hasCriticalVitals
        ? `IMMEDIATE CLINICAL ATTENTION REQUIRED: Critical vital sign threshold breached for ${patientUsername}. Contact patient/emergency services immediately.`
        : `IMMEDIATE CALL REQUIRED: High risk of health compromise for patient ${patientUsername}. Contact patient or emergency contact now.`;
      break;
    case 'HIGH':
      if (hasElevatedVitals && !criticalMedicationMissed && missedDosesCount === 0) {
        recommendation = `Urgent clinical review: Abnormal vital signs recorded for ${patientUsername}. Recheck vitals and contact physician if persistent.`;
      } else if (hasUnwellCheckin && !criticalMedicationMissed && missedDosesCount === 0) {
        recommendation = `Urgent action needed: Unwell wellness check-in or acute symptoms reported for ${patientUsername}. Contact patient directly to check in.`;
      } else if (repeatedMissedCheckins && !criticalMedicationMissed && missedDosesCount === 0 && !sustainedMissedPattern) {
        recommendation = `Urgent action needed: ${consecutiveMissedCheckinDays} consecutive missed daily check-ins for ${patientUsername}. Contact patient directly to verify wellbeing.`;
      } else {
        recommendation = `Urgent action needed: Critical or multiple doses overdue for ${patientUsername}. Send voice reminder or call directly.`;
      }
      break;
    case 'MEDIUM':
      recommendation = `Send reminder to ${patientUsername} for upcoming or missed dose. Monitor response.`;
      break;
    default:
      recommendation = `Patient ${patientUsername} routine operating normally. Continue monitoring.`;
  }

  return {
    riskLevel,
    riskScore,
    riskFactors,
    recommendation,
    missedDosesCount,
    criticalMedicationMissed,
    missedCheckin,
    triggeredRules,
  };
}

// ─── Alert Strategy Decision ──────────────────────────────────────────────────

/**
 * Decide how an alert should be delivered.
 *
 * Safety invariant: HIGH and CRITICAL alerts always use SEND strategy.
 * ML service may only influence LOW and MEDIUM alert delivery timing.
 */
export function evaluateAlertStrategy(
  severity: AlertSeverity,
  mlRecommendation?: 'SEND' | 'GROUP' | 'DEFER'
): AlertDecision {
  // Safety rule: ML cannot touch HIGH or CRITICAL alerts
  if (severity === 'HIGH' || severity === 'CRITICAL') {
    return {
      strategy: 'SEND',
      severity,
      reason: 'Safety rule: HIGH and CRITICAL alerts always use SEND strategy regardless of ML recommendation.',
    };
  }

  // For LOW and MEDIUM: ML recommendation is used if provided, else default SEND
  const strategy = mlRecommendation ?? 'SEND';
  return {
    strategy,
    severity,
    reason: mlRecommendation
      ? `ML service recommended ${strategy} for ${severity} alert.`
      : `No ML recommendation available. Defaulting to SEND for ${severity} alert.`,
  };
}

// ─── Medication Safety Engine (Drug–Drug, Beers Criteria, Allergy, Disease, Timing)

type DrugClass =
  | 'anticoagulant'
  | 'nsaid'
  | 'ace_arb'
  | 'potassium_sparing'
  | 'loop_thiazide_diuretic'
  | 'sulfonylurea_insulin'
  | 'beta_blocker'
  | 'non_selective_bb'
  | 'statin'
  | 'cyp3a4_inhibitor'
  | 'thyroid'
  | 'mineral_ppi'
  | 'sedative'
  | 'opioid'
  | 'gabapentinoid'
  | 'anticholinergic'
  | 'qt_prolonging'
  | 'cardiac_glycoside'
  | 'lithium'
  | 'biguanide'
  | 'thiazolidinedione'
  | 'steroid'
  | 'decongestant'
  | 'bisphosphonate'
  | 'fluoroquinolone'
  | 'penicillin'
  | 'sulfonamide';

const CLASS_KEYWORDS: Record<DrugClass, string[]> = {
  anticoagulant: ['warfarin', 'apixaban', 'eliquis', 'rivaroxaban', 'xarelto', 'dabigatran', 'clopidogrel', 'plavix', 'heparin', 'prasugrel', 'ticagrelor'],
  nsaid: ['ibuprofen', 'advil', 'motrin', 'naproxen', 'aleve', 'diclofenac', 'aspirin', 'ecosprin', 'ketorolac', 'celecoxib', 'indomethacin', 'meloxicam', 'piroxicam', 'aceclofenac'],
  ace_arb: ['lisinopril', 'enalapril', 'ramipril', 'perindopril', 'captopril', 'losartan', 'valsartan', 'telmisartan', 'olmesartan', 'candesartan', 'irbesartan'],
  potassium_sparing: ['spironolactone', 'eplerenone', 'amiloride', 'triamterene', 'potassium'],
  loop_thiazide_diuretic: ['furosemide', 'lasix', 'torsemide', 'bumetanide', 'hydrochlorothiazide', 'chlorthalidone', 'indapamide', 'metolazone'],
  sulfonylurea_insulin: ['glibenclamide', 'glyburide', 'glipizide', 'glimepiride', 'gliclazide', 'insulin'],
  beta_blocker: ['metoprolol', 'atenolol', 'propranolol', 'carvedilol', 'bisoprolol', 'nebivolol', 'nadolol', 'timolol', 'sotalol'],
  non_selective_bb: ['propranolol', 'nadolol', 'timolol', 'sotalol', 'carvedilol'],
  statin: ['atorvastatin', 'simvastatin', 'rosuvastatin', 'lovastatin', 'pravastatin', 'fluvastatin', 'pitavastatin'],
  cyp3a4_inhibitor: ['clarithromycin', 'erythromycin', 'gemfibrozil', 'itraconazole', 'ketoconazole', 'fluconazole', 'ritonavir'],
  thyroid: ['levothyroxine', 'eltroxin', 'thyronorm', 'synthroid'],
  mineral_ppi: ['calcium', 'iron', 'ferrous', 'omeprazole', 'pantoprazole', 'esomeprazole', 'rabeprazole', 'lansoprazole', 'antacid', 'sucralfate', 'magnesium'],
  sedative: ['alprazolam', 'diazepam', 'lorazepam', 'clonazepam', 'zolpidem', 'temazepam', 'eszopiclone', 'zopiclone'],
  opioid: ['tramadol', 'morphine', 'oxycodone', 'codeine', 'hydrocodone', 'fentanyl', 'tapentadol', 'buprenorphine'],
  gabapentinoid: ['gabapentin', 'pregabalin', 'lyrica', 'neurontin'],
  anticholinergic: ['diphenhydramine', 'benadryl', 'hydroxyzine', 'amitriptyline', 'oxybutynin', 'chlorpheniramine', 'promethazine', 'doxylamine', 'trihexyphenidyl', 'scopolamine'],
  qt_prolonging: ['amiodarone', 'sotalol', 'haloperidol', 'quetiapine', 'ondansetron', 'azithromycin', 'ciprofloxacin', 'levofloxacin', 'moxifloxacin', 'citalopram', 'escitalopram', 'domperidone'],
  cardiac_glycoside: ['digoxin', 'lanoxin'],
  lithium: ['lithium'],
  biguanide: ['metformin', 'glucophage'],
  thiazolidinedione: ['pioglitazone', 'rosiglitazone'],
  steroid: ['prednisone', 'prednisolone', 'dexamethasone', 'methylprednisolone', 'hydrocortisone', 'betamethasone'],
  decongestant: ['pseudoephedrine', 'phenylephrine', 'oxymetazoline'],
  bisphosphonate: ['alendronate', 'risedronate', 'ibandronate', 'fosamax'],
  fluoroquinolone: ['ciprofloxacin', 'levofloxacin', 'moxifloxacin', 'ofloxacin', 'norfloxacin'],
  penicillin: ['amoxicillin', 'ampicillin', 'penicillin', 'augmentin', 'piperacillin', 'dicloxacillin', 'cloxacillin'],
  sulfonamide: ['sulfamethoxazole', 'bactrim', 'septra', 'sulfasalazine', 'sulfadiazine', 'cotrimoxazole'],
};

const INTERACTION_PAIRS: Array<{
  a: DrugClass;
  b: DrugClass;
  severity: InteractionSeverity;
  summary: string;
  guidance: string;
}> = [
  {
    a: 'anticoagulant',
    b: 'nsaid',
    severity: 'HIGH',
    summary: 'Anticoagulant + NSAID/Aspirin significantly increases GI and systemic bleeding risk.',
    guidance: 'Avoid concurrent NSAIDs unless specifically directed with gastroprotection; consider acetaminophen/paracetamol.',
  },
  {
    a: 'ace_arb',
    b: 'potassium_sparing',
    severity: 'HIGH',
    summary: 'ACE inhibitor/ARB + potassium-sparing agent increases risk of severe hyperkalemia.',
    guidance: 'Monitor serum potassium and renal function closely or choose an alternative diuretic.',
  },
  {
    a: 'ace_arb',
    b: 'nsaid',
    severity: 'MODERATE',
    summary: 'NSAIDs blunt ACE inhibitor/ARB blood-pressure control and increase acute kidney injury risk.',
    guidance: 'Avoid prolonged NSAID use in elderly patients on ACE/ARB therapy; monitor creatinine and BP.',
  },
  {
    a: 'sulfonylurea_insulin',
    b: 'beta_blocker',
    severity: 'MODERATE',
    summary: 'Beta-blockers can mask tachycardia/tremor symptoms of hypoglycemia.',
    guidance: 'Advise frequent blood glucose monitoring and educate patient on sweating/confusion warning signs.',
  },
  {
    a: 'statin',
    b: 'cyp3a4_inhibitor',
    severity: 'HIGH',
    summary: 'Increased statin exposure elevates risk of myopathy and rhabdomyolysis.',
    guidance: 'Hold statin during short macrolide/azole courses or select a non-interacting alternative.',
  },
  {
    a: 'thyroid',
    b: 'mineral_ppi',
    severity: 'MODERATE',
    summary: 'Calcium, iron, or acid suppressants reduce levothyroxine absorption.',
    guidance: 'Separate administration by at least 4 hours (take levothyroxine on an empty stomach).',
  },
  {
    a: 'sedative',
    b: 'opioid',
    severity: 'HIGH',
    summary: 'Concurrent benzodiazepine/sedative + opioid causes CNS/respiratory depression and high fall risk.',
    guidance: 'Avoid concurrent prescribing per AGS Beers Criteria for older adults.',
  },
  {
    a: 'opioid',
    b: 'gabapentinoid',
    severity: 'HIGH',
    summary: 'Concurrent opioid + gabapentinoid markedly increases sedation, respiratory depression, and fall risk.',
    guidance: 'Avoid concurrent use in older adults per AGS Beers Criteria unless transitioning therapy with close monitoring.',
  },
  {
    a: 'sedative',
    b: 'anticholinergic',
    severity: 'HIGH',
    summary: 'Combining sedatives and strong anticholinergics steeply elevates acute delirium and fall risk.',
    guidance: 'Deprescribe strong anticholinergics (e.g., diphenhydramine, hydroxyzine) in elderly patients.',
  },
  {
    a: 'qt_prolonging',
    b: 'cyp3a4_inhibitor',
    severity: 'HIGH',
    summary: 'QT-prolonging drug + CYP3A4 inhibitor increases risk of Torsades de Pointes arrhythmia.',
    guidance: 'Avoid combination or obtain baseline/follow-up ECG QTc and electrolyte monitoring.',
  },
  {
    a: 'cardiac_glycoside',
    b: 'loop_thiazide_diuretic',
    severity: 'HIGH',
    summary: 'Loop/thiazide diuretics can cause hypokalemia, precipitating Digoxin toxicity and arrhythmias.',
    guidance: 'Monitor serum potassium, magnesium, and Digoxin levels closely.',
  },
  {
    a: 'lithium',
    b: 'nsaid',
    severity: 'HIGH',
    summary: 'NSAIDs decrease renal clearance of lithium, risking acute lithium toxicity.',
    guidance: 'Avoid NSAIDs in patients taking lithium; monitor serum lithium levels if unavoidable.',
  },
  {
    a: 'lithium',
    b: 'ace_arb',
    severity: 'HIGH',
    summary: 'ACE inhibitors/ARBs reduce renal lithium clearance and can trigger lithium toxicity.',
    guidance: 'Monitor serum lithium levels closely and consider dose reduction or alternative antihypertensive.',
  },
  {
    a: 'lithium',
    b: 'loop_thiazide_diuretic',
    severity: 'HIGH',
    summary: 'Diuretics reduce sodium-dependent lithium clearance and increase lithium toxicity risk.',
    guidance: 'Avoid thiazides or reduce lithium dose with frequent serum level monitoring.',
  },
  {
    a: 'nsaid',
    b: 'steroid',
    severity: 'HIGH',
    summary: 'Concurrent NSAID + systemic corticosteroid greatly increases peptic ulcer and GI hemorrhage risk.',
    guidance: 'Avoid combination; if clinically essential, add PPI gastroprotection and limit duration.',
  },
  {
    a: 'bisphosphonate',
    b: 'mineral_ppi',
    severity: 'MODERATE',
    summary: 'Calcium, iron, or antacids chelate bisphosphonates and severely block oral absorption.',
    guidance: 'Take bisphosphonate with plain water on an empty stomach; separate minerals/antacids by at least 2–4 hours.',
  },
  {
    a: 'fluoroquinolone',
    b: 'mineral_ppi',
    severity: 'MODERATE',
    summary: 'Calcium, iron, magnesium, or antacids bind fluoroquinolones and can cause antibiotic treatment failure.',
    guidance: 'Separate fluoroquinolone and mineral/antacid administration by at least 2–4 hours.',
  },
];

const DUPLICATE_WARNING_CLASSES: Partial<Record<DrugClass, string>> = {
  anticoagulant: 'Duplicate anticoagulant/antiplatelet therapy increases major hemorrhage risk.',
  nsaid: 'Duplicate NSAID therapy increases GI ulceration and renal injury risk.',
  ace_arb: 'Duplicate RAAS blockade (ACE inhibitor + ARB) increases hypotension and kidney risk.',
  statin: 'Duplicate statin therapy provides no extra benefit and increases muscle toxicity.',
  sedative: 'Multiple sedatives/benzodiazepines severely elevate fall and delirium risk.',
  anticholinergic: 'Cumulative strong anticholinergic burden increases delirium, urinary retention, and falls (Beers Criteria).',
  qt_prolonging: 'Multiple QT-prolonging medications increase risk of Torsades de Pointes arrhythmia.',
  opioid: 'Duplicate opioid therapy severely elevates respiratory depression and overdose risk.',
};

interface DiseaseContraindicationRule {
  drugClass: DrugClass;
  diseasePattern: RegExp;
  conditionLabel: string;
  severity: InteractionSeverity;
  summary: string;
  guidance: string;
}

const DISEASE_CONTRAINDICATION_RULES: DiseaseContraindicationRule[] = [
  {
    drugClass: 'nsaid',
    diseasePattern: /\b(ckd|chronic kidney|kidney disease|renal failure|renal insufficiency|nephropathy)\b/i,
    conditionLabel: 'Chronic Kidney Disease',
    severity: 'HIGH',
    summary: 'NSAIDs are nephrotoxic and can precipitate acute kidney injury in patients with kidney disease.',
    guidance: 'Avoid systemic NSAIDs; consider acetaminophen/paracetamol or topical therapy if appropriate.',
  },
  {
    drugClass: 'nsaid',
    diseasePattern: /\b(peptic ulcer|gastric ulcer|duodenal ulcer|gi bleed|gastrointestinal bleed|stomach ulcer)\b/i,
    conditionLabel: 'Peptic Ulcer / GI Bleed',
    severity: 'HIGH',
    summary: 'NSAIDs carry high risk of recurrent GI ulceration and severe bleeding.',
    guidance: 'Avoid NSAIDs in patients with ulcer/GI bleed history unless co-prescribed gastroprotection under specialist review.',
  },
  {
    drugClass: 'nsaid',
    diseasePattern: /\b(heart failure|chf|congestive heart)\b/i,
    conditionLabel: 'Heart Failure',
    severity: 'HIGH',
    summary: 'NSAIDs promote sodium/fluid retention and can worsen heart failure (AGS Beers Criteria).',
    guidance: 'Avoid systemic NSAIDs in patients with heart failure.',
  },
  {
    drugClass: 'non_selective_bb',
    diseasePattern: /\b(asthma|copd|bronchospasm|chronic obstructive)\b/i,
    conditionLabel: 'Asthma / COPD',
    severity: 'HIGH',
    summary: 'Non-selective beta-blockers can trigger severe bronchospasm in asthma/COPD.',
    guidance: 'Prefer a cardioselective beta-1 blocker (e.g., bisoprolol, metoprolol) or non-beta-blocker alternative.',
  },
  {
    drugClass: 'biguanide',
    diseasePattern: /\b(ckd|chronic kidney|kidney disease|renal failure|renal insufficiency)\b/i,
    conditionLabel: 'Chronic Kidney Disease',
    severity: 'HIGH',
    summary: 'Metformin accumulates in severe renal impairment and increases lactic acidosis risk.',
    guidance: 'Verify eGFR before prescribing (contraindicated if eGFR < 30 mL/min; reduce dose if eGFR 30–45).',
  },
  {
    drugClass: 'thiazolidinedione',
    diseasePattern: /\b(heart failure|chf|congestive heart)\b/i,
    conditionLabel: 'Heart Failure',
    severity: 'HIGH',
    summary: 'Thiazolidinediones cause fluid retention and are contraindicated in symptomatic heart failure (Beers Criteria).',
    guidance: 'Select a safer antihyperglycemic agent (e.g., SGLT2 inhibitor or DPP-4 inhibitor) per clinician judgment.',
  },
  {
    drugClass: 'anticholinergic',
    diseasePattern: /\b(dementia|alzheimer|glaucoma|bph|prostatic hyperplasia|urinary retention|delirium)\b/i,
    conditionLabel: 'Dementia / Glaucoma / BPH',
    severity: 'HIGH',
    summary: 'Strong anticholinergics worsen cognitive decline, narrow-angle glaucoma, and urinary retention (Beers Criteria).',
    guidance: 'Avoid anticholinergic drugs; choose non-sedating or non-anticholinergic alternatives.',
  },
  {
    drugClass: 'sedative',
    diseasePattern: /\b(dementia|alzheimer|fall|copd|sleep apnea)\b/i,
    conditionLabel: 'Dementia / Respiratory / Fall Risk',
    severity: 'HIGH',
    summary: 'Benzodiazepines and sedative-hypnotics sharply increase falls, delirium, and respiratory depression.',
    guidance: 'Avoid sedatives per AGS Beers Criteria; prioritize non-pharmacologic sleep/anxiety measures.',
  },
  {
    drugClass: 'steroid',
    diseasePattern: /\b(diabetes|hypertension|peptic ulcer|osteoporosis)\b/i,
    conditionLabel: 'Diabetes / Hypertension / Ulcer',
    severity: 'MODERATE',
    summary: 'Systemic corticosteroids can destabilize blood glucose, elevate blood pressure, and irritate GI mucosa.',
    guidance: 'Use lowest effective dose for shortest duration and monitor blood glucose/BP closely.',
  },
  {
    drugClass: 'decongestant',
    diseasePattern: /\b(hypertension|high blood pressure|heart failure|chf|arrhythmia|atrial fibrillation)\b/i,
    conditionLabel: 'Hypertension / Cardiac Disease',
    severity: 'MODERATE',
    summary: 'Oral sympathomimetic decongestants raise blood pressure and heart rate.',
    guidance: 'Prefer saline nasal sprays or non-decongestant symptom relief.',
  },
];

interface AllergyCrossReactivityRule {
  allergenPattern: RegExp;
  label: string;
  drugClasses?: DrugClass[];
  drugKeywords?: string[];
  severity: InteractionSeverity;
  guidance: string;
}

const ALLERGY_CROSS_REACTIVITY: AllergyCrossReactivityRule[] = [
  {
    allergenPattern: /\b(penicillin|amoxicillin|ampicillin|beta[- ]?lactam)\b/i,
    label: 'Penicillin / Beta-lactam',
    drugClasses: ['penicillin'],
    severity: 'HIGH',
    guidance: 'Avoid all penicillin-class antibiotics; select a non-beta-lactam alternative per clinician review.',
  },
  {
    allergenPattern: /\b(sulfa|sulfonamide|sulfamethoxazole|bactrim)\b/i,
    label: 'Sulfonamide (Sulfa)',
    drugClasses: ['sulfonamide'],
    severity: 'HIGH',
    guidance: 'Avoid sulfonamide antimicrobials due to risk of severe hypersensitivity reaction.',
  },
  {
    allergenPattern: /\b(aspirin|nsaid|ibuprofen|naproxen|diclofenac|salicylate)\b/i,
    label: 'Aspirin / NSAID',
    drugClasses: ['nsaid'],
    severity: 'HIGH',
    guidance: 'Avoid NSAIDs and aspirin due to cross-reactive bronchospasm/urticaria risk; consider acetaminophen/paracetamol.',
  },
  {
    allergenPattern: /\b(statin|atorvastatin|simvastatin|rosuvastatin)\b/i,
    label: 'Statin',
    drugClasses: ['statin'],
    severity: 'HIGH',
    guidance: 'Review prior statin intolerance/allergy before prescribing another HMG-CoA reductase inhibitor.',
  },
  {
    allergenPattern: /\b(opioid|codeine|morphine|tramadol|oxycodone)\b/i,
    label: 'Opioid',
    drugClasses: ['opioid'],
    severity: 'HIGH',
    guidance: 'Verify true allergy vs. intolerance and avoid structurally related opioids.',
  },
  {
    allergenPattern: /\b(ace inhibitor|lisinopril|enalapril|ramipril|perindopril|captopril)\b/i,
    label: 'ACE Inhibitor',
    drugKeywords: ['lisinopril', 'enalapril', 'ramipril', 'perindopril', 'captopril'],
    severity: 'HIGH',
    guidance: 'History of ACE-inhibitor allergy/angioedema contraindicates all ACE inhibitors.',
  },
];

interface TimingSpacingRule {
  a: DrugClass;
  b: DrugClass;
  minHours: number;
  summary: string;
  guidance: string;
}

const TIMING_SPACING_RULES: TimingSpacingRule[] = [
  {
    a: 'thyroid',
    b: 'mineral_ppi',
    minHours: 4,
    summary: 'Levothyroxine absorption is reduced if taken within 4 hours of calcium, iron, or acid suppressants.',
    guidance: 'Separate by at least 4 hours (e.g., take levothyroxine in Morning and mineral/PPI in Afternoon or Evening).',
  },
  {
    a: 'bisphosphonate',
    b: 'mineral_ppi',
    minHours: 2,
    summary: 'Bisphosphonates lose efficacy if taken within 2–4 hours of calcium, iron, or antacids.',
    guidance: 'Schedule bisphosphonate first thing in Morning with water, and shift minerals/antacids to Afternoon or Evening.',
  },
  {
    a: 'fluoroquinolone',
    b: 'mineral_ppi',
    minHours: 2,
    summary: 'Fluoroquinolone antibiotics are chelated by calcium, iron, magnesium, or antacids when taken close together.',
    guidance: 'Separate administration by at least 2–4 hours.',
  },
];

const DEFAULT_SLOT_MINUTES: Record<TimeSlotName, number> = {
  Morning: 8 * 60,     // 08:00
  Afternoon: 13 * 60,  // 13:00
  Evening: 18 * 60,    // 18:00
  Night: 22 * 60,      // 22:00
};

const ALL_SLOTS: TimeSlotName[] = ['Morning', 'Afternoon', 'Evening', 'Night'];

function parseSlotMinutes(slot: TimeSlotName, timeStr?: string): number {
  if (!timeStr) return DEFAULT_SLOT_MINUTES[slot];
  const m12 = timeStr.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (m12) {
    let h = Number(m12[1]);
    const min = Number(m12[2]);
    const period = m12[3].toUpperCase();
    if (period === 'PM' && h < 12) h += 12;
    if (period === 'AM' && h === 12) h = 0;
    return h * 60 + min;
  }
  const m24 = timeStr.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (m24) {
    return Number(m24[1]) * 60 + Number(m24[2]);
  }
  return DEFAULT_SLOT_MINUTES[slot];
}

function circularMinutesDiff(a: number, b: number): number {
  const diff = Math.abs(a - b);
  return Math.min(diff, 1440 - diff);
}

function pickRecommendedSlot(
  conflictMinutesList: number[],
  minHours: number,
  avoidSlots: TimeSlotName[],
): TimeSlotName | undefined {
  const minMins = minHours * 60;
  for (const candidateSlot of ALL_SLOTS) {
    if (avoidSlots.includes(candidateSlot)) continue;
    const mins = DEFAULT_SLOT_MINUTES[candidateSlot];
    if (conflictMinutesList.every((cm) => circularMinutesDiff(mins, cm) >= minMins)) {
      return candidateSlot;
    }
  }
  return undefined;
}

const KEYWORD_REGEX_CACHE = new Map<string, RegExp>();

function keywordWordRegex(kw: string): RegExp {
  let re = KEYWORD_REGEX_CACHE.get(kw);
  if (!re) {
    re = new RegExp(`\\b${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    KEYWORD_REGEX_CACHE.set(kw, re);
  }
  return re;
}

/**
 * Remove salt counter-ions only when preceded by another drug token (e.g. "Losartan Potassium" -> "Losartan",
 * "Atorvastatin Calcium" -> "Atorvastatin"), while preserving standalone mineral supplements
 * ("Calcium Carbonate 500mg", "Potassium Chloride 20mEq", "Ferrous Sulfate").
 */
function stripTrailingSaltCounterIons(text: string): string {
  return text.replace(
    /\b([a-z]{3,})\s+(?:potassium|calcium|sodium|magnesium)(?:\s+(?:salt|dihydrate|trihydrate|anhydrous))?\b/gi,
    '$1',
  );
}

function classifyDrug(name: string, extraIngredients: string[] = []): DrugClass[] {
  const cleanedName = stripTrailingSaltCounterIons(name.trim());
  const cleanedExtras = extraIngredients.map((i) => stripTrailingSaltCounterIons(i.trim()));
  const combined = [cleanedName, ...cleanedExtras].join(' ').toLowerCase();
  const classes: DrugClass[] = [];
  for (const [cls, keywords] of Object.entries(CLASS_KEYWORDS) as Array<[DrugClass, string[]]>) {
    if (keywords.some((kw) => keywordWordRegex(kw).test(combined))) {
      classes.push(cls);
    }
  }
  return classes;
}

const WARNING_TYPE_PRIORITY: Record<InteractionWarningType, number> = {
  ALLERGY_CONFLICT: 0,
  DRUG_INTERACTION: 1,
  DISEASE_CONTRAINDICATION: 2,
  DOSE_CEILING: 3,
  RENAL_AGE_GUARDRAIL: 4,
  DUPLICATE_THERAPY: 5,
  TIMING_SPACING: 6,
  FDA_LABEL_CAUTION: 7,
};

function sortWarnings(warnings: DrugInteractionWarning[]): DrugInteractionWarning[] {
  return warnings.sort((a, b) => {
    const sevDiff = (a.severity === 'HIGH' ? 0 : 1) - (b.severity === 'HIGH' ? 0 : 1);
    if (sevDiff !== 0) return sevDiff;
    return WARNING_TYPE_PRIORITY[a.type] - WARNING_TYPE_PRIORITY[b.type];
  });
}

/**
 * Deterministic drug–drug interaction, Beers Criteria, triple-whammy, and duplicate-therapy checker.
 * Pure function — no DB or network calls.
 */
export function checkDrugInteractions(
  candidateDrug: string,
  activeMedications: string[],
): DrugInteractionWarning[] {
  const cand = candidateDrug.trim();
  if (!cand) return [];
  const candLower = cand.toLowerCase();
  const candClasses = classifyDrug(cand);
  const warnings: DrugInteractionWarning[] = [];
  const seen = new Set<string>();

  const activeByClass = new Map<DrugClass, string[]>();

  for (const existingRaw of activeMedications) {
    const existing = existingRaw.trim();
    if (!existing) continue;
    const existingLower = existing.toLowerCase();
    const existingClasses = classifyDrug(existing);

    for (const cls of existingClasses) {
      const list = activeByClass.get(cls) ?? [];
      list.push(existing);
      activeByClass.set(cls, list);
    }

    // 1. Exact/near-exact duplicate medication name
    const candBase = candLower.split(/\s+/)[0] ?? candLower;
    const existingBase = existingLower.split(/\s+/)[0] ?? existingLower;
    if (candBase.length >= 4 && (candLower === existingLower || candBase === existingBase)) {
      const key = `dup-name:${existingLower}`;
      if (!seen.has(key)) {
        seen.add(key);
        warnings.push({
          severity: 'HIGH',
          type: 'DUPLICATE_THERAPY',
          candidateDrug: cand,
          conflictingDrug: existing,
          summary: `Possible duplicate medication: "${cand}" matches active "${existing}".`,
          guidance: 'Confirm whether this is a dose change (stop old prescription first) rather than duplicate dosing.',
        });
      }
      continue;
    }

    // 2. Duplicate therapeutic class
    for (const cls of candClasses) {
      if (existingClasses.includes(cls) && DUPLICATE_WARNING_CLASSES[cls]) {
        const key = `dup-cls:${cls}:${existingLower}`;
        if (!seen.has(key)) {
          seen.add(key);
          warnings.push({
            severity: 'HIGH',
            type: 'DUPLICATE_THERAPY',
            candidateDrug: cand,
            conflictingDrug: existing,
            summary: DUPLICATE_WARNING_CLASSES[cls]!,
            guidance: `Review overlapping "${cand}" and "${existing}" before adding to active regimen.`,
          });
        }
      }
    }

    // 3. Cross-class drug–drug interactions
    for (const pair of INTERACTION_PAIRS) {
      const matches =
        (candClasses.includes(pair.a) && existingClasses.includes(pair.b)) ||
        (candClasses.includes(pair.b) && existingClasses.includes(pair.a));
      if (matches) {
        const key = `int:${pair.a}:${pair.b}:${existingLower}`;
        if (!seen.has(key)) {
          seen.add(key);
          warnings.push({
            severity: pair.severity,
            type: 'DRUG_INTERACTION',
            candidateDrug: cand,
            conflictingDrug: existing,
            summary: pair.summary,
            guidance: pair.guidance,
          });
        }
      }
    }
  }

  // 4. Three-way "Triple Whammy" check: ACEi/ARB + Loop/Thiazide Diuretic + NSAID
  const hasAce = candClasses.includes('ace_arb') || (activeByClass.get('ace_arb')?.length ?? 0) > 0;
  const hasDiuretic = candClasses.includes('loop_thiazide_diuretic') || (activeByClass.get('loop_thiazide_diuretic')?.length ?? 0) > 0;
  const hasNsaid = candClasses.includes('nsaid') || (activeByClass.get('nsaid')?.length ?? 0) > 0;
  const candContributesTriple =
    candClasses.includes('ace_arb') ||
    candClasses.includes('loop_thiazide_diuretic') ||
    candClasses.includes('nsaid');

  if (candContributesTriple && hasAce && hasDiuretic && hasNsaid) {
    const partners = [
      ...(candClasses.includes('ace_arb') ? [] : (activeByClass.get('ace_arb') ?? []).slice(0, 1)),
      ...(candClasses.includes('loop_thiazide_diuretic') ? [] : (activeByClass.get('loop_thiazide_diuretic') ?? []).slice(0, 1)),
      ...(candClasses.includes('nsaid') ? [] : (activeByClass.get('nsaid') ?? []).slice(0, 1)),
    ];
    if (partners.length >= 2) {
      warnings.push({
        severity: 'HIGH',
        type: 'DRUG_INTERACTION',
        candidateDrug: cand,
        conflictingDrug: partners.join(' + '),
        summary: 'Triple Whammy (ACEi/ARB + Diuretic + NSAID) carries a high risk of acute kidney injury in older adults.',
        guidance: 'Avoid combining all three classes; substitute acetaminophen/paracetamol for the NSAID or monitor renal function closely.',
      });
    }
  }

  return sortWarnings(warnings);
}

/**
 * Deterministic drug–disease contraindication checker using patient's diagnosed conditions.
 */
export function checkDiseaseContraindications(
  candidateDrug: string,
  diseases: Array<string | PatientDiseaseInput>,
  candidateGenericIngredients: string[] = [],
): DrugInteractionWarning[] {
  const cand = candidateDrug.trim();
  if (!cand || diseases.length === 0) return [];
  const candClasses = classifyDrug(cand, candidateGenericIngredients);
  if (candClasses.length === 0) return [];

  const warnings: DrugInteractionWarning[] = [];
  const seen = new Set<string>();

  for (const item of diseases) {
    const diseaseName = (typeof item === 'string' ? item : item.diseaseName).trim();
    if (!diseaseName) continue;

    for (const rule of DISEASE_CONTRAINDICATION_RULES) {
      if (!candClasses.includes(rule.drugClass)) continue;
      if (!rule.diseasePattern.test(diseaseName)) continue;

      const key = `dis:${rule.drugClass}:${rule.conditionLabel}`;
      if (seen.has(key)) continue;
      seen.add(key);

      warnings.push({
        severity: rule.severity,
        type: 'DISEASE_CONTRAINDICATION',
        candidateDrug: cand,
        conflictingDrug: diseaseName,
        conflictingCondition: diseaseName,
        summary: `Condition conflict (${diseaseName}): ${rule.summary}`,
        guidance: rule.guidance,
      });
    }
  }

  return sortWarnings(warnings);
}

const ALLERGY_QUALIFIER_WORDS = /^(mild|moderate|severe|possible|suspected|history|allergy|allergic|reaction|intolerance|drugs?|medications?|class|agents?|tablets?|capsules?)$/i;

/**
 * Deterministic drug allergy & class cross-reactivity checker.
 * Uses whole-word matching so inorganic sulfate salts (e.g. Ferrous Sulfate, Morphine Sulfate)
 * never trigger false-positive "Sulfa" sulfonamide allergy blocks.
 */
export function checkAllergyConflicts(
  candidateDrug: string,
  allergies: Array<string | PatientAllergyInput>,
  candidateGenericIngredients: string[] = [],
): DrugInteractionWarning[] {
  const cand = candidateDrug.trim();
  if (!cand || allergies.length === 0) return [];
  const candSearchText = [cand, ...candidateGenericIngredients].join(' ').toLowerCase();
  const candClasses = classifyDrug(cand, candidateGenericIngredients);

  const warnings: DrugInteractionWarning[] = [];
  const seen = new Set<string>();

  for (const item of allergies) {
    const allergen = (typeof item === 'string' ? item : item.allergen).trim();
    const reaction = typeof item === 'string' ? null : (item.reaction ?? null);
    if (!allergen) continue;
    const allergenLower = allergen.toLowerCase();
    const reactionSuffix = reaction ? ` (documented reaction: ${reaction})` : '';

    // 1. Direct whole-word name / active-ingredient match (excluding severity/qualifier words)
    const allergenTokens = allergenLower
      .split(/[\s/,;()-]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 4 && !ALLERGY_QUALIFIER_WORDS.test(t));

    const directFullMatch =
      allergenLower.length >= 4 &&
      !ALLERGY_QUALIFIER_WORDS.test(allergenLower) &&
      keywordWordRegex(allergenLower).test(candSearchText);
    const directTokenMatch = allergenTokens.some((tok) => keywordWordRegex(tok).test(candSearchText));

    if (directFullMatch || directTokenMatch) {
      const key = `allergy-direct:${allergenLower}`;
      if (!seen.has(key)) {
        seen.add(key);
        warnings.push({
          severity: 'HIGH',
          type: 'ALLERGY_CONFLICT',
          candidateDrug: cand,
          conflictingDrug: allergen,
          conflictingAllergen: allergen,
          summary: `Direct allergy match: patient is allergic to "${allergen}"${reactionSuffix}.`,
          guidance: `Do not administer "${cand}". Select a non-cross-reactive alternative.`,
        });
      }
      continue;
    }

    // 2. Class cross-reactivity match
    for (const rule of ALLERGY_CROSS_REACTIVITY) {
      if (!rule.allergenPattern.test(allergen)) continue;
      const matchesClass = (rule.drugClasses ?? []).some((c) => candClasses.includes(c));
      const matchesKw = (rule.drugKeywords ?? []).some((kw) => keywordWordRegex(kw).test(candSearchText));
      if (!matchesClass && !matchesKw) continue;

      const key = `allergy-class:${rule.label}:${allergenLower}`;
      if (seen.has(key)) continue;
      seen.add(key);

      warnings.push({
        severity: rule.severity,
        type: 'ALLERGY_CONFLICT',
        candidateDrug: cand,
        conflictingDrug: allergen,
        conflictingAllergen: allergen,
        summary: `Allergy cross-reactivity (${rule.label}): "${cand}" conflicts with documented "${allergen}" allergy${reactionSuffix}.`,
        guidance: rule.guidance,
      });
    }
  }

  return sortWarnings(warnings);
}

/**
 * Deterministic same-slot and spacing-window conflict checker using scheduled time slots.
 */
export function checkTimingSpacingConflicts(
  candidateDrug: string,
  candidateTimeSlots: MedicationSlotInput[],
  activeMedications: ActiveMedicationSafetyInput[],
  candidateGenericIngredients: string[] = [],
): DrugInteractionWarning[] {
  const cand = candidateDrug.trim();
  if (!cand || candidateTimeSlots.length === 0 || activeMedications.length === 0) return [];
  const candClasses = classifyDrug(cand, candidateGenericIngredients);
  if (candClasses.length === 0) return [];

  const warnings: DrugInteractionWarning[] = [];
  const seen = new Set<string>();

  for (const active of activeMedications) {
    const activeName = active.name.trim();
    const activeSlots = active.timeSlots ?? [];
    if (!activeName || activeSlots.length === 0) continue;
    const activeClasses = classifyDrug(activeName, active.genericIngredients ?? []);

    for (const rule of TIMING_SPACING_RULES) {
      const matches =
        (candClasses.includes(rule.a) && activeClasses.includes(rule.b)) ||
        (candClasses.includes(rule.b) && activeClasses.includes(rule.a));
      if (!matches) continue;

      const activeMinutes = activeSlots.map((s) => parseSlotMinutes(s.slot, s.time));
      const activeSlotNames = activeSlots.map((s) => s.slot);

      for (const cSlot of candidateTimeSlots) {
        const cMins = parseSlotMinutes(cSlot.slot, cSlot.time);
        const overlapping = activeSlots.find(
          (aSlot) =>
            aSlot.slot === cSlot.slot ||
            circularMinutesDiff(cMins, parseSlotMinutes(aSlot.slot, aSlot.time)) < rule.minHours * 60,
        );
        if (!overlapping) continue;

        const key = `timing:${rule.a}:${rule.b}:${activeName.toLowerCase()}:${cSlot.slot}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const recommendedSlot = pickRecommendedSlot(
          activeMinutes,
          rule.minHours,
          [...activeSlotNames, ...candidateTimeSlots.map((s) => s.slot)],
        );
        const suggestion = recommendedSlot
          ? ` Suggested change: move "${cand}" from ${cSlot.slot} to ${recommendedSlot} to keep ≥${rule.minHours}h separation.`
          : ` ${rule.guidance}`;

        warnings.push({
          severity: 'MODERATE',
          type: 'TIMING_SPACING',
          candidateDrug: cand,
          conflictingDrug: activeName,
          recommendedSlot,
          summary: `Timing conflict (${cSlot.slot}): "${cand}" and "${activeName}" (${overlapping.slot}) are scheduled within ${rule.minHours}h. ${rule.summary}`,
          guidance: suggestion.trim(),
        });
      }
    }
  }

  return sortWarnings(warnings);
}

/**
 * Parse a numeric milligram dose from dosage strings such as "500 mg", "650mg", "1 g", or fallback drug name "Dolo 650".
 * Returns null if no milligram/gram strength is found (e.g., "1000 IU", "10 mcg").
 */
export function parseDosageMg(dosage?: string | null, fallbackName?: string): number | null {
  const parseFrom = (text?: string | null): number | null => {
    if (!text) return null;
    const mgMatch = text.match(/(\d+(?:\.\d+)?)\s*mg\b/i);
    if (mgMatch) return Number(mgMatch[1]);
    const gMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:g|gm|grams?)\b/i);
    if (gMatch) return Number(gMatch[1]) * 1000;
    return null;
  };
  const explicit = parseFrom(dosage);
  if (explicit !== null) return explicit;
  const fromName = parseFrom(fallbackName);
  if (fromName !== null) return fromName;
  // Support regional shorthand like "Dolo 650" or "Crocin 500"
  if (fallbackName) {
    const bare = fallbackName.match(/\b(325|500|650|1000|200|400|600|800)\b/);
    if (bare) return Number(bare[1]);
  }
  return null;
}

interface DoseCeilingRule {
  ingredientKey: string;
  displayName: string;
  keywords: string[];
  geriatricMaxMg: number;
  adultMaxMg: number;
  guidance: string;
}

const DOSE_CEILING_RULES: DoseCeilingRule[] = [
  {
    ingredientKey: 'acetaminophen',
    displayName: 'Acetaminophen / Paracetamol',
    keywords: ['acetaminophen', 'paracetamol', 'tylenol', 'dolo', 'crocin', 'calpol', 'panadol', 'combiflam'],
    geriatricMaxMg: 3000,
    adultMaxMg: 4000,
    guidance: 'Keep cumulative acetaminophen/paracetamol ≤ 3,000 mg/day in older adults to prevent hepatotoxicity; check combination cold/pain OTCs.',
  },
  {
    ingredientKey: 'ibuprofen',
    displayName: 'Ibuprofen',
    keywords: ['ibuprofen', 'advil', 'motrin', 'brufen', 'combiflam'],
    geriatricMaxMg: 1200,
    adultMaxMg: 2400,
    guidance: 'Limit OTC ibuprofen in older adults to ≤ 1,200 mg/day (max 2,400 mg/day under supervision) to reduce GI bleed and renal injury risk.',
  },
  {
    ingredientKey: 'naproxen',
    displayName: 'Naproxen',
    keywords: ['naproxen', 'aleve'],
    geriatricMaxMg: 1000,
    adultMaxMg: 1000,
    guidance: 'Do not exceed 1,000 mg/day cumulative naproxen across prescriptions and OTC pain relievers.',
  },
  {
    ingredientKey: 'diclofenac',
    displayName: 'Diclofenac',
    keywords: ['diclofenac', 'voveran', 'voltaren'],
    geriatricMaxMg: 150,
    adultMaxMg: 150,
    guidance: 'Avoid exceeding 150 mg/day systemic diclofenac; use lowest effective dose in older adults.',
  },
];

interface ComboStrengthSpec {
  pattern: RegExp;
  /** Ordered ingredient keys matching slash-separated strength notation (e.g. "400/325 mg") */
  slashOrder: string[];
  /** Default mg per single tablet when dosage is "1 tablet" or omitted */
  defaultMg: Record<string, number>;
}

const COMBO_STRENGTH_SPECS: ComboStrengthSpec[] = [
  {
    pattern: /\bcombiflam\b/i,
    slashOrder: ['ibuprofen', 'acetaminophen'],
    defaultMg: { ibuprofen: 400, acetaminophen: 325 },
  },
  {
    pattern: /\bultracet\b/i,
    slashOrder: ['tramadol', 'acetaminophen'],
    defaultMg: { acetaminophen: 325 },
  },
  {
    pattern: /\b(norco|vicodin|percocet)\b/i,
    slashOrder: ['opioid', 'acetaminophen'],
    defaultMg: { acetaminophen: 325 },
  },
];

function parseIngredientDoseMg(med: ActiveMedicationSafetyInput, ingredientKey: string): number | null {
  const name = med.name.trim();
  const dosage = med.dosage?.trim() ?? '';
  const comboSpec = COMBO_STRENGTH_SPECS.find((c) => c.pattern.test(name));

  // 1. Slash-separated multi-component dosage (e.g., "400mg/325mg", "37.5mg/325mg", "400/325 mg")
  if (dosage.includes('/')) {
    const parts = dosage.split('/').map((p) => {
      const m = p.match(/(\d+(?:\.\d+)?)/);
      return m ? Number(m[1]) : null;
    });
    if (parts.every((n) => n !== null && n > 0)) {
      if (comboSpec) {
        const idx = comboSpec.slashOrder.indexOf(ingredientKey);
        if (idx >= 0 && parts[idx] != null) return parts[idx]!;
      }
      // Generic fallback for unknown combo: acetaminophen is typically the higher mg component (325/500/650)
      if (ingredientKey === 'acetaminophen') return Math.max(...(parts as number[]));
    }
  }

  // 2. Explicit single-value mg/g dosage
  const explicitMg = parseDosageMg(dosage, name);
  if (explicitMg !== null) return explicitMg;

  // 3. Tablet-count dosage (e.g. "1 tablet", "2 tabs") with known combo defaults
  if (comboSpec && comboSpec.defaultMg[ingredientKey] != null) {
    const tabMatch = dosage.match(/^(\d+(?:\.\d+)?)\s*(?:tab|tablet|tablets|cap|capsule|capsules|pill|pills)\b/i);
    const count = tabMatch ? Number(tabMatch[1]) : 1;
    return comboSpec.defaultMg[ingredientKey]! * (count > 0 ? count : 1);
  }

  return null;
}

/**
 * Deterministic cumulative daily dose ceiling checker across active regimen + candidate medication.
 */
export function checkCumulativeDoseCeilings(
  candidate: ActiveMedicationSafetyInput,
  activeMedications: ActiveMedicationSafetyInput[],
  clinicalProfile?: PatientClinicalProfileInput | null,
): DrugInteractionWarning[] {
  const candName = candidate.name.trim();
  if (!candName) return [];
  const candText = [candName, ...(candidate.genericIngredients ?? [])].join(' ').toLowerCase();
  const candDailySlots = Math.max(1, candidate.timeSlots?.length ?? 1);
  const isGeriatric = clinicalProfile?.age == null || clinicalProfile.age >= 65;

  const warnings: DrugInteractionWarning[] = [];

  for (const rule of DOSE_CEILING_RULES) {
    if (!rule.keywords.some((kw) => keywordWordRegex(kw).test(candText))) continue;
    const candDoseMg = parseIngredientDoseMg(candidate, rule.ingredientKey);
    if (candDoseMg === null || candDoseMg <= 0) continue;

    let totalMg = candDoseMg * candDailySlots;
    const contributors: string[] = [`${candName} (${Math.round(candDoseMg * candDailySlots)} mg/day)`];

    for (const active of activeMedications) {
      const activeText = [active.name, ...(active.genericIngredients ?? [])].join(' ').toLowerCase();
      if (!rule.keywords.some((kw) => keywordWordRegex(kw).test(activeText))) continue;
      const activeMg = parseIngredientDoseMg(active, rule.ingredientKey);
      if (activeMg === null || activeMg <= 0) continue;
      const slots = Math.max(1, active.timeSlots?.length ?? 1);
      const contrib = activeMg * slots;
      totalMg += contrib;
      contributors.push(`${active.name} (${Math.round(contrib)} mg/day)`);
    }

    const limitMg = isGeriatric ? rule.geriatricMaxMg : rule.adultMaxMg;
    if (totalMg > limitMg) {
      const severity: InteractionSeverity =
        rule.ingredientKey === 'ibuprofen' && totalMg <= rule.adultMaxMg ? 'MODERATE' : 'HIGH';
      warnings.push({
        severity,
        type: 'DOSE_CEILING',
        candidateDrug: candName,
        conflictingDrug: rule.displayName,
        dailyDoseMg: Math.round(totalMg),
        maxDailyDoseMg: limitMg,
        summary: `Cumulative ${rule.displayName} dose reaches ${Math.round(totalMg).toLocaleString()} mg/day (limit: ${limitMg.toLocaleString()} mg/day). Sources: ${contributors.join(' + ')}.`,
        guidance: rule.guidance,
      });
    }
  }

  return sortWarnings(warnings);
}

/**
 * Deterministic renal function (eGFR) & geriatric age guardrail checker.
 */
export function checkRenalAndAgeGuardrails(
  candidateDrug: string,
  clinicalProfile?: PatientClinicalProfileInput | null,
  candidateGenericIngredients: string[] = [],
): DrugInteractionWarning[] {
  const cand = candidateDrug.trim();
  if (!cand || !clinicalProfile) return [];
  const { egfr, age } = clinicalProfile;
  if (egfr == null && age == null) return [];

  const candClasses = classifyDrug(cand, candidateGenericIngredients);
  const candLower = [cand, ...candidateGenericIngredients].join(' ').toLowerCase();
  const warnings: DrugInteractionWarning[] = [];

  if (candClasses.includes('biguanide') && egfr != null) {
    if (egfr < 30) {
      warnings.push({
        severity: 'HIGH',
        type: 'RENAL_AGE_GUARDRAIL',
        candidateDrug: cand,
        conflictingDrug: `eGFR ${egfr} mL/min`,
        conflictingCondition: `eGFR ${egfr} mL/min`,
        summary: `Renal contraindication (eGFR ${egfr} mL/min): Metformin is contraindicated when eGFR < 30 due to lactic acidosis risk.`,
        guidance: 'Discontinue or avoid Metformin; choose a renally safe antihyperglycemic agent.',
      });
    } else if (egfr < 45) {
      warnings.push({
        severity: 'MODERATE',
        type: 'RENAL_AGE_GUARDRAIL',
        candidateDrug: cand,
        conflictingDrug: `eGFR ${egfr} mL/min`,
        conflictingCondition: `eGFR ${egfr} mL/min`,
        summary: `Renal dosing caution (eGFR ${egfr} mL/min): Metformin requires dose reduction (max 1,000 mg/day) when eGFR is 30–44.`,
        guidance: 'Avoid initiating Metformin in eGFR 30–44; halve maintenance dose and monitor renal function every 3 months.',
      });
    }
  }

  if (candClasses.includes('nsaid') && egfr != null) {
    if (egfr < 45) {
      warnings.push({
        severity: 'HIGH',
        type: 'RENAL_AGE_GUARDRAIL',
        candidateDrug: cand,
        conflictingDrug: `eGFR ${egfr} mL/min`,
        conflictingCondition: `eGFR ${egfr} mL/min`,
        summary: `Renal contraindication (eGFR ${egfr} mL/min): Systemic NSAIDs carry severe acute kidney injury risk when eGFR < 45.`,
        guidance: 'Avoid systemic NSAIDs; consider acetaminophen/paracetamol within daily dose limits.',
      });
    } else if (egfr < 60) {
      warnings.push({
        severity: 'MODERATE',
        type: 'RENAL_AGE_GUARDRAIL',
        candidateDrug: cand,
        conflictingDrug: `eGFR ${egfr} mL/min`,
        conflictingCondition: `eGFR ${egfr} mL/min`,
        summary: `Renal caution (eGFR ${egfr} mL/min): NSAIDs can further depress glomerular filtration in Stage 3a CKD.`,
        guidance: 'Use shortest duration possible and monitor serum creatinine and blood pressure.',
      });
    }
  }

  if (candClasses.includes('potassium_sparing') && egfr != null && egfr < 30) {
    warnings.push({
      severity: 'HIGH',
      type: 'RENAL_AGE_GUARDRAIL',
      candidateDrug: cand,
      conflictingDrug: `eGFR ${egfr} mL/min`,
      conflictingCondition: `eGFR ${egfr} mL/min`,
      summary: `Renal contraindication (eGFR ${egfr} mL/min): Potassium-sparing agents risk life-threatening hyperkalemia when eGFR < 30.`,
      guidance: 'Avoid spironolactone/eplerenone/amiloride unless closely managed by nephrology/cardiology.',
    });
  }

  if (candClasses.includes('cardiac_glycoside') && ((egfr != null && egfr < 50) || (age != null && age >= 75))) {
    const basis = egfr != null && egfr < 50 ? `eGFR ${egfr} mL/min` : `Age ${age}`;
    warnings.push({
      severity: 'MODERATE',
      type: 'RENAL_AGE_GUARDRAIL',
      candidateDrug: cand,
      conflictingDrug: basis,
      conflictingCondition: basis,
      summary: `Renal/Age dosing guardrail (${basis}): Reduced Digoxin clearance elevates toxicity risk (AGS Beers Criteria).`,
      guidance: 'Avoid Digoxin doses > 0.125 mg/day and monitor trough Digoxin levels and serum potassium.',
    });
  }

  if (candClasses.includes('gabapentinoid') && egfr != null && egfr < 60) {
    warnings.push({
      severity: 'MODERATE',
      type: 'RENAL_AGE_GUARDRAIL',
      candidateDrug: cand,
      conflictingDrug: `eGFR ${egfr} mL/min`,
      conflictingCondition: `eGFR ${egfr} mL/min`,
      summary: `Renal dose adjustment needed (eGFR ${egfr} mL/min): Gabapentinoids accumulate in CKD and increase sedation/falls.`,
      guidance: 'Reduce total daily dose per renal dosing guidelines and monitor for dizziness or somnolence.',
    });
  }

  if (/\b(glyburide|glibenclamide)\b/i.test(candLower) && ((age != null && age >= 65) || (egfr != null && egfr < 60))) {
    const basis = egfr != null && egfr < 60 ? `eGFR ${egfr} mL/min` : `Age ${age}`;
    warnings.push({
      severity: 'HIGH',
      type: 'RENAL_AGE_GUARDRAIL',
      candidateDrug: cand,
      conflictingDrug: basis,
      conflictingCondition: basis,
      summary: `Geriatric/Renal guardrail (${basis}): Glyburide/Glibenclamide causes prolonged severe hypoglycemia (AGS Beers Criteria).`,
      guidance: 'Prefer glipizide, DPP-4 inhibitor, or SGLT2 inhibitor over glyburide/glibenclamide.',
    });
  }

  if (candClasses.includes('anticholinergic') && age != null && age >= 65) {
    warnings.push({
      severity: 'MODERATE',
      type: 'RENAL_AGE_GUARDRAIL',
      candidateDrug: cand,
      conflictingDrug: `Age ${age}`,
      conflictingCondition: `Age ${age}`,
      summary: `AGS Beers Criteria (Age ${age}): Strong anticholinergics increase delirium, dry mouth, constipation, and fall risk.`,
      guidance: 'Consider a second-generation non-sedating or non-anticholinergic alternative.',
    });
  }

  return sortWarnings(warnings);
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractExcerpt(text: string, term: string, maxLen = 220): string {
  const re = new RegExp(`\\b${escapeRegExp(term)}\\b`, 'i');
  const match = re.exec(text);
  if (!match) return text.slice(0, maxLen).trim();
  const idx = match.index;
  const start = Math.max(0, idx - 65);
  const end = Math.min(text.length, idx + maxLen - 65);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return `${prefix}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${suffix}`;
}

const FDA_LABEL_STOPWORDS = /^(sodium|calcium|potassium|magnesium|hydrochloride|tablet|tablets|capsule|capsules|oral|acid|vitamin|daily|heart|blood|night|morning|extra|strength|extended|release|chewable|supplement|relief|multi|support|formula|health|complex|liquid|syrup|drops|cream|gel|plus)$/i;

/**
 * Cross-checks free OpenFDA label text (drug_interactions, contraindications, boxed_warning)
 * against the patient's normalized active generic ingredients.
 */
export function checkFdaLabelInteractions(
  candidateDrug: string,
  fdaLabel: FdaLabelContextInput | null | undefined,
  activeMedications: ActiveMedicationSafetyInput[],
  alreadyFlaggedDrugs: Set<string> = new Set(),
): DrugInteractionWarning[] {
  const cand = candidateDrug.trim();
  if (!cand || !fdaLabel || activeMedications.length === 0) return [];
  const interactionText = [fdaLabel.drugInteractionsText, fdaLabel.contraindicationsText, fdaLabel.boxedWarningText]
    .filter((t): t is string => !!t && t.trim().length > 0)
    .join(' ');
  if (!interactionText) return [];

  const source = fdaLabel.source ?? 'OpenFDA Drug Label';
  const warnings: DrugInteractionWarning[] = [];
  const seen = new Set<string>();

  for (const active of activeMedications) {
    const activeName = active.name.trim();
    if (!activeName) continue;
    if (alreadyFlaggedDrugs.has(activeName.toLowerCase())) continue;

    // Prefer resolved genericIngredients when available; fall back to base drug token only if no generics resolved
    const normalizedGenerics = (active.genericIngredients ?? [])
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t.length >= 5 && !FDA_LABEL_STOPWORDS.test(t));

    const baseToken = activeName.toLowerCase().split(/[\s/(,-]+/)[0] ?? '';
    const terms = Array.from(
      new Set(
        normalizedGenerics.length > 0
          ? normalizedGenerics
          : baseToken.length >= 5 && !FDA_LABEL_STOPWORDS.test(baseToken)
          ? [baseToken]
          : [],
      ),
    );

    for (const term of terms) {
      const re = new RegExp(`\\b${escapeRegExp(term)}\\b`, 'i');
      if (!re.test(interactionText)) continue;

      const key = `fda:${activeName.toLowerCase()}`;
      if (seen.has(key)) break;
      seen.add(key);

      const matchedSection =
        fdaLabel.boxedWarningText && re.test(fdaLabel.boxedWarningText)
          ? { text: fdaLabel.boxedWarningText, label: 'FDA Boxed Warning' }
          : fdaLabel.contraindicationsText && re.test(fdaLabel.contraindicationsText)
          ? { text: fdaLabel.contraindicationsText, label: 'FDA Contraindications' }
          : { text: fdaLabel.drugInteractionsText ?? interactionText, label: 'FDA Drug Interactions' };

      const excerpt = extractExcerpt(matchedSection.text, term);
      warnings.push({
        severity: 'MODERATE',
        type: 'FDA_LABEL_CAUTION',
        candidateDrug: cand,
        conflictingDrug: activeName,
        labelExcerpt: excerpt,
        source,
        summary: `${matchedSection.label} mentions "${term}" (active medication: "${activeName}").`,
        guidance: `FDA Label Excerpt: "${excerpt}" — Review clinically before co-prescribing.`,
      });
      break;
    }
  }

  return sortWarnings(warnings);
}

/**
 * Unified deterministic + pharmacology-enriched medication safety evaluator combining:
 * 1) Drug–drug + AGS Beers Criteria + Triple Whammy + Duplicate therapy (with normalized ingredients)
 * 2) Patient allergies & class cross-reactivity
 * 3) Drug–disease contraindications
 * 4) Same-slot / spacing-window conflicts
 * 5) Cumulative daily dose ceilings (Acetaminophen/NSAIDs)
 * 6) Renal (eGFR) & geriatric age guardrails
 * 7) OpenFDA structured label cross-check
 */
function extractIngredientSet(name: string, generics: string[] = []): Set<string> {
  const out = new Set<string>();
  for (const g of generics) {
    const cleaned = g.trim().toLowerCase();
    if (cleaned.length >= 4) out.add(cleaned);
  }
  const baseToken = stripTrailingSaltCounterIons(name.trim()).toLowerCase().split(/[\s/(,-]+/)[0] ?? '';
  if (baseToken.length >= 4 && !/^(tablet|capsule|oral|daily|extra|vitamin|multi|acid)$/.test(baseToken)) {
    out.add(baseToken);
  }
  return out;
}

export function evaluateMedicationSafety(input: MedicationSafetyInput): MedicationSafetyResult {
  const normalizedMeds: ActiveMedicationSafetyInput[] = input.activeMedications.map((m) =>
    typeof m === 'string' ? { name: m, timeSlots: [] } : m,
  );
  const candName = input.candidateDrug.trim();
  const candIngredients = input.candidateGenericIngredients ?? [];
  const candidateSearchStr =
    candIngredients.length > 0 ? `${candName} (${candIngredients.join(', ')})` : candName;

  const enrichedActiveStrings = normalizedMeds.map((m) =>
    m.genericIngredients && m.genericIngredients.length > 0
      ? `${m.name} (${m.genericIngredients.join(', ')})`
      : m.name,
  );

  // Run core drug-drug, allergy, disease, and timing checks using normalized ingredient context
  const stripSyntheticParenthetical = (text: string): string => {
    let out = text.replace(candidateSearchStr, candName);
    for (let i = 0; i < normalizedMeds.length; i++) {
      if (enrichedActiveStrings[i] !== normalizedMeds[i]!.name) {
        out = out.replace(enrichedActiveStrings[i]!, normalizedMeds[i]!.name);
      }
    }
    return out;
  };

  const drugWarnings = checkDrugInteractions(candidateSearchStr, enrichedActiveStrings).map((w) => {
    const rawMatch = normalizedMeds.find(
      (_, idx) => enrichedActiveStrings[idx] === w.conflictingDrug,
    );
    return {
      ...w,
      candidateDrug: candName,
      conflictingDrug: rawMatch ? rawMatch.name : stripSyntheticParenthetical(w.conflictingDrug),
      summary: stripSyntheticParenthetical(w.summary),
      guidance: stripSyntheticParenthetical(w.guidance),
    };
  });

  // Phase 17 (H4): Detect brand↔generic and brand↔brand duplicate active ingredients across ALL drugs
  const duplicateFlaggedActives = new Set(
    drugWarnings
      .filter((w) => w.type === 'DUPLICATE_THERAPY')
      .map((w) => w.conflictingDrug.toLowerCase()),
  );
  const candIngredientSet = extractIngredientSet(candName, candIngredients);
  const ingredientDupWarnings: DrugInteractionWarning[] = [];
  for (const active of normalizedMeds) {
    const activeLower = active.name.trim().toLowerCase();
    if (!activeLower || duplicateFlaggedActives.has(activeLower)) continue;
    const activeSet = extractIngredientSet(active.name, active.genericIngredients ?? []);
    const overlapping = Array.from(candIngredientSet).filter((ing) => activeSet.has(ing));
    if (overlapping.length > 0) {
      duplicateFlaggedActives.add(activeLower);
      ingredientDupWarnings.push({
        severity: 'HIGH',
        type: 'DUPLICATE_THERAPY',
        candidateDrug: candName,
        conflictingDrug: active.name.trim(),
        summary: `Duplicate active ingredient (${overlapping.join(', ')}): "${candName}" duplicates active "${active.name.trim()}".`,
        guidance: `Confirm whether "${candName}" is replacing "${active.name.trim()}" (stop old medication first) rather than duplicating therapy.`,
      });
    }
  }

  const allergyWarnings = checkAllergyConflicts(candName, input.allergies ?? [], candIngredients);
  const diseaseWarnings = checkDiseaseContraindications(candName, input.diseases ?? [], candIngredients);
  const timingWarnings = checkTimingSpacingConflicts(
    candName,
    input.candidateTimeSlots ?? [],
    normalizedMeds,
    candIngredients,
  );

  // Phase 16: Cumulative daily dose ceilings + eGFR/Age guardrails + OpenFDA label cautions
  const doseWarnings = checkCumulativeDoseCeilings(
    {
      name: candName,
      dosage: input.candidateDosage,
      genericIngredients: candIngredients,
      timeSlots: input.candidateTimeSlots,
    },
    normalizedMeds,
    input.clinicalProfile,
  );
  const renalAgeWarnings = checkRenalAndAgeGuardrails(
    candName,
    input.clinicalProfile,
    candIngredients,
  );
  const alreadyFlagged = new Set<string>(
    [...drugWarnings, ...ingredientDupWarnings, ...timingWarnings].map((w) => w.conflictingDrug.toLowerCase()),
  );
  const fdaLabelWarnings = checkFdaLabelInteractions(
    candName,
    input.fdaLabel,
    normalizedMeds,
    alreadyFlagged,
  );

  const warnings = sortWarnings([
    ...allergyWarnings,
    ...drugWarnings,
    ...ingredientDupWarnings,
    ...diseaseWarnings,
    ...doseWarnings,
    ...renalAgeWarnings,
    ...timingWarnings,
    ...fdaLabelWarnings,
  ]);

  const summaryCounts = {
    drugInteraction: warnings.filter((w) => w.type === 'DRUG_INTERACTION').length,
    duplicateTherapy: warnings.filter((w) => w.type === 'DUPLICATE_THERAPY').length,
    allergy: warnings.filter((w) => w.type === 'ALLERGY_CONFLICT').length,
    disease: warnings.filter((w) => w.type === 'DISEASE_CONTRAINDICATION').length,
    timing: warnings.filter((w) => w.type === 'TIMING_SPACING').length,
    doseCeiling: warnings.filter((w) => w.type === 'DOSE_CEILING').length,
    renalAge: warnings.filter((w) => w.type === 'RENAL_AGE_GUARDRAIL').length,
    fdaLabel: warnings.filter((w) => w.type === 'FDA_LABEL_CAUTION').length,
  };

  return {
    hasHighSeverity: warnings.some((w) => w.severity === 'HIGH'),
    hasAllergyConflict: summaryCounts.allergy > 0,
    summaryCounts,
    warnings,
  };
}
