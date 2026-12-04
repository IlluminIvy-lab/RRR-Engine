export type AppMode = 
  | 'unified' 
  | 'translator'       // Mode 1: Capability Translator & Benchmarking
  | 'resume_builder'   // Mode 2: Complete Resume & Cover Letter Builder
  | 'tracker'          // Mode 3: Research & Application Progress Tracker
  | 'decision_tree'    // Mode 4: Interactive Reentry Decision Tree
  | 'advisor'          // Standalone Reentry AI Advisor
  | 'georgia_vault';   // Georgia Resource Vault

export type ReentryPhase = 'Pre-Release' | 'Day 1-3' | 'Day 3-10' | 'Day 10-30' | 'Day 90' | 'Month 6';

// Multi-Session Management (Change 6)
export interface SavedSession {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  currentTranslation: TranslationResult | null;
  applicationPackages: FullApplicationPackage[];
  trackerItems: TrackerItem[];
  decisionHistory: DecisionHistoryEntry[];
}

// Standalone General AI Advisor (Change 7)
export interface AdvisorChatMessage {
  id: string;
  sender: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: string;
  suggestedQuestions?: string[];
}

// MODE 1: Capability Translator
export interface TranslationCompetencies {
  hardSkills: string[];
  softSkills: string[];
}

export interface TranslationResult {
  /** Which engine produced this result: the AI model ('ai') or the
   *  keyword/template fallback ('template'). Surfaced in the UI so a
   *  template answer is never mistaken for the full AI translation. */
  engineSource?: 'ai' | 'template';
  commercialTitle: string;
  competencies: TranslationCompetencies;
  resumeBullets: string[];
  summary?: string; // AI-drafted professional summary — user-editable, never asserted as fact
  gaPathway?: string;
  gaPathways?: string[]; // 2-3 verified Fair-Chance / Second-Chance employers, hospital networks, or union apprenticeship locals
  // Second trade domain when the work history supports two (e.g. kitchen +
  // maintenance): the primary domain above stays the headline translation;
  // this carries the other trade instead of collapsing the history to one.
  secondaryDomain?: {
    commercialTitle: string;
    hardSkills: string[];
    gaPathways: string[];
  };
  rawExperience?: string;
  timestamp?: string;
}

// MODE 2: Complete Resume & Cover Letter Builder
//
// CLAIM-LEVEL PROVENANCE (fabrication fix):
// Every generated resume line carries a provenance label so the UI and the
// exported files can distinguish "the user said this" from "the model made
// this up". Unknown fields are returned as "" with provenance "missing" —
// never as plausible-sounding filler.
export type LineProvenance = 'user_provided' | 'ai_inferred' | 'missing';

export interface ResumeLine {
  text: string;
  provenance: LineProvenance;
}

export interface CandidateContactInfo {
  fullName: string;
  cityStateZip: string; // e.g. "Atlanta, GA 30303"
  phone: string; // "" when unknown — never invented
  email: string; // "" when unknown — never invented
  phoneProvenance: LineProvenance;
  emailProvenance: LineProvenance;
  linkedinOrPortfolio?: string;
}

export interface ResumeRole {
  roleTitle: string;
  roleTitleProvenance: LineProvenance;
  organization: string; // "" when unknown — never invented (was: hardcoded fake employer)
  organizationProvenance: LineProvenance;
  location: string;
  locationProvenance: LineProvenance;
  dateRange: string; // "" when unknown — never invented (was: hardcoded "2021 – 2024")
  dateRangeProvenance: LineProvenance;
  bullets: ResumeLine[];
}

export interface FullResumeData {
  targetTitle: string;
  summary: string;
  /** Provenance for the summary — a derived text, so it sits in the same
   *  review regime as every resume line (fix 2026-11-30). Absent on older
   *  packages; normalization defaults it to 'ai_inferred' when text exists. */
  summaryProvenance?: LineProvenance;
  competenciesGrid: string[][]; // 2x3 grid (6 competencies)
  professionalExperience: ResumeRole[];
  certificationsAndTraining: ResumeLine[];
  educationAndHopeGrants: ResumeLine[];
}

export interface FullCoverLetterData {
  hiringManagerOrDepartment: string;
  targetCompanyOrHospital: string;
  targetRoleTitle: string;
  companyAddressOrCorridor: string;
  openingParagraph: string;
  bodyParagraph: string;
  closingParagraph: string;
  signOff: string;
  /** Provenance for the three paragraphs as one derived text — reviewed and
   *  confirmed together at the checkpoint (fix 2026-11-30). */
  paragraphsProvenance?: LineProvenance;
}

export interface FullApplicationPackage {
  /** Which engine produced this package: the AI model ('ai') or the
   *  keyword/template fallback ('template'). Surfaced in the UI. */
  engineSource?: 'ai' | 'template';
  id: string;
  targetJobTitle: string;
  industryOrSector: 'Logistics & Supply Chain' | 'Healthcare & Hospital Systems' | 'Commercial Trades & Electrical' | 'Culinary & Facilities' | 'General Operations';
  candidate: CandidateContactInfo;
  resume: FullResumeData;
  coverLetter: FullCoverLetterData;
  createdAt: string;
}

// MODE 3: Research & Application Progress Tracker
export type TrackerStage = 
  | 'STAGE 1: RESEARCH & TARGETING'
  | 'STAGE 2: APPLICATION & OUTREACH'
  | 'STAGE 3: INTERVIEW & ADVOCACY'
  | 'STAGE 4: ONBOARDING & MILESTONES';

export type SubmissionState = 'preparation' | 'submitted' | 'employer_response';

