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

        recognition.onstart = () => {
          // A fresh recognition instance starts with an empty result
          // list; committed finals from earlier instances in this same
          // dictation session stay in committedRef.
          consumedFinalsRef.current = 0;
          setIsListening(true);
          setErrorMessage(null);
        };

        recognition.onresult = (event: SpeechRecognitionEvent) => {
          let interim = '';
          for (let i = consumedFinalsRef.current; i < event.results.length; i++) {
            const result = event.results[i];
            const transcript = result[0].transcript;
            if (result.isFinal) {
              const piece = transcript.trim();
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

          const combined = [committedRef.current, interim.trim()]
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
            shouldListenRef.current = false;
            setErrorMessage('Microphone access was denied. Please allow microphone permission in your browser.');
            setIsListening(false);
          } else if (event.error === 'no-speech' || event.error === 'aborted') {
            // Benign: a pause long enough for the engine to time out.
            // onend will restart recognition while the user still wants
            // to dictate, and committed text is kept.
          } else {
            setErrorMessage(`Speech recognition notice: ${event.error}`);
          }
        };

        recognition.onend = () => {
          if (shouldListenRef.current && !fatalErrorRef.current) {
            // The browser stopped on a pause; the user never asked to
            // stop. Restart so dictation continues, keeping the
            // committed transcript.
            try {
              recognition.start();
              return;
            } catch {}
          }
          setIsListening(false);
        };

        recognitionRef.current = recognition;
      } catch (e) {
        console.warn('Speech recognition init error:', e);
        setIsSupported(false);
      }
    } else {
      setIsSupported(false);
    }

    return () => {
      shouldListenRef.current = false;
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {}
      }
    };
  }, [lang]);

  const startListening = useCallback(() => {
    if (!recognitionRef.current) {
      setErrorMessage('Speech recognition is not supported in this browser.');
      return;
    }
    setErrorMessage(null);
    fatalErrorRef.current = false;
    // A new dictation session starts with an empty transcript; the
    // consumer prepends whatever is already in the field.
    committedRef.current = '';
    consumedFinalsRef.current = 0;
    shouldListenRef.current = true;
    try {
      recognitionRef.current.start();
      setIsListening(true);
    } catch (err: any) {
      // If already started, ignore or restart
      if (err.name !== 'InvalidStateError') {
        shouldListenRef.current = false;
        setErrorMessage('Could not start voice recognition. Please try again.');
      }
    }
  }, []);

  const stopListening = useCallback(() => {
    shouldListenRef.current = false;
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {}
    }
    setIsListening(false);
  }, []);

  const toggleListening = useCallback(() => {
    if (isListening) {
      stopListening();
    } else {
      startListening();
    }
  }, [isListening, startListening, stopListening]);

  return {
    isListening,
    isSupported,
    errorMessage,
    startListening,
    stopListening,
    toggleListening,
  };
}
