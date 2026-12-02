import React, { useState } from 'react';
import { KeyRound, Lock, ShieldAlert, ArrowLeft, EyeOff } from 'lucide-react';

/**
 * Profile create / unlock (Slice 2 — redesign spec §§5–6, on-device).
 *
 * Create: the plain-language sealed statement comes BEFORE the first
 * save, and the person must acknowledge it before the PIN form appears:
 * the profile is locked with the PIN, a forgotten PIN means the profile
 * cannot be unlocked by anyone — can't, not won't — and starting over
 * means answering the opening question again.
 *
 * Unlock: PIN entry and local key derivation (handled in App via
 * utils/profile). A wrong PIN gets one plain error — no hint about how
 * close it was, and NO attempt cap or lockout: the Argon2id derivation
 * cost (utils/profileCrypto) is the throttle on guessing, and a lockout
 * would punish the person the profile belongs to for a mistyped digit,
 * with no recovery path behind it. "Start over" wipes the stored
 * ciphertext after a clear confirm — the cheap restart of spec §6.
 *
 * Copy rules: plain language, no "we", no coaching jargon, no CTA.
 */

const panelClass =
  'max-w-2xl mx-auto w-full rounded-2xl bg-[#2F4A3E]/60 border border-[#F4EDE1]/15 p-6 sm:p-8';
const headingClass = 'text-2xl sm:text-3xl font-serif font-bold text-[#F4EDE1] leading-snug';
const bodyClass = 'text-base text-[#F4EDE1]/85 leading-relaxed';
const primaryBtnClass =
  'w-full min-h-[56px] inline-flex items-center justify-center gap-2 rounded-2xl bg-[#C99A44] text-[#0B0F0E] text-lg font-bold shadow-xl transition-all enabled:hover:bg-[#C99A44]/90 enabled:active:scale-[0.99] disabled:opacity-40 disabled:cursor-not-allowed';
const quietBtnClass =
  'inline-flex items-center gap-2 min-h-[44px] px-2 text-sm text-[#F4EDE1]/85 underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors';
const pinInputClass =
  'w-full min-h-[56px] rounded-2xl bg-[#0B0F0E]/60 border border-[#F4EDE1]/25 px-5 text-center text-2xl tracking-[0.5em] text-[#F4EDE1] placeholder:text-[#F4EDE1]/35 focus:border-[#C99A44] focus:outline-none';

function sanitizePin(value: string): string {
  return value.replace(/\D/g, '').slice(0, 6);
}

const BackLine: React.FC<{ onClick: () => void }> = ({ onClick }) => (
  <button type="button" onClick={onClick} className={quietBtnClass}>
    <ArrowLeft className="w-4 h-4" />
    <span>Back to the first screen</span>
  </button>
);

/* ------------------------------------------------------------------ */
/* Create                                                              */
/* ------------------------------------------------------------------ */

interface ProfileCreateProps {
  /** Called with the chosen PIN and the optional address preference.
   *  Resolves true when the profile was created and stored. */
  onCreate: (pin: string, addressedAs?: string) => Promise<boolean>;
  onCancel: () => void;
}

