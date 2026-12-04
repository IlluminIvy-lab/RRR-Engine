import React, { useState, useEffect } from 'react';
import { 
  Briefcase, 
  CheckCircle2, 
  Copy, 
  Check, 
  Sparkles, 
  ArrowRight, 
  MapPin, 
  FileCheck, 
  Flame, 
  RefreshCw,
  Download,
  Award,
  FileDown,
  FileText,
  Printer,
  Trash2,
  User,
  X,
  ListChecks,
  Edit3,
  HelpCircle,
  Hash,
  ShieldCheck,
  Wrench,
  Bot,
  Mic,
  MicOff,
  LifeBuoy
} from 'lucide-react';
import { TranslationResult } from '../types';
import { SAMPLE_INSTITUTIONAL_EXPERIENCES } from '../data/georgiaResources';
import { generateResumePdf } from '../utils/generateResumePdf';
import { generateResumeDocx } from '../utils/generateResumeDocx';
import { printCapabilityTranslator } from '../utils/printCapabilityTranslator';
import { ModeDescriptionBanner } from './common/ModeDescriptionBanner';
import { PromptTextarea } from './common/PromptTextarea';
import { ConversationalIntakeCoach } from './ConversationalIntakeCoach';

interface CapabilityTranslatorViewProps {
  onTranslate: (text: string) => Promise<TranslationResult | null>;
  currentResult: TranslationResult | null;
  isLoading: boolean;
  onSendToDecisionTree?: () => void;
  onClearTranslation?: () => void;
  onHumanReview?: () => void;
  initialExperience?: string;
}

