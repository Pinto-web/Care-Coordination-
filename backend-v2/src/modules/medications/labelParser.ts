/**
 * Phase 21 — Prescription & Pill-Bottle Label Parser.
 * Extracts structured medication name, dosage, time slots, meal relation, and pill count
 * from raw OCR or pasted prescription label text before running deterministic safety checks.
 */

export interface ParsedMedicationLabel {
  medicationName: string;
  dosage: string;
  timeSlots: Array<{ slot: 'Morning' | 'Afternoon' | 'Evening' | 'Night'; time: string }>;
  mealRelation: 'Before Meal' | 'After Meal' | 'With Meal' | 'Empty Stomach' | 'Anytime';
  pillsCount: number | null;
  confidence: 'high' | 'medium' | 'low';
  rawTokensDetected: string[];
}

const SLOT_DEFAULT_TIME: Record<'Morning' | 'Afternoon' | 'Evening' | 'Night', string> = {
  Morning: '08:00 AM',
  Afternoon: '01:00 PM',
  Evening: '06:00 PM',
  Night: '09:00 PM',
};

function makeSlots(slots: Array<'Morning' | 'Afternoon' | 'Evening' | 'Night'>) {
  return slots.map((slot) => ({ slot, time: SLOT_DEFAULT_TIME[slot] }));
}

