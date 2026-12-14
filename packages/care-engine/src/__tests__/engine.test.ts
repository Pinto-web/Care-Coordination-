import {
  evaluateRisk,
  evaluateAlertStrategy,
  checkDrugInteractions,
  checkDiseaseContraindications,
  checkAllergyConflicts,
  checkTimingSpacingConflicts,
  checkCumulativeDoseCeilings,
  checkRenalAndAgeGuardrails,
  checkFdaLabelInteractions,
  parseDosageMg,
  evaluateMedicationSafety,
} from '../index';

describe('Care Engine — evaluateRisk()', () => {
  const baseInput = {
    patientUsername: 'john',
    today: '2026-11-27',
    currentHour: 14, // 2 PM — past noon
    medications: [
      { id: 'med1', name: 'Metformin', criticality: 'high' as const, pillsRemaining: 20, refillThreshold: 7, active: true },
      { id: 'med2', name: 'Vitamin D', criticality: 'low' as const, pillsRemaining: 15, refillThreshold: 5, active: true },
    ],
    todayLogs: [],
    todayCheckin: null,
  };

  test('R6: All doses taken and checked in → LOW risk', () => {
    const result = evaluateRisk({
      ...baseInput,
      todayLogs: [
        { medicationId: 'med1', medicationName: 'Metformin', slot: 'Morning', date: baseInput.today, status: 'taken' },
      ],
      todayCheckin: { mood: 'Good', painLevel: 0, symptoms: [] },
    });
    expect(result.riskLevel).toBe('LOW');
    expect(result.triggeredRules[0].ruleId).toBe('R6');
    expect(result.criticalMedicationMissed).toBe(false);
    expect(result.missedCheckin).toBe(false);
  });

  test('R5: One missed dose → MEDIUM risk', () => {
    const result = evaluateRisk({
      ...baseInput,
      todayLogs: [
        { medicationId: 'med2', medicationName: 'Vitamin D', slot: 'Morning', date: baseInput.today, status: 'missed', criticality: 'low' },
      ],
      todayCheckin: { mood: 'Good', painLevel: 0, symptoms: [] },
    });
    expect(result.riskLevel).toBe('MEDIUM');
    expect(result.triggeredRules[0].ruleId).toBe('R5');
  });

  test('R2: Critical medication missed → HIGH risk', () => {
    const result = evaluateRisk({
      ...baseInput,
      todayLogs: [
        { medicationId: 'med1', medicationName: 'Metformin', slot: 'Morning', date: baseInput.today, status: 'missed', criticality: 'high' },
      ],
      todayCheckin: { mood: 'Good', painLevel: 0, symptoms: [] },
    });
    expect(result.riskLevel).toBe('HIGH');
    expect(result.criticalMedicationMissed).toBe(true);
    expect(result.triggeredRules[0].ruleId).toBe('R2');
  });

  test('R4: Poor mood + high pain → HIGH risk', () => {
    const result = evaluateRisk({
      ...baseInput,
      todayLogs: [],
      todayCheckin: { mood: 'Poor', painLevel: 8, symptoms: [] },
    });
    expect(result.riskLevel).toBe('HIGH');
    expect(result.triggeredRules[0].ruleId).toBe('R4');
  });

  test('R1: Critical missed + no check-in → CRITICAL risk', () => {
    const result = evaluateRisk({
      ...baseInput,
      currentHour: 15,
      todayLogs: [
        { medicationId: 'med1', medicationName: 'Metformin', slot: 'Morning', date: baseInput.today, status: 'missed', criticality: 'high' },
      ],
      todayCheckin: null,
    });
    expect(result.riskLevel).toBe('CRITICAL');
    expect(result.riskScore).toBe(95);
    expect(result.triggeredRules[0].ruleId).toBe('R1');
  });

  test('R1 + R4: Critical missed + acute wellness symptom → CRITICAL with both factors', () => {
    const result = evaluateRisk({
      ...baseInput,
      todayLogs: [
        { medicationId: 'med1', medicationName: 'Metformin', slot: 'Morning', date: baseInput.today, status: 'missed', criticality: 'high' },
      ],
      todayCheckin: { mood: 'Poor', painLevel: 9, symptoms: ['Chest pain'] },
    });
    expect(result.riskLevel).toBe('CRITICAL');
    expect(result.riskScore).toBe(95);
    expect(result.triggeredRules.map(r => r.ruleId)).toEqual(['R1', 'R4']);
    expect(result.riskFactors.some(f => /Acute symptom/i.test(f))).toBe(true);
    expect(result.riskFactors.some(f => /High pain/i.test(f))).toBe(true);
  });

  test('No missed check-in before noon → check-in not flagged', () => {
    const result = evaluateRisk({
      ...baseInput,
      currentHour: 10, // before noon
      todayLogs: [],
      todayCheckin: null,
    });
    expect(result.missedCheckin).toBe(false);
  });

  test('R7: 3+ missed doses across last 72 hours → HIGH risk even with 0 missed today', () => {
    const result = evaluateRisk({
      ...baseInput,
      currentHour: 10,
      todayLogs: [],
      todayCheckin: { mood: 'Good', painLevel: 0, symptoms: [] },
      missedDosesLast72h: 3,
    });
    expect(result.riskLevel).toBe('HIGH');
    expect(result.triggeredRules.map(r => r.ruleId)).toEqual(['R7']);
    expect(result.riskFactors.some(f => /72 hours/i.test(f))).toBe(true);
  });

  test('R8: 2+ consecutive missed check-in days → HIGH risk with check-in recommendation', () => {
    const result = evaluateRisk({
      ...baseInput,
      currentHour: 14,
      todayLogs: [],
      todayCheckin: null,
      consecutiveMissedCheckinDays: 2,
    });
    expect(result.riskLevel).toBe('HIGH');
    expect(result.triggeredRules.map(r => r.ruleId)).toEqual(['R8']);
    expect(result.riskFactors.some(f => /consecutive days/i.test(f))).toBe(true);
    expect(result.recommendation).toMatch(/consecutive missed daily check-ins/i);
    expect(result.recommendation).not.toMatch(/doses overdue/i);
  });

  test('R7 + R8 combined: multi-day misses and missed check-ins report both rules', () => {
    const result = evaluateRisk({
      ...baseInput,
      currentHour: 14,
      todayLogs: [],
      todayCheckin: null,
      missedDosesLast72h: 4,
      consecutiveMissedCheckinDays: 3,
    });
    expect(result.riskLevel).toBe('HIGH');
    expect(result.riskScore).toBe(78);
    expect(result.triggeredRules.map(r => r.ruleId)).toEqual(['R7', 'R8']);
  });
});

