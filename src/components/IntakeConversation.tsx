import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Compass,
  KeyRound,
  Landmark,
  LifeBuoy,
  Layers,
  ListTodo,
  Mic,
  MicOff,
  RotateCcw,
  Send,
  Sparkles,
} from 'lucide-react';
import {
  IntakeMessage,
  IntakeNeedSummary,
  IntakePlan,
  IntakePlanStep,
  IntakeProfileData,
} from '../types';
import { detectUrgentNeeds } from '../utils/needsTriage';
import { useSpeechRecognition } from '../utils/useSpeechRecognition';
import { EntryRoute } from './EntryGate';

export const INITIAL_INTAKE_QUESTION =
  'Say in plain words where things stand right now — a place to sleep, food, ID, getting around, money, or work — and what steps have already been taken.';

export function createEmptyIntakeState(): IntakeProfileData {
  const now = new Date().toISOString();
  return {
    messages: [
      {
        id: 'intake-opening',
        sender: 'assistant',
        text: INITIAL_INTAKE_QUESTION,
        timestamp: now,
      },
    ],
    extracted: {
      displayName: '',
      rawExperience: '',
      targetRoleOrGoal: '',
      completedSteps: [],
      needs: [],
    },
    plan: null,
    completed: false,
    updatedAt: now,
  };
}

interface IntakeApiResponse {
  reflection: string;
  nextQuestion: string;
  readyForPlan: boolean;
  extracted: {
    displayName: string;
    rawExperience: string;
    targetRoleOrGoal: string;
    completedSteps: string[];
    needs: IntakeNeedSummary[];
  };
  plan: {
    summary: string;
    steps: IntakePlanStep[];
  };
}

const TOOL_LABELS: Record<IntakePlanStep['routeMode'], string> = {
  georgia_vault: 'Open Georgia Resource Vault',
  translator: 'Open Capability Translator',
  resume_builder: 'Open Resume & Cover Letter Builder',
  tracker: 'Open Job Application Tracker',
  decision_tree: 'Open Decision Tree',
};

const TOOL_ICONS: Record<IntakePlanStep['routeMode'], React.ReactNode> = {
  georgia_vault: <Landmark className="w-4 h-4 text-[#C99A44]" />,
  translator: <Sparkles className="w-4 h-4 text-[#C99A44]" />,
  resume_builder: <Layers className="w-4 h-4 text-[#C99A44]" />,
  tracker: <ListTodo className="w-4 h-4 text-[#C99A44]" />,
  decision_tree: <Compass className="w-4 h-4 text-[#C99A44]" />,
};

type ScriptedStepKey = 'needs' | 'completed_steps' | 'experience' | 'goal';

const SCRIPTED_STEPS: {
  key: ScriptedStepKey;
  label: string;
  question: string;
  placeholder: string;
}[] = [
  {
    key: 'needs',
    label: 'Step 1 of 4',
    question:
      'Where do things stand right now — housing, food, ID or papers, getting around, or money?',
    placeholder: 'Share what needs attention right now...',
  },
  {
    key: 'completed_steps',
    label: 'Step 2 of 4',
    question:
      'What steps have already been taken so far — such as IDs, housing applications, benefits, or paperwork?',
    placeholder: 'Share what is already done, or write "none yet"...',
  },
  {
    key: 'experience',
    label: 'Step 3 of 4',
    question:
      'What work, skills, or regular duties have been done before — including inside jobs, kitchen, warehouse, maintenance, or caregiving?',
    placeholder: 'Describe past work, training, or hands-on duties...',
  },
  {
    key: 'goal',
    label: 'Step 4 of 4',
    question:
      'What kind of work, training, or next step matters most next, and what city or area of Georgia?',
    placeholder: 'Share a target job, trade, or area of Georgia...',
  },
];

