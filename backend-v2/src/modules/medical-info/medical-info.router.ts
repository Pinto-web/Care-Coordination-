import { Router, Request, Response, NextFunction } from 'express';
import { authenticate } from '../../middleware/auth';
import { getPharmacologyProvider } from '../medications/pharmacology.provider';

const router = Router();
const EXTERNAL_FETCH_TIMEOUT_MS = 5_000;

// ─── Local clinical dictionary (FDA-verified fallback data) ───────────────────

const clinicalDrugDatabase: Record<string, {
  name: string; genericName: string; category: string; dosage: string;
  mealRelation: string; instructions: string; criticality: string; fdaWarnings: string;
}> = {
  metformin: { name: 'Metformin HCl', genericName: 'Metformin Hydrochloride', category: 'Antidiabetic / Biguanide', dosage: '500 mg', mealRelation: 'With Meal', instructions: 'Take with morning and evening meals. Monitor blood glucose.', criticality: 'high', fdaWarnings: 'Risk of Lactic Acidosis. Avoid excessive alcohol.' },
  lisinopril: { name: 'Lisinopril', genericName: 'Lisinopril (ACE Inhibitor)', category: 'Antihypertensive', dosage: '10 mg', mealRelation: 'Before Meal', instructions: 'Take once daily in the morning. Monitor blood pressure.', criticality: 'high', fdaWarnings: 'Do not use during pregnancy. May cause persistent dry cough.' },
  atorvastatin: { name: 'Atorvastatin Calcium', genericName: 'Atorvastatin', category: 'Statin / HMG-CoA Reductase Inhibitor', dosage: '20 mg', mealRelation: 'After Meal', instructions: 'Take once daily in the evening. Avoid grapefruit juice.', criticality: 'medium', fdaWarnings: 'Report unexplained muscle pain immediately.' },
  amlodipine: { name: 'Amlodipine Besylate', genericName: 'Amlodipine', category: 'Calcium Channel Blocker', dosage: '5 mg', mealRelation: 'With Meal', instructions: 'Take once daily in the morning. Monitor for edema.', criticality: 'high', fdaWarnings: 'May cause dizziness upon standing.' },
  levothyroxine: { name: 'Levothyroxine Sodium', genericName: 'Levothyroxine', category: 'Thyroid Hormone', dosage: '50 mcg', mealRelation: 'Before Meal', instructions: 'Take on empty stomach 30-60 minutes before breakfast.', criticality: 'high', fdaWarnings: 'Do not take calcium/iron supplements within 4 hours.' },
  omeprazole: { name: 'Omeprazole', genericName: 'Omeprazole (PPI)', category: 'Proton Pump Inhibitor', dosage: '20 mg', mealRelation: 'Before Meal', instructions: 'Take 30 minutes before breakfast.', criticality: 'low', fdaWarnings: 'Long-term use may reduce Mg and B12 absorption.' },
  apixaban: { name: 'Apixaban (Eliquis)', genericName: 'Apixaban', category: 'Anticoagulant', dosage: '5 mg', mealRelation: 'With Meal', instructions: 'Take twice daily. Do not skip doses.', criticality: 'critical', fdaWarnings: 'Premature discontinuation increases risk of stroke.' },
  warfarin: { name: 'Warfarin Sodium', genericName: 'Warfarin', category: 'Anticoagulant', dosage: '5 mg', mealRelation: 'Anytime', instructions: 'Take at the same time each day. Regular INR monitoring required.', criticality: 'critical', fdaWarnings: 'Bleeding risk. Avoid NSAIDs. Consistent vitamin K intake.' },
  aspirin: { name: 'Aspirin', genericName: 'Acetylsalicylic Acid', category: 'Antiplatelet / NSAID', dosage: '81 mg', mealRelation: 'After Meal', instructions: 'Take once daily with food.', criticality: 'medium', fdaWarnings: 'GI bleeding risk. Avoid in peptic ulcer disease.' },
  glibenclamide: { name: 'Glibenclamide', genericName: 'Glibenclamide (Glyburide)', category: 'Antidiabetic / Sulfonylurea', dosage: '5 mg', mealRelation: 'Before Meal', instructions: 'Take 30 minutes before breakfast. Monitor blood glucose.', criticality: 'high', fdaWarnings: 'Risk of hypoglycemia. Use caution in elderly patients.' },
};

