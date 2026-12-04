import { TranslationResult } from '../types';

/**
 * Output hygiene for capability translations (Case 001 fix, Dec 4, 2026).
 *
 * Two defects from Ivy's first self-run:
 * 1. A literal "[add soft skill]" placeholder was rendered as one of her
 *    skills. The server prompt used to instruct the model to pad skill
 *    lists with "[add skill]" placeholders; that instruction is gone,
 *    and this filter strips any placeholder-only skill that still
 *    arrives (older saved results, other model paths).
 * 2. The translation targeted "Dietary Aide" work inside hospital
 *    systems. Georgia bars people with serious violent felony
 *    convictions from licensed-facility employment (O.C.G.A. 31-7-350
 *    to 31-7-358), and licensed healthcare facilities are the wrong
 *    default target for this tool's users generally. The gate below
 *    retargets healthcare-setting titles and drops pathway leads that
 *    point at licensed facilities, translating the same skills to
 *    non-healthcare settings instead. The server prompt carries the
 *    same rule for the model; this is the deterministic backstop.
 */

const PLACEHOLDER_ONLY = /^\s*\[.*\]\s*$/;
const BRACKET_FRAGMENT = /\s*\[[^\]]*\]\s*/g;

export function cleanSkillList(skills: unknown): string[] {
  if (!Array.isArray(skills)) return [];
  const out: string[] = [];
  for (const raw of skills) {
    if (typeof raw !== 'string') continue;
    if (PLACEHOLDER_ONLY.test(raw)) continue; // "[add soft skill]" and kin
    const cleaned = raw.replace(BRACKET_FRAGMENT, ' ').replace(/\s+/g, ' ').trim();
    if (cleaned) out.push(cleaned);
  }
  return out;
}

const HEALTHCARE_SETTING_TITLE =
  /\b(dietary|clinical|patient|hospital|nursing|medical|healthcare|health care|phlebotom|certified nursing|cna)\b/i;
const FOOD_SERVICE_SIGNAL =
  /\b(cook|kitchen|food|culinary|dining|dietary|meal|prep|cafeteria|tray)\b/i;
const LICENSED_FACILITY_LEAD =
  /\b(hospitals?|healthcare systems?|health systems?|healthcare support staffing|nursing homes?|assisted living|long[- ]term care|emory healthcare|atrium health|grady|piedmont healthcare|wellstar)\b/i;
const LICENSED_CLINICAL_CREDENTIAL =
  /\b(cna|phlebotomy|sterile processing|certified nursing|patient care technician)\b/i;

export function sanitizeTranslationResult<T extends TranslationResult>(result: T): T {
  if (!result || typeof result !== 'object') return result;
  const next: TranslationResult = {
    ...result,
    competencies: {
      hardSkills: cleanSkillList((result as any).competencies?.hardSkills),
      softSkills: cleanSkillList((result as any).competencies?.softSkills),
    },
  };

  // Setting gate: a healthcare-setting title is retargeted to the same
  // skills in a setting this tool's users can actually be hired into.
  if (typeof next.commercialTitle === 'string' && HEALTHCARE_SETTING_TITLE.test(next.commercialTitle)) {
    const signalText = `${next.rawExperience || ''} ${next.competencies.hardSkills.join(' ')}`;
    next.commercialTitle = FOOD_SERVICE_SIGNAL.test(signalText)
      ? 'Line Cook / High-Volume Food Service Production'
      : 'Facilities & Operations Specialist';
  }

  const gatePathway = (text: string): string =>
    text
      .split(/\s*\|\s*/)
      .map((part) =>
        part
          // Split on sentence ends AND on ", and" joins: models routinely
          // weld a licensed-facility lead and a good training lead into
          // one sentence, and only the facility clause should be cut.
          .split(/(?<=[.!?])\s+|,\s+and\s+/i)
          .filter((sentence) => {
            // A sentence WARNING against licensed facilities is kept —
            // only recommendations pointing at them are dropped.
            if (/\b(not a (default )?target|hiring bars?|state bars?|do not apply|never target)\b/i.test(sentence)) {
              return true;
            }
            if (LICENSED_FACILITY_LEAD.test(sentence) && /\b(departments?|openings?|hiring|jobs?|employ\w*|work|placements?)\b/i.test(sentence)) {
              return false;
            }
            if (LICENSED_CLINICAL_CREDENTIAL.test(sentence) && /\b(certif|grant|program|course|training)\b/i.test(sentence)) {
              return false;
            }
            return true;
          })
          .join(' ')
          .trim()
          .replace(/^[a-z]/, (c) => c.toUpperCase())
      )
      .filter(Boolean)
      .join(' | ');

  if (next.secondaryDomain) {
    const sd = { ...next.secondaryDomain };
    sd.hardSkills = cleanSkillList(sd.hardSkills);
    if (HEALTHCARE_SETTING_TITLE.test(sd.commercialTitle)) {
      sd.commercialTitle = FOOD_SERVICE_SIGNAL.test(sd.hardSkills.join(' '))
        ? 'Line Cook / High-Volume Food Service Production'
        : 'Facilities & Operations Specialist';
    }
    sd.gaPathways = (sd.gaPathways || [])
      .map((p) => gatePathway(p))
      .filter((p) => p.length > 0);
    next.secondaryDomain = sd;
  }

  if (typeof (next as any).gaPathway === 'string') {
    (next as any).gaPathway = gatePathway((next as any).gaPathway);
  }
  if (Array.isArray((next as any).gaPathways)) {
    (next as any).gaPathways = ((next as any).gaPathways as string[])
      .map((p) => (typeof p === 'string' ? gatePathway(p) : p))
      .filter((p) => typeof p !== 'string' || p.length > 0);
  }

  return next as T;
}
