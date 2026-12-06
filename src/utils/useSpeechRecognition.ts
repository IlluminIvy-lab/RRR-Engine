import { useState, useEffect, useRef, useCallback } from 'react';

// Declaration for Web Speech API
interface SpeechRecognitionEvent extends Event {
  results: SpeechRecognitionResultList;
  resultIndex: number;
}

interface SpeechRecognitionErrorEvent extends Event {
  error: string;
  message?: string;
}

interface WebSpeechRecognition extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onstart: ((this: WebSpeechRecognition, ev: Event) => any) | null;
  onresult: ((this: WebSpeechRecognition, ev: SpeechRecognitionEvent) => any) | null;
  onerror: ((this: WebSpeechRecognition, ev: SpeechRecognitionErrorEvent) => any) | null;
  onend: ((this: WebSpeechRecognition, ev: Event) => any) | null;
}

/** Capitalize the first letter of a segment, leaving any leading
 * punctuation or quotes in place. Case only — no words are changed. */
function capitalizeFirst(text: string): string {
  return text.replace(/^([^A-Za-z]*)([a-z])/, (_m, lead, ch) => lead + ch.toUpperCase());
}

/**
 * Format one FINALIZED dictation segment as a sentence (Dec 6, 2026).
 *
 * The Web Speech API on iOS returns final results with no punctuation
 * at all — Ivy's retest transcript came through as one long run-on.
 * A final result is delivered at a pause boundary, so it is treated as
 * one utterance: capitalize its first letter and close it with a
 * period when it does not already end with terminal punctuation (a
 * trailing comma/semicolon/colon at a pause boundary becomes the
 * period). This is a deterministic approximation, not true
 * auto-punctuation: it adds no words and changes no meaning, but it
 * cannot know that a mid-thought pause was not a sentence end, and it
 * cannot restore question marks the API never provided.
 */
