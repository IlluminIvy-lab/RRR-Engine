// Profile export / import file (Dec 4, 2026 — build step 2, Case 001
// transfer route, Option B: a case is entered once, saved to a file, and
// the file is loaded on the person's own device).
//
// The file is ONE JSON document holding a whole profile in the exact
// shape the profile system already uses (CloudProfile contents):
// display name, assessment answers, needs state, work products, and the
// conversational intake. Work products keep their Section 9
// claim-verification states because the objects are carried as-is.
//
// The file NEVER contains a credential: no access code, no PIN, no
// recovery code, no session token, no hash. Both directions enforce
// that by construction — the export is built field by field from a
// whitelist, and the import rebuilds the profile field by field from
// the same whitelist, so a credential-shaped key in a file is dropped,
// never loaded. The file is plain, readable data by design; the UI
// says so where the export lives.

import {
  AppExportData,
  CloudProfile,
  IntakeProfileData,
  NeedStatus,
  NeedUrgency,
  ProfileNeedKey,
} from '../types';

export const PROFILE_FILE_FORMAT = 'realreentryregister-profile';
export const PROFILE_FILE_FORMAT_VERSION = 1;
export const PROFILE_FILE_MAX_BYTES = 10 * 1024 * 1024;

export interface ProfileFile {
  format: typeof PROFILE_FILE_FORMAT;
  formatVersion: typeof PROFILE_FILE_FORMAT_VERSION;
  exportedAt: string;
  profile: {
    displayName: string;
    assessmentAnswers: CloudProfile['assessmentAnswers'];
    needs: CloudProfile['needs'];
    work: AppExportData;
    intake: IntakeProfileData | null;
    /** The profile's own last-saved time, when known. Informational. */
    profileUpdatedAt: string | null;
  };
}

export interface ProfileFileContents {
  displayName: string;
  assessmentAnswers: CloudProfile['assessmentAnswers'];
  needs: CloudProfile['needs'];
  work: AppExportData;
  intake: IntakeProfileData | null;
}

const NEED_KEYS: ProfileNeedKey[] = ['sleep', 'food', 'transport', 'work', 'paperwork', 'money', 'other'];
const URGENCIES: NeedUrgency[] = ['urgent', 'soon', 'later'];
const STATUSES: NeedStatus[] = ['open', 'in_progress', 'met'];

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === 'string';

/** Build the export file from profile contents. Whitelist-only: the
 *  returned object is assembled field by field, so nothing outside the
 *  profile contents (and no credential of any kind) can ride along. */
export function buildProfileFile(
  contents: ProfileFileContents,
  exportedAt: string = new Date().toISOString(),
  profileUpdatedAt: string | null = null,
): ProfileFile {
  const work: AppExportData = {
    version: contents.work.version || '1.0',
    exportedAt: contents.work.exportedAt || exportedAt,
    lastTranslation: contents.work.lastTranslation ?? null,
    applicationPackages: contents.work.applicationPackages || [],
    trackerItems: contents.work.trackerItems || [],
    decisionHistory: contents.work.decisionHistory || [],
    ...(contents.work.intake ? { intake: contents.work.intake } : {}),
  };
  return {
    format: PROFILE_FILE_FORMAT,
    formatVersion: PROFILE_FILE_FORMAT_VERSION,
    exportedAt,
    profile: {
      displayName: contents.displayName || '',
      assessmentAnswers: (contents.assessmentAnswers || []).map((a) => ({
        need: a.need,
        answeredAt: a.answeredAt,
      })),
      needs: (contents.needs || []).map((n) => ({
        need: n.need,
        urgency: n.urgency,
        status: n.status,
        updatedAt: n.updatedAt,
      })),
      work,
      intake: contents.intake ?? contents.work.intake ?? null,
      profileUpdatedAt,
    },
  };
}

export function serializeProfileFile(file: ProfileFile): string {
  return JSON.stringify(file, null, 2);
}

export type ProfileFileParseResult =
  | { ok: true; file: ProfileFile }
  | { ok: false; error: string };

const fail = (error: string): ProfileFileParseResult => ({ ok: false, error });

function validIntake(v: unknown): v is IntakeProfileData {
  if (!isRecord(v)) return false;
  if (!Array.isArray(v.messages)) return false;
  if (!v.messages.every((m) => isRecord(m) && isString(m.text) && isString(m.timestamp))) return false;
  if (!isRecord(v.extracted)) return false;
  if (!Array.isArray(v.extracted.needs)) return false;
  return true;
}

