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
import {
  ProfileCreate,
  ProfileUnlock,
  ProfileRemoteUnlock,
  ProfileCreateResult,
  ProfileRemoteUnlockResult,
} from './ProfileGate';

/**
 * Slice 1 of the redesign (spec: redesign-spec-2026-12-01.md §§2–3, 7),
 * with the Slice 2 profile flows (§§5–6) wired into the gate.
 *
 * The new first screen. State 1 (new visitor) only: wordmark + tagline,
 * the opening question as large tap choices, a one-tap skip to the tool
 * home, and the "unlock it" line for returning users.
 *
 * Slice 2: the gate also carries the profile doors. "Save a profile on
 * this device" opens the create flow (ProfileGate — sealed statement,
 * then a 4–6 digit PIN); when a profile exists on the device, "I have a
 * profile — unlock it" opens the real PIN unlock instead of the Slice 1
 * explanation note. All crypto and storage live in App via
 * utils/profile — this component only collects the PIN and reports the
 * assessment answers the person tapped.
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

export type EntryChoiceId = TriageNeedCategory | 'work' | 'something_else';

export interface EntryChoice {
  id: EntryChoiceId;
  label: string;
  icon: React.ReactNode;
  /** Triage urgency (lower wins). Mirrors NEED_PATTERN_SETS in needsTriage.ts; work = 6, something_else = handled separately. */
  urgency: number;
  route: EntryRoute;
}

/** Exported for Slice 3: the tailored home's profile view re-runs this
 *  same assessment to edit the stored answers. */
export const ENTRY_CHOICES: EntryChoice[] = [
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
  /** Slice 2: a sealed profile exists in this device's storage. */
  profileExists: boolean;
  /** Slice 2: the assessment answers the person tapped, reported on
   *  Continue — recorded into the active profile, or held to seed one
   *  created later in the visit. */
  onAssessmentAnswered?: (selectedChoiceIds: string[]) => void;
  /** Slice 2: create + store a profile under this PIN (App seeds it
   *  from the held assessment answers). Slice 4: a profile name means
   *  the other-devices copy was turned on at creation; the result
   *  names a taken name or a failed copy instead of a bare false. */
  onCreateProfile: (
    pin: string,
    addressedAs?: string,
    syncHandle?: string,
  ) => Promise<ProfileCreateResult>;
  /** Slice 2: unlock the stored profile with this PIN. Resolves true
   *  on success; false means wrong PIN. */
  onUnlockProfile: (pin: string) => Promise<boolean>;
  /** Slice 4: open a profile kept on another device — profile name +
   *  PIN, fetched and unlocked on this device. */
  onRemoteUnlockProfile: (handle: string, pin: string) => Promise<ProfileRemoteUnlockResult>;
  /** Slice 4: the profile name when the stored profile's
   *  other-devices copy is on (start-over copy names it). */
  syncHandle?: string | null;
  /** Slice 2: wipe the stored profile ciphertext for good (start over). */
  onStartOverProfile: () => void;
  /** Slice 2: a profile just became active — App lands the person on
   *  the tool home with the profile active underneath. */
  onProfileActive: () => void;
}