export const CapabilityTranslatorView: React.FC<CapabilityTranslatorViewProps> = ({
  onTranslate,
  currentResult,
  isLoading,
  onSendToDecisionTree,
  onClearTranslation,
  onHumanReview,
  initialExperience,
}) => {
  // Mode selection: Free-form paragraph vs Guided 4-question mode vs Multi-turn Conversational Coach
  const [entryMode, setEntryMode] = useState<'freeform' | 'guided' | 'coach'>('freeform');

  // Free-form state
  const [inputText, setInputText] = useState(currentResult?.rawExperience || initialExperience || '');
  useEffect(() => {
    if (!currentResult?.rawExperience && initialExperience && !inputText.trim()) {
      setInputText(initialExperience);
    }
  }, [initialExperience, currentResult, inputText]);
  const [selectedPreset, setSelectedPreset] = useState('');

  // Guided Mode fields (all optional)
  const [guidedRole, setGuidedRole] = useState('');
  const [guidedTasks, setGuidedTasks] = useState('');
  const [guidedScale, setGuidedScale] = useState('');
  const [guidedCertifications, setGuidedCertifications] = useState('');

  // Action states
  const [copiedSection, setCopiedSection] = useState<string | null>(null);
  const [emptySubmitNotice, setEmptySubmitNotice] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<'pdf' | 'docx' | 'print'>('print');
  const [candidateName, setCandidateName] = useState('');
  const [candidatePhone, setCandidatePhone] = useState('');
  const [candidateEmail, setCandidateEmail] = useState('');
  const [candidateLocation, setCandidateLocation] = useState('Atlanta / Macon, GA Corridor');

  // Editable draft bullets. The translator produces AI drafts with [bracketed
  // placeholders] — the user replaces them with real facts here, and every
  // downstream consumer (copy, PDF, DOCX, print, resume handoff) uses the
  // edited versions, never the raw drafts.
  const [editedBullets, setEditedBullets] = useState<string[]>([]);
  useEffect(() => {
    setEditedBullets(currentResult?.resumeBullets ?? []);
  }, [currentResult]);

  // AI-drafted professional summary. Pre-filled as a starting draft — the user
  // edits it to reflect their real background, and every downstream consumer
  // (print, PDF, DOCX) uses the edited version, labeled as AI-drafted.
  const SUMMARY_TEMPLATE =
    'High-discipline, outcome-driven operational specialist aligning rigorous institutional experience and facilities execution into commercial standards. Demonstrates proven capability in high-accountability environments with strict adherence to safety protocols, equipment reliability, team coordination, and rapid problem resolution across the Georgia logistics and infrastructure corridor.';
  const [editedSummary, setEditedSummary] = useState<string>(SUMMARY_TEMPLATE);
  useEffect(() => {
    setEditedSummary(SUMMARY_TEMPLATE);
  }, [currentResult]);

  const activeResult = currentResult
    ? { ...currentResult, resumeBullets: editedBullets, summary: editedSummary }
    : null;

  // Helper to compile guided answers into a formatted paragraph
  const compileGuidedAnswers = (): string => {
    const parts: string[] = [];
    if (guidedRole.trim()) {
      parts.push(`Worked as ${guidedRole.trim().replace(/\.+$/, '')}.`);
    }
    if (guidedTasks.trim()) {
      parts.push(`Daily tasks: ${guidedTasks.trim().replace(/\.+$/, '')}.`);
    }
    if (guidedScale.trim()) {
      parts.push(`Scale: ${guidedScale.trim().replace(/\.+$/, '')}.`);
    }
    if (guidedCertifications.trim()) {
      parts.push(`Certifications/systems: ${guidedCertifications.trim().replace(/\.+$/, '')}.`);
    }
    return parts.join(' ');
  };

  const isGuidedEmpty = 
    !guidedRole.trim() && 
    !guidedTasks.trim() && 
    !guidedScale.trim() && 
    !guidedCertifications.trim();

  // Stale-result guard: the displayed result is only valid for the exact input
  // that produced it (stored as rawExperience). If the user edits the input
  // afterwards — or the result was restored from localStorage against
  // different input — the old result must never display as if it were
  // current. It stays hidden until the user re-translates.
  const currentInputText =
    entryMode === 'guided' ? compileGuidedAnswers() : inputText;
  const isResultStale =
    !!activeResult &&
    currentInputText.trim() !== (activeResult.rawExperience || '').trim();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoading) return;

    if (entryMode === 'freeform') {
      if (!inputText.trim()) {
        setEmptySubmitNotice(true);
        return;
      }
      setEmptySubmitNotice(false);
      await onTranslate(inputText);
    } else {
      const combined = compileGuidedAnswers();
      if (!combined.trim()) {
        setEmptySubmitNotice(true);
        return;
      }
      setEmptySubmitNotice(false);
      await onTranslate(combined);
    }
  };

  const handleSelectPreset = (presetText: string) => {
    setInputText(presetText);
    if (entryMode === 'guided') {
      setEntryMode('freeform');
    }
  };

  const handleClearGuided = () => {
    setGuidedRole('');
    setGuidedTasks('');
    setGuidedScale('');
    setGuidedCertifications('');
  };

  const handleCopy = (text: string, sectionKey: string) => {
    navigator.clipboard.writeText(text);
    setCopiedSection(sectionKey);
    setTimeout(() => setCopiedSection(null), 2200);
  };

  const handlePrintToPdf = (res?: TranslationResult | null) => {
    const target = res || activeResult;
    if (!target) return;
    printCapabilityTranslator(target, {
      candidateName: candidateName.trim() || undefined,
      phone: candidatePhone.trim() || undefined,
      email: candidateEmail.trim() || undefined,
      location: candidateLocation.trim() || undefined,
    });
  };

  const generateFullMarkdown = (res: TranslationResult) => {
    const secondarySection = res.secondaryDomain
      ? `
## ALSO RECOGNIZED — SECOND TRADE
**Commercial Alignment:** ${res.secondaryDomain.commercialTitle}
${res.secondaryDomain.hardSkills.map((s) => `- ${s}`).join('\n')}
**Georgia Pathways:** ${res.secondaryDomain.gaPathways.join(' | ')}
`
      : '';
    return `# COMMERCIAL CAPABILITY DOSSIER
**Commercial Alignment:** ${res.commercialTitle}
**Target Corridor Pathway:** ${res.gaPathway}

## CORE COMPETENCIES
### Technical / Hard Skills:
${res.competencies.hardSkills.map((s) => `- ${s}`).join('\n')}

### High-Agency / Execution Skills:
${res.competencies.softSkills.map((s) => `- ${s}`).join('\n')}

## AI-DRAFTED RESUME BULLETS (VERIFY BEFORE USE)
${res.resumeBullets.map((b) => `• ${b}`).join('\n')}
${secondarySection}
---
*Generated by RRR Capability Engine & Reentry Decision System (Georgia)*`;
  };

  const handleDownloadPdf = (res: TranslationResult) => {
    generateResumePdf(res, {
      candidateName: candidateName.trim() || undefined,
      phone: candidatePhone.trim() || undefined,
      email: candidateEmail.trim() || undefined,
      location: candidateLocation.trim() || undefined,
    });
    setIsExportModalOpen(false);
  };

  const handleDownloadDocx = async (res: TranslationResult) => {
    await generateResumeDocx(res, {
      candidateName: candidateName.trim() || undefined,
      phone: candidatePhone.trim() || undefined,
      email: candidateEmail.trim() || undefined,
      location: candidateLocation.trim() || undefined,
    });
    setIsExportModalOpen(false);
  };

  const openExportModal = (format: 'pdf' | 'docx') => {
    setExportFormat(format);
    setIsExportModalOpen(true);
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6 w-full overflow-hidden">
      {/* Expanded Mode 1 Banner with Deep Scope Details (Change 3) */}
      <ModeDescriptionBanner mode="translator" />

      {/* Entry Mode Switcher & Preset Selector */}
      <div className="bg-[#0E1512] border border-[#2B2B2B] rounded-xl p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#2B2B2B]">
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono uppercase font-bold text-[#C99A44] tracking-wider">
              Intake Method:
            </span>
          </div>

          {/* 3-Way Toggle between Free-Form, Guided 4-Questions, and Conversational Coach (Change 5) */}
          <div className="inline-flex flex-wrap p-1 rounded-lg bg-black/40 border border-[#2B2B2B] gap-1">
            <button
              type="button"
              id="translator-mode-freeform-btn"
              onClick={() => setEntryMode('freeform')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
                entryMode === 'freeform'
                  ? 'bg-[#2F4A3E] text-[#F4EDE1] shadow-sm font-semibold border border-[#C99A44]/40'
                  : 'text-[#F4EDE1]/60 hover:text-[#F4EDE1] hover:bg-white/5'
              }`}
            >
              <Edit3 className="w-3.5 h-3.5 text-[#C99A44]" />
              <span>Free-Form</span>
            </button>

            <button
              type="button"
              id="translator-mode-guided-btn"
              onClick={() => setEntryMode('guided')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
                entryMode === 'guided'
                  ? 'bg-[#2F4A3E] text-[#F4EDE1] shadow-sm font-semibold border border-[#C99A44]/40'
                  : 'text-[#F4EDE1]/60 hover:text-[#F4EDE1] hover:bg-white/5'
              }`}
            >
              <ListChecks className="w-3.5 h-3.5 text-[#C99A44]" />
              <span>Guided (4 Fields)</span>
            </button>

            <button
              type="button"
              id="translator-mode-coach-btn"
              onClick={() => setEntryMode('coach')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
                entryMode === 'coach'
                  ? 'bg-[#2F4A3E] text-[#F4EDE1] shadow-sm font-semibold border border-[#C99A44]/40'
                  : 'text-[#F4EDE1]/60 hover:text-[#F4EDE1] hover:bg-white/5'
              }`}
            >
              <Bot className="w-3.5 h-3.5 text-[#C99A44]" />
              <span>Intake Coach</span>
              <span className="px-1.5 py-0.2 rounded text-[9px] font-mono bg-[#C99A44]/20 text-[#C99A44] border border-[#C99A44]/30 uppercase">
                Multi-Turn
              </span>
            </button>
          </div>
        </div>

        {/* Preset Experience Dropdown Menu */}
        <div className="space-y-1.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
            <label htmlFor="translator-preset-select" className="text-xs font-mono text-[#C99A44] uppercase tracking-wider font-semibold flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[#C99A44]" />
              <span>Or Choose a Sample Profile to Auto-Fill:</span>
            </label>
            <span className="text-[11px] text-[#F4EDE1]/50">
              Kitchen, facilities, logistics, mechanical, and safety profiles
            </span>
          </div>
          <select
            id="translator-preset-select"
            value={selectedPreset}
            onChange={(e) => {
              const val = e.target.value;
              setSelectedPreset(val);
              if (val) {
                handleSelectPreset(val);
              }
            }}
            className="w-full bg-black/60 border border-[#2B2B2B] rounded-lg p-2.5 text-xs sm:text-sm text-[#F4EDE1] focus:outline-none focus:ring-2 focus:ring-[#C99A44]/50 focus:border-[#C99A44] font-sans cursor-pointer transition-colors"
          >
            <option value="">-- Choose a standard institutional trade profile (Kitchen, Facilities, Heavy Equipment, Logistics...) --</option>
            {SAMPLE_INSTITUTIONAL_EXPERIENCES.map((preset, idx) => (
              <option key={idx} value={preset.text}>
                {preset.title} — [{preset.badge}]
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Input Section */}
      {entryMode === 'coach' ? (
        /* Multi-turn Conversational Intake Coach (Change 5) */
        <ConversationalIntakeCoach
          onComplete={(compiled) => {
            setInputText(compiled);
            onTranslate(compiled);
          }}
          isLoading={isLoading}
        />
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          {entryMode === 'freeform' ? (
            /* Free-Form Paragraph Box with PromptTextarea & Voice Dictation (Change 1 & Change 4) */
            <div className="space-y-3">
              <PromptTextarea
                id="institutional-experience-input"
                value={inputText}
                onChange={setInputText}
                allowEmptySubmit
                onSubmit={() => {
                  if (inputText.trim()) {
                    setEmptySubmitNotice(false);
                    onTranslate(inputText);
                  } else {
                    setEmptySubmitNotice(true);
                  }
                }}
                placeholder="Share institutional experience, past facility duties, shop repairs, or trade work (Type or click mic to speak)..."
                isLoading={isLoading}
                submitButtonText="Translate to Commercial Standard"
              />

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="text-xs font-mono text-[#F4EDE1]/50">
                  {inputText.trim() ? `${inputText.trim().split(/\s+/).length} words entered` : 'Enter institutional duties above or switch to Guided Mode'}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {inputText && (
                    <button
                      type="button"
                      onClick={() => setInputText('')}
                      className="px-3 py-1.5 text-xs text-[#F4EDE1]/60 hover:text-[#F4EDE1] bg-black/40 border border-[#2B2B2B] rounded-lg hover:bg-white/5 transition-colors"
                    >
                      Clear Input
                    </button>
                  )}
                  <button
                    id="translate-capability-submit-btn"
                    type="submit"
                    disabled={isLoading}
                    className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-[#C99A44] hover:bg-[#b88c3a] text-[#0E1512] font-bold text-sm shadow-md transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {isLoading ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin text-[#0E1512]" />
                        <span>Translating Capabilities...</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-4 h-4 text-[#0E1512]" />
                        <span>Translate to Commercial Standard</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          ) : (
            /* Guided Mode: 4 Short Structured Input Fields */
            <div className="space-y-4 bg-[#0E1512] border border-[#2B2B2B] rounded-xl p-5 shadow-sm">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[#2B2B2B]">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2 text-xs font-mono text-[#C99A44] font-semibold uppercase tracking-wider">
                    <ListChecks className="w-4 h-4 text-[#C99A44]" />
                    <span>Guided Capability Questions</span>
                  </div>
                  <p className="text-xs text-[#F4EDE1]/60">
                    Answer any of the 4 prompts below. All fields are optional — enter what applies and the engine will combine and translate them.
                  </p>
                </div>
                <span className="text-[11px] font-mono text-[#F4EDE1]/50 bg-black/50 px-2 py-1 rounded border border-[#2B2B2B] shrink-0">
                  All 4 fields optional
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Question 1: Role / Title */}
                <div className="space-y-1.5 p-3.5 rounded-lg bg-black/40 border border-[#2B2B2B] focus-within:border-[#C99A44]/60 transition-colors">
                  <label 
                    htmlFor="guided-role-input"
                    className="block text-xs font-medium text-[#F4EDE1] flex items-center gap-1.5 font-sans"
                  >
                    <span className="w-4 h-4 rounded-full bg-[#C99A44]/20 text-[#C99A44] font-mono text-[10px] flex items-center justify-center font-bold">1</span>
                    <span>What was your job title or role called there?</span>
                  </label>
                  <input
                    id="guided-role-input"
                    type="text"
                    value={guidedRole}
                    onChange={(e) => setGuidedRole(e.target.value)}
                    placeholder="e.g., Kitchen Lead, Tier 1 Maintenance Tech, Order Picker, Forklift Lead..."
                    className="w-full bg-black/80 border border-[#2B2B2B] rounded-md px-3 py-2 text-xs sm:text-sm text-[#F4EDE1] placeholder-[#F4EDE1]/35 focus:outline-none focus:ring-1 focus:ring-[#C99A44] focus:border-[#C99A44]"
                  />
                </div>

                {/* Question 2: Daily Physical Duties */}
                <div className="space-y-1.5 p-3.5 rounded-lg bg-black/40 border border-[#2B2B2B] focus-within:border-[#C99A44]/60 transition-colors">
                  <label 
                    htmlFor="guided-tasks-input"
                    className="block text-xs font-medium text-[#F4EDE1] flex items-center gap-1.5 font-sans"
                  >
                    <span className="w-4 h-4 rounded-full bg-[#C99A44]/20 text-[#C99A44] font-mono text-[10px] flex items-center justify-center font-bold">2</span>
                    <span>What did you physically do most days? (2-3 things)</span>
                  </label>
                  <textarea
                    id="guided-tasks-input"
                    rows={2}
                    value={guidedTasks}
                    onChange={(e) => setGuidedTasks(e.target.value)}
                    placeholder="e.g., Prepped meals daily [add count and timeframe — only if true], logged inventory manifests, operated pallet jacks, inspected plumbing..."
                    className="w-full bg-black/80 border border-[#2B2B2B] rounded-md px-3 py-2 text-xs sm:text-sm text-[#F4EDE1] placeholder-[#F4EDE1]/35 focus:outline-none focus:ring-1 focus:ring-[#C99A44] focus:border-[#C99A44] leading-relaxed"
                  />
                </div>

                {/* Question 3: Numbers & Scale */}
                <div className="space-y-1.5 p-3.5 rounded-lg bg-black/40 border border-[#2B2B2B] focus-within:border-[#C99A44]/60 transition-colors">
                  <label 
                    htmlFor="guided-scale-input"
                    className="block text-xs font-medium text-[#F4EDE1] flex items-center gap-1.5 font-sans"
                  >
                    <span className="w-4 h-4 rounded-full bg-[#C99A44]/20 text-[#C99A44] font-mono text-[10px] flex items-center justify-center font-bold">3</span>
                    <span>Any numbers that show scale? (people supervised, items handled, frequency)</span>
                  </label>
                  <textarea
                    id="guided-scale-input"
                    rows={2}
                    value={guidedScale}
                    onChange={(e) => setGuidedScale(e.target.value)}
                    placeholder="e.g., Led a work crew, processed units per shift, kept safety logs [add numbers — only if true]..."
                    className="w-full bg-black/80 border border-[#2B2B2B] rounded-md px-3 py-2 text-xs sm:text-sm text-[#F4EDE1] placeholder-[#F4EDE1]/35 focus:outline-none focus:ring-1 focus:ring-[#C99A44] focus:border-[#C99A44] leading-relaxed"
                  />
                </div>

                {/* Question 4: Certifications, Safety & Systems */}
                <div className="space-y-1.5 p-3.5 rounded-lg bg-black/40 border border-[#2B2B2B] focus-within:border-[#C99A44]/60 transition-colors">
                  <label 
                    htmlFor="guided-certifications-input"
                    className="block text-xs font-medium text-[#F4EDE1] flex items-center gap-1.5 font-sans"
                  >
                    <span className="w-4 h-4 rounded-full bg-[#C99A44]/20 text-[#C99A44] font-mono text-[10px] flex items-center justify-center font-bold">4</span>
                    <span>Any certifications, safety protocols, or specialized systems you used?</span>
                  </label>
                  <textarea
                    id="guided-certifications-input"
                    rows={2}
                    value={guidedCertifications}
                    onChange={(e) => setGuidedCertifications(e.target.value)}
                    placeholder="e.g., OSHA 10, ServSafe food safety, HACCP sanitation, lock-out/tag-out, computerized work logs..."
                    className="w-full bg-black/80 border border-[#2B2B2B] rounded-md px-3 py-2 text-xs sm:text-sm text-[#F4EDE1] placeholder-[#F4EDE1]/35 focus:outline-none focus:ring-1 focus:ring-[#C99A44] focus:border-[#C99A44] leading-relaxed"
                  />
                </div>
              </div>

              {/* Guided Actions Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <div className="text-xs font-mono text-[#F4EDE1]/50">
                  {!isGuidedEmpty ? (
                    <span className="text-[#C99A44] flex items-center gap-1">
                      <Check className="w-3.5 h-3.5" />
                      Answers will be structured and combined on submission
                    </span>
                  ) : (
                    <span>Fill in any field above to translate your capabilities</span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!isGuidedEmpty && (
                    <button
                      type="button"
                      onClick={handleClearGuided}
                      className="px-3 py-2 text-xs text-[#F4EDE1]/60 hover:text-[#F4EDE1] bg-black/40 border border-[#2B2B2B] rounded-lg hover:bg-white/5 transition-colors"
                    >
                      Clear All Fields
                    </button>
                  )}
                  <button
                    id="translate-capability-guided-submit-btn"
                    type="submit"
                    disabled={isLoading}
                    className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-[#C99A44] hover:bg-[#b88c3a] text-[#0E1512] font-bold text-sm shadow-md transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {isLoading ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin text-[#0E1512]" />
                        <span>Translating Capabilities...</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-4 h-4 text-[#0E1512]" />
                        <span>Translate to Commercial Standard</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          )}
          {emptySubmitNotice && !currentInputText.trim() && (
            <div
              role="alert"
              className="rounded-lg border border-[#C99A44]/40 bg-[#C99A44]/10 px-3.5 py-2.5 text-xs leading-relaxed text-[#F4EDE1]/85"
            >
              <span className="font-semibold text-[#F4EDE1]">Nothing to translate yet.</span>{' '}
              Add a few words about your duties or experience above — or switch to Guided Mode — then press Translate again.
            </div>
          )}
        </form>
      )}
      {/* Results Display — hidden whenever the input no longer matches the
          result's source input (see stale-result guard above) */}
      {isResultStale && (
        <div className="flex items-start gap-3 bg-[#0E1512] border border-[#C99A44]/40 rounded-xl p-4">
          <RefreshCw className="w-4 h-4 mt-0.5 text-[#C99A44] shrink-0" />
          <div className="space-y-2">
            <p className="text-xs text-[#F4EDE1]/80 leading-relaxed">
              <span className="font-semibold text-[#F4EDE1]">Input changed.</span>{' '}
              The saved result no longer matches your current input, so it's hidden.
              Run Translate again for a fresh result.
            </p>
            {onClearTranslation && (
              <button
                type="button"
                onClick={onClearTranslation}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs text-rose-400 hover:text-rose-300 hover:bg-rose-950/30 border border-rose-900/40 transition-colors"
                title="Clear saved translation from localStorage"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear Saved</span>
              </button>
            )}
          </div>
        </div>
      )}
      {activeResult && !isResultStale && (
        <div className="space-y-6 pt-2">
          {/* Top Actions Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 bg-[#0E1512] p-3 rounded-lg border border-[#2B2B2B]">
            <div className="flex items-center gap-2">
              <Award className="w-4 h-4 text-[#C99A44]" />
              <span className="text-xs font-mono font-semibold uppercase tracking-wider text-[#F4EDE1]">
                Commercial Translation Ready
              </span>
              <span className="hidden sm:inline-flex px-2 py-0.5 rounded text-[10px] font-mono bg-[#2F4A3E]/60 text-[#F4EDE1] border border-[#2F4A3E]">
                Saved in Local Storage
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                id="print-to-pdf-btn"
                onClick={() => handlePrintToPdf(activeResult)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#C99A44] hover:bg-[#b88c3a] text-xs font-bold text-[#0E1512] shadow-sm transition-colors"
                title="Print clean black-and-white dossier or Save as PDF via native browser dialog"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print / Save PDF</span>
              </button>

              <button
                id="download-resume-pdf-btn"
                onClick={() => openExportModal('pdf')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-stone-800 hover:bg-stone-700 text-xs font-medium text-[#F4EDE1] border border-[#2B2B2B] transition-colors"
                title="Download formatted PDF resume file"
              >
                <FileDown className="w-3.5 h-3.5 text-[#C99A44]" />
                <span>PDF File</span>
              </button>

              <button
                id="download-resume-docx-btn"
                onClick={() => openExportModal('docx')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-stone-800 hover:bg-stone-700 text-xs font-medium text-[#F4EDE1] border border-[#2B2B2B] transition-colors"
                title="Download editable Microsoft Word .docx resume"
              >
                <FileText className="w-3.5 h-3.5 text-sky-400" />
                <span>Word (.docx)</span>
              </button>

              <button
                id="copy-full-dossier-btn"
                onClick={() => handleCopy(generateFullMarkdown(activeResult), 'full')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-stone-800 hover:bg-stone-700 text-xs font-medium text-[#F4EDE1] border border-[#2B2B2B] transition-colors"
              >
                {copiedSection === 'full' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedSection === 'full' ? 'Copied' : 'Copy (MD)'}</span>
              </button>

              {onClearTranslation && (
                <button
                  id="clear-saved-translation-btn"
                  onClick={onClearTranslation}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs text-rose-400 hover:text-rose-300 hover:bg-rose-950/30 border border-rose-900/40 transition-colors"
                  title="Clear saved translation from localStorage"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Clear Saved</span>
                </button>
              )}

              {onHumanReview && (
                <button
                  id="translator-human-review-btn"
                  onClick={onHumanReview}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#2F4A3E] hover:bg-[#2F4A3E]/80 text-xs font-semibold text-[#F4EDE1] border border-[#C99A44]/40 transition-colors"
                >
                  <LifeBuoy className="w-3.5 h-3.5 text-[#C99A44]" />
                  <span>Ask for a human review</span>
                </button>
              )}

              {onSendToDecisionTree && (
                <button
                  id="advance-to-decision-tree-btn"
                  onClick={onSendToDecisionTree}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#C99A44]/20 hover:bg-[#C99A44]/30 text-xs font-semibold text-[#C99A44] border border-[#C99A44]/40 transition-colors"
                >
                  <span>Launch Day 1-3 Tree</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {activeResult.engineSource === 'template' && (
            <div className="mb-5 rounded-xl border border-amber-500/50 bg-amber-500/10 p-4 text-left">
              <p className="text-sm font-bold text-amber-200">Basic mode — pattern-matched result</p>
              <p className="mt-1 text-xs leading-relaxed text-amber-100/80">
                This dossier was built by the engine's built-in pattern matcher, not the full AI translation.
                It matches keywords to set templates, so the title, skills, and wording are generic and the
                match can be off. Treat it as a rough starting point and check every line.
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Section 1: Commercial Alignment */}
            <div className="lg:col-span-12 bg-[#0E1512] border border-[#C99A44]/30 rounded-xl p-5 relative overflow-hidden">
              <div className="absolute top-0 right-0 w-32 h-32 bg-[#C99A44]/5 rounded-full blur-2xl -mr-10 -mt-10 pointer-events-none"></div>
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-mono font-bold tracking-wider uppercase text-[#C99A44]">
                      1. Commercial Alignment
                    </span>
                    <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-stone-800 text-[#F4EDE1] border border-[#2B2B2B]">
                      Industry Standard Title
                    </span>
                  </div>
                  <h3 className="text-xl sm:text-2xl font-bold text-[#F4EDE1] font-serif tracking-tight">
                    {activeResult.commercialTitle}
                  </h3>
                </div>
                <button
                  onClick={() => handleCopy(activeResult.commercialTitle, 'title')}
                  className="p-2 rounded-lg bg-stone-800 hover:bg-stone-700 text-[#F4EDE1]/60 hover:text-[#F4EDE1] transition-colors"
                  title="Copy Title"
                >
                  {copiedSection === 'title' ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {/* Also recognized: second trade domain (multi-trade histories) */}
            {activeResult.secondaryDomain && (
              <div className="lg:col-span-12 bg-[#0E1512] border border-[#2B2B2B] rounded-xl p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <Briefcase className="w-4 h-4 text-[#C99A44]" />
                  <span className="text-xs font-mono font-bold tracking-wider uppercase text-[#F4EDE1]">
                    Also In Your History: {activeResult.secondaryDomain.commercialTitle}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {activeResult.secondaryDomain.hardSkills.map((skill, idx) => (
                    <span
                      key={idx}
                      className="px-2 py-1 rounded bg-black/60 border border-[#2B2B2B] text-xs text-[#F4EDE1]"
                    >
                      {skill}
                    </span>
                  ))}
                </div>
                {activeResult.secondaryDomain.gaPathways.length > 0 && (
                  <p className="text-sm text-[#F4EDE1]/80 leading-relaxed">
                    Georgia pathways: {activeResult.secondaryDomain.gaPathways.join(' | ')}
                  </p>
                )}
              </div>
            )}

            {/* Section 2: Competencies (Hard & Soft) */}
            <div className="lg:col-span-6 bg-[#0E1512] border border-[#2B2B2B] rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-[#2B2B2B] pb-2.5">
                <div className="flex items-center gap-2">
                  <Briefcase className="w-4 h-4 text-[#C99A44]" />
                  <span className="text-xs font-mono font-bold tracking-wider uppercase text-[#F4EDE1]">
                    2. Competencies (4 Hard & 4 Soft Skills)
                  </span>
                </div>
                <button
                  onClick={() => handleCopy(
                    `Hard Skills:\n${activeResult.competencies.hardSkills.map(s => `- ${s}`).join('\n')}\n\nSoft Skills:\n${activeResult.competencies.softSkills.map(s => `- ${s}`).join('\n')}`,
                    'competencies'
                  )}
                  className="text-[#F4EDE1]/60 hover:text-[#F4EDE1] p-1.5 rounded hover:bg-stone-800 transition-colors"
                  title="Copy Competencies"
                >
                  {copiedSection === 'competencies' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>

              {/* Hard Skills */}
              <div className="space-y-2">
                <div className="text-[11px] font-mono uppercase tracking-wider text-[#C99A44] font-semibold">
                  Technical & Hard Skills
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {activeResult.competencies.hardSkills.map((skill, idx) => (
                    <div
                      key={idx}
                      className="flex items-start gap-2 p-2.5 rounded-lg bg-black/60 border border-[#2B2B2B] text-xs text-[#F4EDE1]"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#C99A44] shrink-0 mt-0.5" />
                      <span className="leading-snug">{skill}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Soft Skills */}
              <div className="space-y-2 pt-2 border-t border-[#2B2B2B]">
                <div className="text-[11px] font-mono uppercase tracking-wider text-sky-400 font-semibold">
                  High-Agency Execution Skills
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {activeResult.competencies.softSkills.map((skill, idx) => (
                    <div
                      key={idx}
                      className="flex items-start gap-2 p-2.5 rounded-lg bg-black/60 border border-[#2B2B2B] text-xs text-[#F4EDE1]"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
                      <span className="leading-snug">{skill}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Section 4: GA Career Pathway */}
            <div className="lg:col-span-6 bg-[#0E1512] border border-[#2B2B2B] rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-[#2B2B2B] pb-2.5">
                <div className="flex items-center gap-2">
                  <MapPin className="w-4 h-4 text-emerald-400" />
                  <span className="text-xs font-mono font-bold tracking-wider uppercase text-[#F4EDE1]">
                    4. Georgia Corridor Career Pathway
                  </span>
                </div>
                <button
                  onClick={() => handleCopy(activeResult.gaPathway || '', 'pathway')}
                  className="text-[#F4EDE1]/60 hover:text-[#F4EDE1] p-1.5 rounded hover:bg-stone-800 transition-colors"
                  title="Copy Pathway"
                >
                  {copiedSection === 'pathway' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>

              <div className="p-4 rounded-lg bg-[#2F4A3E]/30 border border-[#2F4A3E] space-y-2.5">
                <div className="flex items-center gap-2 text-xs font-mono text-emerald-400 font-semibold">
                  <Flame className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Fastest-Hiring Corridor Placement (Atlanta - Macon - Savannah Hub)</span>
                </div>
                <p className="text-sm text-[#F4EDE1] leading-relaxed font-sans">
                  {activeResult.gaPathway}
                </p>
                <div className="flex flex-wrap gap-2 pt-2 border-t border-[#2F4A3E]/60 text-[11px] font-mono text-[#F4EDE1]/70">
                  <span className="px-2 py-0.5 rounded bg-black/60 border border-[#2B2B2B]">
                    HOPE Career Grant Eligible
                  </span>
                  <span className="px-2 py-0.5 rounded bg-black/60 border border-[#2B2B2B]">
                    TCSG / Union Track
                  </span>
                  <span className="px-2 py-0.5 rounded bg-black/60 border border-[#2B2B2B]">
                    W-2 Direct Hire
                  </span>
                </div>
              </div>
            </div>

            {/* Section: AI-Drafted Professional Summary (editable) */}
            <div className="lg:col-span-12 bg-[#0E1512] border border-[#2B2B2B] rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-[#2B2B2B] pb-2.5">
                <div className="flex items-center gap-2">
                  <FileCheck className="w-4 h-4 text-[#C99A44]" />
                  <span className="text-xs font-mono font-bold tracking-wider uppercase text-[#F4EDE1]">
                    AI-Drafted Professional Summary — Edit Before Use
                  </span>
                </div>
                <button
                  onClick={() => handleCopy(activeResult.summary ?? '', 'summary')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-stone-800 hover:bg-stone-700 text-xs font-mono text-[#F4EDE1] transition-colors"
                >
                  {copiedSection === 'summary' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedSection === 'summary' ? 'Copied' : 'Copy Summary'}</span>
                </button>
              </div>

              <p className="text-[11px] text-amber-300/90 font-sans bg-amber-950/30 border border-amber-800/40 rounded-lg px-3 py-2">
                This is an AI starting draft, not a verified statement about you. Rewrite it in your own words with only true claims \u2014 nothing here goes on a resume until you edit and confirm it.
              </p>

              <textarea
                value={activeResult.summary ?? ''}
                onChange={(e) => setEditedSummary(e.target.value)}
                rows={5}
                aria-label="Professional summary \u2014 edit to reflect only your true background"
                className="w-full bg-black/40 border border-[#2B2B2B] rounded px-3 py-2.5 text-xs sm:text-sm text-[#F4EDE1] leading-relaxed font-sans focus:outline-none focus:ring-1 focus:ring-[#C99A44] resize-y"
              />
            </div>

            {/* Section 3: Resume Bullets */}
            <div className="lg:col-span-12 bg-[#0E1512] border border-[#2B2B2B] rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-[#2B2B2B] pb-2.5">
                <div className="flex items-center gap-2">
                  <FileCheck className="w-4 h-4 text-[#C99A44]" />
                  <span className="text-xs font-mono font-bold tracking-wider uppercase text-[#F4EDE1]">
                    3. AI-Drafted Resume Bullets — Verify & Add Your Real Numbers
                  </span>
                </div>
                <button
                  onClick={() => handleCopy(
                    activeResult.resumeBullets.map((b) => `• ${b}`).join('\n\n'),
                    'bullets'
                  )}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-stone-800 hover:bg-stone-700 text-xs font-mono text-[#F4EDE1] transition-colors"
                >
                  {copiedSection === 'bullets' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedSection === 'bullets' ? 'Copied' : 'Copy Bullets'}</span>
                </button>
              </div>

              <p className="text-[11px] text-amber-300/90 font-sans bg-amber-950/30 border border-amber-800/40 rounded-lg px-3 py-2">
                These are AI starting drafts, not verified accomplishments. Replace every [bracketed placeholder] with your real facts before using them anywhere — nothing here is sent to an employer until you edit and confirm it below.
              </p>

              <div className="space-y-3">
                {activeResult.resumeBullets.map((bullet, idx) => (
                  <div
                    key={idx}
                    className="p-3.5 rounded-lg bg-black/60 border border-[#2B2B2B] hover:border-[#C99A44]/40 transition-colors flex items-start gap-3 group"
                  >
                    <div className="w-6 h-6 rounded bg-[#C99A44]/15 text-[#C99A44] border border-[#C99A44]/30 font-mono text-xs flex items-center justify-center shrink-0 mt-0.5 font-bold">
                      {idx + 1}
                    </div>
                    <div className="space-y-1 flex-1">
                      <textarea
                        value={bullet}
                        onChange={(e) => {
                          const next = [...editedBullets];
                          next[idx] = e.target.value;
                          setEditedBullets(next);
                        }}
                        rows={3}
                        aria-label={`Draft bullet ${idx + 1} — edit to add your real facts`}
                        className="w-full bg-black/40 border border-[#2B2B2B] rounded px-2 py-1.5 text-xs sm:text-sm text-[#F4EDE1] leading-relaxed font-sans focus:outline-none focus:ring-1 focus:ring-[#C99A44] resize-y"
                      />
                      {/\[[^\]]+\]/.test(bullet) && (
                        <span className="text-[10px] font-mono text-amber-400/90">
                          [bracketed placeholder] — replace with your real fact
                        </span>
                      )}
                    </div>
                    <button
                      onClick={() => handleCopy(bullet, `bullet-${idx}`)}
                      className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-stone-800 text-[#F4EDE1]/60 hover:text-[#F4EDE1] transition-opacity shrink-0"
                      title="Copy single bullet"
                    >
                      {copiedSection === `bullet-${idx}` ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                ))}
              </div>

              {/* Bottom Quick Resume Export Action */}
              <div className="pt-3 border-t border-[#2B2B2B] flex flex-col sm:flex-row items-center justify-between gap-3">
                <p className="text-xs text-[#F4EDE1]/70 font-sans">
                  These are AI drafts — verify every line and fill in your real numbers, then export into your resume.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    id="download-resume-pdf-card-btn"
                    onClick={() => openExportModal('pdf')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#C99A44] hover:bg-[#b88c3a] text-[#0E1512] font-bold text-xs shadow-md transition-colors shrink-0"
                  >
                    <FileDown className="w-4 h-4" />
                    <span>Download PDF</span>
                  </button>

                  <button
                    id="download-resume-docx-card-btn"
                    onClick={() => openExportModal('docx')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-[#0E1512] font-bold text-xs shadow-md transition-colors shrink-0"
                  >
                    <FileText className="w-4 h-4" />
                    <span>Download Word (.docx)</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Resume Customization & Download Modal */}
      {isExportModalOpen && activeResult && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
          <div className="bg-[#0E1512] border border-[#2B2B2B] rounded-2xl max-w-lg w-full p-6 shadow-2xl space-y-5 relative">
            <button
              onClick={() => setIsExportModalOpen(false)}
              className="absolute top-4 right-4 p-1.5 rounded-lg text-[#F4EDE1]/60 hover:text-[#F4EDE1] hover:bg-white/5 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-[#C99A44]/15 text-[#C99A44] border border-[#C99A44]/30">
                  EXPORT CONFIGURATION
                </span>
                <h3 className="text-lg font-bold text-[#F4EDE1] font-serif">
                  Generate Commercial Resume
                </h3>
              </div>
              <p className="text-xs text-[#F4EDE1]/70 leading-relaxed">
                Customize contact headers and choose your format (clean PDF or fully editable Microsoft Word .docx) optimized for Georgia corridor employers and Applicant Tracking Systems (ATS).
              </p>
            </div>

            {/* Format Selector Pills */}
            <div className="grid grid-cols-3 gap-2 bg-black/60 p-1 rounded-lg border border-[#2B2B2B]">
              <button
                type="button"
                onClick={() => setExportFormat('print')}
                className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-md text-xs font-semibold transition-all ${
                  exportFormat === 'print'
                    ? 'bg-[#C99A44] text-[#0E1512] font-bold shadow-sm'
                    : 'text-[#F4EDE1]/60 hover:text-[#F4EDE1] hover:bg-white/5'
                }`}
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print to PDF</span>
              </button>
              <button
                type="button"
                onClick={() => setExportFormat('pdf')}
                className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-md text-xs font-semibold transition-all ${
                  exportFormat === 'pdf'
                    ? 'bg-[#C99A44] text-[#0E1512] font-bold shadow-sm'
                    : 'text-[#F4EDE1]/60 hover:text-[#F4EDE1] hover:bg-white/5'
                }`}
              >
                <FileDown className="w-3.5 h-3.5" />
                <span>PDF File</span>
              </button>
              <button
                type="button"
                onClick={() => setExportFormat('docx')}
                className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-md text-xs font-semibold transition-all ${
                  exportFormat === 'docx'
                    ? 'bg-sky-500 text-[#0E1512] font-bold shadow-sm'
                    : 'text-[#F4EDE1]/60 hover:text-[#F4EDE1] hover:bg-white/5'
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Word (.docx)</span>
              </button>
            </div>

            <div className="space-y-3.5 text-xs">
              <div className="space-y-1">
                <label className="block font-mono text-[#F4EDE1]">
                  Candidate Full Name
                </label>
                <input
                  id="export-candidate-name-input"
                  type="text"
                  value={candidateName}
                  onChange={(e) => setCandidateName(e.target.value)}
                  placeholder="e.g., Marcus Vance (or leave blank for generic header)"
                  className="w-full bg-black/80 border border-[#2B2B2B] rounded-lg px-3 py-2 text-[#F4EDE1] placeholder-[#F4EDE1]/40 focus:outline-none focus:ring-1 focus:ring-[#C99A44]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block font-mono text-[#F4EDE1]">
                    Phone Number (Optional)
                  </label>
                  <input
                    id="export-candidate-phone-input"
                    type="text"
                    value={candidatePhone}
                    onChange={(e) => setCandidatePhone(e.target.value)}
                    placeholder="e.g., (404) 555-0192"
                    className="w-full bg-black/80 border border-[#2B2B2B] rounded-lg px-3 py-2 text-[#F4EDE1] placeholder-[#F4EDE1]/40 focus:outline-none focus:ring-1 focus:ring-[#C99A44]"
                  />
                </div>

                <div className="space-y-1">
                  <label className="block font-mono text-[#F4EDE1]">
                    Email Address (Optional)
                  </label>
                  <input
                    id="export-candidate-email-input"
                    type="email"
                    value={candidateEmail}
                    onChange={(e) => setCandidateEmail(e.target.value)}
                    placeholder="e.g., candidate@email.com"
                    className="w-full bg-black/80 border border-[#2B2B2B] rounded-lg px-3 py-2 text-[#F4EDE1] placeholder-[#F4EDE1]/40 focus:outline-none focus:ring-1 focus:ring-[#C99A44]"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="block font-mono text-[#F4EDE1]">
                  Target Location / Corridor
                </label>
                <input
                  id="export-candidate-location-input"
                  type="text"
                  value={candidateLocation}
                  onChange={(e) => setCandidateLocation(e.target.value)}
                  placeholder="e.g., Atlanta / Macon, GA Corridor"
                  className="w-full bg-black/80 border border-[#2B2B2B] rounded-lg px-3 py-2 text-[#F4EDE1] placeholder-[#F4EDE1]/40 focus:outline-none focus:ring-1 focus:ring-[#C99A44]"
                />
              </div>

              <div className="p-3 rounded-lg bg-black/60 border border-[#2B2B2B] text-[11px] text-[#F4EDE1]/70 space-y-1">
                <div className="font-semibold text-[#F4EDE1]">
                  Included in {exportFormat === 'docx' ? 'Word (.docx)' : exportFormat === 'print' ? 'Print to PDF' : 'PDF'}:
                </div>
                <div className="flex items-center gap-1.5 text-[#F4EDE1]/80">
                  <Check className="w-3.5 h-3.5 text-[#C99A44]" />
                  <span>Target Title: {activeResult.commercialTitle}</span>
                </div>
                <div className="flex items-center gap-1.5 text-[#F4EDE1]/80">
                  <Check className="w-3.5 h-3.5 text-[#C99A44]" />
                  <span>4 Technical Hard Skills & 4 High-Agency Execution Skills</span>
                </div>
                <div className="flex items-center gap-1.5 text-[#F4EDE1]/80">
                  <Check className="w-3.5 h-3.5 text-[#C99A44]" />
                  <span>3 AI-Drafted Resume Bullets (verify & add your numbers)</span>
                </div>
                <div className="flex items-center gap-1.5 text-[#F4EDE1]/80">
                  <Check className="w-3.5 h-3.5 text-[#C99A44]" />
                  <span>Georgia Corridor Placement & HOPE Career Grant Track</span>
                </div>
                {exportFormat === 'print' && (
                  <div className="flex items-center gap-1.5 text-[#C99A44] font-medium pt-1 border-t border-[#2B2B2B]">
                    <Check className="w-3.5 h-3.5 text-[#C99A44]" />
                    <span>Instant clean black-and-white print preview via native browser print dialog</span>
                  </div>
                )}
                {exportFormat === 'docx' && (
                  <div className="flex items-center gap-1.5 text-sky-400 font-medium pt-1 border-t border-[#2B2B2B]">
                    <Check className="w-3.5 h-3.5 text-sky-400" />
                    <span>Editable in Microsoft Word, Google Docs, LibreOffice & ATS systems</span>
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[#2B2B2B]">
              <button
                type="button"
                onClick={() => setIsExportModalOpen(false)}
                className="px-4 py-2 rounded-lg bg-stone-800 hover:bg-stone-700 text-[#F4EDE1] text-xs font-semibold transition-colors"
              >
                Cancel
              </button>
              
              {exportFormat === 'print' ? (
                <button
                  id="confirm-print-to-pdf-btn"
                  type="button"
                  onClick={() => {
                    setIsExportModalOpen(false);
                    handlePrintToPdf(activeResult);
                  }}
                  className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-[#C99A44] hover:bg-[#b88c3a] text-[#0E1512] font-bold text-xs shadow-md transition-colors"
                >
                  <Printer className="w-4 h-4" />
                  <span>Trigger Print to PDF</span>
                </button>
              ) : exportFormat === 'pdf' ? (
                <button
                  id="confirm-generate-pdf-btn"
                  type="button"
                  onClick={() => handleDownloadPdf(activeResult)}
                  className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-[#C99A44] hover:bg-[#b88c3a] text-[#0E1512] font-bold text-xs shadow-md transition-colors"
                >
                  <FileDown className="w-4 h-4" />
                  <span>Download Resume (PDF)</span>
                </button>
              ) : (
                <button
                  id="confirm-generate-docx-btn"
                  type="button"
                  onClick={() => handleDownloadDocx(activeResult)}
                  className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-[#0E1512] font-bold text-xs shadow-md transition-colors"
                >
                  <FileText className="w-4 h-4" />
                  <span>Download Resume (.DOCX)</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Clean Black & White Professional Layout for Native Browser Print / Print to PDF */}
      {activeResult && (
        <div id="printable-capability-dossier" className="hidden print:block print-dossier-root">
          {/* Document Header */}
          <div className="print-dossier-header">
            <div className="print-dossier-title">
              {candidateName.trim().toUpperCase()}
            </div>
            <div className="print-dossier-subtitle">
              {activeResult.commercialTitle.toUpperCase()}
            </div>
            <div className="print-dossier-meta">
              {[
                candidateLocation.trim() || 'Georgia Logistics & Trade Corridor (Atlanta / Macon)',
                candidatePhone.trim() || 'Direct Phone: Available upon interview',
                candidateEmail.trim() || 'Email: Available upon direct contact'
              ].join('  |  ')}
            </div>
          </div>

          {/* Section: Commercial Capability Summary (AI-drafted, user-edited) */}
          <div className="print-section">
            <div className="print-section-heading">
              1. Commercial Capability Summary <span className="font-normal">[AI-DRAFTED — VERIFY BEFORE USE]</span>
            </div>
            <p className="text-xs leading-relaxed text-black mb-3">
              {activeResult.summary}
            </p>
          </div>

          {/* Section: Core Competencies (4 Hard & 4 Soft Skills) */}
          <div className="print-section">
            <div className="print-section-heading">
              2. Core Competencies & Transferable Assets
            </div>
            <div className="grid grid-cols-2 gap-3 mb-3">
              <div className="print-competency-box">
                <div className="font-bold text-xs uppercase mb-1 border-b border-black pb-1">
                  Technical & Hard Skills
                </div>
                <ul className="list-disc pl-4 text-xs space-y-1">
                  {activeResult.competencies.hardSkills.map((skill, i) => (
                    <li key={i}>{skill}</li>
                  ))}
                </ul>
              </div>

              <div className="print-competency-box">
                <div className="font-bold text-xs uppercase mb-1 border-b border-black pb-1">
                  High-Agency Execution Skills
                </div>
                <ul className="list-disc pl-4 text-xs space-y-1">
                  {activeResult.competencies.softSkills.map((skill, i) => (
                    <li key={i}>{skill}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>

          {/* Section: High-Impact Outcome Resume Bullets */}
          <div className="print-section">
            <div className="print-section-heading">
              3. AI-Drafted Resume Bullets (Verify Before Use)
            </div>
            <div className="space-y-2 mb-3">
              {activeResult.resumeBullets.map((bullet, i) => (
                <div key={i} className="print-bullet-item">
                  <strong>•</strong> {bullet}
                </div>
              ))}
            </div>
          </div>

          {/* Section: Georgia Corridor Pathway & Training Alignment */}
          <div className="print-section">
            <div className="print-section-heading">
              4. Georgia Corridor Career Pathway & Training Alignment
            </div>
            <div className="print-competency-box">
              <p className="text-xs leading-relaxed font-semibold mb-1">
                {activeResult.gaPathway}
              </p>
              <p className="text-[10px] text-stone-700">
                Placement & Training Tracks: Technical College System of Georgia (TCSG) HOPE Career Grant | Georgia Registered Apprenticeships | Research each employer directly — the app does not verify fair-chance status.
              </p>
            </div>
          </div>

          {/* Print Footer */}
          <div className="mt-4 pt-2 border-t border-black text-[9px] text-stone-600 flex justify-between">
            <span>RRR Capability Engine & Career Architect — Reentry Career Dossier</span>
            <span>Generated: {new Date().toLocaleDateString()} | ATS-Compliant Format</span>
          </div>
        </div>
      )}
    </div>
  );
};
