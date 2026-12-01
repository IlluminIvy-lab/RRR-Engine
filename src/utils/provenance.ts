import {
  FullApplicationPackage,
  LineProvenance,
  ResumeLine,
  ResumeRole,
} from '../types';

/**
 * Provenance helpers for the resume-fabrication fix.
 *
 * Centralizes: blank placeholders, normalization of packages saved under the
 * old shape (bullets: string[], no provenance fields), review-flag extraction,
 * and immutable updaters used by the review checkpoint in ResumeBuilderView.
 */

export const AI_DRAFT_TAG = 'AI draft';
export const MISSING_PLACEHOLDER_ORG = '[Add employer name]';
export const MISSING_PLACEHOLDER_DATES = '[Add dates]';
export const MISSING_PLACEHOLDER_PHONE = '[Add phone]';
export const MISSING_PLACEHOLDER_EMAIL = '[Add email]';

export function makeLine(text: string, provenance: LineProvenance): ResumeLine {
  return { text, provenance };
}

/** True when a line was not supplied/confirmed by the user. */
export function needsReview(line: ResumeLine): boolean {
  return line.provenance !== 'user_provided';
}

/** Normalize a value from an old-shape package (string bullets, missing provenance). */
export function normalizeLine(raw: unknown): ResumeLine {
  if (typeof raw === 'string') {
    // Old shape: strings were generated content, never user-typed facts.
    return { text: raw, provenance: 'ai_inferred' };
  }
  if (raw && typeof raw === 'object') {
    const r = raw as { text?: unknown; provenance?: unknown };
    const provenance: LineProvenance =
      r.provenance === 'user_provided' || r.provenance === 'missing'
        ? r.provenance
        : 'ai_inferred';
    return {
      text: typeof r.text === 'string' ? r.text : '',
      provenance,
    };
  }
  return { text: '', provenance: 'missing' };
}

function prov(raw: unknown): LineProvenance {
  return raw === 'user_provided' || raw === 'missing' ? raw : 'ai_inferred';
}

export function normalizeRole(raw: any): ResumeRole {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    roleTitle: typeof r.roleTitle === 'string' ? r.roleTitle : '',
    roleTitleProvenance: prov(r.roleTitleProvenance),
    organization: typeof r.organization === 'string' ? r.organization : '',
    organizationProvenance: r.organization ? prov(r.organizationProvenance) : 'missing',
    location: typeof r.location === 'string' ? r.location : '',
    locationProvenance: r.location ? prov(r.locationProvenance) : 'missing',
    dateRange: typeof r.dateRange === 'string' ? r.dateRange : '',
    dateRangeProvenance: r.dateRange ? prov(r.dateRangeProvenance) : 'missing',
    bullets: Array.isArray(r.bullets) ? r.bullets.map(normalizeLine) : [],
  };
}

/** Upgrade a package saved under the old (pre-provenance) shape. Safe to run on new packages too. */
export function normalizePackage(raw: any): FullApplicationPackage {
  return sanitizeCoverLetterText(normalizePackageShape(raw));
}