export const EntryGate: React.FC<EntryGateProps> = ({
  onRoute,
  onShowTools,
  onVoice,
  profileExists,
  onAssessmentAnswered,
  onCreateProfile,
  onUnlockProfile,
  onRemoteUnlockProfile,
  syncHandle,
  onStartOverProfile,
  onProfileActive,
}) => {
  const [selected, setSelected] = useState<Set<EntryChoiceId>>(new Set());
  const [gateView, setGateView] = useState<'gate' | 'create' | 'unlock' | 'remote'>('gate');

  const toggle = (id: EntryChoiceId) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleContinue = () => {
    // Slice 2: the tapped answers belong to the profile (active now, or
    // held as the seed for one created later in this visit).
    onAssessmentAnswered?.(ENTRY_CHOICES.filter((c) => selected.has(c.id)).map((c) => c.id));
    const picked = ENTRY_CHOICES.filter((c) => selected.has(c.id) && c.id !== 'something_else');
    if (picked.length === 0) {
      // Only "Something else" (or somehow nothing routed): the advisor.
      onRoute({ kind: 'mode', mode: 'advisor' });
      return;
    }
    picked.sort((a, b) => a.urgency - b.urgency);
    onRoute(picked[0].route);
  };

  if (gateView === 'create') {
    return (
      <ProfileCreate
        onCreate={async (pin, addressedAs, syncHandle) => {
          const result = await onCreateProfile(pin, addressedAs, syncHandle);
          if (result === 'ok') onProfileActive();
          return result;
        }}
        onCancel={() => setGateView('gate')}
      />
    );
  }

  if (gateView === 'unlock') {
    return (
      <ProfileUnlock
        onUnlock={async (pin) => {
          const ok = await onUnlockProfile(pin);
          if (ok) onProfileActive();
          return ok;
        }}
        onStartOver={() => {
          onStartOverProfile();
          setGateView('gate');
        }}
        onCancel={() => setGateView('gate')}
        syncHandle={syncHandle}
      />
    );
  }

  if (gateView === 'remote') {
    return (
      <ProfileRemoteUnlock
        onRemoteUnlock={async (handle, pin) => {
          const result = await onRemoteUnlockProfile(handle, pin);
          if (result === 'ok') onProfileActive();
          return result;
        }}
        onCancel={() => setGateView('gate')}
      />
    );
  }

  return (
    <div className="max-w-2xl mx-auto w-full">
      {/* Brand moment — wordmark, then the tagline, then the question.
          No description line under the tagline (decided Dec 1, 2026). */}
      <div className="text-center pt-4 sm:pt-8 pb-6">
        <h2 className="text-4xl sm:text-5xl font-bold font-serif tracking-tight text-[#F4EDE1] leading-tight">
          RealReentryRegister
        </h2>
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
        {ENTRY_CHOICES.map((choice) => {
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

      {/* Profile doors (Slice 2) — on the front door, findable fast
          (decided Dec 1, 2026). With no profile on this device, the
          door is creating one; with one stored, the door is the real
          PIN unlock. Everything on this screen also works with no
          profile at all — a profile is a door, not a gate. */}
      <div className="mt-6 text-center space-y-1">
        {profileExists ? (
          <button
            type="button"
            onClick={() => setGateView('unlock')}
            className="inline-flex items-center gap-2 min-h-[44px] px-3 text-sm text-[#F4EDE1]/70 hover:text-[#F4EDE1] transition-colors"
          >
            <KeyRound className="w-4 h-4 text-[#C99A44]" />
            <span className="underline decoration-[#C99A44]/50 underline-offset-4">
              I have a profile — unlock it
            </span>
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={() => setGateView('create')}
              className="inline-flex items-center gap-2 min-h-[44px] px-3 text-sm text-[#F4EDE1]/70 hover:text-[#F4EDE1] transition-colors"
            >
              <KeyRound className="w-4 h-4 text-[#C99A44]" />
              <span className="underline decoration-[#C99A44]/50 underline-offset-4">
                Save a profile on this device
              </span>
            </button>
            {/* Slice 4: the new-device door — a profile kept on other
                devices opens here with its name and PIN. Shown only
                when this device holds no profile of its own. */}
            <div>
              <button
                type="button"
                onClick={() => setGateView('remote')}
                className="inline-flex items-center gap-2 min-h-[44px] px-3 text-sm text-[#F4EDE1]/70 hover:text-[#F4EDE1] transition-colors"
              >
                <KeyRound className="w-4 h-4 text-[#C99A44]" />
                <span className="underline decoration-[#C99A44]/50 underline-offset-4">
                  Open a profile kept on another device
                </span>
              </button>
            </div>
          </>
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
  return (
    <div className="max-w-3xl mx-auto w-full">
      <h3 className="text-2xl sm:text-3xl font-serif font-bold text-[#F4EDE1] leading-snug">
        All the tools
      </h3>
      <p className="text-sm text-[#F4EDE1]/70 mt-2">
        Pick the one that matches what you need to do.
      </p>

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
