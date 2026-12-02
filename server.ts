import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, Type } from '@google/genai';
import { translateCapabilityOffline, generateFullPackageOffline } from './src/utils/offlineEngine';
import { normalizePackage } from './src/utils/provenance';
import {
  JsonFileProfileSyncStore,
  normalizeHandle,
  isValidHandle,
  isValidEnvelope,
} from './server/profileSyncStore';

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  // -------------------------------------------------------------
  // SEALED-PROFILE SYNC (Slice 4 — redesign spec §6)
  //
  // The server holds sealed copies it cannot read: a profile envelope
  // (ciphertext only), addressed by a profile name the user chose.
  // No key material ever reaches this process — the PIN and its
  // derived key never leave the device — so these endpoints store,
  // fetch, and version-check opaque envelopes and nothing more.
  // Registered BEFORE the global JSON parser so envelopes get their
  // own, larger body limit.
  // -------------------------------------------------------------
  const profileSyncStore = new JsonFileProfileSyncStore(
    process.env.PROFILE_STORE_PATH || path.resolve('data', 'profile-sync-store.json'),
  );

  // Fetch throttling, per profile name: a downloaded envelope can be
  // ground offline against the 4–6 digit PIN space, and the Argon2id
  // derivation cost on the device is the real throttle on that — this
  // limiter only slows bulk harvesting of envelopes; it does not, and
  // is not claimed to, make a fetched envelope safe.
  const FETCH_LIMIT = 30;
  const FETCH_WINDOW_MS = 10 * 60 * 1000;
  const fetchLog = new Map<string, number[]>();
  function fetchAllowed(handleKey: string): boolean {
    const now = Date.now();
    const recent = (fetchLog.get(handleKey) ?? []).filter((t) => now - t < FETCH_WINDOW_MS);
    if (recent.length >= FETCH_LIMIT) {
      fetchLog.set(handleKey, recent);
      return false;
    }
    recent.push(now);
    fetchLog.set(handleKey, recent);
    return true;
  }

  app.use('/api/profile-sync', express.json({ limit: '2mb' }));

  app.post('/api/profile-sync', async (req, res) => {
    const { handle, envelope } = req.body ?? {};
    if (!isValidHandle(handle)) {
      return res.status(400).json({ error: 'A profile name of 2 to 40 letters, numbers, spaces, hyphens, or apostrophes is required' });
    }
    if (!isValidEnvelope(envelope)) {
      return res.status(400).json({ error: 'A sealed profile envelope is required' });
    }
    const result = await profileSyncStore.create({
      handle: handle.trim(),
      envelope,
      version: 1,
      updatedAt: new Date().toISOString(),
    });
    if (result === 'exists') {
      return res.status(409).json({ error: 'That profile name is already in use' });
    }
    const record = await profileSyncStore.get(normalizeHandle(handle));
    return res.status(201).json({ handle: record?.handle, version: 1, updatedAt: record?.updatedAt });
  });

  app.get('/api/profile-sync/:handle', async (req, res) => {
    const handleKey = normalizeHandle(req.params.handle);
    if (!fetchAllowed(handleKey)) {
      return res.status(429).json({ error: 'Too many fetches for this profile name — try again later' });
    }
    const record = await profileSyncStore.get(handleKey);
    if (!record) {
      return res.status(404).json({ error: 'No profile is kept under that name' });
    }
    return res.json({
      handle: record.handle,
      envelope: record.envelope,
      version: record.version,
      updatedAt: record.updatedAt,
    });
  });

  app.put('/api/profile-sync/:handle', async (req, res) => {
    const { envelope, baseVersion } = req.body ?? {};
    if (!isValidEnvelope(envelope)) {
      return res.status(400).json({ error: 'A sealed profile envelope is required' });
    }
    if (typeof baseVersion !== 'number' || !Number.isInteger(baseVersion) || baseVersion < 1) {
      return res.status(400).json({ error: 'The version this write is based on is required' });
    }
    const result = await profileSyncStore.update(normalizeHandle(req.params.handle), envelope, baseVersion);
    if (result.status === 'missing') {
      return res.status(404).json({ error: 'No profile is kept under that name' });
    }
    if (result.status === 'stale') {
      return res.status(409).json({ error: 'A newer copy is kept', currentVersion: result.currentVersion });
    }
    return res.json({ version: result.record.version, updatedAt: result.record.updatedAt });
  });

  app.delete('/api/profile-sync/:handle', async (req, res) => {
    const removed = await profileSyncStore.remove(normalizeHandle(req.params.handle));
    if (!removed) {
      return res.status(404).json({ error: 'No profile is kept under that name' });
    }
    return res.json({ deleted: true });
  });

  app.use(express.json());

  // Initialize Google GenAI client lazily with process.env.GEMINI_API_KEY
  function getGeminiClient(): GoogleGenAI | null {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return null;
    return new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }

  // Gemini model for all AI paths. Google retires model names for new
  // users without notice (gemini-2.5-flash began returning 404 NOT_FOUND
  // for this key on 2026-11-12, silently forcing the template fallback).
  // GEMINI_MODEL can be set in the host environment to move models
  // without a code change.
  const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.8-flash';

  // Health check endpoint
  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', engine: 'RRR Capability Engine' });
  });

  // -------------------------------------------------------------
  // MODE 1: CAPABILITY TRANSLATOR & BENCHMARKING
  // -------------------------------------------------------------
  app.post('/api/translate-capability', async (req, res) => {
    const { experience } = req.body;
    if (!experience || typeof experience !== 'string') {
      return res.status(400).json({ error: 'Experience description is required' });
    }

    const ai = getGeminiClient();

    if (ai) {
      try {
        const response = await ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: `You are the RRR Capability Engine & Career Architect.
Your task is MODE 1: CAPABILITY TRANSLATOR.
Convert the provided raw duties, institutional jobs, or life skills into commercial career assets.

ANTI-FABRICATION CONTRACT (hard rules — violating any of them fails the task):
1. Use ONLY facts stated in the input experience text. Never invent employers, job titles the user did not hold, dates, locations, metrics, volumes, percentages, headcounts, certifications, or credentials.
2. RESUME BULLETS: Draft exactly 3 achievement bullets grounded strictly in the input. Use every number, quantity, and timeframe the user provided, word-for-word, in the bullets — never replace a stated number with a placeholder. Only where the input states no number for a volume, team size, or timeframe a hiring manager would expect, write a bracketed placeholder the user fills in, e.g. "[add team size]" or "[add timeframe]". Never write a specific number the user did not provide.
3. COMPETENCIES: List only skills evidenced by or directly implied by the input. Return exactly 4 hard skills and 4 soft skills; if the input supports fewer, use "[add skill]" placeholders for the rest rather than inventing skills.
4. GA PATHWAYS: 2-3 Georgia / Atlanta / Macon corridor training resources, apprenticeship programs, or employer types the user can research. Frame them as leads to verify — never call any employer "verified", and never make claims about an organization's hiring practices.
5. Plain, direct language. Zero buzzwords, zero patronizing language.

INPUT EXPERIENCE:
"${experience}"`,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                commercialTitle: {
                  type: Type.STRING,
                  description: 'Industry-standard professional job title',
                },
                competencies: {
                  type: Type.OBJECT,
                  properties: {
                    hardSkills: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                      description: '4 core transferable technical or operational hard skills',
                    },
                    softSkills: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                      description: '4 core high-agency execution or leadership soft skills',
                    },
                  },
                  required: ['hardSkills', 'softSkills'],
                },
                resumeBullets: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: '3 AI-drafted bullets grounded only in the input; bracketed placeholders where the user must add their own numbers — never invented metrics',
                },
                gaPathway: {
                  type: Type.STRING,
                  description: '2-3 Georgia corridor training/apprenticeship resources or employer types framed as research leads; no verified-employer claims',
                },
              },
              required: ['commercialTitle', 'competencies', 'resumeBullets', 'gaPathway'],
            },
          },
        });

        const parsed = JSON.parse(response.text || '{}');
        return res.json({ ...parsed, engineSource: 'ai' });
      } catch (error) {
        console.error('Gemini API translation error, using offline engine fallback:', error);
        const fallback = translateCapabilityOffline(experience);
        return res.json({ ...fallback, engineSource: 'template' });
      }
    }

    // Fallback when API key is missing
    const fallback = translateCapabilityOffline(experience);
    return res.json({ ...fallback, engineSource: 'template' });
  });

  // -------------------------------------------------------------
  // MODE 2: COMPLETE RESUME & COVER LETTER BUILDER
  //
  // ANTI-FABRICATION CONTRACT (release-blocker fix):
  // The prompt below hard-grounds the model: it may ONLY use facts present
  // in the candidate info / translator context. Anything unknown comes back
  // as "" with provenance "missing" — never invented. Every resume line
  // carries user_provided | ai_inferred | missing provenance so the review
  // checkpoint and exporters can flag it.
  // -------------------------------------------------------------
  app.post('/api/generate-full-package', async (req, res) => {
    const {
      targetJobTitle = 'Commercial Operations Specialist',
      candidateName = '',
      cityStateZip = 'Atlanta, GA',
      industrySector = 'Logistics & Supply Chain',
      translatedData,
    } = req.body;

    const ai = getGeminiClient();

    if (ai) {
      try {
        const provenanceEnum = {
          type: Type.STRING,
          enum: ['user_provided', 'ai_inferred', 'missing'],
          description:
            'user_provided = fact stated by the user; ai_inferred = rephrasing/generalization with no new facts; missing = unknown, text MUST be ""',
        };
        const response = await ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: `You are the RRR Capability Engine & Career Architect.
Your task is MODE 2: COMPLETE RESUME & COVER LETTER BUILDER.

CANDIDATE INFO (provided by the user — treat as ground truth):
- Name: ${candidateName}
- Target Job Title: ${targetJobTitle}
- Location: ${cityStateZip}
- Industry / Sector: ${industrySector}
- Prior Capabilities Context (the user's own Capability Translator output — the ONLY source of work-history facts you may use):
${JSON.stringify(translatedData || {})}

ANTI-FABRICATION RULES — violating any of these is a critical failure:
1. You may ONLY state facts that appear in CANDIDATE INFO or Prior Capabilities Context above. If a fact is not there, you do not know it.
2. NEVER invent: employer or organization names, employment dates or date ranges, work locations beyond the given Location, metrics (volumes, percentages, headcounts, dollar amounts, square footage), certifications or licenses, education credentials, phone numbers, or email addresses.
3. Any field you cannot fill from the sources above MUST be returned as an empty string "" with provenance "missing". Do NOT substitute plausible-sounding filler text.
4. Every resume line and role field carries a provenance label:
   - "user_provided": the fact was stated directly in the candidate info or translator context.
   - "ai_inferred": a reasonable rephrasing or generalization of user-stated experience. Adds NO new facts.
   - "missing": unknown — the text field MUST be "".
5. Professional Experience: include 1-2 roles ONLY if the translator context supports them. Never invent a second employer to fill space — one honest role beats two invented ones. Write 2-4 bullets per role grounded in the translator context; if the context is thin, write fewer clearly-marked bullets rather than inventing detail. No invented metrics — if the user gave no numbers, the bullet has no numbers.
6. Certifications & Training: list ONLY credentials the user has actually mentioned. If none were mentioned, return an empty array [].
7. Education: list ONLY credentials the user has mentioned. Do not present grant pathways or programs as earned credentials.
8. Cover letter: every accomplishment claim must trace to the provided context. No invented numbers, employers, or results.
9. Phone / email: if not provided above, return "" with provenance "missing" — never generate a phone number or email address.
10. SUMMARY & COVER LETTER DISCIPLINE: The professional summary and all three cover letter paragraphs may ONLY restate claims that appear in the Prior Capabilities Context or in the resume bullets you generate. Never introduce an accomplishment, quality, or result in the summary or cover letter that is not in the bullets — no claims about safety records, punctuality, reliability, attendance, or workplace performance unless the context states them.
11. COVER LETTER FORMAT: Do NOT put a salutation (e.g. "Dear Hiring Manager,") inside any paragraph — the letter template adds it. Do NOT put a signature or the candidate's name at the end of the closing paragraph. The signOff field is the closing phrase ONLY (e.g. "Respectfully,").

Generate a complete ATS-ready Application Package:
1. PROFESSIONAL RESUME:
   - Professional summary (2-3 sentences, high-agency, zero fluff, grounded in the context above).
   - Core Competencies grid (2 rows of 3 skill pillars each, drawn from the translator context when available).
   - Professional Experience: roles with dates, locations, organizations, and grounded bullets — with per-field provenance.
   - Certifications & Safety Training: ONLY user-mentioned credentials, each labeled.
   - Education & Georgia Career Pathways: ONLY user-mentioned credentials, each labeled.
2. TARGETED COVER LETTER:
   - 3-paragraph high-agency cover letter, every claim grounded in the provided context.
   - Opening paragraph: specific role target and value proposition.
   - Body paragraph: accomplishments stated in the translator context — no invented metrics.
   - Closing paragraph: professional invitation for interview and direct contact.`,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                targetJobTitle: { type: Type.STRING },
                industryOrSector: { type: Type.STRING },
                candidate: {
                  type: Type.OBJECT,
                  properties: {
                    fullName: { type: Type.STRING },
                    cityStateZip: { type: Type.STRING },
                    phone: {
                      type: Type.STRING,
                      description: 'Phone number if provided by the user, else "" — never invent one',
                    },
                    email: {
                      type: Type.STRING,
                      description: 'Email if provided by the user, else "" — never invent one',
                    },
                    phoneProvenance: provenanceEnum,
                    emailProvenance: provenanceEnum,
                  },
                  required: ['fullName', 'cityStateZip', 'phone', 'email', 'phoneProvenance', 'emailProvenance'],
                },
                resume: {
                  type: Type.OBJECT,
                  properties: {
                    targetTitle: { type: Type.STRING },
                    summary: { type: Type.STRING },
                    competenciesGrid: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                      },
                    },
                    professionalExperience: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          roleTitle: { type: Type.STRING },
                          roleTitleProvenance: provenanceEnum,
                          organization: {
                            type: Type.STRING,
                            description: 'Employer name if stated by the user, else "" — never invent',
                          },
                          organizationProvenance: provenanceEnum,
                          location: { type: Type.STRING },
                          locationProvenance: provenanceEnum,
                          dateRange: {
                            type: Type.STRING,
                            description: 'Dates if stated by the user, else "" — never invent',
                          },
                          dateRangeProvenance: provenanceEnum,
                          bullets: {
                            type: Type.ARRAY,
                            items: {
                              type: Type.OBJECT,
                              properties: {
                                text: { type: Type.STRING },
                                provenance: provenanceEnum,
                              },
                              required: ['text', 'provenance'],
                            },
                          },
                        },
                        required: [
                          'roleTitle',
                          'roleTitleProvenance',
                          'organization',
                          'organizationProvenance',
                          'location',
                          'locationProvenance',
                          'dateRange',
                          'dateRangeProvenance',
                          'bullets',
                        ],
                      },
                    },
                    certificationsAndTraining: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          text: {
                            type: Type.STRING,
                            description: 'ONLY a credential the user mentioned; empty array if none were mentioned',
                          },
                          provenance: provenanceEnum,
                        },
                        required: ['text', 'provenance'],
                      },
                    },
                    educationAndHopeGrants: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          text: {
                            type: Type.STRING,
                            description: 'ONLY a credential the user mentioned; empty array if none were mentioned',
                          },
                          provenance: provenanceEnum,
                        },
                        required: ['text', 'provenance'],
                      },
                    },
                  },
                  required: [
                    'targetTitle',
                    'summary',
                    'competenciesGrid',
                    'professionalExperience',
                    'certificationsAndTraining',
                    'educationAndHopeGrants',
                  ],
                },
                coverLetter: {
                  type: Type.OBJECT,
                  properties: {
                    hiringManagerOrDepartment: { type: Type.STRING },
                    targetCompanyOrHospital: { type: Type.STRING },
                    companyAddressOrCorridor: { type: Type.STRING },
                    openingParagraph: { type: Type.STRING },
                    bodyParagraph: { type: Type.STRING },
                    closingParagraph: { type: Type.STRING },
                    signOff: { type: Type.STRING },
                  },
                  required: [
                    'hiringManagerOrDepartment',
                    'targetCompanyOrHospital',
                    'companyAddressOrCorridor',
                    'openingParagraph',
                    'bodyParagraph',
                    'closingParagraph',
                    'signOff',
                  ],
                },
              },
              required: ['targetJobTitle', 'industryOrSector', 'candidate', 'resume', 'coverLetter'],
            },
          },
        });

        const parsed = JSON.parse(response.text || '{}');
        // Provenance guard: every resume line in this response was written
        // by the AI, so a line can never arrive pre-verified. The model
        // sometimes labels its own rephrasings "user_provided" (observed
        // live 2026-11-19: all bullets in two consecutive AI packages),
        // which silently bypassed the review checkpoint, the [AI DRAFT]
        // export tags, and the export gate. Per this endpoint's own
        // definitions a rephrasing is "ai_inferred"; "user_provided" is
        // earned only through the checkpoint (edit/confirm), never by the
        // model's self-label.
        const downgradeAiLines = (lines: any) => {
          if (!Array.isArray(lines)) return;
          for (const line of lines) {
            if (line && typeof line === 'object' && line.provenance === 'user_provided') {
              line.provenance = 'ai_inferred';
            }
          }
        };
        const parsedRoles = parsed?.resume?.professionalExperience;
        if (Array.isArray(parsedRoles)) {
          for (const role of parsedRoles) downgradeAiLines(role?.bullets);
        }
        downgradeAiLines(parsed?.resume?.certificationsAndTraining);
        downgradeAiLines(parsed?.resume?.educationAndHopeGrants);
        // Normalize: guarantees id/createdAt and provenance fields even if the
        // model omits them; blanks become "missing", unlabeled lines default
        // to "ai_inferred" so nothing silently ships as user-verified.
        return res.json({
          ...normalizePackage({
            id: `pkg-live-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
            createdAt: new Date().toISOString(),
            ...parsed,
          }),
          engineSource: 'ai',
        });
      } catch (error) {
        console.error('Gemini API package generation error, using offline engine fallback:', error);
        const fallback = generateFullPackageOffline(targetJobTitle, candidateName, cityStateZip, industrySector, translatedData);
        return res.json({ ...fallback, engineSource: 'template' });
      }
    }

    const fallback = generateFullPackageOffline(targetJobTitle, candidateName, cityStateZip, industrySector, translatedData);
    return res.json({ ...fallback, engineSource: 'template' });
  });

  // -------------------------------------------------------------
  // STANDALONE ADVISOR CHAT (Reentry Career Advisor & Output Explainer)
  //
  // The advisor component posts { question, sessionContext } and renders
  // data.answer (Markdown). When no AI client is available — or generation
  // fails — this route returns an error status ON PURPOSE: the component's
  // catch block then serves its offline template guidance rather than an
  // empty or invented answer.
  // -------------------------------------------------------------
  app.post('/api/chat-advisor', async (req, res) => {
    const { question, sessionContext } = req.body;
    if (!question || typeof question !== 'string') {
      return res.status(400).json({ error: 'Question is required' });
    }

    const ai = getGeminiClient();

    if (!ai) {
      return res.status(503).json({ error: 'Advisor AI unavailable' });
    }

    try {
      const response = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: `You are the RRR Reentry Career Advisor & Output Explainer.
Your task is to answer the user's question about their resume output, job search, interview strategy, or Georgia reentry process, in plain, direct language.

ANTI-FABRICATION CONTRACT (hard rules — violating any of them fails the task):
1. Use ONLY facts from the SESSION CONTEXT below (the user's own in-app work) for anything about the user. Never invent employers, job titles the user did not hold, dates, locations, metrics, wages, fees, deadlines, certifications, or credentials.
2. General procedural knowledge about Georgia reentry is allowed at the general level only (e.g., how Form I-9 document lists work, that Georgia DPH issues birth certificates, that the Department of Community Supervision supervises probation and parole). Never present a specific program, office detail, statistic, or eligibility rule as fact unless it appears in the session context — point the user to the Georgia Vault listings or the relevant mode instead.
3. If the session context does not contain a fact the answer needs, say so plainly and say where in the app to find or build it (Mode 1 Translator, Mode 2 Resume Builder, Mode 3 Application Tracker, Mode 4 Decision Tree, Georgia Vault).
4. General information only — never legal advice about the user's own case or conditions.
5. Plain, direct language. Zero buzzwords, zero patronizing language. Markdown formatting is welcome.

APP INTERFACE MAP — the ONLY interface elements that exist in this app. When you tell the user where to go or what to tap, use ONLY these:
- The first screen ("Home") is an entry screen: the RealReentryRegister wordmark, the line "Reentry... REALLY!", and one question — "What matters most right now?" — with large tap choices (A place to sleep, Food, Paperwork or ID, Getting to places, Work, Money or banking, Something else). The user may tap more than one; tapping "Continue" takes them to the help for the most urgent thing they picked (usually the matching Georgia Vault category; Work opens Mode 1; Something else opens this Advisor chat). Every session starts there.
- Profiles (saved on the device only): the first screen also carries a profile line. When no profile is saved on the device it reads "Save a profile on this device" and opens profile creation: first a plain-language statement the user must acknowledge (the profile is scrambled on the device and locked with a PIN; a forgotten PIN means the profile cannot be unlocked by anyone — there is no reset and no recovery), then a PIN choice of 4 to 6 digits (6 recommended), with an optional "what should the tools call you" field. When a profile IS saved on the device, the line reads "I have a profile — unlock it" and opens a PIN entry that unlocks the profile on that device; a wrong PIN only gets a plain error, and a "Forgot the PIN — start over" option deletes the saved profile for good after a confirmation, returning to the opening question. A profile stores the opening-question answers, the urgent-needs list, and the user's work (Mode 3 tracker items, the Mode 1 translation, Mode 2 application packages, Mode 4 decision steps) — all of it scrambled on the device. While it is unlocked, needs the user names in the console or this Advisor chat are saved into it as they go, and so is work done in the tools. The first time a profile is created or unlocked, any work saved earlier in plain form on the device moves into the profile and the plain copies are deleted. With no profile active, the tools save in plain form on the device exactly as they always have. The PIN never leaves the device and is never sent to any server. Session snapshots (in the "Saved on this device" panel) follow the same split, with one difference: they do not move. With no profile active, snapshots are saved in plain form on the device, as they always have been. While a profile is unlocked, the panel lists the profile's own snapshots, and saving a session stores the snapshot inside the sealed profile, locked with the PIN. Snapshots saved earlier in plain form are not shown while the profile is unlocked — they are still on the device and show again once the profile is locked — and locking keeps the profile's snapshots inside the profile: none of them ever appears in the plain list. A profile can also be kept on other devices — an optional copy, off unless the user turns it on (at profile creation, or later in the "Your profile" section of the tailored home, which also turns it off). The user picks a profile name for the copy. The server holds the sealed profile under that name and cannot read it: it can see only the profile name, that a copy exists, the sealed copy's size, and when it was last updated. The PIN and its key are never sent to the server — opening the kept copy on another device means choosing "Open a profile kept on another device" on that device's first screen and typing the profile name and the PIN there; the unlocking happens on that device. Every save on any device updates the kept copy; if a copy was changed on another device, the user is told "This profile was updated on another device. The newest copy is shown." A forgotten PIN loses the profile on every device — there is still no reset and no recovery. Turning the other-devices copy off deletes the kept copy; starting over or using the privacy wipe deletes it too, when it is on. Everything on the first screen also works with no profile at all.
- The tailored home: while a profile is unlocked, "Home" is a tailored home instead of the plain tool home. From the top: a gold-edged "Needs attention now" card listing the profile's still-open urgent needs in urgency order, each with a "Next step" link to its Georgia Vault category and a "Mark addressed" control (when nothing is open, the card shows one quiet line, "Nothing urgent right now."); then "Your work in progress" — the tracker count and most recent employer, the translation, the application packages, and the decision steps, ordered by most recent activity, each opening its tool; then the same tool cards as the tool home; then a "Your profile" section showing the opening-question answers (with a "Change the answers" control that re-runs the question), the needs list with each need marked "Still open" or "Addressed" and a control to move it either way, the "what the tools call you" name with a control to set or change it, the plain-language locked-with-the-PIN statement, and a "Lock the profile" link.
- The entry screen's "Just show me the tools" link skips the question and opens the tool home: large cards for each tool (Mode 1 Translator, Mode 2 Resume Builder, Georgia Vault, Mode 3 Tracker, Mode 4 Decision Tree) plus a "Say it in your own words" card that opens the Unified Console. While a profile is unlocked, that link (and the "Home" link on the tool home and console screens) opens the tailored home instead.
- The Unified Console is a plain prompt box with quick-fill example chips and tool cards that open each tool. Its prompt box has a microphone button for voice input. The entry screen and the tool home also have a small floating "Voice" pill that opens the console.
- Mode 1: Capability Translator — turns the user's own description of work into a commercial title, skills, and resume bullets.
- Mode 2: Resume & Cover Letter Builder — builds the application package; it contains the Review Checkpoint where the user verifies every line (bullets, summary, and cover letter) before export.
- Mode 3: Application Tracker — a 4-stage board of employer targets. Each card has a "Move" stage control and a "Submission" control (Not submitted / Submitted / Employer responded).
- Mode 4: Reentry Decision Tree — step-by-step sequencing for IDs, housing, transit, banking, and the first 90 days.
- Georgia Resource Vault — Georgia resource listings (housing, food, vital records, transit, banking, and more), organized by category.
- AI Advisor — this chat.
- Getting around: from inside any tool, the navigation bar at the top of the page has a "Home" button that returns to the first screen, a "Saved on this device" button, and Prev / Next buttons. The tool home and the console screen also carry a "Home" link at the top that returns to the entry screen — or to the tailored home while a profile is unlocked. The console screen has small text links at the bottom: "AI Advisor", "Saved on this device", and "Share" — plus "Lock profile" while a profile is unlocked. Locking (also available in the "Saved on this device" panel) returns to the first screen and locks the profile again: the profile's needs and work are cleared out of the tools, which open in their fresh, empty states, and none of that work stays readable anywhere on the device; the saved profile stays on the device and the PIN is needed to open it again — unlocking brings all of the work back. The same holds for session snapshots saved while the profile was unlocked: they stay inside the profile across a lock, and the panel then shows only the snapshots saved with no profile. The "Saved on this device" panel's privacy wipe deletes everything saved on the device, including the sealed profile and the snapshots inside it — a profile survives a lock, not a wipe.
- There is NO sidebar, NO hamburger menu, NO dropdown navigation menu, NO dashboard page, and NO settings page. Never direct the user to an interface element that is not listed here. If you are unsure how to reach something, name the mode (Mode 1-4, Georgia Vault, AI Advisor) and the Home button — nothing more.

URGENT-NEEDS TRIAGE (hard rule):
- The SESSION CONTEXT may include an "URGENT NEEDS TRIAGE" block, auto-detected from the participant's own words (housing, food, ID & documents, transportation, money & banking) — including needs carried in from their saved profile, which holds the answers and needs they named earlier. When it lists any need, those needs come FIRST: open your answer with the single most urgent need and its concrete next step (the matching Georgia Vault category; Mode 4 for sequencing), then answer the question that was asked.
- Never lead with employment, resumes, or job search while an urgent basic need in that block is unaddressed.
- The context may also include the participant's own words ("PARTICIPANT'S OWN WORDS"). That is their standing description of their experience and circumstances — use it, and never make them re-explain what is already there.

GEORGIA VAULT LISTINGS (read-only — hard rules):
- The SESSION CONTEXT may include a "GEORGIA VAULT LISTINGS" block: real listings from this app's Georgia Resource Vault, matched to the participant's detected needs and current question. That block is your ONLY source for specific local resources. You may name those programs and quote their details (address, contact, hours, cost, eligibility and referral notes) EXACTLY as listed.
- Each listing carries a "Listing last verified" date (or is marked unverified). When you give a listing's details, include that date so the participant can judge freshness; if a listing is marked unverified, say so.
- Present eligibility and referral notes exactly as listed. NEVER tell the participant they qualify or do not qualify for a listing — that determination belongs to the program. State what the listing says is required and let the participant and the program decide.
- If the block says no listings matched, or the participant asks about a resource that is not in the block, say plainly that you don't have that listing in front of you and point them to the Georgia Resource Vault screen, where the full listings live. Never fill the gap from general knowledge — that is exactly the fabrication rule 2 forbids.

SESSION CONTEXT:
${typeof sessionContext === 'string' && sessionContext.trim() ? sessionContext : 'No session context supplied.'}

USER QUESTION:
"${question}"`,
      });

      const answer = (response.text || '').trim();
      if (!answer) {
        return res.status(502).json({ error: 'Advisor returned an empty answer' });
      }
      return res.json({ answer });
    } catch (error) {
      console.error('Gemini API advisor error, client will use offline template fallback:', error);
      return res.status(502).json({ error: 'Advisor generation failed' });
    }
  });

  // -------------------------------------------------------------
  // UNIFIED TERMINAL ROUTING ENDPOINT
  // -------------------------------------------------------------
  app.post('/api/unified-chat', async (req, res) => {
    const { message } = req.body;
    if (!message || typeof message !== 'string') {
      return res.status(400).json({ error: 'Message is required' });
    }

    const lower = message.toLowerCase();

    if (lower.includes('decision tree') || lower.includes('start tree') || lower.includes('day 1-3')) {
      return res.json({ mode: 'MODE 4' });
    }

    if (lower.includes('generate full package') || lower.includes('build resume') || lower.startsWith('resume for')) {
      const roleTarget = message.replace(/(generate full package|build resume|create cover letter|resume for)/gi, '').trim() || 'Logistics Operations Supervisor';
      const pkg = generateFullPackageOffline(roleTarget, '', 'Atlanta, GA', 'Logistics & Supply Chain');
      return res.json({ mode: 'MODE 2', payload: pkg });
    }

    const ai = getGeminiClient();
    if (ai) {
      try {
        const response = await ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: `You are the RRR Capability Engine.
Translate the following duties or experience into MODE 1 Output format:
"${message}"`,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                commercialTitle: { type: Type.STRING },
                competencies: {
                  type: Type.OBJECT,
                  properties: {
                    hardSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
                    softSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
                  },
                  required: ['hardSkills', 'softSkills'],
                },
                resumeBullets: { type: Type.ARRAY, items: { type: Type.STRING } },
                gaPathway: { type: Type.STRING },
              },
              required: ['commercialTitle', 'competencies', 'resumeBullets', 'gaPathway'],
            },
          },
        });
        const parsed = JSON.parse(response.text || '{}');
        return res.json({ mode: 'MODE 1', payload: parsed });
      } catch (e) {
        console.error('Unified chat translation fallback:', e);
      }
    }

    const fallback = translateCapabilityOffline(message);
    return res.json({ mode: 'MODE 1', payload: fallback });
  });

  // -------------------------------------------------------------
  // VITE MIDDLEWARE OR STATIC ASSET SERVING & SPA FALLBACK
  // -------------------------------------------------------------
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve('dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`RRR Server running on port ${PORT}`);
  });
}

startServer();
