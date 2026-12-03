import React, { useState } from 'react';
import {
  BedDouble,
  UtensilsCrossed,
  Bus,
  Briefcase,
  FileText,
  Wallet,
  MessageCircle,
  Mic,
  KeyRound,
  Check,
  ArrowRight,
  Sparkles,
  Layers,
  Landmark,
  ListTodo,
  Compass,
} from 'lucide-react';
import { AppMode } from '../types';
import type { NeedCategory as TriageNeedCategory } from '../utils/needsTriage';

/**
 * Slice 1 of the redesign (spec: redesign-spec-2026-12-01.md §§2–3, 7).
 *
 * The new first screen. State 1 (new visitor): emblem + wordmark +
 * tagline, the opening question as large tap choices, a one-tap skip to
 * the tool home, and the "unlock it" line for returning users. The
 * unlock line opens the Saved panel, where the live cross-device
 * profile (access code + PIN, recovery code as fallback) unlocks.
 * State 2 (profile unlocked this session) renders the tailored home
 * (ToolHome with the tailored sections) instead of this gate.
 *
 * Routing follows the urgent-needs triage order in
 * src/utils/needsTriage.ts (housing 1, food 2, ID & documents 3,
 * transportation 4, money & banking 5): the most urgent tapped need wins
 * and lands on its Georgia Vault category. Work sits below the basic
 * needs (it is not a triage need) and opens the Translator. "Something
 * else" opens the AI Advisor.
 */

export type EntryRoute =
  | { kind: 'vault'; category: string }
  | { kind: 'mode'; mode: AppMode };

type ChoiceId = TriageNeedCategory | 'work' | 'something_else';

interface EntryChoice {
  id: ChoiceId;
  label: string;
  icon: React.ReactNode;
  /** Triage urgency (lower wins). Mirrors NEED_PATTERN_SETS in needsTriage.ts; work = 6, something_else = handled separately. */
  urgency: number;
  route: EntryRoute;
}

const CHOICES: EntryChoice[] = [
  {
    id: 'housing',
    label: 'A place to sleep',
    icon: <BedDouble className="w-6 h-6" />,
    urgency: 1,
    route: { kind: 'vault', category: 'Housing & Support' },
  },
  {
    id: 'food',
    label: 'Food',
    icon: <UtensilsCrossed className="w-6 h-6" />,
    urgency: 2,
    route: { kind: 'vault', category: 'Food Assistance' },
  },
  {
    id: 'id_documents',
    label: 'Paperwork or ID',
    icon: <FileText className="w-6 h-6" />,
    urgency: 3,
    route: { kind: 'vault', category: 'Vital Records & DDS' },
  },
  {
    id: 'transportation',
    label: 'Getting to places',
    icon: <Bus className="w-6 h-6" />,
    urgency: 4,
    route: { kind: 'vault', category: 'Transit & Mobility' },
  },
  {
    id: 'money',
    label: 'Money or banking',
    icon: <Wallet className="w-6 h-6" />,
    urgency: 5,
    route: { kind: 'vault', category: 'Second Chance Banking' },
  },
  {
    id: 'work',
    label: 'Work',
    icon: <Briefcase className="w-6 h-6" />,
    urgency: 6,
    route: { kind: 'mode', mode: 'translator' },
  },
  {
    id: 'something_else',
    label: 'Something else',
    icon: <MessageCircle className="w-6 h-6" />,
    urgency: 99,
    route: { kind: 'mode', mode: 'advisor' },
  },
];

/** Floating voice pill (spec §7): a side door, never a screen of its own.
 *  It opens the Unified Console, whose prompt box carries the app's
 *  existing voice input (microphone button in PromptTextarea). */