function validWork(v: unknown): v is AppExportData {
  if (!isRecord(v)) return false;
  if (v.lastTranslation !== null && v.lastTranslation !== undefined && !isRecord(v.lastTranslation)) return false;
  if (!Array.isArray(v.applicationPackages) || !v.applicationPackages.every(isRecord)) return false;
  if (!Array.isArray(v.trackerItems) || !v.trackerItems.every(isRecord)) return false;
  if (!Array.isArray(v.decisionHistory) || !v.decisionHistory.every(isRecord)) return false;
  if (v.intake !== undefined && v.intake !== null && !validIntake(v.intake)) return false;
  return true;
}

/** Parse and validate a profile file. Validation is all-or-nothing:
 *  any defect returns an error and NO partial profile, so a caller can
 *  promise that a bad file changes nothing. The returned profile is
 *  rebuilt field by field from the whitelist — extra keys in the file
 *  (including anything credential-shaped) are dropped, never carried. */
export function parseProfileFile(text: string): ProfileFileParseResult {
  if (typeof text !== 'string' || text.trim().length === 0) {
    return fail('That file is empty. Nothing was loaded.');
  }
  if (text.length > PROFILE_FILE_MAX_BYTES) {
    return fail('That file is too large to be a profile file. Nothing was loaded.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fail('That file could not be read. It is not a profile file. Nothing was loaded.');
  }
  if (!isRecord(parsed)) {
    return fail('That file is not a RealReentryRegister profile file. Nothing was loaded.');
  }
  if (parsed.format !== PROFILE_FILE_FORMAT || parsed.formatVersion !== PROFILE_FILE_FORMAT_VERSION) {
    return fail('That file is not a RealReentryRegister profile file. Nothing was loaded.');
  }
  const p = parsed.profile;
  if (!isRecord(p)) {
    return fail('That profile file is missing its profile. Nothing was loaded.');
  }
  if (!isString(p.displayName)) {
    return fail('That profile file is damaged (the name is not readable). Nothing was loaded.');
  }
  if (
    !Array.isArray(p.assessmentAnswers) ||
    !p.assessmentAnswers.every(
      (a) => isRecord(a) && NEED_KEYS.includes(a.need as ProfileNeedKey) && isString(a.answeredAt),
    )
  ) {
    return fail('That profile file is damaged (the answers are not readable). Nothing was loaded.');
  }
  if (
    !Array.isArray(p.needs) ||
    !p.needs.every(
      (n) =>
        isRecord(n) &&
        NEED_KEYS.includes(n.need as ProfileNeedKey) &&
        URGENCIES.includes(n.urgency as NeedUrgency) &&
        STATUSES.includes(n.status as NeedStatus) &&
        isString(n.updatedAt),
    )
  ) {
    return fail('That profile file is damaged (the needs list is not readable). Nothing was loaded.');
  }
  if (!validWork(p.work)) {
    return fail('That profile file is damaged (the saved work is not readable). Nothing was loaded.');
  }
  if (p.intake !== null && p.intake !== undefined && !validIntake(p.intake)) {
    return fail('That profile file is damaged (the intake is not readable). Nothing was loaded.');
  }

  const work = p.work as AppExportData;
  const rebuiltWork: AppExportData = {
    version: isString(work.version) ? work.version : '1.0',
    exportedAt: isString(work.exportedAt) ? work.exportedAt : '',
    lastTranslation: work.lastTranslation ?? null,
    applicationPackages: work.applicationPackages,
    trackerItems: work.trackerItems,
    decisionHistory: work.decisionHistory,
    ...(work.intake ? { intake: work.intake } : {}),
  };
  const intake = (p.intake ?? work.intake ?? null) as IntakeProfileData | null;

  return {
    ok: true,
    file: {
      format: PROFILE_FILE_FORMAT,
      formatVersion: PROFILE_FILE_FORMAT_VERSION,
      exportedAt: isString(parsed.exportedAt) ? parsed.exportedAt : '',
      profile: {
        displayName: p.displayName,
        assessmentAnswers: (p.assessmentAnswers as CloudProfile['assessmentAnswers']).map((a) => ({
          need: a.need,
          answeredAt: a.answeredAt,
        })),
        needs: (p.needs as CloudProfile['needs']).map((n) => ({
          need: n.need,
          urgency: n.urgency,
          status: n.status,
          updatedAt: n.updatedAt,
        })),
        work: rebuiltWork,
        intake,
        profileUpdatedAt: isString(p.profileUpdatedAt) ? p.profileUpdatedAt : null,
      },
    },
  };
}
