/**
 * Georgia Vault read-only advisor access (Design item 3 — feasibility
 * verdict Nov 30, 2026; built Nov 30, 2026 on Ivy's go).
 *
 * The Vault is a static dataset (src/data/georgiaResources.ts) that already
 * ships inside the app bundle. This module injects ONLY the listings that
 * match the participant's detected urgent needs (needsTriage already names
 * the Vault category per need) and the resource categories named in their
 * current question into the advisor's session context.
 *
 * The flow is strictly one-way: public program listings INTO advisor
 * answers. No participant data flows anywhere new — the Vault is static,
 * has no writes and no per-user state.
 *
 * Guardrails (from the verdict):
 * - Matched categories only, with hard caps — never the whole file.
 * - Listing fields are carried verbatim, including each listing's
 *   dateLastVerified, so the advisor quotes rather than paraphrases and
 *   the participant can judge freshness.
 * - Eligibility and referral notes are presented as listed. Nothing here —
 *   and nothing in the advisor prompt — decides whether a participant
 *   qualifies; that determination belongs to the program.
 */
import { GEORGIA_CORRIDOR_RESOURCES } from '../data/georgiaResources';
import type { GeorgiaResourceItem } from '../types';
import type { DetectedNeed } from './needsTriage';

/** Hard caps so the injected block can never crowd out the session. */
const MAX_LISTINGS = 8;
const MAX_PER_CATEGORY = 5;

/**
 * Resource-category keywords matched against the participant's current
 * question. Deliberately specific phrases (not bare words like "job") so
 * ordinary resume/interview questions do not drag in whole categories.
 */
const CATEGORY_KEYWORDS: { category: string; keywords: string[] }[] = [
  {
    category: 'Housing & Support',
    keywords: [
      'shelter', 'housing', 'homeless', 'place to stay', 'place to sleep',
      'transitional housing', 'bed tonight', 'eviction', 'evicted',
    ],
  },
  {
    category: 'Food Assistance',
    keywords: [
      'food bank', 'food pantry', 'food stamps', 'snap benefits', 'need food',
      'something to eat', 'groceries', 'hungry', 'meal program',
    ],
  },
  {
    category: 'Vital Records & DDS',
    keywords: [
      'birth certificate', 'state id', 'state identification', ' dds ',
      "driver's license", 'drivers license', 'driver license',
      'social security card', 'vital records', 'replace my id', 'get an id',
      'get my id',
    ],
  },
  {
    category: 'Transit & Mobility',
    keywords: [
      'marta', 'bus pass', 'breeze card', 'public transit', 'bus route',
      'ride to work', 'transportation help', 'get to work',
    ],
  },
  {
    category: 'Second Chance Banking',
    keywords: [
      'bank account', 'checking account', 'second chance banking',
      'open an account', 'direct deposit',
    ],
  },
  {
    category: 'Employment & Job Placement',
    keywords: [
      'job placement', 'staffing agency', 'who is hiring', 'who hires',
      'second chance jobs', 'employers that hire', 'felony friendly jobs',
      'felony-friendly jobs',
    ],
  },
  {
    category: 'Healthcare',
    keywords: [
      'clinic', 'doctor', 'medical care', 'healthcare', 'health care',
      'dental', 'mental health', 'medicaid', 'prescription',
      'health insurance',
    ],
  },
  {
    category: 'Legal Aid',
    keywords: [
      'legal aid', 'lawyer', 'attorney', 'expungement', 'record restriction',
      'restrict my record', 'court help', 'legal help',
    ],
  },
  {
    category: 'Apprenticeships & Trades',
    keywords: [
      'apprenticeship', 'trade school', 'cdl training', 'training program',
      'certification program',
    ],
  },
];

/** Vault categories named by the participant's current question text. */
export function matchVaultCategoriesFromText(text: string): string[] {
  if (!text || !text.trim()) return [];
  const lower = ` ${text.toLowerCase()} `;
  const matched: string[] = [];
  for (const entry of CATEGORY_KEYWORDS) {
    if (entry.keywords.some((k) => lower.includes(k))) matched.push(entry.category);
  }
  return matched;
}

/**
 * Categories to inject, in order: the detected needs' categories first
 * (needs arrive urgency-ordered), then any categories the current question
 * names. Deduped.
 */