export function parsePrescriptionLabel(rawText: string): ParsedMedicationLabel {
  const cleaned = rawText.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
  const tokensDetected: string[] = [];

  // 1) Dosage extraction (supports combo strengths like 37.5mg/325mg or 500 mg, 50 mcg, 10 ml, 20 IU)
  const dosageMatch =
    /\b(\d+(?:\.\d+)?\s*(?:mg|mcg|ug|g|ml|iu|units?)(?:\s*\/\s*\d+(?:\.\d+)?\s*(?:mg|mcg|ug|g|ml|iu))?)\b/i.exec(
      cleaned,
    );
  const dosage = dosageMatch ? dosageMatch[1]!.replace(/\s+/g, '') : '';
  if (dosage) tokensDetected.push(`dosage:${dosage}`);

  // 2) Pill count extraction (#30, Qty: 60, 30 tablets, 15 caps)
  let pillsCount: number | null = null;
  const qtyMatch =
    /(?:qty[:\s]*|#\s*)(\d{1,3})\b|\b(\d{1,3})\s*(?:tabs?|tablets?|caps?|capsules?|pills?)\b/i.exec(cleaned);
  if (qtyMatch) {
    const n = Number(qtyMatch[1] ?? qtyMatch[2]);
    if (Number.isFinite(n) && n >= 1 && n <= 365) {
      pillsCount = n;
      tokensDetected.push(`qty:${n}`);
    }
  }

  // 3) Meal relation extraction
  let mealRelation: ParsedMedicationLabel['mealRelation'] = 'After Meal';
  if (/\b(empty\s+stomach|fasting)\b/i.test(cleaned)) {
    mealRelation = 'Empty Stomach';
    tokensDetected.push('meal:Empty Stomach');
  } else if (/\b(before\s+(?:meal|food|breakfast|dinner)|a\.?c\.?)\b/i.test(cleaned)) {
    mealRelation = 'Before Meal';
    tokensDetected.push('meal:Before Meal');
  } else if (/\b(with\s+(?:meal|food)|during\s+meal)\b/i.test(cleaned)) {
    mealRelation = 'With Meal';
    tokensDetected.push('meal:With Meal');
  } else if (/\b(after\s+(?:meal|food|breakfast|dinner)|p\.?c\.?)\b/i.test(cleaned)) {
    mealRelation = 'After Meal';
    tokensDetected.push('meal:After Meal');
  }

  // 4) Frequency / time slots extraction (supports Indian Rx 1-0-1 notation + Latin abbreviations + English)
  let timeSlots = makeSlots(['Morning']);
  const dashPattern = /\b([01])\s*[-–]\s*([01])\s*[-–]\s*([01])\b/.exec(cleaned);
  if (dashPattern) {
    const chosen: Array<'Morning' | 'Afternoon' | 'Evening' | 'Night'> = [];
    if (dashPattern[1] === '1') chosen.push('Morning');
    if (dashPattern[2] === '1') chosen.push('Afternoon');
    if (dashPattern[3] === '1') chosen.push('Night');
    if (chosen.length > 0) {
      timeSlots = makeSlots(chosen);
      tokensDetected.push(`pattern:${dashPattern[0]}`);
    }
  } else if (/\b(q\.?i\.?d\.?|four\s+times|4\s*times|every\s*6\s*h)/i.test(cleaned)) {
    timeSlots = makeSlots(['Morning', 'Afternoon', 'Evening', 'Night']);
    tokensDetected.push('freq:QID');
  } else if (/\b(t\.?i\.?d\.?|t\.?d\.?s\.?|three\s+times|thrice|3\s*times|every\s*8\s*h)/i.test(cleaned)) {
    timeSlots = makeSlots(['Morning', 'Afternoon', 'Night']);
    tokensDetected.push('freq:TID');
  } else if (/\b(b\.?i\.?d\.?|b\.?d\.?|twice\s+daily|2\s*times|every\s*12\s*h|morning\s+and\s+(?:night|evening))\b/i.test(cleaned)) {
    timeSlots = makeSlots(['Morning', 'Night']);
    tokensDetected.push('freq:BID');
  } else if (/\b(h\.?s\.?|at\s+bedtime|at\s+night|nocte|before\s+sleep)\b/i.test(cleaned)) {
    timeSlots = makeSlots(['Night']);
    tokensDetected.push('freq:HS');
  } else if (/\b(o\.?d\.?|once\s+daily|daily|every\s+morning|q\.?d\.?)\b/i.test(cleaned)) {
    timeSlots = makeSlots(['Morning']);
    tokensDetected.push('freq:OD');
  }

  // 5) Medication name extraction: strip leading prefixes & everything from dosage/instruction markers onward
  let nameCandidate = cleaned;
  if (dosageMatch && typeof dosageMatch.index === 'number' && dosageMatch.index > 0) {
    nameCandidate = cleaned.slice(0, dosageMatch.index);
  } else {
    nameCandidate = cleaned.split(
      /\b(?:take|sig:|qty|#|once|twice|thrice|daily|od|bd|bid|tid|tds|qid|hs|after|before|with|empty|[01]-[01]-[01])\b/i,
    )[0] ?? cleaned;
  }

  nameCandidate = nameCandidate
    .replace(/^(?:rx[:\s]*|tab(?:let)?\.?\s+|cap(?:sule)?\.?\s+|syr(?:up)?\.?\s+|inj\.?\s+|take\s+\d*\s*)+/i, '')
    .replace(/\b(?:tab(?:let)?s?|cap(?:sule)?s?|sr|xr|er|cr|dr|hcl|sodium|potassium)\.?$/i, (m) =>
      /^(sr|xr|er|cr|dr)$/i.test(m) ? m.toUpperCase() : '',
    )
    .replace(/[^a-zA-Z0-9\s\-+()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Keep concise title-cased drug name (max 4 words)
  const words = nameCandidate.split(' ').filter(Boolean).slice(0, 4);
  const medicationName = words
    .map((w) => (w.length <= 2 ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join(' ');

  if (medicationName) tokensDetected.push(`name:${medicationName}`);

  const confidence: ParsedMedicationLabel['confidence'] =
    medicationName.length >= 3 && dosage
      ? 'high'
      : medicationName.length >= 3
        ? 'medium'
        : 'low';

  return {
    medicationName,
    dosage: dosage || '1 tablet',
    timeSlots,
    mealRelation,
    pillsCount,
    confidence,
    rawTokensDetected: tokensDetected,
  };
}