async function fetchExternalJson(url: string): Promise<unknown> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(EXTERNAL_FETCH_TIMEOUT_MS) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function fetchExternalText(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(EXTERNAL_FETCH_TIMEOUT_MS) });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

function stripTags(raw: string): string {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseMedlinePlusXml(xml: string): { title?: string; summary?: string; url?: string } | null {
  const docMatch = /<document\b[^>]*url="([^"]+)"[^>]*>([\s\S]*?)<\/document>/i.exec(xml);
  if (!docMatch) return null;
  const url = docMatch[1];
  const body = docMatch[2];
  const titleMatch = /<content\s+name="title"[^>]*>([\s\S]*?)<\/content>/i.exec(body);
  const summaryMatch = /<content\s+name="FullSummary"[^>]*>([\s\S]*?)<\/content>/i.exec(body);
  const title = titleMatch ? stripTags(titleMatch[1]) : undefined;
  const summary = summaryMatch ? stripTags(summaryMatch[1]).slice(0, 600) : undefined;
  if (!title && !summary) return null;
  return { title, summary, url };
}

// GET /api/v1/medical-info/drug-search?query=metformin
router.get('/drug-search', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { query } = req.query as { query?: string };
    if (!query?.trim()) { res.status(400).json({ error: 'query parameter is required.' }); return; }

    const normalised = query.trim().toLowerCase();
    const local = clinicalDrugDatabase[normalised] ?? Object.entries(clinicalDrugDatabase).find(([k]) => normalised.includes(k))?.[1];

    // Try FDA OpenFDA API (bounded by 5s timeout)
    const fdaUrl = `https://api.fda.gov/drug/label.json?search=openfda.generic_name:"${encodeURIComponent(query)}"&limit=1`;
    const fdaData = await fetchExternalJson(fdaUrl) as { results?: { openfda?: { generic_name?: string[]; brand_name?: string[] }; warnings?: string[] }[] } | null;

    const fdaResult = fdaData?.results?.[0];
    const fdaWarnings = fdaResult?.warnings?.[0]?.substring(0, 300) ?? undefined;

    if (local) {
      res.json({ ...local, source: 'Clinical Dictionary', fdaWarnings: fdaWarnings ?? local.fdaWarnings });
    } else if (fdaResult?.openfda) {
      res.json({
        name: fdaResult.openfda.brand_name?.[0] ?? query,
        genericName: fdaResult.openfda.generic_name?.[0] ?? query,
        category: 'Prescription Drug',
        dosage: 'As prescribed',
        mealRelation: 'As directed',
        instructions: 'Follow prescribing physician instructions.',
        criticality: 'medium',
        fdaWarnings: fdaWarnings ?? 'Refer to package insert.',
        source: 'FDA OpenFDA',
      });
    } else {
      res.status(404).json({ error: `No information found for "${query}". Please consult a pharmacist.` });
    }
  } catch (err) { next(err); }
});

// GET /api/v1/medical-info/normalize-drug?name=Augmentin+625
router.get('/normalize-drug', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { name } = req.query as { name?: string };
    if (!name?.trim()) { res.status(400).json({ error: 'name parameter is required.' }); return; }
    const info = await getPharmacologyProvider().lookupDrug(name.trim());
    res.json(info);
  } catch (err) { next(err); }
});

// GET /api/v1/medical-info/disease-info?query=hypertension
router.get('/disease-info', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { query } = req.query as { query?: string };
    if (!query?.trim()) { res.status(400).json({ error: 'query parameter is required.' }); return; }

    // Try MedlinePlus API (returns XML; bounded by 5s timeout)
    const url = `https://wsearch.nlm.nih.gov/ws/query?db=healthTopics&term=${encodeURIComponent(query)}&retmax=1`;
    const xml = await fetchExternalText(url);
    const parsed = xml ? parseMedlinePlusXml(xml) : null;

    if (parsed) {
      res.json({ query, source: 'MedlinePlus', data: parsed });
    } else {
      res.json({ query, info: `General information about ${query}. Please consult a physician for clinical details.`, source: 'Fallback' });
    }
  } catch (err) { next(err); }
});

export default router;