export function selectVaultCategories(needs: DetectedNeed[], questionText: string): string[] {
  const ordered: string[] = [];
  for (const need of needs) {
    if (!ordered.includes(need.vaultCategory)) ordered.push(need.vaultCategory);
  }
  for (const category of matchVaultCategoriesFromText(questionText)) {
    if (!ordered.includes(category)) ordered.push(category);
  }
  return ordered;
}

/** Listings for the selected categories, capped. */
export function selectVaultListings(needs: DetectedNeed[], questionText: string): GeorgiaResourceItem[] {
  const selected: GeorgiaResourceItem[] = [];
  for (const category of selectVaultCategories(needs, questionText)) {
    const inCategory = GEORGIA_CORRIDOR_RESOURCES.filter((r) => r.category === category);
    for (const item of inCategory.slice(0, MAX_PER_CATEGORY)) {
      if (selected.length >= MAX_LISTINGS) return selected;
      selected.push(item);
    }
  }
  return selected;
}

/** One listing, fields verbatim as they appear in the Vault. */
function formatListing(item: GeorgiaResourceItem): string {
  const lines: string[] = [`- ${item.name} [${item.category} — ${item.corridor}]`];
  if (item.address) lines.push(`  Address: ${item.address}`);
  if (item.contact) lines.push(`  Contact: ${item.contact}`);
  if (item.directUrl) lines.push(`  Website: ${item.directUrl}`);
  if (item.hoursOfOperation) lines.push(`  Hours (as listed): ${item.hoursOfOperation}`);
  if (item.cost) lines.push(`  Cost (as listed): ${item.cost}`);
  if (item.eligibility) lines.push(`  Eligibility (as listed): ${item.eligibility}`);
  if (item.referralRequirements) lines.push(`  Referral requirements (as listed): ${item.referralRequirements}`);
  if (item.transportationAccess) lines.push(`  Getting there (as listed): ${item.transportationAccess}`);
  lines.push(`  Notes (as listed): ${item.notes}`);
  lines.push(
    item.dateLastVerified
      ? `  Listing last verified: ${item.dateLastVerified}`
      : '  Listing last verified: not recorded in the Vault — treat these details as unverified and say so.'
  );
  return lines.join('\n');
}

/**
 * The Vault block injected into the advisor's session context. When nothing
 * matches, it still returns a block — one that tells the advisor plainly it
 * has no listing in front of it, so it points to the Vault screen instead of
 * filling the gap from general knowledge.
 */
export function formatVaultListingsForContext(needs: DetectedNeed[], questionText: string): string {
  const listings = selectVaultListings(needs, questionText);
  if (listings.length === 0) {
    return [
      'GEORGIA VAULT LISTINGS: No Vault listings were matched to this participant\'s detected needs or current question.',
      'If they ask about a specific local resource, do NOT supply program details from general knowledge — say plainly that you don\'t have that listing in front of you and point them to the Georgia Resource Vault screen, where the full listings live.',
    ].join('\n');
  }
  return [
    'GEORGIA VAULT LISTINGS (read-only — matched to this participant\'s detected needs and current question; these are the ONLY specific local resources you may cite):',
    ...listings.map(formatListing),
    'RULES FOR THESE LISTINGS: quote details exactly as listed, including each listing\'s "Listing last verified" date when you give its details. Present eligibility and referral notes exactly as listed — NEVER tell the participant they qualify or do not qualify; that determination belongs to the program. If the participant asks about a resource that is not listed here, say you don\'t have that listing in front of you and point them to the Georgia Resource Vault screen.',
  ].join('\n');
}

/**
 * Compact one-line-per-listing rendering for surfaces that show listings
 * directly to the participant (the advisor's offline fallback). Returns ''
 * when nothing matches.
 */
export function formatVaultListingsForDisplay(needs: DetectedNeed[], questionText: string): string {
  const listings = selectVaultListings(needs, questionText);
  if (listings.length === 0) return '';
  return listings
    .map((item) => {
      const parts = [`**${item.name}**`];
      if (item.contact) parts.push(item.contact);
      if (item.address) parts.push(item.address);
      if (item.cost) parts.push(`Cost: ${item.cost}`);
      parts.push(item.dateLastVerified ? `listing verified ${item.dateLastVerified}` : 'listing not yet verified');
      return `* ${parts.join(' — ')}`;
    })
    .join('\n');
}