export const ProfileCreate: React.FC<ProfileCreateProps> = ({ onCreate, onCancel }) => {
  const [step, setStep] = useState<'statement' | 'pin'>('statement');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [addressedAs, setAddressedAs] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const pinValid = pin.length >= 4 && pin.length <= 6;
  const canSubmit = pinValid && confirmPin === pin && !busy;

  const handleCreate = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    const ok = await onCreate(pin, addressedAs.trim() || undefined);
    setBusy(false);
    if (!ok) setError('The profile could not be saved on this device. Try again.');
  };

  if (step === 'statement') {
    return (
      <div className={panelClass}>
        <BackLine onClick={onCancel} />
        <div className="flex items-center gap-3 mt-4">
          <span className="w-11 h-11 rounded-xl bg-[#0B0F0E]/40 border border-[#C99A44]/30 flex items-center justify-center text-[#C99A44]">
            <Lock className="w-5 h-5" />
          </span>
          <h3 className={headingClass}>Save a profile on this device</h3>
        </div>

        <div className="mt-5 space-y-4">
          <p className={bodyClass}>
            A profile keeps the answers and needs from the opening question saved on this
            device, locked with a PIN. Before anything is saved, the words in it are
            scrambled on this device. The PIN is the only key.
          </p>
          <p className={bodyClass}>
            If the PIN is forgotten, the profile cannot be unlocked — not by the person it
            belongs to, not by anyone else. That is not a rule somebody set. The key is
            gone, so the scrambled words stay scrambled for good.
          </p>
          <p className={bodyClass}>
            Starting over is quick: answer the opening question again and a new profile
            begins. Anything saved in the old one does not carry over.
          </p>
          <p className={bodyClass}>
            A profile never holds a Social Security number, a license or state ID number,
            or a bank card or account number. Nothing on this device asks for those.
          </p>
        </div>

        <button type="button" onClick={() => setStep('pin')} className={`${primaryBtnClass} mt-7`}>
          <span>I understand</span>
        </button>
      </div>
    );
  }

  return (
    <div className={panelClass}>
      <BackLine onClick={onCancel} />
      <div className="flex items-center gap-3 mt-4">
        <span className="w-11 h-11 rounded-xl bg-[#0B0F0E]/40 border border-[#C99A44]/30 flex items-center justify-center text-[#C99A44]">
          <KeyRound className="w-5 h-5" />
        </span>
        <h3 className={headingClass}>Choose a PIN</h3>
      </div>

      <p className={`${bodyClass} mt-4`}>
        Four to six digits. Six digits is the stronger choice — a longer PIN is harder to
        guess — and four digits still works. Pick numbers that stay in memory, because
        there is no way back in without them.
      </p>

      <div className="mt-6 space-y-4">
        <div>
          <label htmlFor="profile-pin" className="block text-sm font-semibold text-[#F4EDE1] mb-2">
            PIN (6 digits recommended)
          </label>
          <input
            id="profile-pin"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            value={pin}
            onChange={(e) => setPin(sanitizePin(e.target.value))}
            className={pinInputClass}
            placeholder="••••••"
          />
        </div>
        <div>
          <label htmlFor="profile-pin-confirm" className="block text-sm font-semibold text-[#F4EDE1] mb-2">
            Type the PIN again
          </label>
          <input
            id="profile-pin-confirm"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            value={confirmPin}
            onChange={(e) => setConfirmPin(sanitizePin(e.target.value))}
            className={pinInputClass}
            placeholder="••••••"
          />
          {confirmPin.length > 0 && confirmPin !== pin && (
            <p className="mt-2 text-sm text-[#F4EDE1]/75">The two PINs do not match yet.</p>
          )}
        </div>
        <div>
          <label htmlFor="profile-addressed-as" className="block text-sm font-semibold text-[#F4EDE1] mb-2">
            What should the tools call you? <span className="font-normal text-[#F4EDE1]/65">(optional — a first name or nickname is enough)</span>
          </label>
          <input
            id="profile-addressed-as"
            type="text"
            autoComplete="off"
            maxLength={40}
            value={addressedAs}
            onChange={(e) => setAddressedAs(e.target.value)}
            className="w-full min-h-[56px] rounded-2xl bg-[#0B0F0E]/60 border border-[#F4EDE1]/25 px-5 text-lg text-[#F4EDE1] placeholder:text-[#F4EDE1]/35 focus:border-[#C99A44] focus:outline-none"
            placeholder="Leave blank to skip"
          />
        </div>
      </div>

      {error && (
        <p role="alert" className="mt-4 text-base text-rose-300 leading-relaxed">
          {error}
        </p>
      )}

      <button type="button" onClick={handleCreate} disabled={!canSubmit} className={`${primaryBtnClass} mt-7`}>
        <Lock className="w-5 h-5" />
        <span>{busy ? 'Locking the profile…' : 'Save the profile'}</span>
      </button>
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* Unlock + start over                                                 */
/* ------------------------------------------------------------------ */

interface ProfileUnlockProps {
  /** Resolves true when the PIN unlocked the stored profile. */
  onUnlock: (pin: string) => Promise<boolean>;
  /** Wipes the stored ciphertext for good and returns to the gate. */
  onStartOver: () => void;
  onCancel: () => void;
}

export const ProfileUnlock: React.FC<ProfileUnlockProps> = ({ onUnlock, onStartOver, onCancel }) => {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmingStartOver, setConfirmingStartOver] = useState(false);

  const handleUnlock = async () => {
    if (pin.length < 4 || busy) return;
    setBusy(true);
    setError(null);
    const ok = await onUnlock(pin);
    setBusy(false);
    if (!ok) {
      setPin('');
      setError('That PIN did not unlock the profile. Check the numbers and try again.');
    }
  };

  if (confirmingStartOver) {
    return (
      <div className={panelClass}>
        <div className="flex items-center gap-3">
          <span className="w-11 h-11 rounded-xl bg-rose-950/50 border border-rose-800/50 flex items-center justify-center text-rose-300">
            <ShieldAlert className="w-5 h-5" />
          </span>
          <h3 className={headingClass}>Start over</h3>
        </div>
        <p className={`${bodyClass} mt-5`}>
          Starting over deletes the profile saved on this device. It is gone for good —
          there is no copy anywhere else, and no way to bring it back. After that, the
          opening question starts a new profile.
        </p>
        <div className="mt-7 space-y-3">
          <button
            type="button"
            onClick={onStartOver}
            className="w-full min-h-[56px] inline-flex items-center justify-center gap-2 rounded-2xl bg-rose-700 hover:bg-rose-600 text-white text-lg font-bold shadow-xl transition-all active:scale-[0.99]"
          >
            <span>Delete the saved profile</span>
          </button>
          <button type="button" onClick={() => setConfirmingStartOver(false)} className={`${quietBtnClass} w-full justify-center`}>
            <span>Keep the profile</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={panelClass}>
      <BackLine onClick={onCancel} />
      <div className="flex items-center gap-3 mt-4">
        <span className="w-11 h-11 rounded-xl bg-[#0B0F0E]/40 border border-[#C99A44]/30 flex items-center justify-center text-[#C99A44]">
          <KeyRound className="w-5 h-5" />
        </span>
        <h3 className={headingClass}>Unlock the profile</h3>
      </div>

      <p className={`${bodyClass} mt-4`}>
        Type the PIN chosen when the profile was saved. The profile unlocks on this
        device only — the PIN never leaves it.
      </p>

      <div className="mt-6">
        <label htmlFor="profile-unlock-pin" className="block text-sm font-semibold text-[#F4EDE1] mb-2">
          PIN
        </label>
        <input
          id="profile-unlock-pin"
          type="password"
          inputMode="numeric"
          autoComplete="off"
          value={pin}
          onChange={(e) => setPin(sanitizePin(e.target.value))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handleUnlock();
          }}
          className={pinInputClass}
          placeholder="••••••"
        />
      </div>

      {error && (
        <p role="alert" className="mt-4 text-base text-rose-300 leading-relaxed">
          {error}
        </p>
      )}

      <button
        type="button"
        onClick={handleUnlock}
        disabled={pin.length < 4 || busy}
        className={`${primaryBtnClass} mt-7`}
      >
        <EyeOff className="w-5 h-5" />
        <span>{busy ? 'Unlocking…' : 'Unlock'}</span>
      </button>

      <div className="mt-6 text-center">
        <button type="button" onClick={() => setConfirmingStartOver(true)} className={quietBtnClass}>
          <span>Forgot the PIN — start over</span>
        </button>
      </div>
    </div>
  );
};