describe('Care Engine — evaluateAlertStrategy()', () => {
  test('HIGH alert always uses SEND regardless of ML', () => {
    const result = evaluateAlertStrategy('HIGH', 'DEFER');
    expect(result.strategy).toBe('SEND');
    expect(result.severity).toBe('HIGH');
  });

  test('CRITICAL alert always uses SEND regardless of ML', () => {
    const result = evaluateAlertStrategy('CRITICAL', 'GROUP');
    expect(result.strategy).toBe('SEND');
  });

  test('LOW alert defers to ML recommendation', () => {
    const result = evaluateAlertStrategy('LOW', 'DEFER');
    expect(result.strategy).toBe('DEFER');
  });

  test('MEDIUM alert uses SEND when no ML recommendation', () => {
    const result = evaluateAlertStrategy('MEDIUM', undefined);
    expect(result.strategy).toBe('SEND');
  });
});

describe('Care Engine — Vitals Rules (R9 / R10) & Drug Interactions', () => {
  const baseVitalsInput = {
    patientUsername: 'john',
    today: '2026-12-06',
    currentHour: 10,
    medications: [],
    todayLogs: [],
  };

  test('R9: SpO2 < 92% triggers CRITICAL (score 98)', () => {
    const res = evaluateRisk({
      ...baseVitalsInput,
      todayCheckin: { mood: 'Good', painLevel: 0, symptoms: [], spo2: 89 },
    });
    expect(res.riskLevel).toBe('CRITICAL');
    expect(res.riskScore).toBe(98);
    expect(res.triggeredRules[0].ruleId).toBe('R9');
  });

  test('R9: Hypertensive crisis BP >= 180/120 triggers CRITICAL', () => {
    const res = evaluateRisk({
      ...baseVitalsInput,
      todayCheckin: { mood: 'Good', painLevel: 0, symptoms: [], bpSystolic: 185, bpDiastolic: 112 },
    });
    expect(res.riskLevel).toBe('CRITICAL');
    expect(res.triggeredRules[0].ruleId).toBe('R9');
  });

  test('R10: Elevated BP 158/96 triggers HIGH (score 74)', () => {
    const res = evaluateRisk({
      ...baseVitalsInput,
      todayCheckin: { mood: 'Good', painLevel: 0, symptoms: [], bpSystolic: 158, bpDiastolic: 96 },
    });
    expect(res.riskLevel).toBe('HIGH');
    expect(res.riskScore).toBe(74);
    expect(res.triggeredRules[0].ruleId).toBe('R10');
  });

  test('checkDrugInteractions flags HIGH bleeding risk for Ibuprofen + Warfarin', () => {
    const warnings = checkDrugInteractions('Ibuprofen 400mg', ['Warfarin Sodium', 'Metformin']);
    expect(warnings.some(w => w.severity === 'HIGH' && w.type === 'DRUG_INTERACTION')).toBe(true);
  });

  test('checkDrugInteractions flags duplicate statin therapy', () => {
    const warnings = checkDrugInteractions('Rosuvastatin 10mg', ['Atorvastatin Calcium']);
    expect(warnings.some(w => w.type === 'DUPLICATE_THERAPY')).toBe(true);
  });

  test('Phase 15: Triple Whammy (ACEi + Diuretic + NSAID) triggers HIGH AKI risk', () => {
    const warnings = checkDrugInteractions('Ibuprofen 400mg', ['Lisinopril 10mg', 'Furosemide 40mg']);
    expect(warnings.some(w => w.severity === 'HIGH' && /Triple Whammy/i.test(w.summary))).toBe(true);
  });

  test('Phase 15: Beers Criteria flags Opioid + Gabapentinoid and Digoxin + Loop Diuretic', () => {
    const cns = checkDrugInteractions('Gabapentin 300mg', ['Tramadol 50mg']);
    expect(cns.some(w => w.severity === 'HIGH' && w.type === 'DRUG_INTERACTION')).toBe(true);

    const dig = checkDrugInteractions('Furosemide 20mg', ['Digoxin 0.125mg']);
    expect(dig.some(w => w.severity === 'HIGH' && /Digoxin/i.test(w.summary))).toBe(true);
  });

  test('Phase 15: Drug–disease contraindications flag NSAID in CKD and Propranolol in Asthma', () => {
    const ckd = checkDiseaseContraindications('Diclofenac 50mg', [{ diseaseName: 'Chronic Kidney Disease Stage 3' }]);
    expect(ckd.some(w => w.severity === 'HIGH' && w.type === 'DISEASE_CONTRAINDICATION')).toBe(true);

    const asthma = checkDiseaseContraindications('Propranolol 40mg', [{ diseaseName: 'Bronchial Asthma' }]);
    expect(asthma.some(w => w.severity === 'HIGH' && w.type === 'DISEASE_CONTRAINDICATION')).toBe(true);
  });

  test('Phase 15: Allergy cross-reactivity flags Amoxicillin for Penicillin allergy and Ibuprofen for Aspirin allergy', () => {
    const pen = checkAllergyConflicts('Amoxicillin 500mg', [{ allergen: 'Penicillin', reaction: 'Hives', severity: 'Severe' }]);
    expect(pen.some(w => w.severity === 'HIGH' && w.type === 'ALLERGY_CONFLICT' && /Hives/.test(w.summary))).toBe(true);

    const nsaid = checkAllergyConflicts('Ibuprofen 200mg', [{ allergen: 'Aspirin', reaction: 'Wheezing' }]);
    expect(nsaid.some(w => w.severity === 'HIGH' && w.type === 'ALLERGY_CONFLICT')).toBe(true);
  });

  test('Phase 15: Same-slot timing conflict flags Levothyroxine + Calcium in Morning and suggests Afternoon', () => {
    const timing = checkTimingSpacingConflicts(
      'Calcium Carbonate 500mg',
      [{ slot: 'Morning', time: '08:00 AM' }],
      [{ name: 'Levothyroxine 50mcg', timeSlots: [{ slot: 'Morning', time: '07:30 AM' }] }],
    );
    expect(timing.length).toBe(1);
    expect(timing[0].type).toBe('TIMING_SPACING');
    expect(timing[0].recommendedSlot).toBe('Afternoon');
  });

  test('Phase 15: evaluateMedicationSafety combines all safety domains and reports summary counts', () => {
    const result = evaluateMedicationSafety({
      candidateDrug: 'Ibuprofen 400mg',
      candidateTimeSlots: [{ slot: 'Morning', time: '08:00 AM' }],
      activeMedications: [{ name: 'Warfarin 5mg', timeSlots: [{ slot: 'Morning', time: '08:00 AM' }] }],
      diseases: [{ diseaseName: 'Chronic Kidney Disease' }],
      allergies: [{ allergen: 'Aspirin', reaction: 'Rash' }],
    });
    expect(result.hasHighSeverity).toBe(true);
    expect(result.hasAllergyConflict).toBe(true);
    expect(result.summaryCounts.allergy).toBe(1);
    expect(result.summaryCounts.drugInteraction).toBe(1);
    expect(result.summaryCounts.disease).toBe(1);
    // Allergies sorted first
    expect(result.warnings[0].type).toBe('ALLERGY_CONFLICT');
  });

  test('Phase 16: parseDosageMg & checkCumulativeDoseCeilings flag Paracetamol > 3,000 mg/day across OTCs', () => {
    expect(parseDosageMg('650 mg')).toBe(650);
    expect(parseDosageMg('1 g')).toBe(1000);
    expect(parseDosageMg(undefined, 'Dolo 650')).toBe(650);

    const warnings = checkCumulativeDoseCeilings(
      {
        name: 'Crocin 650',
        dosage: '650 mg',
        genericIngredients: ['acetaminophen'],
        timeSlots: [{ slot: 'Morning' }, { slot: 'Afternoon' }, { slot: 'Night' }],
      },
      [
        {
          name: 'Dolo 650',
          dosage: '650 mg',
          genericIngredients: ['acetaminophen'],
          timeSlots: [{ slot: 'Morning' }, { slot: 'Evening' }],
        },
      ],
      { age: 72 },
    );
    expect(warnings.length).toBe(1);
    expect(warnings[0].type).toBe('DOSE_CEILING');
    expect(warnings[0].severity).toBe('HIGH');
    expect(warnings[0].dailyDoseMg).toBe(3250);
    expect(warnings[0].maxDailyDoseMg).toBe(3000);
  });

  test('Phase 16: checkRenalAndAgeGuardrails flags Metformin in eGFR < 30 and Glyburide in age >= 65', () => {
    const met = checkRenalAndAgeGuardrails('Metformin 500mg', { age: 74, egfr: 24 });
    expect(met.some(w => w.type === 'RENAL_AGE_GUARDRAIL' && w.severity === 'HIGH')).toBe(true);

    const gly = checkRenalAndAgeGuardrails('Glibenclamide 5mg', { age: 70, egfr: 75 });
    expect(gly.some(w => w.type === 'RENAL_AGE_GUARDRAIL' && w.severity === 'HIGH')).toBe(true);
  });

  test('Phase 16: checkFdaLabelInteractions extracts OpenFDA label caution excerpts for active generics', () => {
    const fdaWarnings = checkFdaLabelInteractions(
      'Ciprofloxacin 500mg',
      {
        drugInteractionsText: 'Concurrent administration of ciprofloxacin with tizanidine or theophylline may cause serious adverse reactions including CNS toxicity.',
        source: 'OpenFDA Drug Label',
      },
      [{ name: 'Theo-Dur 300mg', genericIngredients: ['theophylline'] }],
    );
    expect(fdaWarnings.length).toBe(1);
    expect(fdaWarnings[0].type).toBe('FDA_LABEL_CAUTION');
    expect(fdaWarnings[0].labelExcerpt).toContain('theophylline');
  });

  test('Phase 16: evaluateMedicationSafety uses normalized brand ingredients to catch hidden brand conflicts', () => {
    // Unknown brand name "PainRelieverX" resolved to ["ibuprofen", "acetaminophen"]
    const res = evaluateMedicationSafety({
      candidateDrug: 'PainRelieverX',
      candidateDosage: '650 mg',
      candidateGenericIngredients: ['ibuprofen', 'acetaminophen'],
      candidateTimeSlots: [{ slot: 'Morning' }, { slot: 'Afternoon' }, { slot: 'Evening' }, { slot: 'Night' }],
      activeMedications: [
        { name: 'Eliquis 5mg', genericIngredients: ['apixaban'], timeSlots: [{ slot: 'Morning' }] },
        { name: 'Dolo 650', dosage: '650 mg', genericIngredients: ['acetaminophen'], timeSlots: [{ slot: 'Morning' }] },
      ],
      clinicalProfile: { age: 76, egfr: 38 },
    });
    expect(res.hasHighSeverity).toBe(true);
    expect(res.summaryCounts.drugInteraction).toBeGreaterThanOrEqual(1); // ibuprofen + apixaban
    expect(res.summaryCounts.doseCeiling).toBeGreaterThanOrEqual(1);     // 3250mg acetaminophen
    expect(res.summaryCounts.renalAge).toBeGreaterThanOrEqual(1);        // ibuprofen in eGFR 38
  });

  test('Phase 17 (H2): word boundaries & salt handling prevent false positives on Spironolactone, Losartan Potassium, Atorvastatin Calcium', () => {
    // Spironolactone must NOT match "iron" -> no Levothyroxine absorption warning
    const spiro = checkDrugInteractions('Spironolactone 25mg', ['Levothyroxine 50mcg']);
    expect(spiro).toEqual([]);

    // Losartan Potassium must NOT match potassium_sparing -> no hyperkalemia or eGFR < 30 potassium-sparing alert
    const losartan = checkDrugInteractions('Losartan Potassium 50mg', ['Lisinopril 10mg']);
    expect(losartan.some(w => /hyperkalemia/i.test(w.summary))).toBe(false);
    const losartanRenal = checkRenalAndAgeGuardrails('Losartan Potassium 50mg', { egfr: 22 });
    expect(losartanRenal).toEqual([]);

    // Atorvastatin Calcium must NOT match mineral_ppi -> no Levothyroxine absorption warning
    const atorva = checkDrugInteractions('Atorvastatin Calcium 20mg', ['Levothyroxine 50mcg']);
    expect(atorva).toEqual([]);

    // Real Calcium Carbonate still matches mineral_ppi
    const calcium = checkDrugInteractions('Calcium Carbonate 500mg', ['Levothyroxine 50mcg']);
    expect(calcium.length).toBe(1);
  });

  test('Phase 17 (H3): Sulfa allergy does NOT flag inorganic sulfates (Ferrous Sulfate / Morphine Sulfate) and ignores severity prefixes', () => {
    expect(checkAllergyConflicts('Ferrous Sulfate 325mg', [{ allergen: 'Sulfa' }])).toEqual([]);
    expect(checkAllergyConflicts('Morphine Sulfate 10mg', [{ allergen: 'Sulfa drugs' }])).toEqual([]);
    expect(checkAllergyConflicts('Mild Shampoo 50ml', [{ allergen: 'Mild Penicillin' }])).toEqual([]);
    // Real sulfonamide antimicrobial still flagged
    const bactrim = checkAllergyConflicts('Sulfamethoxazole 800mg', [{ allergen: 'Sulfa' }]);
    expect(bactrim.some(w => w.type === 'ALLERGY_CONFLICT' && w.severity === 'HIGH')).toBe(true);
  });

  test('Phase 17 (H4): Brand↔generic duplicate active ingredients caught across all classes (Glucophage + Metformin, Thyronorm + Levothyroxine)', () => {
    const metDup = evaluateMedicationSafety({
      candidateDrug: 'Glucophage 500mg',
      candidateGenericIngredients: ['metformin'],
      activeMedications: [{ name: 'Metformin HCl 500mg', genericIngredients: ['metformin'] }],
    });
    expect(metDup.hasHighSeverity).toBe(true);
    expect(metDup.summaryCounts.duplicateTherapy).toBe(1);

    const thyDup = evaluateMedicationSafety({
      candidateDrug: 'Thyronorm 50mcg',
      candidateGenericIngredients: ['levothyroxine'],
      activeMedications: [{ name: 'Levothyroxine Sodium 50mcg', genericIngredients: ['levothyroxine'] }],
    });
    expect(thyDup.summaryCounts.duplicateTherapy).toBe(1);
  });

  test('Phase 17 (H5): Combo dosage parsing accurately handles Ultracet 37.5mg/325mg and Combiflam "1 tablet"', () => {
    // Ultracet 37.5mg/325mg x 4/day (= 1,300mg acetaminophen) + Dolo 650 x 3/day (= 1,950mg) => 3,250mg > 3,000mg
    const ultracet = checkCumulativeDoseCeilings(
      {
        name: 'Ultracet',
        dosage: '37.5mg/325mg',
        genericIngredients: ['tramadol', 'acetaminophen'],
        timeSlots: [{ slot: 'Morning' }, { slot: 'Afternoon' }, { slot: 'Evening' }, { slot: 'Night' }],
      },
      [
        {
          name: 'Dolo 650',
          dosage: '650 mg',
          genericIngredients: ['acetaminophen'],
          timeSlots: [{ slot: 'Morning' }, { slot: 'Afternoon' }, { slot: 'Night' }],
        },
      ],
      { age: 70 },
    );
    expect(ultracet.length).toBe(1);
    expect(ultracet[0].dailyDoseMg).toBe(3250);

    // Combiflam "1 tablet" x 4/day => 1,600mg ibuprofen (> 1,200mg geriatric ceiling)
    const combiflam = checkCumulativeDoseCeilings(
      {
        name: 'Combiflam',
        dosage: '1 tablet',
        genericIngredients: ['ibuprofen', 'acetaminophen'],
        timeSlots: [{ slot: 'Morning' }, { slot: 'Afternoon' }, { slot: 'Evening' }, { slot: 'Night' }],
      },
      [],
      { age: 72 },
    );
    expect(combiflam.some(w => w.conflictingDrug === 'Ibuprofen' && w.dailyDoseMg === 1600)).toBe(true);
  });

  test('Phase 18 (M3/M4/M5): FDA stopwords prevent false matches, BID timing avoids occupied candidate slots, and R2 preserves R10/R7 factors', () => {
    // M3: "Vitamin D3" / "Daily Support" must NOT match common words "vitamin" or "daily" in FDA label text
    const fdaStop = checkFdaLabelInteractions(
      'Metformin 500mg',
      { drugInteractionsText: 'Take daily with meals. Vitamin B12 deficiency may occur with long-term therapy.' },
      [{ name: 'Vitamin D3' }, { name: 'Daily Support' }],
    );
    expect(fdaStop).toEqual([]);

    // M4: BID Ciprofloxacin (Morning + Afternoon) conflicting with Calcium (Morning) must NOT suggest Afternoon
    const timing = checkTimingSpacingConflicts(
      'Ciprofloxacin 500mg',
      [{ slot: 'Morning', time: '08:00 AM' }, { slot: 'Afternoon', time: '01:00 PM' }],
      [{ name: 'Calcium Carbonate 500mg', timeSlots: [{ slot: 'Morning', time: '08:00 AM' }] }],
    );
    expect(timing.length).toBe(1);
    expect(timing[0].recommendedSlot).toBe('Evening');

    // M5: R2 (critical dose missed) with elevated BP + 72h misses preserves R10 & R7 factors
    const risk = evaluateRisk({
      patientUsername: 'john',
      today: '2026-12-08',
      currentHour: 10,
      medications: [{ id: 'm1', name: 'Warfarin', criticality: 'critical', pillsRemaining: 20, refillThreshold: 5, active: true }],
      todayLogs: [{ medicationId: 'm1', medicationName: 'Warfarin', slot: 'Morning', date: '2026-12-08', status: 'missed', criticality: 'critical' }],
      todayCheckin: { mood: 'Good', painLevel: 0, symptoms: [], bpSystolic: 162, bpDiastolic: 98 },
      missedDosesLast72h: 4,
    });
    expect(risk.riskLevel).toBe('HIGH');
    expect(risk.triggeredRules.map(r => r.ruleId)).toEqual(['R2', 'R10', 'R7']);
    expect(risk.riskFactors.some(f => /162\/98/.test(f))).toBe(true);
  });
});