function extractNeedsFromTexts(texts: string[], existing: IntakeNeedSummary[]): IntakeNeedSummary[] {
  const combined = texts.join('\n');
  const urgent = detectUrgentNeeds(combined);
  const byNeed = new Map<IntakeNeedSummary['need'], IntakeNeedSummary>();
  for (const item of existing) {
    byNeed.set(item.need, item);
  }
  for (const u of urgent) {
    const mappedNeed: IntakeNeedSummary['need'] =
      u.category === 'housing'
        ? 'sleep'
        : u.category === 'id_documents'
          ? 'paperwork'
          : u.category === 'transportation'
            ? 'transport'
            : u.category === 'food'
              ? 'food'
              : 'money';
    if (!byNeed.has(mappedNeed)) {
      byNeed.set(mappedNeed, {
        need: mappedNeed,
        urgency: u.urgency <= 2 ? 'urgent' : 'soon',
        status: 'open',
        summary: u.label,
      });
    }
  }
  const lower = combined.toLowerCase();
  if (
    !byNeed.has('paperwork') &&
    /\b(georgia id|state id|need(?: a| an)?(?: georgia| state)? id|get(?: a| an)?(?: georgia| state)? id|birth certificate|social security card|vital records|dds)\b/.test(
      lower
    )
  ) {
    byNeed.set('paperwork', {
      need: 'paperwork',
      urgency: 'urgent',
      status: 'open',
      summary: 'ID & documents — state ID, birth certificate, Social Security card',
    });
  }
  if (
    !byNeed.has('work') &&
    /\b(work|job|jobs|resume|career|trade|warehouse|forklift|kitchen|maintenance|apprentice|caregiv|cdl|hvac|electrical)\b/.test(
      lower
    )
  ) {
    byNeed.set('work', {
      need: 'work',
      urgency: 'soon',
      status: 'open',
      summary: 'Employment and work transition',
    });
  }
  return Array.from(byNeed.values());
}

function buildScriptedPlan(
  userTexts: string[],
  extracted: IntakeProfileData['extracted']
): { summary: string; steps: IntakePlanStep[] } {
  const combined = userTexts.join('\n');
  const urgent = detectUrgentNeeds(combined);
  const vaultMap: Record<IntakeNeedSummary['need'], { title: string; vaultCategory: string }> = {
    sleep: { title: 'Housing — somewhere safe to sleep', vaultCategory: 'Housing & Support' },
    food: { title: 'Food — something to eat today', vaultCategory: 'Food Assistance' },
    paperwork: {
      title: 'ID & documents — state ID, birth certificate, Social Security card',
      vaultCategory: 'Vital Records & DDS',
    },
    transport: {
      title: 'Transportation — a way to get to work and appointments',
      vaultCategory: 'Transit & Mobility',
    },
    money: {
      title: 'Money & banking — cash on hand and an account for pay',
      vaultCategory: 'Second Chance Banking',
    },
    work: { title: 'Employment & job placement leads', vaultCategory: 'Employment & Job Placement' },
    other: { title: 'Georgia local support listings', vaultCategory: 'Legal Aid' },
  };

  const steps: IntakePlanStep[] = [];
  const seenCategories = new Set<string>();

  for (const u of urgent) {
    seenCategories.add(u.vaultCategory);
    steps.push({
      title: u.label,
      detail: `Georgia Resource Vault listings under "${u.vaultCategory}" have phone numbers and addresses.`,
      routeMode: 'georgia_vault',
      vaultCategory: u.vaultCategory,
    });
  }

  for (const needItem of extracted.needs) {
    if (needItem.status === 'met' || needItem.need === 'work') continue;
    const mapped = vaultMap[needItem.need];
    if (mapped && !seenCategories.has(mapped.vaultCategory)) {
      seenCategories.add(mapped.vaultCategory);
      steps.push({
        title: mapped.title,
        detail: `Georgia Resource Vault listings under "${mapped.vaultCategory}" have phone numbers and addresses.`,
        routeMode: 'georgia_vault',
        vaultCategory: mapped.vaultCategory,
      });
    }
  }

  steps.push({
    title: 'Sequence IDs and first-week steps',
    detail: 'Step through the Decision Tree for IDs, housing, transit, and banking in order.',
    routeMode: 'decision_tree',
    vaultCategory: '',
  });

  steps.push({
    title: 'Put work history into employer language',
    detail: 'Use the Capability Translator to turn past duties into job bullets.',
    routeMode: 'translator',
    vaultCategory: '',
  });

  if (extracted.rawExperience.trim() || extracted.targetRoleOrGoal.trim()) {
    steps.push({
      title: 'Build a resume and cover letter package',
      detail: 'Turn confirmed experience into an application package ready to export.',
      routeMode: 'resume_builder',
      vaultCategory: '',
    });
  }

  return {
    summary:
      urgent.length > 0 || steps.some((s) => s.routeMode === 'georgia_vault')
        ? 'Built in basic mode from what was shared: urgent basics come first, followed by sequencing and work tools.'
        : 'Built in basic mode from what was shared: step sequencing first, then work translation.',
    steps: steps.slice(0, 5),
  };
}

