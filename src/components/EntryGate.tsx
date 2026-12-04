import React from 'react';
import {
  MessageCircle,
  Mic,
  KeyRound,
  ArrowRight,
  Sparkles,
  Layers,
  Landmark,
  ListTodo,
  Compass,
  LifeBuoy,
} from 'lucide-react';
import { AppMode } from '../types';

export type EntryRoute =
  | { kind: 'vault'; category: string }
  | { kind: 'mode'; mode: AppMode };

/** Floating voice pill for ToolHome: opens the console voice/prompt input. */
export const VoicePill: React.FC<{ onClick: () => void }> = ({ onClick }) => (
  <button
    type="button"
    onClick={onClick}
    aria-label="Use your voice — opens the console, where the microphone button is"
    style={{ bottom: 'calc(1.25rem + env(safe-area-inset-bottom, 0px))', right: 'calc(1.25rem + env(safe-area-inset-right, 0px))' }}
    className="fixed z-40 inline-flex items-center gap-2 min-h-[44px] px-4 rounded-full bg-[#C99A44] text-[#0E1512] font-semibold text-sm shadow-2xl border border-[#C99A44] hover:bg-[#C99A44]/90 active:scale-[0.98] transition-all"
  >
    <Mic className="w-4 h-4" />
    <span>Voice</span>
  </button>
);

interface EntryGateProps {
  onBegin: () => void;
  onContinue: () => void;
}

export const EntryGate: React.FC<EntryGateProps> = ({ onBegin, onContinue }) => {
  return (
    <div className="max-w-xl mx-auto w-full overflow-x-clip py-6 sm:py-10">
      <div className="text-center">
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
          <h2 className="relative inline-block bg-[#0E1512] px-3 text-4xl sm:text-5xl font-bold font-serif tracking-tight text-[#F4EDE1] leading-tight">
            RealReentryRegister
          </h2>
        </div>
        <p className="mt-2 text-lg sm:text-xl font-serif italic text-[#C99A44]">
          Reentry... REALLY!
        </p>
      </div>

      <div className="mt-8 text-center space-y-3">
        <h3 className="text-2xl sm:text-3xl font-serif font-bold text-[#F4EDE1] leading-snug">
          Begin your plan.
        </h3>
        <p className="text-base text-[#F4EDE1]/80 leading-relaxed max-w-md mx-auto">
          Answer a few questions in your own words. The plan gets built from what is actually true.
        </p>
      </div>

      <div className="mt-8 space-y-3">
        <button
          id="welcome-begin-btn"
          type="button"
          onClick={onBegin}
          className="w-full min-h-[56px] inline-flex items-center justify-center gap-2 rounded-2xl bg-[#C99A44] text-[#0E1512] text-lg font-bold shadow-xl transition-all hover:bg-[#b88c3a] active:scale-[0.99]"
        >
          <span>Begin</span>
          <ArrowRight className="w-5 h-5" />
        </button>

        <button
          id="welcome-continue-btn"
          type="button"
          onClick={onContinue}
          className="w-full min-h-[56px] inline-flex items-center justify-center gap-2 rounded-2xl bg-[#2F4A3E] text-[#F4EDE1] border border-[#C99A44]/60 text-lg font-semibold transition-all hover:border-[#C99A44] active:scale-[0.99]"
        >
          <span>Continue</span>
        </button>
      </div>
    </div>
  );
};

interface ToolHomeProps {
  onNavigateMode: (mode: AppMode) => void;
  onOpenConsole: () => void;
  onVoice: () => void;
  onHumanReview?: () => void;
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
    id: 'toolhome-card-human-review',
    title: 'Ask for a human review',
    description: 'Send your answers, word for word, to the founder of RealReentryRegister for a personal review and reply.',
    icon: <LifeBuoy className="w-5 h-5" />,
    action: (p) => p.onHumanReview?.(),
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
              urgent. Driven by the person's own stated priority (top
              open need), not by the tracker (Case 001 fix, Dec 4, 2026). */}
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
              <div className="w-10 h-10 rounded-xl bg-[#0E1512]/40 border border-[#C99A44]/30 flex items-center justify-center text-[#C99A44] group-hover:scale-110 transition-transform">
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
            <div className="w-10 h-10 rounded-xl bg-[#0E1512]/40 border border-[#C99A44]/30 flex items-center justify-center text-[#C99A44] group-hover:scale-110 transition-transform">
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
