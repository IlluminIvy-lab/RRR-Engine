/**
 * Urgent-needs triage (Design ruling, Ivy — 2026-11-30, from the first
 * real-user evaluation).
 *
 * Ruling: the advisor triages automatically. Needs are recognized from the
 * participant's own words, kept updated without being prompted, and
 * organized by urgency and by what is specific to the user. The initial
 * flow must not lead with employment when urgent basic needs are present
 * and unaddressed.
 *
 * Detection is deliberately conservative: present-tense, first-person
 * crisis phrasings ("nowhere to sleep", "no food", "lost my id"), matched
 * against the participant's own text only. Every surface that consumes
 * this (console, advisor context, offline fallback) recomputes it from the
 * current session words on every interaction, so the picture updates
 * itself as the participant says more — nobody has to re-run anything.
 */

export type NeedCategory = 'housing' | 'food' | 'id_documents' | 'transportation' | 'money';

export interface DetectedNeed {
  category: NeedCategory;
  /** Plain-language statement of the need, for display and advisor context. */
  label: string;
  /** 1 = most urgent. Housing and food outrank everything else. */
  urgency: number;
  /** Georgia Resource Vault category carrying listings for this need. */
  vaultCategory: string;
  /** The exact phrase from the participant's words that matched. */
  signal: string;
}

interface NeedPatternSet {
  category: NeedCategory;
  label: string;
  urgency: number;
  vaultCategory: string;
  patterns: string[];
}

const NEED_PATTERN_SETS: NeedPatternSet[] = [
  {
    category: 'housing',
    label: 'Housing — somewhere safe to sleep',
    urgency: 1,
    vaultCategory: 'Housing & Support',
    patterns: [
      'nowhere to sleep', 'no place to sleep', 'sleeping in my car', 'sleeping in a car',
      'nowhere to stay', 'no place to stay', 'nowhere to live', 'no place to live',
      "i'm homeless", 'im homeless', 'i am homeless', 'need a shelter', 'in a shelter',
      'sleeping outside', 'on the street', 'couch surfing', 'got evicted', 'being evicted',
      'no housing', 'need housing', "don't have a place", 'dont have a place',
    ],
  },
  {
    category: 'food',
    label: 'Food — something to eat today',
    urgency: 2,
    vaultCategory: 'Food Assistance',
    patterns: [
      "haven't eaten", 'havent eaten', 'have not eaten', 'no food', 'nothing to eat',
      'need food', 'food stamps', 'food bank', 'food pantry', "can't afford food",
      'cant afford food', 'going hungry',
    ],
  },
  {
    category: 'id_documents',
    label: 'ID & documents — state ID, birth certificate, Social Security card',
    urgency: 3,
    vaultCategory: 'Vital Records & DDS',
    patterns: [
      'no id', "don't have an id", 'dont have an id', 'no state id', 'lost my id',
      'need an id', 'need id', 'no documents', 'no birth certificate',
      'lost my birth certificate', 'no social security card', 'need a social security card',
      'no paperwork',
    ],
  },
  {
    category: 'transportation',
    label: 'Transportation — a way to get to work and appointments',
    urgency: 4,
    vaultCategory: 'Transit & Mobility',
    patterns: [
      'no transportation', 'no car', "don't have a car", 'dont have a car', 'no ride',
      "can't get there", 'cant get there', 'no way to get', 'no bus pass',
      'need a ride', 'need transportation',
    ],
  },
  {
    category: 'money',
    label: 'Money & banking — cash on hand and an account for pay',
    urgency: 5,
    vaultCategory: 'Second Chance Banking',
    patterns: [
      'no money', "don't have any money", 'dont have any money', 'no bank account',
      'need a bank account', 'completely broke', 'no income',
    ],
  },
];

/** Detect urgent basic needs in one block of the participant's own words. */
export function detectUrgentNeeds(text: string): DetectedNeed[] {
  if (!text || !text.trim()) return [];
  const lower = ` ${text.toLowerCase()} `;
  const found: DetectedNeed[] = [];
  for (const set of NEED_PATTERN_SETS) {
    const hit = set.patterns.find((p) => lower.includes(p));
    if (hit) {
      found.push({
        category: set.category,
        label: set.label,
        urgency: set.urgency,
        vaultCategory: set.vaultCategory,
        signal: hit,
      });
    }
  }
  return found.sort((a, b) => a.urgency - b.urgency);
}

/** Merge detections from several texts (own words + conversation), deduped
 *  by category and ordered by urgency. First signal wins per category. */
export function mergeNeeds(...lists: DetectedNeed[][]): DetectedNeed[] {
  const byCategory = new Map<NeedCategory, DetectedNeed>();
  for (const list of lists) {
    for (const need of list) {
      if (!byCategory.has(need.category)) byCategory.set(need.category, need);
    }
  }
  return [...byCategory.values()].sort((a, b) => a.urgency - b.urgency);
}

/** The triage block injected into the advisor's session context. */
export function formatNeedsForContext(needs: DetectedNeed[]): string {
  if (needs.length === 0) {
    return 'URGENT NEEDS TRIAGE: No urgent basic needs detected in the participant\'s own words so far.';
  }
  const lines = needs.map(
    (n, i) => `${i + 1}. ${n.label} (their words: "${n.signal}") — next step lives in the Georgia Vault "${n.vaultCategory}" listings and Mode 4 sequencing.`
  );
  return [
    'URGENT NEEDS TRIAGE (auto-detected from the participant\'s own words, most urgent first — this block is rebuilt on every message, so it is always current):',
    ...lines,
    'TRIAGE RULE: address the most urgent need above FIRST, with its concrete next step, before employment topics. Never lead with job search while an urgent basic need here is unaddressed.',
  ].join('\n');
}

/** The console's needs-first response when a first message signals crisis. */
export function buildTriageMessage(needs: DetectedNeed[]): string {
  const list = needs.map((n) => `• ${n.label}`).join('\n');
  const vaultLines = needs
    .map((n) => `• Georgia Resource Vault → "${n.vaultCategory}" — listings with phone numbers and addresses.`)
    .join('\n');
  return `Before jobs — let's deal with the urgent basics first.

From what you just wrote, these need attention before any job search:
${list}

Where to go from here:
${vaultLines}
• Mode 4 Decision Tree — sequences the first steps (IDs, housing, transit, banking) so nothing falls through.
• Dial 2-1-1 from any phone for same-night shelter and food referrals anywhere in Georgia.

The work tools stay ready whenever you are — type your experience any time and I'll translate it, or say "build resume". Nothing about the job side outranks a place to sleep tonight.`;
}
