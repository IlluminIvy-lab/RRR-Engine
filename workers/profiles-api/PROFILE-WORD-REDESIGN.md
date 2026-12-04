# Profile access redesign — the profile word (Worker v3, prepared Dec 4, 2026)

## Why

Case 001 (Ivy's first self-run, Dec 4, 2026): profile creation handed
the user three secrets — a server-generated access code
(XXXX-XXXX-XXXX), a 20-character recovery code, and a self-chosen PIN.
Ivy's ruling: nobody will ever remember the generated codes; the model
"serves no good or useful purpose" as the thing standing between a
person and their own work.

## What shipped in the Engine client already (no Worker change)

- The PIN is now presented as the one secret to remember. On a device
  that has opened the profile before, the key is already stored and
  the PIN alone unlocks (this was true in the code; the copy now says
  so, first and plainly).
- The access code is renamed in the UI to **profile key**, framed as a
  backup needed only on a new device; the recovery code is framed as
  a backup for a forgotten PIN only. The "write them down now or lose
  everything" framing is gone; the real limit (PIN + recovery both
  lost = profile cannot be opened) is still stated, once, in order.

## The v3 change (requires a Worker redeploy — Ivy's step)

Replace the generated access code as the *lookup* with a **profile
word the user chooses**:

- At creation the user picks: a PIN (unchanged, 4–6 digits, PBKDF2
  hash as today) **and a profile word** — one or two ordinary words
  they choose (e.g. a childhood street + a color). Minimum: two words
  or 10 characters, normalized (lowercase, trimmed, single spaces).
- Lookup key = SHA-256 of the normalized profile word, stored in a
  new `word_lookup` column; the profile row keeps its existing
  access-code primary key, and the generated code is still issued as
  the recovery/backup key. Unlock accepts **either** the profile word
  or the generated code, plus the PIN. Existing profiles keep working
  untouched; a profile word can be added to an existing profile after
  unlock (new endpoint `POST /profiles/me/profile-word`).
- Brute-force posture: the existing per-key failure counting and
  15-minute lockout apply to the word lookup exactly as to the code.
  A user-chosen word is weaker than a random code — that is the
  accepted tradeoff, and it is why the word never works without the
  PIN, why lockout stays, and why the UI must say "pick words only
  you would pick; never your name, a birthday, or your release date."
- Recovery flow (v2) is unchanged and still rotates.

## Decision point for Ivy (not blocking the rest of the fix pass)

1. Approve the profile-word model above, or keep generated keys with
   the new PIN-first framing only.
2. The Worker redeploy is a manual Cloudflare dashboard upload of
   `worker.js` (see README "Redeploy") plus one D1 migration
   (`ALTER TABLE profiles ADD COLUMN word_lookup TEXT;` + index) —
   it cannot be pushed from the Engine repo's Render deploy.

Until v3 is deployed, the client framing above is the live behavior:
PIN day-to-day, codes as backups only.