function normalizePackageShape(raw: any): FullApplicationPackage {
  const p = raw && typeof raw === 'object' ? raw : {};
  const c = p.candidate && typeof p.candidate === 'object' ? p.candidate : {};
  const r = p.resume && typeof p.resume === 'object' ? p.resume : {};
  const cl = p.coverLetter && typeof p.coverLetter === 'object' ? p.coverLetter : {};
  return {
    id: typeof p.id === 'string' ? p.id : `pkg-${Date.now()}`,
    targetJobTitle: typeof p.targetJobTitle === 'string' ? p.targetJobTitle : '',
    industryOrSector: p.industryOrSector || 'General Operations',
    candidate: {
      fullName: typeof c.fullName === 'string' ? c.fullName : '',
      cityStateZip: typeof c.cityStateZip === 'string' ? c.cityStateZip : '',
      phone: typeof c.phone === 'string' ? c.phone : '',
      email: typeof c.email === 'string' ? c.email : '',
      phoneProvenance: c.phone ? prov(c.phoneProvenance) : 'missing',
      emailProvenance: c.email ? prov(c.emailProvenance) : 'missing',
      linkedinOrPortfolio: typeof c.linkedinOrPortfolio === 'string' ? c.linkedinOrPortfolio : undefined,
    },
    resume: {
      targetTitle: typeof r.targetTitle === 'string' ? r.targetTitle : '',
      summary: typeof r.summary === 'string' ? r.summary : '',
      summaryProvenance: r.summary ? prov(r.summaryProvenance) : 'missing',
      competenciesGrid: Array.isArray(r.competenciesGrid) ? r.competenciesGrid : [],
      professionalExperience: Array.isArray(r.professionalExperience)
        ? r.professionalExperience.map(normalizeRole)
        : [],
      certificationsAndTraining: Array.isArray(r.certificationsAndTraining)
        ? r.certificationsAndTraining.map(normalizeLine)
        : [],
      educationAndHopeGrants: Array.isArray(r.educationAndHopeGrants)
        ? r.educationAndHopeGrants.map(normalizeLine)
        : [],
    },
    coverLetter: {
      hiringManagerOrDepartment: typeof cl.hiringManagerOrDepartment === 'string' ? cl.hiringManagerOrDepartment : '',
      targetCompanyOrHospital: typeof cl.targetCompanyOrHospital === 'string' ? cl.targetCompanyOrHospital : '',
      targetRoleTitle: typeof cl.targetRoleTitle === 'string' ? cl.targetRoleTitle : '',
      companyAddressOrCorridor: typeof cl.companyAddressOrCorridor === 'string' ? cl.companyAddressOrCorridor : '',
      openingParagraph: typeof cl.openingParagraph === 'string' ? cl.openingParagraph : '',
      bodyParagraph: typeof cl.bodyParagraph === 'string' ? cl.bodyParagraph : '',
      closingParagraph: typeof cl.closingParagraph === 'string' ? cl.closingParagraph : '',
      signOff: typeof cl.signOff === 'string' ? cl.signOff : '',
      paragraphsProvenance:
        cl.openingParagraph || cl.bodyParagraph || cl.closingParagraph
          ? prov(cl.paragraphsProvenance)
          : 'missing',
    },
    createdAt: typeof p.createdAt === 'string' ? p.createdAt : new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Review flags — everything the checkpoint must surface before export.
// ---------------------------------------------------------------------------

export interface ReviewFlag {
  id: string;
  /** 'missing' = blank field the user should fill; 'inferred' = AI draft to confirm/edit/remove */
  kind: 'missing' | 'inferred';
  section: string;
  label: string;
  roleIndex?: number;
  lineIndex?: number;
  field?: 'organization' | 'dateRange' | 'phone' | 'email';
  lineSection?: 'bullets' | 'certifications' | 'education';
  /** Derived-text targets (summary / cover letter paragraphs) — reviewed as
   *  whole texts rather than lines (fix 2026-11-30). */
  textTarget?: 'summary' | 'coverOpening' | 'coverBody' | 'coverClosing';
  currentText: string;
}

/** Every blank or AI-drafted item in the package, in review order. */
export function getReviewFlags(pkg: FullApplicationPackage): ReviewFlag[] {
  const flags: ReviewFlag[] = [];

  if (!pkg.candidate.phone.trim()) {
    flags.push({ id: 'phone', kind: 'missing', section: 'Contact', label: 'Phone number', field: 'phone', currentText: '' });
  }
  if (!pkg.candidate.email.trim()) {
    flags.push({ id: 'email', kind: 'missing', section: 'Contact', label: 'Email address', field: 'email', currentText: '' });
  }

  // Derived texts are review items too (fix 2026-11-30): the summary and
  // cover letter restate the resume's claims, so until the participant
  // confirms or edits them they hold the export gate like any AI draft.
  if (pkg.resume.summary.trim() && pkg.resume.summaryProvenance !== 'user_provided') {
    flags.push({
      id: 'summary', kind: 'inferred', section: 'Summary',
      label: 'Professional summary', textTarget: 'summary', currentText: pkg.resume.summary,
    });
  }
  if (pkg.coverLetter.paragraphsProvenance !== 'user_provided') {
    (
      [
        ['coverOpening', 'Cover letter — opening paragraph', pkg.coverLetter.openingParagraph],
        ['coverBody', 'Cover letter — body paragraph', pkg.coverLetter.bodyParagraph],
        ['coverClosing', 'Cover letter — closing paragraph', pkg.coverLetter.closingParagraph],
      ] as const
    ).forEach(([target, label, text]) => {
      if (text.trim()) {
        flags.push({ id: target, kind: 'inferred', section: 'Cover Letter', label, textTarget: target, currentText: text });
      }
    });
  }

  pkg.resume.professionalExperience.forEach((role, roleIndex) => {
    const roleLabel = role.roleTitle || `Role ${roleIndex + 1}`;
    if (!role.organization.trim()) {
      flags.push({
        id: `role-${roleIndex}-org`, kind: 'missing', section: 'Experience',
        label: `Employer name — ${roleLabel}`, field: 'organization', roleIndex, currentText: '',
      });
    }
    if (!role.dateRange.trim()) {
      flags.push({
        id: `role-${roleIndex}-dates`, kind: 'missing', section: 'Experience',
        label: `Dates worked — ${roleLabel}`, field: 'dateRange', roleIndex, currentText: '',
      });
    }
    role.bullets.forEach((b, lineIndex) => {
      if (needsReview(b)) {
        flags.push({
          id: `bullet-${roleIndex}-${lineIndex}`, kind: 'inferred', section: 'Experience',
          label: `Bullet ${lineIndex + 1} — ${roleLabel}`, roleIndex, lineIndex,
          lineSection: 'bullets', currentText: b.text,
        });
      }
    });
  });

  pkg.resume.certificationsAndTraining.forEach((c, lineIndex) => {
    if (needsReview(c)) {
      flags.push({
        id: `cert-${lineIndex}`, kind: 'inferred', section: 'Certifications',
        label: `Certification ${lineIndex + 1}`, lineIndex, lineSection: 'certifications', currentText: c.text,
      });
    }
  });

  pkg.resume.educationAndHopeGrants.forEach((e, lineIndex) => {
    if (needsReview(e)) {
      flags.push({
        id: `edu-${lineIndex}`, kind: 'inferred', section: 'Education',
        label: `Education entry ${lineIndex + 1}`, lineIndex, lineSection: 'education', currentText: e.text,
      });
    }
  });

  return flags;
}

export function countUnresolved(pkg: FullApplicationPackage): number {
  return getReviewFlags(pkg).length;
}

// ---------------------------------------------------------------------------
// Immutable updaters (each returns a new package; filling a blank or editing
// a line marks it user_provided).
// ---------------------------------------------------------------------------

function clone(pkg: FullApplicationPackage): FullApplicationPackage {
  return JSON.parse(JSON.stringify(pkg));
}

export function setRoleField(
  pkg: FullApplicationPackage,
  roleIndex: number,
  field: 'organization' | 'dateRange',
  value: string
): FullApplicationPackage {
  const next = clone(pkg);
  const role = next.resume.professionalExperience[roleIndex];
  if (!role) return next;
  const v = value.trim();
  role[field] = v;
  role[field === 'organization' ? 'organizationProvenance' : 'dateRangeProvenance'] =
    v ? 'user_provided' : 'missing';
  return next;
}

export function setContactField(
  pkg: FullApplicationPackage,
  field: 'phone' | 'email',
  value: string
): FullApplicationPackage {
  const next = clone(pkg);
  const v = value.trim();
  next.candidate[field] = v;
  next.candidate[field === 'phone' ? 'phoneProvenance' : 'emailProvenance'] =
    v ? 'user_provided' : 'missing';
  return next;
}

export function setCoverField(
  pkg: FullApplicationPackage,
  field: 'targetCompanyOrHospital' | 'hiringManagerOrDepartment',
  value: string
): FullApplicationPackage {
  const next = clone(pkg);
  next.coverLetter[field] = value.trim();
  return next;
}

type LineSection = 'bullets' | 'certifications' | 'education';

function getLineList(pkg: FullApplicationPackage, section: LineSection, roleIndex: number): ResumeLine[] {
  if (section === 'bullets') return pkg.resume.professionalExperience[roleIndex]?.bullets ?? [];
  if (section === 'certifications') return pkg.resume.certificationsAndTraining;
  return pkg.resume.educationAndHopeGrants;
}

export function updateLineText(
  pkg: FullApplicationPackage,
  section: LineSection,
  roleIndex: number,
  lineIndex: number,
  value: string
): FullApplicationPackage {
  const next = clone(pkg);
  const list = getLineList(next, section, roleIndex);
  const line = list[lineIndex];
  if (!line) return next;
  line.text = value;
  if (value.trim()) line.provenance = 'user_provided';
  return next;
}

export function confirmLine(
  pkg: FullApplicationPackage,
  section: LineSection,
  roleIndex: number,
  lineIndex: number
): FullApplicationPackage {
  const next = clone(pkg);
  const line = getLineList(next, section, roleIndex)[lineIndex];
  if (line && line.text.trim()) line.provenance = 'user_provided';
  return next;
}

export function removeLine(
  pkg: FullApplicationPackage,
  section: LineSection,
  roleIndex: number,
  lineIndex: number
): FullApplicationPackage {
  const next = clone(pkg);
  if (section === 'bullets') {
    const role = next.resume.professionalExperience[roleIndex];
    if (role) role.bullets = role.bullets.filter((_, i) => i !== lineIndex);
  } else if (section === 'certifications') {
    next.resume.certificationsAndTraining = next.resume.certificationsAndTraining.filter((_, i) => i !== lineIndex);
  } else {
    next.resume.educationAndHopeGrants = next.resume.educationAndHopeGrants.filter((_, i) => i !== lineIndex);
  }
  return next;
}

export function addLine(
  pkg: FullApplicationPackage,
  section: 'certifications' | 'education',
  text: string
): FullApplicationPackage {
  const next = clone(pkg);
  const line = makeLine(text.trim(), 'user_provided');
  if (!line.text) return next;
  if (section === 'certifications') next.resume.certificationsAndTraining.push(line);
  else next.resume.educationAndHopeGrants.push(line);
  return next;
}

export function setSummaryText(pkg: FullApplicationPackage, value: string): FullApplicationPackage {
  const next = clone(pkg);
  next.resume.summary = value;
  if (value.trim()) next.resume.summaryProvenance = 'user_provided';
  return next;
}

export function confirmSummary(pkg: FullApplicationPackage): FullApplicationPackage {
  const next = clone(pkg);
  if (next.resume.summary.trim()) next.resume.summaryProvenance = 'user_provided';
  return next;
}

export function setCoverParagraphText(
  pkg: FullApplicationPackage,
  field: 'openingParagraph' | 'bodyParagraph' | 'closingParagraph',
  value: string
): FullApplicationPackage {
  const next = clone(pkg);
  next.coverLetter[field] = value;
  if (value.trim()) next.coverLetter.paragraphsProvenance = 'user_provided';
  return next;
}

export function confirmCoverLetter(pkg: FullApplicationPackage): FullApplicationPackage {
  const next = clone(pkg);
  next.coverLetter.paragraphsProvenance = 'user_provided';
  return next;
}

// ---------------------------------------------------------------------------
// Cover letter artifact cleanup (fix 2026-11-30): every renderer (view,
// Markdown, PDF, DOCX) adds its own "Dear …," salutation and its own
// sign-off + name. When the generated paragraph text ALSO carries a
// salutation or a signature block, the letter ships with duplicates.
// Strip them at ingestion and again at export so exactly one of each
// survives.
// ---------------------------------------------------------------------------

const SALUTATION_PREFIX = /^dear\s+[^,\n]{1,80},\s*/i;
const SIGN_OFF_LINE =
  /^(sincerely|respectfully|best regards|kind regards|warm regards|regards|thank you|thanks|with gratitude)[,]?\s*$/i;

export function stripEmbeddedSalutation(paragraph: string): string {
  let text = (paragraph || '').trim();
  if (/^dear\s+[^,\n]{1,80},?$/.test(text)) return '';
  // Salutation on its own line at the top of the paragraph.
  text = text.replace(/^dear\s+[^\n]{1,80},?\s*\n+/, '');
  // Salutation inline at the start: "Dear Hiring Manager, I am writing…"
  if (text.length > 90 && SALUTATION_PREFIX.test(text)) {
    text = text.replace(SALUTATION_PREFIX, '');
    text = text.charAt(0).toUpperCase() + text.slice(1);
  }
  return text.trim();
}

export function stripEmbeddedSignature(paragraph: string, candidateName: string): string {
  const name = (candidateName || '').trim();
  const lines = (paragraph || '').split('\n');
  const dropTrailingBlanks = () => {
    while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
  };
  dropTrailingBlanks();
  if (name && lines.length > 0 && lines[lines.length - 1].trim().toLowerCase() === name.toLowerCase()) {
    lines.pop();
    dropTrailingBlanks();
  }
  if (lines.length > 0 && SIGN_OFF_LINE.test(lines[lines.length - 1].trim())) {
    lines.pop();
    dropTrailingBlanks();
    if (name && lines.length > 0 && lines[lines.length - 1].trim().toLowerCase() === name.toLowerCase()) {
      lines.pop();
      dropTrailingBlanks();
    }
  }
  let text = lines.join('\n').trim();
  // Single-line tail: "…consideration. Sincerely, Jane Doe"
  if (name) {
    const nameEsc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text
      .replace(new RegExp(`\\s*(sincerely|respectfully|best regards|kind regards|warm regards|regards)[,]?\\s+${nameEsc}\\s*$`, 'i'), '')
      .trim();
  }
  return text;
}

export function normalizeSignOff(signOff: string, candidateName: string): string {
  const firstLine =
    (signOff || '')
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length > 0) || 'Respectfully,';
  // A sign-off is a closing phrase only — never the candidate's name (the
  // renderer prints the name beneath it).
  if (candidateName && firstLine.toLowerCase() === candidateName.trim().toLowerCase()) {
    return 'Respectfully,';
  }
  return firstLine.endsWith(',') ? firstLine : `${firstLine},`;
}

/** Copy of the package whose cover letter renders exactly one salutation
 *  and one signature. Idempotent — safe to apply at every boundary. */
export function sanitizeCoverLetterText(pkg: FullApplicationPackage): FullApplicationPackage {
  const next = clone(pkg);
  const cl = next.coverLetter;
  const name = next.candidate.fullName || '';
  cl.openingParagraph = stripEmbeddedSalutation(cl.openingParagraph || '');
  cl.bodyParagraph = stripEmbeddedSalutation(cl.bodyParagraph || '');
  cl.closingParagraph = stripEmbeddedSignature(stripEmbeddedSalutation(cl.closingParagraph || ''), name);
  cl.signOff = normalizeSignOff(cl.signOff || '', name);
  return next;
}

// ---------------------------------------------------------------------------
// Verification propagation (fix 2026-11-30): when the participant corrects
// or removes a resume line at the checkpoint, the same claim must not
// survive in the derived texts — the professional summary and the cover
// letter. Deterministic sentence-level purge: a sentence in a derived text
// that restates the corrected/removed claim (containment either way, or
// >=80% word overlap, on normalized text) is dropped. Thresholds are
// conservative so generic sentences are not collateral damage.
// ---------------------------------------------------------------------------

function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function sentenceRestatesClaim(sentence: string, claim: string): boolean {
  const s = normalizeForMatch(sentence);
  const c = normalizeForMatch(claim);
  if (c.length < 12 || s.length === 0) return false;
  if (s.includes(c) || c.includes(s)) return true;
  const claimWords = new Set(c.split(' ').filter((w) => w.length > 2));
  if (claimWords.size < 4) return false;
  const sentenceWords = new Set(s.split(' '));
  let hits = 0;
  claimWords.forEach((w) => {
    if (sentenceWords.has(w)) hits += 1;
  });
  return hits / claimWords.size >= 0.8;
}

function purgeClaimFromParagraph(paragraph: string, claim: string): string {
  if (!paragraph || !claim.trim()) return paragraph;
  const sentences = paragraph.match(/[^.!?]+[.!?]+["']?|[^.!?]+$/g) || [paragraph];
  const kept = sentences.map((s) => s.trim()).filter((s) => s && !sentenceRestatesClaim(s, claim));
  return kept.join(' ');
}

/** Remove every derived-text restatement of a corrected/removed claim. */
export function propagateClaimRemoval(
  pkg: FullApplicationPackage,
  claimText: string
): FullApplicationPackage {
  if (!claimText || !claimText.trim()) return pkg;
  const next = clone(pkg);
  next.resume.summary = purgeClaimFromParagraph(next.resume.summary, claimText);
  next.coverLetter.openingParagraph = purgeClaimFromParagraph(next.coverLetter.openingParagraph, claimText);
  next.coverLetter.bodyParagraph = purgeClaimFromParagraph(next.coverLetter.bodyParagraph, claimText);
  next.coverLetter.closingParagraph = purgeClaimFromParagraph(next.coverLetter.closingParagraph, claimText);
  return next;
}

/** Export-safe display text for a possibly-blank field. */
export function displayOrPlaceholder(value: string, placeholder: string): string {
  return value.trim() ? value : placeholder;
}
