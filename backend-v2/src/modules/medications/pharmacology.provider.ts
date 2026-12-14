import { eq } from 'drizzle-orm';
import { getDb } from '../../db';
import { drugCatalogCache } from '../../db/schema';

export interface NormalizedDrugInfo {
  query: string;
  displayName: string;
  rxcui: string | null;
  genericIngredients: string[];
  drugInteractionsText: string | null;
  contraindicationsText: string | null;
  boxedWarningText: string | null;
  source: string;
  fromCache: boolean;
}

/**
 * Pluggable clinical pharmacology provider interface.
 * Default implementation uses free NLM RxNorm + OpenFDA APIs with local alias map & Postgres caching.
 * Hospital enterprise deployments can swap in a licensed DrugBank / FDB / Medi-Span provider via setPharmacologyProvider().
 */
export interface PharmacologyProvider {
  readonly name: string;
  lookupDrug(rawName: string): Promise<NormalizedDrugInfo>;
}

export type ExternalJsonFetcher = (url: string) => Promise<unknown>;

const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const EXTERNAL_TIMEOUT_MS = 2_500;

/**
 * Curated local brand-to-generic alias map (US & regional/Indian common geriatric & OTC brands + combos).
 * Guarantees 0ms ingredient resolution even when offline or external APIs are rate-limited.
 */
const LOCAL_BRAND_ALIASES: Record<string, string[]> = {
  // Analgesics / Antipyretics / Combos
  dolo: ['acetaminophen'],
  crocin: ['acetaminophen'],
  calpol: ['acetaminophen'],
  tylenol: ['acetaminophen'],
  panadol: ['acetaminophen'],
  paracetamol: ['acetaminophen'],
  combiflam: ['ibuprofen', 'acetaminophen'],
  ultracet: ['tramadol', 'acetaminophen'],
  ultram: ['tramadol'],
  advil: ['ibuprofen'],
  motrin: ['ibuprofen'],
  brufen: ['ibuprofen'],
  aleve: ['naproxen'],
  voveran: ['diclofenac'],
  voltaren: ['diclofenac'],
  ecosprin: ['aspirin'],
  disprin: ['aspirin'],
  loprin: ['aspirin'],
  // Anticoagulants / Antiplatelets
  eliquis: ['apixaban'],
  xarelto: ['rivaroxaban'],
  plavix: ['clopidogrel'],
  clopilet: ['clopidogrel'],
  deplatt: ['clopidogrel'],
  coumadin: ['warfarin'],
  // Cardiometabolic & Thyroid
  glucophage: ['metformin'],
  glycomet: ['metformin'],
  amaryl: ['glimepiride'],
  lipitor: ['atorvastatin'],
  atorva: ['atorvastatin'],
  crestor: ['rosuvastatin'],
  rosuvas: ['rosuvastatin'],
  telma: ['telmisartan'],
  micardis: ['telmisartan'],
  cozaar: ['losartan'],
  losar: ['losartan'],
  lasix: ['furosemide'],
  lanoxin: ['digoxin'],
  thyronorm: ['levothyroxine'],
  eltroxin: ['levothyroxine'],
  synthroid: ['levothyroxine'],
  // GI / Minerals / Bones
  shelcal: ['calcium'],
  calcimax: ['calcium'],
  pantocid: ['pantoprazole'],
  pantop: ['pantoprazole'],
  omez: ['omeprazole'],
  prilosec: ['omeprazole'],
  fosamax: ['alendronate'],
  // Antibiotics
  augmentin: ['amoxicillin', 'clavulanate'],
  clavam: ['amoxicillin', 'clavulanate'],
  moxikind: ['amoxicillin', 'clavulanate'],
  bactrim: ['sulfamethoxazole', 'trimethoprim'],
  septra: ['sulfamethoxazole', 'trimethoprim'],
  // CNS / Respiratory
  benadryl: ['diphenhydramine'],
  xanax: ['alprazolam'],
  alprax: ['alprazolam'],
  ativan: ['lorazepam'],
  lyrica: ['pregabalin'],
  pregalin: ['pregabalin'],
  neurontin: ['gabapentin'],
  gabapin: ['gabapentin'],
  'theo-dur': ['theophylline'],
  deriphyllin: ['theophylline'],
};

export function normalizeDrugQueryKey(rawName: string): string {
  return rawName
    .trim()
    .toLowerCase()
    .replace(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|ug|g|gm|ml|iu|meq|%)\b/gi, ' ')
    .replace(/\b(?:tablet|tablets|tab|capsule|capsules|cap|syrup|injection|oral|sr|xr|er|cr|dr)\b/gi, ' ')
    // Strip salt counter-ions ONLY when preceded by another drug word (preserves "Calcium Carbonate", "Potassium Chloride", "Sodium Bicarbonate")
    .replace(/\b([a-z]{3,})\s+(?:hcl|hydrochloride|sodium|calcium|potassium|magnesium)\b/gi, '$1')
    .replace(/\s+/g, ' ')
    .trim() || rawName.trim().toLowerCase();
}

