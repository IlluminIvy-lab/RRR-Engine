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
 * Slice 4 adds the other-devices copy to these surfaces: the opt-in
 * and profile-name field on the create flow, the statement of what
 * the server holds and what it can see, the remote-open form
 * (ProfileRemoteUnlock) for a device with no local profile, and
 * start-over copy that names the kept copy when one exists.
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

/** A profile name (Slice 4): the handle a kept copy is stored under.
 *  Not a secret — it works like a name on an envelope, while the PIN
 *  is the key. Mirrors the server's rule (2–40 characters). */
export function sanitizeHandle(value: string): string {
  return value.replace(/\s+/g, ' ').slice(0, 40);
}

export function handleLooksValid(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length >= 2 && trimmed.length <= 40;
}

const handleInputClass =
  'w-full min-h-[56px] rounded-2xl bg-[#0B0F0E]/60 border border-[#F4EDE1]/25 px-5 text-lg text-[#F4EDE1] placeholder:text-[#F4EDE1]/35 focus:border-[#C99A44] focus:outline-none';

/** What the server holds and what it can see, in the plain words the
 *  creation statement and the opt-in both use (Slice 4). */
export const SYNC_STATEMENT =
  'A copy can also be kept so the same profile opens on another device — a phone that is borrowed, or a new one. The copy stays scrambled. The server that holds it cannot read it: it can see the profile name picked for it, that a copy exists, how big the sealed copy is, and when it was last updated. Nothing else. The PIN is never sent anywhere. On another device, the profile name and the PIN open the copy there. If the PIN is forgotten, the profile is lost on every device, the same as on this one. Keeping a copy is a choice, off unless it is turned on.';

const BackLine: React.FC<{ onClick: () => void }> = ({ onClick }) => (
  <button type="button" onClick={onClick} className={quietBtnClass}>
    <ArrowLeft className="w-4 h-4" />
    <span>Back to the first screen</span>
  </button>
);

/* ------------------------------------------------------------------ */
/* Create                                                              */
/* ------------------------------------------------------------------ */

/** How a create attempt ended: 'handle-taken' and 'sync-failed' mean
 *  the profile was NOT created — a person who asked for a kept copy
 *  never silently gets a device-only profile instead. */
export type ProfileCreateResult = 'ok' | 'handle-taken' | 'sync-failed' | 'failed';

interface ProfileCreateProps {
  /** Called with the chosen PIN, the optional address preference,
   *  and the profile name when the other-devices copy is turned on. */
  onCreate: (
    pin: string,
    addressedAs?: string,
    syncHandle?: string,
  ) => Promise<ProfileCreateResult>;
  onCancel: () => void;
}