export const VoicePill: React.FC<{ onClick: () => void }> = ({ onClick }) => (
  <button
    type="button"
    onClick={onClick}
    aria-label="Use your voice — opens the console, where the microphone button is"
    className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2 min-h-[44px] px-4 rounded-full bg-[#C99A44] text-[#0B0F0E] font-semibold text-sm shadow-2xl border border-[#C99A44] hover:bg-[#C99A44]/90 active:scale-[0.98] transition-all"
  >
    <Mic className="w-4 h-4" />
    <span>Voice</span>
  </button>
);

interface EntryGateProps {
  onRoute: (route: EntryRoute) => void;
  onShowTools: () => void;
  onVoice: () => void;
  /** Opens the Saved panel, where the cross-device profile unlock lives. */
  onUnlock: () => void;
  /** True when this device already carries a profile access code. */
  hasProfileOnDevice?: boolean;
}

export const EntryGate: React.FC<EntryGateProps> = ({ onRoute, onShowTools, onVoice, onUnlock, hasProfileOnDevice = false }) => {
  const [selected, setSelected] = useState<Set<ChoiceId>>(new Set());

  const toggle = (id: ChoiceId) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleContinue = () => {
    const picked = CHOICES.filter((c) => selected.has(c.id) && c.id !== 'something_else');
    if (picked.length === 0) {
      // Only "Something else" (or somehow nothing routed): the advisor.
      onRoute({ kind: 'mode', mode: 'advisor' });
      return;
    }
    picked.sort((a, b) => a.urgency - b.urgency);
    onRoute(picked[0].route);
  };

  return (
    <div className="max-w-2xl mx-auto w-full">
      {/* Brand moment — the approved emblem, the wordmark, then the
          tagline, then the question. No description line under the
          tagline (decided Dec 1, 2026). The design mix (Dec 2, 2026):
          the emblem as the mark, plus ONE single gold line behind the
          header text — exactly one line, per Ivy's refinement. */}
      <div className="text-center pt-4 sm:pt-8 pb-6">
        <img
          src="/icon.svg"
          alt="RealReentryRegister emblem"
          className="w-24 h-[86px] mx-auto rounded-2xl shadow-lg object-cover"
        />
        <div className="relative mt-4 py-1">
          <span
            aria-hidden="true"
            className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-screen max-w-none h-px bg-[#C99A44]/40"
          />
          <h2 className="relative inline-block bg-[#0B0F0E] px-3 text-4xl sm:text-5xl font-bold font-serif tracking-tight text-[#F4EDE1] leading-tight">
            RealReentryRegister
          </h2>
        </div>
        <p className="mt-2 text-lg sm:text-xl font-serif italic text-[#C99A44]">
          Reentry... REALLY!
        </p>
      </div>

      <h3 className="text-2xl sm:text-3xl font-serif font-bold text-[#F4EDE1] text-center leading-snug">
        What matters most right now?
      </h3>
      <p className="text-center text-sm text-[#F4EDE1]/70 mt-2">
        Tap everything that applies. You can pick more than one.
      </p>

      {/* Opening choices — large tap targets (≥56px), multi-select. */}
      <div className="mt-6 space-y-3" role="group" aria-label="What matters most right now?">
        {CHOICES.map((choice) => {
          const isPicked = selected.has(choice.id);
          return (
            <button
              key={choice.id}
              type="button"
              aria-pressed={isPicked}
              onClick={() => toggle(choice.id)}
              className={`w-full min-h-[56px] flex items-center gap-4 px-5 py-3 rounded-2xl border text-left transition-all active:scale-[0.99] ${
                isPicked
                  ? 'bg-[#2F4A3E] border-[#C99A44] shadow-lg'
                  : 'bg-[#2F4A3E]/60 border-[#F4EDE1]/15 hover:border-[#C99A44]/60'
              }`}
            >
              <span
                className={`w-11 h-11 shrink-0 rounded-xl flex items-center justify-center border ${
                  isPicked
                    ? 'bg-[#C99A44] text-[#0B0F0E] border-[#C99A44]'
                    : 'bg-[#0B0F0E]/40 text-[#C99A44] border-[#C99A44]/30'
                }`}
              >
                {choice.icon}
              </span>
              <span className="flex-1 text-lg font-semibold text-[#F4EDE1]">{choice.label}</span>
              {isPicked && (
                <span className="w-7 h-7 shrink-0 rounded-full bg-[#C99A44] text-[#0B0F0E] flex items-center justify-center">
                  <Check className="w-4 h-4" />
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Continue — routes to the help for the most urgent tapped need. */}
      <button
        type="button"
        onClick={handleContinue}
        disabled={selected.size === 0}
        className="mt-6 w-full min-h-[56px] inline-flex items-center justify-center gap-2 rounded-2xl bg-[#C99A44] text-[#0B0F0E] text-lg font-bold shadow-xl transition-all enabled:hover:bg-[#C99A44]/90 enabled:active:scale-[0.99] disabled:opacity-40 disabled:cursor-not-allowed"
      >
        <span>Continue</span>
        <ArrowRight className="w-5 h-5" />
      </button>

      {/* The one-tap skip — a suggestion, not a gate (Ivy's ruling). */}
      <button
        type="button"
        onClick={onShowTools}
        className="mt-4 w-full min-h-[44px] inline-flex items-center justify-center text-base text-[#F4EDE1]/85 underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors"
      >
        Just show me the tools
      </button>

      {/* Returning-user line — on the front door, findable fast (decided
          Dec 1, 2026). Cross-device profiles are live (Dec 2, 2026):
          this opens the Saved panel, where the profile unlocks with its
          access code + PIN (recovery code if those are lost). */}
      <div className="mt-6 text-center">
        <button
          type="button"
          onClick={onUnlock}
          className="inline-flex items-center gap-2 min-h-[44px] px-3 text-sm text-[#F4EDE1]/70 hover:text-[#F4EDE1] transition-colors"
        >
          <KeyRound className="w-4 h-4 text-[#C99A44]" />
          <span className="underline decoration-[#C99A44]/50 underline-offset-4">
            I have a profile — unlock it
          </span>
        </button>
        {hasProfileOnDevice && (
          <p className="mt-1 text-xs text-[#C99A44]/90">
            A profile was opened on this device before — unlock it to pick up where it left off.
          </p>
        )}
      </div>

      <VoicePill onClick={onVoice} />
    </div>
  );
};

interface ToolHomeProps {
  onNavigateMode: (mode: AppMode) => void;
  onOpenConsole: () => void;
  onVoice: () => void;
  /** State 2 (spec §4): set when a profile is unlocked this session.
   *  The tailored home then leads with the urgent card and the work in
   *  progress, ahead of the tool cards. */
  tailored?: {
    urgentLabel: string | null;
    urgentAction: (() => void) | null;
    inProgress: { label: string; detail: string; action: () => void }[];
    onOpenProfile: () => void;
  } | null;
}

interface ToolCard {
  id: string;
  title: string;
  description: string;
  icon: React.ReactNode;
  action: (props: ToolHomeProps) => void;
}

// The baseline tool home: the same tools the Unified Console offers,
// as large cards with the same plain one-line descriptions — no
// terminal/console framing on this surface.
const TOOL_CARDS: ToolCard[] = [
  {
    id: 'toolhome-card-translator',
    title: 'Turn my work into words employers use',
    description: 'Jobs you did inside, translated for a job application.',
    icon: <Sparkles className="w-5 h-5" />,
    action: (p) => p.onNavigateMode('translator'),
  },
  {
    id: 'toolhome-card-resume',
    title: 'Build a resume or cover letter',
    description: 'Start from your experience, step by step.',
    icon: <Layers className="w-5 h-5" />,
    action: (p) => p.onNavigateMode('resume_builder'),
  },
  {
    id: 'toolhome-card-vault',
    title: 'Find Georgia help',
    description: 'Housing, ID, transportation, and more, with phone numbers.',
    icon: <Landmark className="w-5 h-5" />,
    action: (p) => p.onNavigateMode('georgia_vault'),
  },
  {
    id: 'toolhome-card-tracker',
    title: 'Track what I still need',
    description: 'Employment, housing, ID, support — in one list.',
    icon: <ListTodo className="w-5 h-5" />,
    action: (p) => p.onNavigateMode('tracker'),
  },
  {
    id: 'toolhome-card-decision-tree',
    title: 'Figure out my next step',
    description: 'Not sure where to start? Answer a few questions.',
    icon: <Compass className="w-5 h-5" />,
    action: (p) => p.onNavigateMode('decision_tree'),
  },
];

export const ToolHome: React.FC<ToolHomeProps> = (props) => {
  const tailored = props.tailored ?? null;
  return (
    <div className="max-w-3xl mx-auto w-full">
      {tailored ? (
        <>
          <h3 className="text-2xl sm:text-3xl font-serif font-bold text-[#F4EDE1] leading-snug">
            Your home
          </h3>

          {/* Spec §4.1 — Needs attention now. Gold-edged, exactly as
              tall as what is in it; a quiet line when nothing is
              urgent. Driven by the highest-priority open tracker item. */}
          {tailored.urgentLabel && tailored.urgentAction ? (
            <button
              type="button"
              onClick={tailored.urgentAction}
              className="mt-5 w-full text-left rounded-2xl border-2 border-[#C99A44] bg-[#2F4A3E] p-5 shadow-lg transition-all hover:scale-[1.01] active:scale-[0.99]"
            >
              <span className="block text-[11px] font-mono uppercase tracking-wider text-[#C99A44]">
                Needs attention now
              </span>
              <span className="block mt-1.5 text-base font-semibold text-[#F4EDE1] leading-relaxed">
                {tailored.urgentLabel}
              </span>
              <span className="mt-3 flex items-center gap-1 text-[11px] font-mono text-[#C99A44]">
                Tap to open <ArrowRight className="w-3.5 h-3.5" />
              </span>
            </button>
          ) : (
            <p className="mt-5 rounded-2xl border border-[#F4EDE1]/15 bg-[#2F4A3E]/50 px-5 py-4 text-sm text-[#F4EDE1]/75">
              Nothing urgent right now.
            </p>
          )}

          {/* Spec §4.2 — Your work in progress, resumable in one tap. */}
          {tailored.inProgress.length > 0 && (
            <div className="mt-6">
              <h4 className="text-sm font-mono uppercase tracking-wider text-[#C99A44]">
                Your work in progress
              </h4>
              <div className="mt-3 space-y-2.5">
                {tailored.inProgress.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={item.action}
                    className="w-full min-h-[44px] flex items-center justify-between gap-3 rounded-xl border border-[#F4EDE1]/15 bg-[#2F4A3E]/60 px-4 py-3 text-left transition-all hover:border-[#C99A44]/60 active:scale-[0.99]"
                  >
                    <span>
                      <span className="block text-sm font-semibold text-[#F4EDE1]">{item.label}</span>
                      <span className="block text-xs text-[#F4EDE1]/70 mt-0.5">{item.detail}</span>
                    </span>
                    <ArrowRight className="w-4 h-4 shrink-0 text-[#C99A44]" />
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Spec §4.4 — Your profile. */}
          <button
            type="button"
            onClick={tailored.onOpenProfile}
            className="mt-6 inline-flex items-center gap-2 min-h-[44px] px-3 text-sm text-[#F4EDE1]/80 hover:text-[#F4EDE1] transition-colors"
          >
            <KeyRound className="w-4 h-4 text-[#C99A44]" />
            <span className="underline decoration-[#C99A44]/50 underline-offset-4">
              Your profile — answers, needs, and saved work
            </span>
          </button>

          <h4 className="mt-8 text-xl sm:text-2xl font-serif font-bold text-[#F4EDE1] leading-snug">
            All the tools
          </h4>
        </>
      ) : (
        <>
          <h3 className="text-2xl sm:text-3xl font-serif font-bold text-[#F4EDE1] leading-snug">
            All the tools
          </h3>
          <p className="text-sm text-[#F4EDE1]/70 mt-2">
            Pick the one that matches what you need to do.
          </p>
        </>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-6">
        {TOOL_CARDS.map((card) => (
          <button
            key={card.id}
            id={card.id}
            type="button"
            onClick={() => card.action(props)}
            className="group relative rounded-2xl bg-[#2F4A3E] hover:bg-[#2F4A3E]/95 border border-[#F4EDE1]/15 hover:border-[#C99A44]/80 p-5 transition-all duration-200 hover:scale-[1.01] active:scale-[0.99] shadow-lg flex flex-col justify-between text-left min-h-[44px]"
          >
            <div className="space-y-3">
              <div className="w-10 h-10 rounded-xl bg-[#0B0F0E]/40 border border-[#C99A44]/30 flex items-center justify-center text-[#C99A44] group-hover:scale-110 transition-transform">
                {card.icon}
              </div>
              <div>
                <span className="block text-base font-bold text-[#F4EDE1] font-serif tracking-tight group-hover:text-[#C99A44] transition-colors">
                  {card.title}
                </span>
                <span className="block text-sm text-[#F4EDE1]/80 mt-1.5 leading-relaxed font-sans">
                  {card.description}
                </span>
              </div>
            </div>
            <div className="mt-4 pt-3 border-t border-[#F4EDE1]/15 flex items-center justify-between text-[11px] font-mono text-[#C99A44] group-hover:underline">
              <span>Tap to open</span>
              <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
            </div>
          </button>
        ))}

        {/* The console stays one tap away — free-form work, typing or voice. */}
        <button
          id="toolhome-card-console"
          type="button"
          onClick={props.onOpenConsole}
          className="group relative rounded-2xl bg-[#2F4A3E] hover:bg-[#2F4A3E]/95 border border-[#F4EDE1]/15 hover:border-[#C99A44]/80 p-5 transition-all duration-200 hover:scale-[1.01] active:scale-[0.99] shadow-lg flex flex-col justify-between text-left min-h-[44px] md:col-span-2"
        >
          <div className="space-y-3">
            <div className="w-10 h-10 rounded-xl bg-[#0B0F0E]/40 border border-[#C99A44]/30 flex items-center justify-center text-[#C99A44] group-hover:scale-110 transition-transform">
              <MessageCircle className="w-5 h-5" />
            </div>
            <div>
              <span className="block text-base font-bold text-[#F4EDE1] font-serif tracking-tight group-hover:text-[#C99A44] transition-colors">
                Say it in your own words
              </span>
              <span className="block text-sm text-[#F4EDE1]/80 mt-1.5 leading-relaxed font-sans">
                Describe what you need and work it through step by step — typing or voice.
              </span>
            </div>
          </div>
          <div className="mt-4 pt-3 border-t border-[#F4EDE1]/15 flex items-center justify-between text-[11px] font-mono text-[#C99A44] group-hover:underline">
            <span>Tap to open</span>
            <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
          </div>
        </button>
      </div>

      <VoicePill onClick={props.onVoice} />
    </div>
  );
};