interface IntakeConversationProps {
  intake: IntakeProfileData;
  onUpdateIntake: (next: IntakeProfileData) => void;
  onRouteStep: (route: EntryRoute, prefillExperience?: string) => void;
  onBrowseTools: () => void;
  onOpenProfile: () => void;
  onHumanReview?: () => void;
  profileUnlocked: boolean;
}

export const IntakeConversation: React.FC<IntakeConversationProps> = ({
  intake,
  onUpdateIntake,
  onRouteStep,
  onBrowseTools,
  onOpenProfile,
  onHumanReview,
  profileUnlocked,
}) => {
  const [draft, setDraft] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [isBasicMode, setIsBasicMode] = useState(false);
  const [basicStepIndex, setBasicStepIndex] = useState(0);
  const [micHint, setMicHint] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const baseDraftRef = useRef(draft);
  const threadEndRef = useRef<HTMLDivElement>(null);

  const messages = intake.messages.length > 0
    ? intake.messages
    : createEmptyIntakeState().messages;

  const userMessageCount = messages.filter((m) => m.sender === 'user').length;

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, intake.plan, isBasicMode, basicStepIndex]);

  const {
    isListening,
    isSupported: isSpeechSupported,
    errorMessage: speechError,
    toggleListening,
    stopListening,
  } = useSpeechRecognition({
    onTranscriptChange: (spokenChunk) => {
      const base = baseDraftRef.current;
      const combined = base ? `${base.trimEnd()} ${spokenChunk}` : spokenChunk;
      setDraft(combined);
    },
  });

  // While dictating, keep the newest words in view (Dec 6, 2026
  // retest): scroll the field to the bottom as results arrive so the
  // latest dictated text and the caret stay visible.
  useEffect(() => {
    const textarea = textareaRef.current;
    if (textarea && isListening) {
      textarea.scrollTop = textarea.scrollHeight;
    }
  }, [draft, isListening]);

  const handleMicTap = () => {
    setMicHint(null);
    if (!isSpeechSupported) {
      textareaRef.current?.focus();
      setMicHint('Tap inside the text box and use the iPhone keyboard microphone to dictate.');
      return;
    }
    if (!isListening) {
      baseDraftRef.current = draft;
    }
    toggleListening();
  };

  const applyServerResponse = (
    updatedMessages: IntakeMessage[],
    data: IntakeApiResponse
  ) => {
    const now = new Date().toISOString();
    const replyParts = [data.reflection?.trim(), data.nextQuestion?.trim()].filter(Boolean);
    const assistantText = data.readyForPlan && data.plan?.summary
      ? [data.reflection?.trim(), data.plan.summary.trim()].filter(Boolean).join('\n\n')
      : replyParts.join('\n\n') || 'Tell more about what is needed next.';

    const assistantMsg: IntakeMessage = {
      id: `intake-assistant-${Date.now()}`,
      sender: 'assistant',
      text: assistantText,
      timestamp: now,
    };

    const nextPlan: IntakePlan | null =
      data.readyForPlan && data.plan && data.plan.steps && data.plan.steps.length > 0
        ? {
            summary: data.plan.summary,
            steps: data.plan.steps,
            createdAt: now,
          }
        : intake.plan;

    const mergedRawExperience =
      data.extracted?.rawExperience?.trim() || intake.extracted.rawExperience;

    const nextState: IntakeProfileData = {
      messages: [...updatedMessages, assistantMsg],
      extracted: {
        displayName: data.extracted?.displayName?.trim() || intake.extracted.displayName,
        rawExperience: mergedRawExperience,
        targetRoleOrGoal:
          data.extracted?.targetRoleOrGoal?.trim() || intake.extracted.targetRoleOrGoal,
        completedSteps:
          data.extracted?.completedSteps && data.extracted.completedSteps.length > 0
            ? data.extracted.completedSteps
            : intake.extracted.completedSteps,
        needs:
          data.extracted?.needs && data.extracted.needs.length > 0
            ? data.extracted.needs
            : intake.extracted.needs,
      },
      plan: nextPlan,
      completed: Boolean(data.readyForPlan && nextPlan),
      updatedAt: now,
    };

    onUpdateIntake(nextState);
  };

  const enterBasicModeFromConversation = (
    currentMessages: IntakeMessage[],
    forcePlan: boolean
  ) => {
    const now = new Date().toISOString();
    const userTexts = currentMessages.filter((m) => m.sender === 'user').map((m) => m.text);
    const mergedNeeds = extractNeedsFromTexts(userTexts, intake.extracted.needs);
    const combinedUserText = userTexts.join('\n').trim();
    const updatedExtracted: IntakeProfileData['extracted'] = {
      ...intake.extracted,
      rawExperience: intake.extracted.rawExperience || combinedUserText,
      needs: mergedNeeds,
    };

    setIsBasicMode(true);

    if (forcePlan || userTexts.length >= SCRIPTED_STEPS.length) {
      const built = buildScriptedPlan(userTexts, updatedExtracted);
      const nextPlan: IntakePlan = {
        summary: built.summary,
        steps: built.steps,
        createdAt: now,
      };
      const assistantMsg: IntakeMessage = {
        id: `intake-assistant-${Date.now()}`,
        sender: 'assistant',
        text: built.summary,
        timestamp: now,
      };
      setBasicStepIndex(SCRIPTED_STEPS.length - 1);
      onUpdateIntake({
        messages: [...currentMessages, assistantMsg],
        extracted: updatedExtracted,
        plan: nextPlan,
        completed: true,
        updatedAt: now,
      });
      return;
    }

    const nextIdx = Math.min(userTexts.length, SCRIPTED_STEPS.length - 1);
    setBasicStepIndex(nextIdx);

    // Reflect what was received so far and present the next scripted question
    const nextStep = SCRIPTED_STEPS[nextIdx];
    const notedUrgent = mergedNeeds.filter((n) => n.need !== 'work').map((n) => n.summary);
    const reflection =
      userTexts.length === 0
        ? ''
        : notedUrgent.length > 0
          ? `Noted: ${notedUrgent.join('; ')}.`
          : 'Noted what was shared so far.';
    const assistantText = [reflection, nextStep.question].filter(Boolean).join('\n\n');
    const assistantMsg: IntakeMessage = {
      id: `intake-assistant-${Date.now()}`,
      sender: 'assistant',
      text: assistantText,
      timestamp: now,
    };

    onUpdateIntake({
      ...intake,
      messages: [...currentMessages, assistantMsg],
      extracted: updatedExtracted,
      updatedAt: now,
    });
  };

  const applyScriptedStepAnswer = (
    stepKey: ScriptedStepKey,
    answerText: string,
    updatedMessages: IntakeMessage[],
    forceBuildPlan: boolean
  ) => {
    const now = new Date().toISOString();
    const userTexts = updatedMessages.filter((m) => m.sender === 'user').map((m) => m.text);
    const trimmed = answerText.trim();

    let nextExtracted: IntakeProfileData['extracted'] = {
      ...intake.extracted,
      needs: extractNeedsFromTexts(userTexts, intake.extracted.needs),
    };

    if (stepKey === 'completed_steps' && trimmed) {
      const existingSteps = new Set(nextExtracted.completedSteps);
      existingSteps.add(trimmed);
      nextExtracted = {
        ...nextExtracted,
        completedSteps: Array.from(existingSteps),
      };
    } else if (stepKey === 'experience' && trimmed) {
      nextExtracted = {
        ...nextExtracted,
        rawExperience:
          intake.extracted.rawExperience &&
          intake.extracted.rawExperience !== trimmed &&
          !intake.extracted.rawExperience.includes(trimmed)
            ? `${intake.extracted.rawExperience}\n${trimmed}`
            : trimmed,
      };
    } else if (stepKey === 'goal' && trimmed) {
      nextExtracted = {
        ...nextExtracted,
        targetRoleOrGoal: trimmed,
      };
    }

    const isLastStep = basicStepIndex >= SCRIPTED_STEPS.length - 1;
    if (forceBuildPlan || isLastStep) {
      const built = buildScriptedPlan(userTexts, nextExtracted);
      const nextPlan: IntakePlan = {
        summary: built.summary,
        steps: built.steps,
        createdAt: now,
      };
      const assistantMsg: IntakeMessage = {
        id: `intake-assistant-${Date.now()}`,
        sender: 'assistant',
        text: built.summary,
        timestamp: now,
      };
      onUpdateIntake({
        messages: [...updatedMessages, assistantMsg],
        extracted: nextExtracted,
        plan: nextPlan,
        completed: true,
        updatedAt: now,
      });
      return;
    }

    const nextIdx = basicStepIndex + 1;
    setBasicStepIndex(nextIdx);
    const nextQuestion = SCRIPTED_STEPS[nextIdx].question;
    const assistantMsg: IntakeMessage = {
      id: `intake-assistant-${Date.now()}`,
      sender: 'assistant',
      text: `Saved.\n\n${nextQuestion}`,
      timestamp: now,
    };

    onUpdateIntake({
      ...intake,
      messages: [...updatedMessages, assistantMsg],
      extracted: nextExtracted,
      updatedAt: now,
    });
  };

  const requestTurn = async (messagesForRequest: IntakeMessage[], forcePlan = false) => {
    setIsSending(true);

    const clientController = new AbortController();
    const clientTimer = setTimeout(() => clientController.abort(), 88_000);

    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        enterBasicModeFromConversation(messagesForRequest, forcePlan);
        return;
      }

      const resp = await fetch('/api/intake-conversation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: clientController.signal,
        body: JSON.stringify({
          messages: messagesForRequest.map((m) => ({
            sender: m.sender,
            text: m.text,
          })),
          forcePlan,
        }),
      });

      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data || typeof data.reflection !== 'string') {
        enterBasicModeFromConversation(messagesForRequest, forcePlan);
        return;
      }

      setIsBasicMode(false);
      applyServerResponse(messagesForRequest, data as IntakeApiResponse);
    } catch {
      enterBasicModeFromConversation(messagesForRequest, forcePlan);
    } finally {
      clearTimeout(clientTimer);
      setIsSending(false);
    }
  };

  const handleSend = async () => {
    const trimmed = draft.trim();
    if (!trimmed || isSending) return;
    if (isListening) stopListening();

    const now = new Date().toISOString();
    const userMsg: IntakeMessage = {
      id: `intake-user-${Date.now()}`,
      sender: 'user',
      text: trimmed,
      timestamp: now,
    };

    const nextMessages = [...messages, userMsg];
    setDraft('');
    baseDraftRef.current = '';

    // Save user message immediately so nothing is lost on refresh or failure
    onUpdateIntake({
      ...intake,
      messages: nextMessages,
      updatedAt: now,
    });

    if (isBasicMode) {
      const currentStep = SCRIPTED_STEPS[basicStepIndex] || SCRIPTED_STEPS[SCRIPTED_STEPS.length - 1];
      applyScriptedStepAnswer(currentStep.key, trimmed, nextMessages, false);
      return;
    }

    await requestTurn(nextMessages, false);
  };

  const handleBuildPlanNow = async () => {
    if (isSending) return;

    // Preserve any in-progress draft text by including it cleanly as a user message if non-empty
    let messagesToUse = messages;
    const trimmedDraft = draft.trim();
    if (trimmedDraft) {
      if (isListening) stopListening();
      const now = new Date().toISOString();
      const userMsg: IntakeMessage = {
        id: `intake-user-${Date.now()}`,
        sender: 'user',
        text: trimmedDraft,
        timestamp: now,
      };
      messagesToUse = [...messages, userMsg];
      setDraft('');
      baseDraftRef.current = '';
      onUpdateIntake({
        ...intake,
        messages: messagesToUse,
        updatedAt: now,
      });
    }

    if (messagesToUse.filter((m) => m.sender === 'user').length === 0) return;

    if (isBasicMode) {
      const currentStep = SCRIPTED_STEPS[basicStepIndex] || SCRIPTED_STEPS[SCRIPTED_STEPS.length - 1];
      applyScriptedStepAnswer(currentStep.key, trimmedDraft, messagesToUse, true);
      return;
    }

    await requestTurn(messagesToUse, true);
  };

  const handleResetConversation = () => {
    if (isListening) stopListening();
    setDraft('');
    baseDraftRef.current = '';
    setIsBasicMode(false);
    setBasicStepIndex(0);
    setConfirmReset(false);
    onUpdateIntake(createEmptyIntakeState());
  };

  const handleStepClick = (step: IntakePlanStep) => {
    const prefill = intake.extracted.rawExperience || '';
    if (step.routeMode === 'georgia_vault') {
      onRouteStep({ kind: 'vault', category: step.vaultCategory || 'All' }, prefill);
      return;
    }
    onRouteStep({ kind: 'mode', mode: step.routeMode }, prefill);
  };

  const currentScriptedStep = SCRIPTED_STEPS[basicStepIndex] || SCRIPTED_STEPS[0];

  return (
    <div id="intake-conversation-view" className="max-w-2xl mx-auto w-full overflow-x-clip space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl sm:text-3xl font-serif font-bold text-[#F4EDE1] leading-snug">
            Your starting plan
          </h2>
          <p className="mt-1 text-sm text-[#F4EDE1]/75">
            One question at a time, built from what is actually true.
          </p>
        </div>
        {userMessageCount > 0 && !confirmReset && (
          <button
            type="button"
            onClick={() => setConfirmReset(true)}
            className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-xl border border-[#F4EDE1]/15 bg-[#2F4A3E]/40 text-xs text-[#F4EDE1]/80 shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5 text-[#C99A44]" />
            <span>Start over</span>
          </button>
        )}
      </div>

      {/* Profile offer at the START of Begin (Case 001 fix, Dec 4, 2026):
          profile creation used to surface only after a plan existed, so
          the save path was discovered late or never. One plain line, one
          tap, dismissible by simply starting to answer. */}
      {!profileUnlocked && userMessageCount === 0 && (
        <div className="rounded-xl border border-[#F4EDE1]/15 bg-[#2F4A3E]/40 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs sm:text-sm text-[#F4EDE1]/85 leading-relaxed">
            Want your answers and work to follow you to another phone? That takes a free profile — a PIN you choose and a code to keep.
          </p>
          <button
            type="button"
            onClick={onOpenProfile}
            className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg bg-[#C99A44] text-[#0E1512] text-xs font-bold shrink-0"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>Save or unlock a profile</span>
          </button>
        </div>
      )}

      {isBasicMode && (
        <div
          id="intake-basic-mode-notice"
          role="status"
          className="rounded-xl border border-[#C99A44]/40 bg-[#2F4A3E]/60 px-3.5 py-2.5 text-xs sm:text-sm text-[#F4EDE1]/90"
        >
          Intake is in basic mode right now. Questions continue one step at a time and every answer stays saved.
        </div>
      )}

      {confirmReset && (
        <div className="rounded-xl border border-[#C99A44]/60 bg-[#2F4A3E] p-3.5 flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-[#F4EDE1]">
            Clear this conversation and start over?
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleResetConversation}
              className="min-h-[44px] px-3.5 rounded-lg bg-[#C99A44] text-[#0E1512] text-xs font-bold"
            >
              Clear and restart
            </button>
            <button
              type="button"
              onClick={() => setConfirmReset(false)}
              className="min-h-[44px] px-3 rounded-lg border border-[#F4EDE1]/20 text-xs text-[#F4EDE1]"
            >
              Keep it
            </button>
          </div>
        </div>
      )}

      {/* Conversation thread */}
      <div className="space-y-3">
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`rounded-2xl p-4 text-sm sm:text-base leading-relaxed whitespace-pre-wrap break-words ${
              msg.sender === 'assistant'
                ? 'bg-[#2F4A3E] border border-[#C99A44]/40 text-[#F4EDE1]'
                : 'bg-[#17211C] border border-[#F4EDE1]/20 text-[#F4EDE1] ml-4 sm:ml-8'
            }`}
          >
            <span className="block text-[11px] font-mono uppercase tracking-wider text-[#C99A44] mb-1">
              {msg.sender === 'assistant' ? 'RealReentryRegister' : 'You'}
            </span>
            <span>{msg.text}</span>
          </div>
        ))}

        {isSending && (
          <div className="rounded-2xl p-4 bg-[#2F4A3E]/70 border border-[#C99A44]/30 text-sm text-[#F4EDE1]/80">
            Reviewing what was shared…
          </div>
        )}
        <div ref={threadEndRef} />
      </div>

      {/* Scripted step prompt card when basic mode is active before plan completion */}
      {isBasicMode && !intake.plan && (
        <div
          id="intake-scripted-step-card"
          className="rounded-2xl border border-[#C99A44]/50 bg-[#2F4A3E]/80 p-4 space-y-2"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-mono uppercase tracking-wider text-[#C99A44]">
              {currentScriptedStep.label}
            </span>
            {basicStepIndex > 0 && (
              <button
                type="button"
                onClick={() => setBasicStepIndex((idx) => Math.max(0, idx - 1))}
                className="min-h-[44px] px-2 text-xs text-[#F4EDE1]/80 underline decoration-[#C99A44]/50 underline-offset-4"
              >
                Previous step
              </button>
            )}
          </div>
          <p className="text-sm sm:text-base font-medium text-[#F4EDE1] leading-relaxed">
            {currentScriptedStep.question}
          </p>
        </div>
      )}

      {/* Generated Starting Plan */}
      {intake.plan && intake.plan.steps.length > 0 && (
        <section
          id="intake-starting-plan"
          className="rounded-2xl border-2 border-[#C99A44] bg-[#2F4A3E] p-4 sm:p-5 space-y-4"
        >
          <div className="space-y-1">
            <span className="block text-[11px] font-mono uppercase tracking-wider text-[#C99A44]">
              Starting plan
            </span>
            <p className="text-sm sm:text-base text-[#F4EDE1] leading-relaxed">
              {intake.plan.summary}
            </p>
          </div>

          <div className="space-y-2.5">
            {intake.plan.steps.map((step, idx) => (
              <button
                key={`${step.routeMode}-${idx}`}
                type="button"
                onClick={() => handleStepClick(step)}
                className="w-full min-h-[56px] text-left rounded-xl bg-[#0E1512] border border-[#C99A44]/40 p-3.5 flex items-center justify-between gap-3 active:scale-[0.99] transition-transform"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2">
                    {TOOL_ICONS[step.routeMode]}
                    <span className="text-sm sm:text-base font-bold text-[#F4EDE1] font-serif">
                      {idx + 1}. {step.title}
                    </span>
                  </div>
                  <p className="text-xs sm:text-sm text-[#F4EDE1]/80 leading-relaxed break-words">
                    {step.detail}
                  </p>
                  <span className="block text-[11px] font-mono text-[#C99A44] pt-0.5">
                    {TOOL_LABELS[step.routeMode]}
                    {step.routeMode === 'georgia_vault' && step.vaultCategory
                      ? ` · ${step.vaultCategory}`
                      : ''}
                  </span>
                </div>
                <ArrowRight className="w-4 h-4 text-[#C99A44] shrink-0" />
              </button>
            ))}
          </div>

          <div className="pt-2 border-t border-[#F4EDE1]/15 flex flex-wrap items-center justify-between gap-2">
            {profileUnlocked ? (
              <p className="inline-flex items-center gap-1.5 text-xs text-[#F4EDE1]/85">
                <CheckCircle2 className="w-4 h-4 text-[#C99A44]" />
                <span>Saved to the unlocked profile for Continue.</span>
              </p>
            ) : (
              <button
                type="button"
                onClick={onOpenProfile}
                className="inline-flex items-center gap-2 min-h-[44px] px-4 rounded-xl bg-[#C99A44] text-[#0E1512] text-xs font-bold"
              >
                <KeyRound className="w-4 h-4" />
                <span>Save to a profile for Continue</span>
              </button>
            )}
            {onHumanReview && (
              <button
                type="button"
                onClick={onHumanReview}
                className="inline-flex items-center gap-2 min-h-[44px] px-4 rounded-xl border border-[#C99A44]/60 text-[#F4EDE1] text-xs font-bold"
              >
                <LifeBuoy className="w-4 h-4 text-[#C99A44]" />
                <span>Ask for a human review</span>
              </button>
            )}
          </div>
        </section>
      )}

      {/* Composer */}
      <div className="rounded-2xl border border-[#C99A44]/40 bg-[#141D19] p-3 space-y-2.5">
        <label htmlFor="intake-message-input" className="sr-only">
          Your answer
        </label>
        <textarea
          id="intake-message-input"
          ref={textareaRef}
          rows={3}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            baseDraftRef.current = e.target.value;
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              handleSend();
            }
          }}
          disabled={isSending}
          placeholder={
            isBasicMode && !intake.plan
              ? currentScriptedStep.placeholder
              : 'Type or use the microphone to answer in your own words...'
          }
          className="w-full bg-[#0E1512] border border-[#2B2B2B] focus:border-[#C99A44] focus:outline-none rounded-xl px-3.5 py-2.5 text-base text-[#F4EDE1] placeholder-[#F4EDE1]/45 resize-y whitespace-pre-wrap break-words"
        />

        {isListening && (
          <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#2F4A3E] border border-[#C99A44] text-xs text-[#F4EDE1]">
            <span>Listening… speak clearly, then tap Done or Send.</span>
            <button
              type="button"
              onClick={stopListening}
              className="min-h-[44px] px-2 font-bold text-[#C99A44] underline underline-offset-4"
            >
              Done
            </button>
          </div>
        )}

        {(micHint || speechError) && (
          <p className="text-xs text-[#F4EDE1]/80 px-1">
            {speechError || micHint}
          </p>
        )}

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              id="intake-mic-btn"
              type="button"
              onClick={handleMicTap}
              disabled={isSending}
              aria-label={isListening ? 'Stop microphone' : 'Use microphone'}
              aria-pressed={isListening}
              className={`inline-flex items-center justify-center gap-2 min-h-[44px] min-w-[44px] px-3.5 rounded-xl border text-sm font-semibold transition-colors ${
                isListening
                  ? 'bg-rose-700 border-rose-500 text-white'
                  : 'bg-[#2F4A3E] border-[#C99A44]/60 text-[#F4EDE1]'
              }`}
            >
              {isListening ? (
                <MicOff className="w-4 h-4" />
              ) : (
                <Mic className="w-4 h-4 text-[#C99A44]" />
              )}
              <span>{isListening ? 'Stop' : 'Speak'}</span>
            </button>

            {(userMessageCount >= 1 || draft.trim().length > 0) && !intake.plan && (
              <button
                id="intake-build-plan-btn"
                type="button"
                onClick={handleBuildPlanNow}
                disabled={isSending}
                className="min-h-[44px] px-3 rounded-xl border border-[#F4EDE1]/20 text-xs text-[#F4EDE1]/85 disabled:opacity-40"
              >
                Build plan now
              </button>
            )}
          </div>

          <button
            id="intake-send-btn"
            type="button"
            onClick={handleSend}
            disabled={!draft.trim() || isSending}
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 rounded-xl bg-[#C99A44] text-[#0E1512] font-bold text-sm disabled:opacity-40"
          >
            <span>Send</span>
            <Send className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Quiet link straight to Tool Home + optional profile save/unlock */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <button
          id="intake-browse-tools-link"
          type="button"
          onClick={onBrowseTools}
          className="inline-flex items-center min-h-[44px] px-2 text-sm text-[#F4EDE1]/80 underline decoration-[#C99A44]/50 underline-offset-4"
        >
          Browse the tools instead
        </button>

        {!profileUnlocked && (
          <button
            type="button"
            onClick={onOpenProfile}
            className="inline-flex items-center gap-1.5 min-h-[44px] px-2 text-xs text-[#F4EDE1]/70 underline decoration-[#C99A44]/40 underline-offset-4"
          >
            <KeyRound className="w-3.5 h-3.5 text-[#C99A44]" />
            <span>Save or unlock profile</span>
          </button>
        )}
      </div>
    </div>
  );
};
