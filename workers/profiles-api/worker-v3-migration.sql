-- RRR Profiles API — Worker v3 migration (D1 database "rrr-profiles")
-- Run BOTH lines, in this order, in the Cloudflare dashboard:
-- Workers & Pages -> D1 -> rrr-profiles -> Console.
-- Run them BEFORE uploading worker-v3.js.
--
-- Line 1 adds the username lookup column. Existing profiles get NULL,
-- which means "no username yet" — every existing profile keeps working
-- exactly as before.
ALTER TABLE profiles ADD COLUMN word_lookup TEXT;

-- Line 2 makes a username belong to one profile only. A UNIQUE index
-- in SQLite still allows any number of NULL values, so profiles
-- without a username are not affected.
CREATE UNIQUE INDEX idx_profiles_word_lookup ON profiles (word_lookup);
