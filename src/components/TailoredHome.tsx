import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  Compass,
  FileText,
  Layers,
  ListTodo,
  Lock,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import { AppMode, TrackerItem, TranslationResult, FullApplicationPackage, DecisionHistoryEntry } from '../types';
import type { ProfileData } from '../utils/profile';
import type { NeedCategory } from '../utils/needsTriage';
import { ENTRY_CHOICES, EntryChoiceId, ToolHome } from './EntryGate';

/**
 * The tailored home (Slice 3 — redesign spec §4). Shown instead of the
 * baseline tool home whenever a profile is active this session.
 *
 * Top to bottom, per the spec:
 *   1. "Needs attention now" — the urgent card. Gold-edged, exactly as
 *      tall as its contents: the profile's active needs in triage
 *      urgency order, each with its next-step route (the same
 *      need → Georgia Vault category routing Slice 1 built) and a
 *      "Mark addressed" control. No active needs: the card collapses
 *      to one quiet line.
 *   2. "Your work in progress" — tracker items, the current
 *      translation, application packages, decision steps, each
 *      resumable in one tap. Ordered by most recent activity, so the
 *      work the person is actually doing leads the section; the urgent
 *      card above always leads the screen.
 *   3. The tools — Slice 1's tool home cards, unchanged.
 *   4. "Your profile" — the stored answers (dated, editable by
 *      re-running the assessment), the needs list with statuses, the
 *      address preference, and the sealed statement in plain language.
 *
 * Copy rules: plain language, no "we", no coaching jargon, no CTA.
 */

interface TailoredHomeProps {
  profile: ProfileData;
  trackerItems: TrackerItem[];
  currentTranslation: TranslationResult | null;
  applicationPackages: FullApplicationPackage[];
  decisionHistory: DecisionHistoryEntry[];
  onNavigateMode: (mode: AppMode) => void;
  onOpenConsole: () => void;
  onVoice: () => void;
  /** Next step for a need: its Georgia Vault category. */
  onOpenVaultCategory: (category: string) => void;
  onSetNeedStatus: (category: NeedCategory, status: 'active' | 'addressed') => void;
  /** Re-run / edit the opening assessment; answers update the profile. */
  onAssessmentAnswered: (selectedChoiceIds: string[]) => void;
  onUpdateAddressedAs: (value: string | undefined) => void;
  onLockProfile: () => void;
  /** Slice 4: the profile name when the other-devices copy is on,
   *  else null. Sync is off by default and per profile. */
  syncHandle: string | null;
  /** ISO timestamp of the last successful copy, when known. */
  syncLastSyncedAt: string | null;
  onEnableSync: (handle: string) => Promise<'ok' | 'handle-taken' | 'unreachable'>;
  onDisableSync: () => Promise<'deleted' | 'copy-left'>;
}

const sectionHeadingClass =
  'text-xl sm:text-2xl font-serif font-bold text-[#F4EDE1] leading-snug';
const quietLineClass = 'text-sm text-[#F4EDE1]/70';

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
}

interface WorkEntry {
  id: string;
  icon: React.ReactNode;
  title: string;
  detail: string;
  /** ISO timestamp of the latest activity in this set ('' when none). */
  activity: string;
  action: () => void;
}