export const ProfileCreate: React.FC<ProfileCreateProps> = ({ onCreate, onCancel }) => {
  const [step, setStep] = useState<'statement' | 'pin'>('statement');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [addressedAs, setAddressedAs] = useState('');
  const [syncOn, setSyncOn] = useState(false);
  const [syncHandle, setSyncHandle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const pinValid = pin.length >= 4 && pin.length <= 6;
  const syncValid = !syncOn || handleLooksValid(syncHandle);
  const canSubmit = pinValid && confirmPin === pin && syncValid && !busy;

  const handleCreate = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    const result = await onCreate(
      pin,
      addressedAs.trim() || undefined,
      syncOn ? syncHandle.trim() : undefined,
    );
    setBusy(false);
    if (result === 'handle-taken') {
      setError('That profile name is already in use. Pick a different name, or turn the other-devices copy off.');
    } else if (result === 'sync-failed') {
      setError('The kept copy could not be saved — the connection did not go through, so the profile was not created. Try again.');
    } else if (result !== 'ok') {
      setError('The profile could not be saved on this device. Try again.');
    }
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
          <p className={bodyClass}>{SYNC_STATEMENT}</p>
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
        <div className="border-t border-[#F4EDE1]/15 pt-5">
          <label className="flex items-start gap-3 cursor-pointer min-h-[44px]">
            <input
              type="checkbox"
              checked={syncOn}
              onChange={(e) => setSyncOn(e.target.checked)}
              className="mt-1 w-6 h-6 shrink-0 accent-[#C99A44]"
            />
            <span>
              <span className="block text-base font-semibold text-[#F4EDE1]">
                Keep this profile on other devices too
              </span>
              <span className="block text-sm text-[#F4EDE1]/70 mt-1 leading-relaxed">
                Off unless turned on. The copy stays scrambled, and the server holding it
                cannot read it — it sees the profile name, that a copy exists, its size,
                and when it was last updated. The PIN is never sent anywhere.
              </span>
            </span>
          </label>
          {syncOn && (
            <div className="mt-4">
              <label htmlFor="profile-sync-handle" className="block text-sm font-semibold text-[#F4EDE1] mb-2">
                Profile name <span className="font-normal text-[#F4EDE1]/65">(a word or short phrase — not a secret, and not the PIN)</span>
              </label>
              <input
                id="profile-sync-handle"
                type="text"
                autoComplete="off"
                maxLength={40}
                value={syncHandle}
                onChange={(e) => setSyncHandle(sanitizeHandle(e.target.value))}
                className={handleInputClass}
                placeholder="For example: river stone"
              />
              {syncHandle.trim().length > 0 && !handleLooksValid(syncHandle) && (
                <p className="mt-2 text-sm text-[#F4EDE1]/75">A profile name needs at least two characters.</p>
              )}
            </div>
          )}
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
  /** Slice 4: the profile name when the other-devices copy is on —
   *  starting over deletes that copy too, and the confirm says so. */
  syncHandle?: string | null;
}

export const ProfileUnlock: React.FC<ProfileUnlockProps> = ({ onUnlock, onStartOver, onCancel, syncHandle }) => {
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
          Starting over deletes the profile saved on this device. It is gone for good,
          and no way to bring it back. After that, the opening question starts a new
          profile.
          {syncHandle
            ? ` The copy kept on other devices under the name “${syncHandle}” is deleted too.`
            : ' There is no copy anywhere else.'}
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

/* ------------------------------------------------------------------ */
/* Open a kept copy on this device (Slice 4)                           */
/* ------------------------------------------------------------------ */

export type ProfileRemoteUnlockResult = 'ok' | 'not-found' | 'wrong-pin' | 'unreachable';

interface ProfileRemoteUnlockProps {
  /** Fetch the kept copy under a profile name and unlock it with a
   *  PIN, on this device. The result names the failure plainly. */
  onRemoteUnlock: (handle: string, pin: string) => Promise<ProfileRemoteUnlockResult>;
  onCancel: () => void;
}

/**
 * The new-device door: a profile kept on other devices opens here
 * with its profile name and PIN. The unlocking happens on this
 * device — the PIN is typed here and never sent anywhere; the server
 * only hands over the sealed copy. A forgotten PIN loses the profile
 * here too: no reset, no recovery, on any device.
 */
export const ProfileRemoteUnlock: React.FC<ProfileRemoteUnlockProps> = ({ onRemoteUnlock, onCancel }) => {
  const [handle, setHandle] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const canSubmit = handleLooksValid(handle) && pin.length >= 4 && !busy;

  const handleOpen = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    const result = await onRemoteUnlock(handle.trim(), pin);
    setBusy(false);
    if (result === 'not-found') {
      setError('No profile is kept under that name. Check the name and try again.');
    } else if (result === 'wrong-pin') {
      setPin('');
      setError('That PIN did not unlock the profile. Check the numbers and try again.');
    } else if (result === 'unreachable') {
      setError('The kept copy could not be reached. Check the connection and try again.');
    }
  };

  return (
    <div className={panelClass}>
      <BackLine onClick={onCancel} />
      <div className="flex items-center gap-3 mt-4">
        <span className="w-11 h-11 rounded-xl bg-[#0B0F0E]/40 border border-[#C99A44]/30 flex items-center justify-center text-[#C99A44]">
          <KeyRound className="w-5 h-5" />
        </span>
        <h3 className={headingClass}>Open a profile kept on another device</h3>
      </div>

      <p className={`${bodyClass} mt-4`}>
        Type the profile name chosen when the copy was turned on, and the PIN. The sealed
        copy is brought to this device and unlocked here — the PIN never leaves this
        device. From then on, this device holds the profile too, and saves on either
        device update the same copy.
      </p>

      <div className="mt-6 space-y-4">
        <div>
          <label htmlFor="profile-remote-handle" className="block text-sm font-semibold text-[#F4EDE1] mb-2">
            Profile name
          </label>
          <input
            id="profile-remote-handle"
            type="text"
            autoComplete="off"
            maxLength={40}
            value={handle}
            onChange={(e) => setHandle(sanitizeHandle(e.target.value))}
            className={handleInputClass}
            placeholder="The name the copy was kept under"
          />
        </div>
        <div>
          <label htmlFor="profile-remote-pin" className="block text-sm font-semibold text-[#F4EDE1] mb-2">
            PIN
          </label>
          <input
            id="profile-remote-pin"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            value={pin}
            onChange={(e) => setPin(sanitizePin(e.target.value))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleOpen();
            }}
            className={pinInputClass}
            placeholder="••••••"
          />
        </div>
      </div>

      {error && (
        <p role="alert" className="mt-4 text-base text-rose-300 leading-relaxed">
          {error}
        </p>
      )}

      <button
        type="button"
        onClick={handleOpen}
        disabled={!canSubmit}
        className={`${primaryBtnClass} mt-7`}
      >
        <EyeOff className="w-5 h-5" />
        <span>{busy ? 'Opening…' : 'Open the profile'}</span>
      </button>
    </div>
  );
};