export interface TrackerItem {
  id: string;
  company: string;
  role: string;
  stage: TrackerStage;
  /** Submission truth (fix 2026-11-30): preparation, submission, and
   *  employer response are separate states. A submission may be claimed
   *  only when this is 'submitted' or 'employer_response', set by an
   *  explicit user action — never inferred from package generation or
   *  from stage alone. Undefined (legacy items) reads as 'preparation'. */
  submissionState?: SubmissionState;
  /** ISO date the user marked the application submitted. */
  submittedAt?: string;
  corridor: 'Atlanta Metro' | 'Macon / Central GA' | 'Savannah / Coastal' | 'Statewide GA';
  dateAdded: string;
  dateUpdated: string;
  notes: string;
  contactPerson?: string;
  nextImmediateAction: string;
  fairChancePolicyNotes?: string;
  wageTarget?: string;
  priority: 'high' | 'medium' | 'standard';
  status: 'active' | 'offer_received' | 'archived';
}

// MODE 4: Interactive Decision Tree
export interface DecisionOption {
  key: 'A' | 'B' | 'C' | 'D';
  label: string;
  actionGuidance: string;
  gaSpecificResource: string;
  nextNodeId: string | null; // null if terminal/milestone achieved
  targetPhase?: ReentryPhase;
}

export interface DecisionNode {
  id: string;
  phase: ReentryPhase;
  domain: 'IDs & Vital Records' | 'Transit & Mobility' | 'Transitional Housing' | 'Banking & Financial Setup' | 'GA Trade Pathways' | 'Community Supervision & Compliance' | 'Employment Retention & Advancement' | 'Long-Term Financial Stability';
  question: string;
  contextBanner?: string;
  // Most nodes offer 3 options; node-1-id offers 4 (option D added for the
  // ID + SS card / missing birth certificate case).
  options: [DecisionOption, DecisionOption, DecisionOption] | [DecisionOption, DecisionOption, DecisionOption, DecisionOption];
}

export interface DecisionHistoryEntry {
  id: string;
  stepNumber: number;
  nodeId: string;
  phase: ReentryPhase;
  domain: string;
  question: string;
  selectedKey: 'A' | 'B' | 'C' | 'D';
  selectedOptionLabel: string;
  actionGuidance: string;
  gaSpecificResource: string;
  timestamp: string;
}

// Georgia Resource Vault
export interface GeorgiaResourceItem {
  name: string;
  category: 'Vital Records & DDS' | 'Transit & Mobility' | 'Housing & Support' | 'Second Chance Banking' | 'Apprenticeships & Trades' | 'Fair-Chance Employers & Hospitals' | 'Legal Aid' | 'Employment & Job Placement' | 'Healthcare' | 'Food Assistance';
  corridor: 'Atlanta Metro' | 'Macon / Central GA' | 'Statewide GA';
  address?: string;
  contact?: string;
  notes: string;
  badge?: string;
  directUrl?: string;
  eligibility?: string;
  hoursOfOperation?: string;
  transportationAccess?: string;
  cost?: string;
  referralRequirements?: string;
  dateLastVerified?: string;
}

// Cross-Device Saved Profile (Dec 2, 2026 — spec §5 contents, addendum
// build step 1). The profile is a needs-and-work record, not an identity
// dossier: it never holds an SSN, a license/ID number, a full card or
// account number, or any password.
export type ProfileNeedKey = 'sleep' | 'food' | 'transport' | 'work' | 'paperwork' | 'money' | 'other';
export type NeedUrgency = 'urgent' | 'soon' | 'later';
export type NeedStatus = 'open' | 'in_progress' | 'met';

export interface ProfileAssessmentAnswer {
  need: ProfileNeedKey;
  answeredAt: string; // ISO date the person tapped this answer
}

export interface ProfileNeedState {
  need: ProfileNeedKey;
  urgency: NeedUrgency;
  status: NeedStatus;
  updatedAt: string; // ISO date this need last changed
}

export interface IntakeMessage {
  id: string;
  sender: 'assistant' | 'user';
  text: string;
  timestamp: string;
}

export interface IntakeNeedSummary {
  need: ProfileNeedKey;
  urgency: NeedUrgency;
  status: NeedStatus;
  summary: string;
}

export interface IntakePlanStep {
  title: string;
  detail: string;
  routeMode: 'georgia_vault' | 'translator' | 'resume_builder' | 'tracker' | 'decision_tree';
  vaultCategory?: string;
}

export interface IntakePlan {
  summary: string;
  steps: IntakePlanStep[];
  createdAt: string;
}

export interface IntakeProfileData {
  messages: IntakeMessage[];
  extracted: {
    displayName: string;
    rawExperience: string;
    targetRoleOrGoal: string;
    completedSteps: string[];
    needs: IntakeNeedSummary[];
  };
  plan: IntakePlan | null;
  completed: boolean;
  updatedAt: string;
}

export interface CloudProfile {
  version: 1;
  /** Session preference only: how the person wants to be addressed. */
  displayName: string;
  assessmentAnswers: ProfileAssessmentAnswer[];
  needs: ProfileNeedState[];
  /** Work products and their state: the app's own work record, which
   *  already carries Section 9 claim-verification states per line. */
  work: AppExportData;
  /** Conversational intake answers, learnings, and starting plan. */
  intake?: IntakeProfileData;
  updatedAt: string;
}

// Global Sync & Share
export interface AppExportData {
  version: string;
  exportedAt: string;
  lastTranslation: TranslationResult | null;
  applicationPackages: FullApplicationPackage[];
  trackerItems: TrackerItem[];
  decisionHistory: DecisionHistoryEntry[];
  intake?: IntakeProfileData;
}