export const TailoredHome: React.FC<TailoredHomeProps> = ({
  profile,
  trackerItems,
  currentTranslation,
  applicationPackages,
  decisionHistory,
  onNavigateMode,
  onOpenConsole,
  onVoice,
  onOpenVaultCategory,
  onSetNeedStatus,
  onAssessmentAnswered,
  onUpdateAddressedAs,
  onLockProfile,
  syncHandle,
  syncLastSyncedAt,
  onEnableSync,
  onDisableSync,
}) => {
  const [editingAnswers, setEditingAnswers] = useState(false);
  const [draftChoices, setDraftChoices] = useState<Set<EntryChoiceId>>(new Set());
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [syncFormOpen, setSyncFormOpen] = useState(false);
  const [draftHandle, setDraftHandle] = useState('');
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncNote, setSyncNote] = useState<string | null>(null);
  const [confirmingSyncOff, setConfirmingSyncOff] = useState(false);

  const activeNeeds = profile.needs
    .filter((n) => n.status === 'active')
    .sort((a, b) => a.urgency - b.urgency);

  /* ---- Work in progress, ordered by most recent activity ---------- */
  const workEntries: WorkEntry[] = [];
  if (trackerItems.length > 0) {
    const recent = [...trackerItems].sort((a, b) =>
      (b.dateUpdated || b.dateAdded).localeCompare(a.dateUpdated || a.dateAdded),
    )[0];
    workEntries.push({
      id: 'work-tracker',
      icon: <ListTodo className="w-5 h-5" />,
      title:
        trackerItems.length === 1
          ? '1 employer target in the tracker'
          : `${trackerItems.length} employer targets in the tracker`,
      detail: `Most recent: ${recent.company} — ${recent.role}`,
      activity: recent.dateUpdated || recent.dateAdded || '',
      action: () => onNavigateMode('tracker'),
    });
  }
  if (currentTranslation) {
    workEntries.push({
      id: 'work-translation',
      icon: <Sparkles className="w-5 h-5" />,
      title: 'Experience translation',
      detail: currentTranslation.commercialTitle,
      activity: currentTranslation.timestamp || '',
      action: () => onNavigateMode('translator'),
    });
  }
  if (applicationPackages.length > 0) {
    const latest = [...applicationPackages].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    workEntries.push({
      id: 'work-packages',
      icon: <Layers className="w-5 h-5" />,
      title:
        applicationPackages.length === 1
          ? '1 application package'
          : `${applicationPackages.length} application packages`,
      detail: `Latest: ${latest.targetJobTitle}`,
      activity: latest.createdAt || '',
      action: () => onNavigateMode('resume_builder'),
    });
  }
  if (decisionHistory.length > 0) {
    const latest = [...decisionHistory].sort((a, b) => b.timestamp.localeCompare(a.timestamp))[0];
    workEntries.push({
      id: 'work-decisions',
      icon: <Compass className="w-5 h-5" />,
      title:
        decisionHistory.length === 1
          ? '1 decision step logged'
          : `${decisionHistory.length} decision steps logged`,
      detail: `Latest: ${latest.domain}`,
      activity: latest.timestamp || '',
      action: () => onNavigateMode('decision_tree'),
    });
  }
  workEntries.sort((a, b) => b.activity.localeCompare(a.activity));

  /* ---- Assessment editing ------------------------------------------ */
  const startEditingAnswers = () => {
    setDraftChoices(new Set(profile.assessment.selectedChoiceIds as EntryChoiceId[]));
    setEditingAnswers(true);
  };
  const toggleDraftChoice = (id: EntryChoiceId) => {
    setDraftChoices((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const saveAnswers = () => {
    onAssessmentAnswered(
      ENTRY_CHOICES.filter((c) => draftChoices.has(c.id)).map((c) => c.id),
    );
    setEditingAnswers(false);
  };

  const answeredLabels = profile.assessment.selectedChoiceIds
    .map((id) => ENTRY_CHOICES.find((c) => c.id === id)?.label)
    .filter((label): label is string => Boolean(label));

  return (
    <div className="max-w-3xl mx-auto w-full">
      {/* 1 — Needs attention now. Always first on the screen: the layout
          itself ranks by urgency, so employment can never lead for a
          person with nowhere to sleep (spec §4). */}
      <section
        aria-label="Needs attention now"
        className="rounded-2xl border-2 border-[#C99A44] bg-[#2F4A3E] shadow-xl p-5"
      >
        <h3 className={`${sectionHeadingClass} flex items-center gap-2`}>
          <AlertCircle className="w-6 h-6 text-[#C99A44]" />
          Needs attention now
        </h3>
        {activeNeeds.length === 0 ? (
          <p className={`${quietLineClass} mt-2`}>Nothing urgent right now.</p>
        ) : (
          <ul className="mt-4 space-y-3">
            {activeNeeds.map((need) => (
              <li
                key={need.category}
                className="rounded-xl bg-[#0B0F0E]/40 border border-[#F4EDE1]/15 p-4"
              >
                <span className="block text-base font-semibold text-[#F4EDE1] leading-snug">
                  {need.label}
                </span>
                {need.signal && (
                  <span className="block text-sm text-[#F4EDE1]/70 mt-1">
                    From the words given here: “{need.signal}”
                  </span>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
                  <button
                    type="button"
                    onClick={() => onOpenVaultCategory(need.vaultCategory)}
                    className="inline-flex items-center gap-1.5 min-h-[44px] text-sm font-semibold text-[#C99A44] underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors"
                  >
                    <span>Next step: {need.vaultCategory}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onSetNeedStatus(need.category, 'addressed')}
                    className="inline-flex items-center gap-1.5 min-h-[44px] text-sm text-[#F4EDE1]/85 underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors"
                  >
                    <Check className="w-4 h-4 text-[#C99A44]" />
                    <span>Mark addressed</span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 2 — Your work in progress, most recent activity first. */}
      <section aria-label="Your work in progress" className="mt-8">
        <h3 className={sectionHeadingClass}>Your work in progress</h3>
        {workEntries.length === 0 ? (
          <p className={`${quietLineClass} mt-2`}>
            Nothing started yet. The tools below are where work begins.
          </p>
        ) : (
          <div className="mt-4 space-y-3">
            {workEntries.map((entry) => (
              <button
                key={entry.id}
                type="button"
                onClick={entry.action}
                className="w-full flex items-center gap-4 rounded-2xl bg-[#2F4A3E]/60 border border-[#F4EDE1]/15 hover:border-[#C99A44]/60 p-4 text-left transition-all active:scale-[0.99] min-h-[44px]"
              >
                <span className="w-10 h-10 shrink-0 rounded-xl bg-[#0B0F0E]/40 border border-[#C99A44]/30 flex items-center justify-center text-[#C99A44]">
                  {entry.icon}
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block text-base font-semibold text-[#F4EDE1]">{entry.title}</span>
                  <span className="block text-sm text-[#F4EDE1]/75 mt-0.5 truncate">{entry.detail}</span>
                </span>
                <ArrowRight className="w-4 h-4 shrink-0 text-[#C99A44]" />
              </button>
            ))}
          </div>
        )}
      </section>

      {/* 3 — The tools, Slice 1's cards unchanged (includes the Voice
          pill for this surface). */}
      <div className="mt-8">
        <ToolHome onNavigateMode={onNavigateMode} onOpenConsole={onOpenConsole} onVoice={onVoice} />
      </div>

      {/* 4 — Your profile: what the Engine currently holds. */}
      <section
        aria-label="Your profile"
        className="mt-8 rounded-2xl bg-[#2F4A3E]/60 border border-[#F4EDE1]/15 p-5"
      >
        <h3 className={`${sectionHeadingClass} flex items-center gap-2`}>
          <FileText className="w-6 h-6 text-[#C99A44]" />
          Your profile
        </h3>

        {/* Assessment answers — dated, editable by re-running. */}
        <div className="mt-4">
          <h4 className="text-sm font-semibold text-[#F4EDE1]">Answers to the opening question</h4>
          {editingAnswers ? (
            <div className="mt-3">
              <div className="space-y-2" role="group" aria-label="Edit the opening-question answers">
                {ENTRY_CHOICES.map((choice) => {
                  const picked = draftChoices.has(choice.id);
                  return (
                    <button
                      key={choice.id}
                      type="button"
                      aria-pressed={picked}
                      onClick={() => toggleDraftChoice(choice.id)}
                      className={`w-full min-h-[44px] flex items-center gap-3 px-4 py-2 rounded-xl border text-left transition-all active:scale-[0.99] ${
                        picked
                          ? 'bg-[#2F4A3E] border-[#C99A44]'
                          : 'bg-[#0B0F0E]/40 border-[#F4EDE1]/15 hover:border-[#C99A44]/60'
                      }`}
                    >
                      <span className="flex-1 text-base font-semibold text-[#F4EDE1]">{choice.label}</span>
                      {picked && (
                        <span className="w-6 h-6 shrink-0 rounded-full bg-[#C99A44] text-[#0B0F0E] flex items-center justify-center">
                          <Check className="w-3.5 h-3.5" />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
                <button
                  type="button"
                  onClick={saveAnswers}
                  className="inline-flex items-center min-h-[44px] text-sm font-semibold text-[#C99A44] underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors"
                >
                  Save the answers
                </button>
                <button
                  type="button"
                  onClick={() => setEditingAnswers(false)}
                  className="inline-flex items-center min-h-[44px] text-sm text-[#F4EDE1]/85 underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors"
                >
                  Keep the answers as they are
                </button>
              </div>
            </div>
          ) : (
            <>
              {answeredLabels.length > 0 ? (
                <>
                  <p className="text-base text-[#F4EDE1]/85 mt-1 leading-relaxed">
                    {answeredLabels.join(' · ')}
                  </p>
                  {profile.assessment.answeredAt && (
                    <p className={`${quietLineClass} mt-1`}>
                      Answered {formatDate(profile.assessment.answeredAt)}.
                    </p>
                  )}
                </>
              ) : (
                <p className={`${quietLineClass} mt-1`}>Not answered yet.</p>
              )}
              <button
                type="button"
                onClick={startEditingAnswers}
                className="inline-flex items-center min-h-[44px] text-sm text-[#F4EDE1]/85 underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors"
              >
                Change the answers
              </button>
            </>
          )}
        </div>

        {/* Needs list with statuses. */}
        <div className="mt-5">
          <h4 className="text-sm font-semibold text-[#F4EDE1]">Needs on the list</h4>
          {profile.needs.length === 0 ? (
            <p className={`${quietLineClass} mt-1`}>No needs on the list.</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {[...profile.needs]
                .sort((a, b) => a.urgency - b.urgency)
                .map((need) => (
                  <li
                    key={need.category}
                    className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl bg-[#0B0F0E]/40 border border-[#F4EDE1]/10 px-4 py-2"
                  >
                    <span className="flex-1 min-w-[12rem] text-base text-[#F4EDE1]/90">{need.label}</span>
                    <span
                      className={`text-xs font-semibold uppercase tracking-wide ${
                        need.status === 'active' ? 'text-[#C99A44]' : 'text-[#F4EDE1]/60'
                      }`}
                    >
                      {need.status === 'active' ? 'Still open' : 'Addressed'}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        onSetNeedStatus(
                          need.category,
                          need.status === 'active' ? 'addressed' : 'active',
                        )
                      }
                      className="inline-flex items-center gap-1.5 min-h-[44px] text-sm text-[#F4EDE1]/85 underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors"
                    >
                      {need.status === 'active' ? (
                        <>
                          <Check className="w-4 h-4 text-[#C99A44]" />
                          <span>Mark addressed</span>
                        </>
                      ) : (
                        <>
                          <RotateCcw className="w-4 h-4 text-[#C99A44]" />
                          <span>Put back on the list</span>
                        </>
                      )}
                    </button>
                  </li>
                ))}
            </ul>
          )}
        </div>

        {/* Address preference. */}
        <div className="mt-5">
          <h4 className="text-sm font-semibold text-[#F4EDE1]">What the tools call you</h4>
          {editingName ? (
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <input
                type="text"
                autoComplete="off"
                maxLength={40}
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                aria-label="What the tools should call you"
                placeholder="First name or nickname"
                className="min-h-[44px] rounded-xl bg-[#0B0F0E]/60 border border-[#F4EDE1]/25 px-4 text-base text-[#F4EDE1] placeholder:text-[#F4EDE1]/35 focus:border-[#C99A44] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  onUpdateAddressedAs(draftName.trim() || undefined);
                  setEditingName(false);
                }}
                className="inline-flex items-center min-h-[44px] text-sm font-semibold text-[#C99A44] underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors"
              >
                Save
              </button>
              <button
                type="button"
                onClick={() => setEditingName(false)}
                className="inline-flex items-center min-h-[44px] text-sm text-[#F4EDE1]/85 underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors"
              >
                Keep it as it is
              </button>
            </div>
          ) : (
            <div className="mt-1 flex flex-wrap items-center gap-x-4">
              <p className="text-base text-[#F4EDE1]/85">
                {profile.preferences.addressedAs
                  ? profile.preferences.addressedAs
                  : 'Nothing set — the tools use no name.'}
              </p>
              <button
                type="button"
                onClick={() => {
                  setDraftName(profile.preferences.addressedAs ?? '');
                  setEditingName(true);
                }}
                className="inline-flex items-center min-h-[44px] text-sm text-[#F4EDE1]/85 underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors"
              >
                {profile.preferences.addressedAs ? 'Change it' : 'Set it'}
              </button>
            </div>
          )}
        </div>

        {/* The sealed statement, in plain language (Slice 2's words). */}
        <div className="mt-5 border-t border-[#F4EDE1]/15 pt-4 space-y-3">
          <p className="text-base text-[#F4EDE1]/85 leading-relaxed">
            This profile is saved on this device, locked with the PIN. Before anything is
            saved, the words in it are scrambled on this device. The PIN is the only key.
          </p>
          <p className="text-base text-[#F4EDE1]/85 leading-relaxed">
            If the PIN is forgotten, the profile cannot be unlocked — not by the person it
            belongs to, not by anyone else. That is not a rule somebody set. The key is
            gone, so the scrambled words stay scrambled for good.
          </p>
          <p className="text-base text-[#F4EDE1]/85 leading-relaxed">
            A profile never holds a Social Security number, a license or state ID number,
            or a bank card or account number.
          </p>
          <button
            type="button"
            onClick={onLockProfile}
            className="inline-flex items-center gap-2 min-h-[44px] text-sm text-[#F4EDE1]/85 underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors"
          >
            <Lock className="w-4 h-4 text-[#C99A44]" />
            <span>Lock the profile</span>
          </button>
        </div>

        {/* The other-devices copy (Slice 4) — opt-in, off by default.
            The words here match the creation statement: what the
            server holds, what it can see, and the PIN rule. */}
        <div className="mt-5 border-t border-[#F4EDE1]/15 pt-4">
          <h4 className="text-sm font-semibold text-[#F4EDE1]">This profile on other devices</h4>
          {syncHandle ? (
            <>
              <p className="text-base text-[#F4EDE1]/85 mt-1 leading-relaxed">
                A sealed copy is kept under the profile name “{syncHandle}”. The server
                holding it cannot read it — it sees the name, that a copy exists, its size,
                and when it was last updated.
                {syncLastSyncedAt ? ` Last copied ${formatDate(syncLastSyncedAt)}.` : ''}
              </p>
              {confirmingSyncOff ? (
                <div className="mt-2">
                  <p className="text-base text-[#F4EDE1]/85 leading-relaxed">
                    Turning the copy off deletes the kept copy. The profile stays on this
                    device, exactly as it is.
                  </p>
                  <div className="flex flex-wrap gap-x-5 gap-y-2 mt-1">
                    <button
                      type="button"
                      disabled={syncBusy}
                      onClick={async () => {
                        setSyncBusy(true);
                        const result = await onDisableSync();
                        setSyncBusy(false);
                        setConfirmingSyncOff(false);
                        setSyncNote(
                          result === 'deleted'
                            ? 'The kept copy is deleted. This profile now lives on this device only.'
                            : 'This device will not copy the profile anymore. The copy already kept could not be reached to delete it, so it is still held — turn the copy on again from a device that can reach it to delete it.',
                        );
                      }}
                      className="inline-flex items-center min-h-[44px] text-sm font-semibold text-[#C99A44] underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors disabled:opacity-40"
                    >
                      Delete the kept copy
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmingSyncOff(false)}
                      className="inline-flex items-center min-h-[44px] text-sm text-[#F4EDE1]/85 underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors"
                    >
                      Keep the copy
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setSyncNote(null);
                    setConfirmingSyncOff(true);
                  }}
                  className="inline-flex items-center min-h-[44px] text-sm text-[#F4EDE1]/85 underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors"
                >
                  Turn off the other-devices copy
                </button>
              )}
            </>
          ) : syncFormOpen ? (
            <div className="mt-2">
              <p className="text-base text-[#F4EDE1]/85 leading-relaxed">
                A sealed copy is kept under a profile name, so the same profile opens on
                another device with the name and the PIN. The server holding the copy
                cannot read it: it sees the name, that a copy exists, how big the sealed
                copy is, and when it was last updated. The PIN is never sent anywhere. If
                the PIN is forgotten, the profile is lost on every device.
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <input
                  type="text"
                  autoComplete="off"
                  maxLength={40}
                  value={draftHandle}
                  onChange={(e) => setDraftHandle(e.target.value.replace(/\s+/g, ' ').slice(0, 40))}
                  aria-label="Profile name for the kept copy"
                  placeholder="A word or short phrase"
                  className="min-h-[44px] rounded-xl bg-[#0B0F0E]/60 border border-[#F4EDE1]/25 px-4 text-base text-[#F4EDE1] placeholder:text-[#F4EDE1]/35 focus:border-[#C99A44] focus:outline-none"
                />
                <button
                  type="button"
                  disabled={syncBusy || draftHandle.trim().length < 2}
                  onClick={async () => {
                    setSyncBusy(true);
                    setSyncNote(null);
                    const result = await onEnableSync(draftHandle.trim());
                    setSyncBusy(false);
                    if (result === 'ok') {
                      setSyncFormOpen(false);
                      setDraftHandle('');
                    } else if (result === 'handle-taken') {
                      setSyncNote('That profile name is already in use. Pick a different name.');
                    } else {
                      setSyncNote('The kept copy could not be saved — the connection did not go through. Try again.');
                    }
                  }}
                  className="inline-flex items-center min-h-[44px] text-sm font-semibold text-[#C99A44] underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors disabled:opacity-40"
                >
                  Turn on the copy
                </button>
                <button
                  type="button"
                  onClick={() => setSyncFormOpen(false)}
                  className="inline-flex items-center min-h-[44px] text-sm text-[#F4EDE1]/85 underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors"
                >
                  Not now
                </button>
              </div>
            </div>
          ) : (
            <>
              <p className="text-base text-[#F4EDE1]/85 mt-1 leading-relaxed">
                This profile lives on this device only. A sealed copy can be kept so the
                same profile opens on another device — off unless it is turned on.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSyncNote(null);
                  setSyncFormOpen(true);
                }}
                className="inline-flex items-center min-h-[44px] text-sm text-[#F4EDE1]/85 underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors"
              >
                Keep this profile on other devices too
              </button>
            </>
          )}
          {syncNote && (
            <p role="alert" className="mt-2 text-sm text-[#F4EDE1]/85 leading-relaxed">
              {syncNote}
            </p>
          )}
        </div>
      </section>

      {/* No separate Voice pill here: the tool home above renders one
          for this surface. */}
    </div>
  );
};