export function formatDictationSegment(raw: string): string {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const capitalized = capitalizeFirst(text);
  if (/[.!?…]["'”’)]?$/.test(capitalized)) return capitalized;
  if (/[,;:]["'”’)]?$/.test(capitalized)) {
    return capitalized.replace(/[,;:](["'”’)]?)$/, '.$1');
  }
  return `${capitalized}.`;
}

/**
 * Voice dictation that APPENDS, never replaces (Case 001 fix, Dec 4, 2026).
 *
 * The old hook forwarded only the results from `event.resultIndex` onward,
 * so every finalized segment before the current one vanished from the
 * emitted text — and because consumers rebuild the field as
 * "existing text + emitted transcript", a pause silently deleted
 * everything dictated before the pause. Ivy hit this live: the first half
 * of her first intake answer disappeared mid-dictation.
 *
 * This version keeps the full session transcript itself:
 * - Final results are committed to a running buffer as they arrive and
 *   are never re-emitted as interim text or dropped.
 * - Interim results are appended after the committed finals, so the
 *   emitted string is always the complete transcript of the current
 *   dictation session, in order.
 * - When the browser ends recognition after a pause (iOS Safari does
 *   this routinely), recognition restarts automatically while the user
 *   still intends to dictate, and the committed buffer carries across
 *   the restart — a pause can no longer lose earlier speech.
 *
 * Consumers combine the emitted transcript with whatever was in the
 * field when dictation started (their base), so typed text is never
 * overwritten either.
 *
 * Dec 6, 2026 retest additions: finalized segments are formatted as
 * sentences (the iOS speech engine supplies no punctuation), and the
 * session stops immediately when the page is hidden or loses focus.
 * That stop — like the user's own Stop tap — is TERMINAL (9:47 AM
 * report: a stopped session resurrected itself when Ivy returned to
 * the app). Stops are latched by a session-generation counter (see
 * sessionGenRef below); auto-restart after a pause may only continue
 * a live, never-stopped session on a visible page, and dictation can
 * only begin again from a fresh explicit tap on Speak.
 */
export function useSpeechRecognition({
  onTranscriptChange,
  lang = 'en-US',
}: {
  onTranscriptChange?: (text: string) => void;
  lang?: string;
} = {}) {
  const [isListening, setIsListening] = useState<boolean>(false);
  const [isSupported, setIsSupported] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const recognitionRef = useRef<WebSpeechRecognition | null>(null);
  const onTranscriptChangeRef = useRef(onTranscriptChange);
  // True while the user wants dictation running; drives auto-restart.
  const shouldListenRef = useRef(false);
  // Finalized speech for this dictation session, in order. Survives
  // recognition restarts inside the session.
  const committedRef = useRef('');
  // How many entries of the current recognition instance's result list
  // have already been committed as final.
  const consumedFinalsRef = useRef(0);
  // Set on fatal errors (mic denied) so onend does not restart into a loop.
  const fatalErrorRef = useRef(false);
  // Removes the page-hide / blur listeners registered at init.
  const visibilityCleanupRef = useRef<(() => void) | null>(null);
  // Terminal-stop latch (Dec 6, 2026, 9:47 AM report): every start AND
  // every stop of any kind — user's Stop tap, page hide, blur, fatal
  // error, unmount — advances the session generation. liveGenRef holds
  // the generation of the one live session (0 = none). Auto-restart in
  // onend may only fire while liveGenRef still equals the current
  // generation, so once any stop lands, no queued or late end event,
  // visibility return, or focus return can ever resurrect that session.
  // Only a fresh explicit startListening (a new tap on Speak) begins a
  // new generation.
  const sessionGenRef = useRef(0);
  const liveGenRef = useRef(0);
  // Ref mirror of isListening so toggleListening never branches on a
  // stale React state value (a Stop tap must never become a Start).
  const isListeningRef = useRef(false);
  // The terminate function built at init (it closes over the
  // recognition instance); stopListening outside the effect calls it.
  const terminateRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    onTranscriptChangeRef.current = onTranscriptChange;
  }, [onTranscriptChange]);

  useEffect(() => {
    const SpeechRecognition =
      typeof window !== 'undefined'
        ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
        : null;

    if (SpeechRecognition) {
      setIsSupported(true);
      try {
        const recognition = new SpeechRecognition() as WebSpeechRecognition;
        recognition.continuous = true;
        recognition.interimResults = true;
        recognition.lang = lang;

        // TERMINAL STOP. Ends the live session completely and latches
        // it shut: generation advances, live generation is cleared,
        // auto-restart intent is removed, and the microphone is
        // released with abort() (immediate; stop() would let the
        // current utterance finish). Nothing except a fresh explicit
        // startListening can begin dictation again after this runs.
        const terminateSession = () => {
          sessionGenRef.current++;
          liveGenRef.current = 0;
          shouldListenRef.current = false;
          isListeningRef.current = false;
          try {
            recognition.abort();
          } catch {
            try {
              recognition.stop();
            } catch {}
          }
          setIsListening(false);
        };
        terminateRef.current = terminateSession;

        recognition.onstart = () => {
          // A fresh recognition instance starts with an empty result
          // list; committed finals from earlier instances in this same
          // dictation session stay in committedRef.
          consumedFinalsRef.current = 0;
          isListeningRef.current = true;
          setIsListening(true);
          setErrorMessage(null);
        };

        recognition.onresult = (event: SpeechRecognitionEvent) => {
          let interim = '';
          for (let i = consumedFinalsRef.current; i < event.results.length; i++) {
            const result = event.results[i];
            const transcript = result[0].transcript;
            if (result.isFinal) {
              // Final results arrive at pause boundaries with no
              // punctuation from the iOS speech engine; format each
              // one as a sentence (see formatDictationSegment).
              const piece = formatDictationSegment(transcript);
              if (piece) {
                committedRef.current = committedRef.current
                  ? `${committedRef.current} ${piece}`
                  : piece;
              }
              consumedFinalsRef.current = i + 1;
            } else {
              interim += transcript;
            }
          }

          let interimText = interim.trim();
          if (interimText) {
            // Committed segments always end with terminal punctuation,
            // so interim speech is always the start of a new sentence:
            // capitalize its first letter, but never punctuate text
            // that is not final yet.
            const atSentenceStart =
              !committedRef.current || /[.!?…]["'”’)]?$/.test(committedRef.current);
            if (atSentenceStart) interimText = capitalizeFirst(interimText);
          }

          const combined = [committedRef.current, interimText]
            .filter(Boolean)
            .join(' ');
          if (combined && onTranscriptChangeRef.current) {
            onTranscriptChangeRef.current(combined);
          }
        };

        recognition.onerror = (event: SpeechRecognitionErrorEvent) => {
          console.warn('Speech recognition event error:', event.error);
          if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
            fatalErrorRef.current = true;
            setErrorMessage('Microphone access was denied. Please allow microphone permission in your browser.');
            terminateSession();
          } else if (event.error === 'no-speech' || event.error === 'aborted') {
            // Benign: a pause long enough for the engine to time out.
            // onend will restart recognition while the user still wants
            // to dictate, and committed text is kept.
          } else {
            setErrorMessage(`Speech recognition notice: ${event.error}`);
          }
        };

        recognition.onend = () => {
          // Auto-restart has exactly one legal case left: the browser
          // ended recognition on a pause, the SAME session generation
          // is still live (no stop of any kind has landed — a user
          // Stop, a hide, a blur, or an error all advance the
          // generation and clear the live generation), no fatal error
          // occurred, and the page is visible right now. Anything else
          // is terminal: if the page is hidden, latch the session shut
          // so a later return to the app cannot resurrect it.
          const sessionStillLive =
            shouldListenRef.current &&
            liveGenRef.current !== 0 &&
            liveGenRef.current === sessionGenRef.current &&
            !fatalErrorRef.current;
          const pageVisible =
            typeof document === 'undefined' || document.visibilityState === 'visible';
          if (sessionStillLive && !pageVisible) {
            terminateSession();
            return;
          }
          if (sessionStillLive && pageVisible) {
            // The browser stopped on a pause; the user never asked to
            // stop and never left. Restart so dictation continues,
            // keeping the committed transcript.
            try {
              recognition.start();
              return;
            } catch {}
          }
          isListeningRef.current = false;
          setIsListening(false);
        };

        recognitionRef.current = recognition;

        // PRIVACY (Dec 6, 2026 retest, P0): recognition must stop the
        // moment the user leaves the app. Ivy finished dictating,
        // switched to another app, and the iOS microphone indicator
        // stayed orange — the session kept the mic open until she came
        // back and tapped Stop. On page hide, app switch, or window
        // blur: end the session immediately with abort() (not stop(),
        // which lets the current utterance finish), mark the user as
        // no longer intending to dictate so onend cannot restart it,
        // and show the stopped state. Finalized text already emitted
        // to the field is untouched; only un-finalized interim speech
        // in flight at the moment of leaving is dropped.
        const stopBecauseUserLeft = () => {
          // Only a live session needs terminating; terminateSession is
          // the terminal latch described above, so returning to the
          // app afterwards shows a stopped field and a cold mic.
          if (liveGenRef.current === 0 && !shouldListenRef.current) return;
          terminateSession();
        };
        const handleVisibilityChange = () => {
          if (document.visibilityState === 'hidden') stopBecauseUserLeft();
        };
        document.addEventListener('visibilitychange', handleVisibilityChange);
        window.addEventListener('pagehide', stopBecauseUserLeft);
        window.addEventListener('blur', stopBecauseUserLeft);
        visibilityCleanupRef.current = () => {
          document.removeEventListener('visibilitychange', handleVisibilityChange);
          window.removeEventListener('pagehide', stopBecauseUserLeft);
          window.removeEventListener('blur', stopBecauseUserLeft);
        };
      } catch (e) {
        console.warn('Speech recognition init error:', e);
        setIsSupported(false);
      }
    } else {
      setIsSupported(false);
    }

    return () => {
      // Unmount is also a terminal stop: latch the generation shut
      // before releasing the microphone.
      sessionGenRef.current++;
      liveGenRef.current = 0;
      shouldListenRef.current = false;
      isListeningRef.current = false;
      terminateRef.current = null;
      if (visibilityCleanupRef.current) {
        visibilityCleanupRef.current();
        visibilityCleanupRef.current = null;
      }
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          try {
            recognitionRef.current.stop();
          } catch {}
        }
      }
    };
  }, [lang]);

  const startListening = useCallback(() => {
    if (!recognitionRef.current) {
      setErrorMessage('Speech recognition is not supported in this browser.');
      return;
    }
    // One live session at a time: a second start while a session is
    // live (double-tap, stale UI) is a no-op, never a restart.
    if (liveGenRef.current !== 0) return;
    setErrorMessage(null);
    fatalErrorRef.current = false;
    // A new dictation session starts with an empty transcript; the
    // consumer prepends whatever is already in the field.
    committedRef.current = '';
    consumedFinalsRef.current = 0;
    // Begin a new session generation. Any stop after this point
    // advances the generation past this value and latches it shut.
    const gen = ++sessionGenRef.current;
    liveGenRef.current = gen;
    shouldListenRef.current = true;
    try {
      recognitionRef.current.start();
      isListeningRef.current = true;
      setIsListening(true);
    } catch (err: any) {
      if (err.name === 'InvalidStateError') {
        // The engine says a session is already running; adopt it as
        // this generation's session rather than fighting it.
        isListeningRef.current = true;
        setIsListening(true);
      } else {
        liveGenRef.current = 0;
        shouldListenRef.current = false;
        setErrorMessage('Could not start voice recognition. Please try again.');
      }
    }
  }, []);

  const stopListening = useCallback(() => {
    // The user's Stop is terminal (see terminateSession): after this,
    // dictation can only begin again from a fresh tap on Speak.
    if (terminateRef.current) {
      terminateRef.current();
      return;
    }
    sessionGenRef.current++;
    liveGenRef.current = 0;
    shouldListenRef.current = false;
    isListeningRef.current = false;
    if (recognitionRef.current) {
      try {
        recognitionRef.current.abort();
      } catch {
        try {
          recognitionRef.current.stop();
        } catch {}
      }
    }
    setIsListening(false);
  }, []);

  const toggleListening = useCallback(() => {
    // Branch on the ref mirror, never on React state: if a session is
    // live this tap is a Stop, full stop — a stale state value must
    // never turn a Stop tap into a Start.
    if (isListeningRef.current || liveGenRef.current !== 0) {
      stopListening();
    } else {
      startListening();
    }
  }, [startListening, stopListening]);

  return {
    isListening,
    isSupported,
    errorMessage,
    startListening,
    stopListening,
    toggleListening,
  };
}