export function resolveLocalBrandAliases(rawName: string): string[] {
  const lower = rawName.trim().toLowerCase();
  const key = normalizeDrugQueryKey(rawName);
  const found = new Set<string>();

  for (const [brand, generics] of Object.entries(LOCAL_BRAND_ALIASES)) {
    const re = new RegExp(`(^|[\\s/(,-])${brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([\\s/),.-]|\\d|$)`, 'i');
    if (re.test(lower) || re.test(key)) {
      for (const g of generics) found.add(g);
    }
  }
  return Array.from(found);
}

async function defaultExternalJsonFetcher(url: string): Promise<unknown> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(EXTERNAL_TIMEOUT_MS) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function cleanLabelField(arr?: string[], maxLen = 3500): string | null {
  if (!arr || arr.length === 0) return null;
  const joined = arr.join(' ').replace(/\s+/g, ' ').trim();
  return joined ? joined.slice(0, maxLen) : null;
}

function parseGenericList(values?: string[]): string[] {
  if (!values || values.length === 0) return [];
  const out = new Set<string>();
  for (const v of values) {
    for (const part of v.split(/[,;/+]| and /i)) {
      const cleaned = part
        .trim()
        .toLowerCase()
        // Only strip trailing salt counter-ions after a base drug name, preserving leading minerals like "potassium chloride"
        .replace(/\b([a-z]{3,})\s+(?:hydrochloride|sodium|potassium|calcium|magnesium|maleate|tartrate|besylate|succinate|fumarate|mesylate|dihydrate|monohydrate)\b/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
      if (cleaned.length >= 3) out.add(cleaned);
    }
  }
  return Array.from(out);
}

function sanitizeFdaTerm(term: string): string {
  return term.replace(/["\\+()[\]{}:^~*?]/g, ' ').replace(/\s+/g, ' ').trim();
}

export class RxNormOpenFdaProvider implements PharmacologyProvider {
  readonly name = 'rxnorm_openfda';
  private readonly fetcher: ExternalJsonFetcher;
  private readonly allowExternalCalls: boolean;

  constructor(options?: { fetcher?: ExternalJsonFetcher; allowExternalCalls?: boolean }) {
    this.fetcher = options?.fetcher ?? defaultExternalJsonFetcher;
    // Skip live internet requests during unit/integration tests unless explicitly enabled or custom fetcher injected
    this.allowExternalCalls =
      options?.allowExternalCalls ??
      (options?.fetcher != null || (process.env.NODE_ENV !== 'test' && process.env.DISABLE_EXTERNAL_PHARMACOLOGY !== 'true'));
  }

  async lookupDrug(rawName: string): Promise<NormalizedDrugInfo> {
    const trimmed = rawName.trim();
    const queryKey = normalizeDrugQueryKey(trimmed);
    const localGenerics = resolveLocalBrandAliases(trimmed);

    // 1. Check Postgres drug_catalog_cache first
    try {
      const db = getDb();
      const [cached] = await db
        .select()
        .from(drugCatalogCache)
        .where(eq(drugCatalogCache.queryKey, queryKey))
        .limit(1);

      if (
        cached &&
        cached.expiresAt > new Date() &&
        !(this.allowExternalCalls && cached.source === 'local_alias')
      ) {
        const merged = Array.from(new Set([...localGenerics, ...(cached.genericIngredients ?? [])]));
        return {
          query: trimmed,
          displayName: cached.displayName,
          rxcui: cached.rxcui,
          genericIngredients: merged,
          drugInteractionsText: cached.drugInteractionsText,
          contraindicationsText: cached.contraindicationsText,
          boxedWarningText: cached.boxedWarningText,
          source: cached.source,
          fromCache: true,
        };
      }
    } catch {
      // Cache lookup is best-effort; fall through cleanly
    }

    let rxcui: string | null = null;
    const rxGenerics: string[] = [];
    let fdaGenerics: string[] = [];
    let displayName = trimmed;
    let drugInteractionsText: string | null = null;
    let contraindicationsText: string | null = null;
    let boxedWarningText: string | null = null;
    const sources: string[] = [];

    if (localGenerics.length > 0) sources.push('local_alias');

    if (this.allowExternalCalls && queryKey.length >= 2) {
      const safeQuery = sanitizeFdaTerm(queryKey);
      const safeGeneric = sanitizeFdaTerm(localGenerics[0] ?? queryKey);
      const fdaUrl = `https://api.fda.gov/drug/label.json?search=(openfda.brand_name:"${encodeURIComponent(safeQuery)}"+OR+openfda.generic_name:"${encodeURIComponent(safeGeneric)}")&limit=1`;
      const rxApproxUrl = `https://rxnav.nlm.nih.gov/REST/approximateTerm.json?term=${encodeURIComponent(safeQuery)}&maxEntries=1`;

      const [rxApproxRaw, fdaRaw] = await Promise.all([
        this.fetcher(rxApproxUrl),
        this.fetcher(fdaUrl),
      ]);

      // Parse RxNorm approximateTerm -> related IN (ingredients)
      const rxApprox = rxApproxRaw as {
        approximateGroup?: { candidate?: Array<{ rxcui?: string; name?: string }> };
      } | null;
      const topCandidate = rxApprox?.approximateGroup?.candidate?.[0];
      if (topCandidate?.rxcui) {
        rxcui = String(topCandidate.rxcui);
        const rxRelUrl = `https://rxnav.nlm.nih.gov/REST/rxcui/${encodeURIComponent(rxcui)}/related.json?tty=IN`;
        const rxRelRaw = (await this.fetcher(rxRelUrl)) as {
          relatedGroup?: {
            conceptGroup?: Array<{
              conceptProperties?: Array<{ name?: string; rxcui?: string }>;
            }>;
          };
        } | null;

        const groups = rxRelRaw?.relatedGroup?.conceptGroup ?? [];
        for (const g of groups) {
          for (const prop of g.conceptProperties ?? []) {
            if (prop.name) {
              rxGenerics.push(...parseGenericList([prop.name]));
            }
          }
        }
        if (rxGenerics.length > 0 || rxcui) sources.push('rxnorm');
      }

      // Parse OpenFDA drug label
      const fdaData = fdaRaw as {
        results?: Array<{
          openfda?: {
            generic_name?: string[];
            substance_name?: string[];
            brand_name?: string[];
            rxcui?: string[];
          };
          drug_interactions?: string[];
          contraindications?: string[];
          boxed_warning?: string[];
        }>;
      } | null;
      const fdaResult = fdaData?.results?.[0];
      if (fdaResult) {
        fdaGenerics = parseGenericList([
          ...(fdaResult.openfda?.generic_name ?? []),
          ...(fdaResult.openfda?.substance_name ?? []),
        ]);
        if (!rxcui && fdaResult.openfda?.rxcui?.[0]) {
          rxcui = fdaResult.openfda.rxcui[0];
        }
        if (fdaResult.openfda?.brand_name?.[0]) {
          displayName = fdaResult.openfda.brand_name[0];
        }
        drugInteractionsText = cleanLabelField(fdaResult.drug_interactions, 4000);
        contraindicationsText = cleanLabelField(fdaResult.contraindications, 2000);
        boxedWarningText = cleanLabelField(fdaResult.boxed_warning, 1500);
        sources.push('openfda');
      }
    }

    const genericIngredients = Array.from(new Set([...localGenerics, ...rxGenerics, ...fdaGenerics]));
    const source = sources.length > 0 ? sources.join('+') : 'raw_name';
    const hasExternalEnrichment = sources.includes('rxnorm') || sources.includes('openfda');

    // Only persist 30-day cache entries when external pharmacology sources actually returned data
    // (prevents transient timeouts/429s from poisoning cache with local_alias-only stubs for 30 days).
    if (hasExternalEnrichment && (genericIngredients.length > 0 || drugInteractionsText || contraindicationsText || boxedWarningText)) {
      try {
        const db = getDb();
        const expiresAt = new Date(Date.now() + CACHE_TTL_MS);
        await db
          .insert(drugCatalogCache)
          .values({
            queryKey,
            displayName,
            rxcui,
            genericIngredients,
            drugInteractionsText,
            contraindicationsText,
            boxedWarningText,
            source,
            expiresAt,
          })
          .onConflictDoUpdate({
            target: drugCatalogCache.queryKey,
            set: {
              displayName,
              rxcui,
              genericIngredients,
              drugInteractionsText,
              contraindicationsText,
              boxedWarningText,
              source,
              fetchedAt: new Date(),
              expiresAt,
            },
          });
      } catch {
        // Cache write is best-effort
      }
    }

    return {
      query: trimmed,
      displayName,
      rxcui,
      genericIngredients,
      drugInteractionsText,
      contraindicationsText,
      boxedWarningText,
      source,
      fromCache: false,
    };
  }
}

let activeProvider: PharmacologyProvider = new RxNormOpenFdaProvider();

export function getPharmacologyProvider(): PharmacologyProvider {
  return activeProvider;
}

export function setPharmacologyProvider(provider: PharmacologyProvider): void {
  activeProvider = provider;
}

export function resetPharmacologyProvider(): void {
  activeProvider = new RxNormOpenFdaProvider();
}
