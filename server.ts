import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, Type } from '@google/genai';
import { translateCapabilityOffline, generateFullPackageOffline } from './src/utils/offlineEngine';
import { normalizePackage } from './src/utils/provenance';
import { sanitizeTranslationResult } from './src/utils/translationSanitize';

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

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

  // Gemini model for existing routes (translator, resume builder, advisor).
  const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.8-flash';

  const AI_PROVIDER_TIMEOUT_MS = 20_000;
  const AI_RETRY_DELAY_MS = 2_000;

  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  function extractHttpStatus(err: unknown): number | null {
    if (!err || typeof err !== 'object') return null;
    const anyErr = err as Record<string, any>;
    if (typeof anyErr.status === 'number') return anyErr.status;
    if (typeof anyErr.statusCode === 'number') return anyErr.statusCode;
    if (typeof anyErr.code === 'number') return anyErr.code;
    const msg = String(anyErr.message || '');
    const match = msg.match(/\b(429|500|502|503|504)\b/);
    return match ? Number(match[1]) : null;
  }

  function isRetryableOverloadOrTimeout(err: unknown): boolean {
    if (!err) return false;
    const msg = err instanceof Error ? err.message : String(err);
    const name = err instanceof Error ? err.name : '';
    if (name === 'AbortError' || name === 'TimeoutError') return true;
    const status = extractHttpStatus(err);
    if (status === 503 || status === 504 || status === 502 || status === 429) return true;
    return /unavailable|overloaded|high demand|timeout|timed out|aborted|econnreset|etimedout/i.test(msg);
  }

  async function withTimeout<T>(
    task: (signal: AbortSignal) => Promise<T>,
    timeoutMs: number = AI_PROVIDER_TIMEOUT_MS
  ): Promise<T> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const timeoutErr = new Error(`AI provider call timed out after ${timeoutMs}ms`);
        timeoutErr.name = 'TimeoutError';
        controller.abort(timeoutErr);
        reject(timeoutErr);
      }, timeoutMs);
    });
    try {
      return await Promise.race([task(controller.signal), timeoutPromise]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function callGeminiWithResilience(params: {
    ai: GoogleGenAI;
    primaryModel: string;
    fallbackModel?: string;
    contents: any;
    config?: Record<string, any>;
  }): Promise<{ text: string; modelUsed: string }> {
    const { ai, primaryModel, fallbackModel, contents, config = {} } = params;

    const invokeGemini = async (model: string): Promise<string> => {
      const response = await withTimeout(
        (signal) =>
          ai.models.generateContent({
            model,
            contents,
            config: { ...config, abortSignal: signal },
          }),
        AI_PROVIDER_TIMEOUT_MS
      );
      const rawText = (response.text || '').trim();
      if (!rawText) {
        throw new Error(`Gemini model ${model} returned an empty response.`);
      }
      return rawText;
    };

    let lastError: unknown;
    try {
      const text = await invokeGemini(primaryModel);
      return { text, modelUsed: primaryModel };
    } catch (err) {
      lastError = err;
      if (isRetryableOverloadOrTimeout(err)) {
        await sleep(AI_RETRY_DELAY_MS);
        try {
          const text = await invokeGemini(primaryModel);
          return { text, modelUsed: primaryModel };
        } catch (retryErr) {
          lastError = retryErr;
        }
      }
    }

    if (fallbackModel && fallbackModel !== primaryModel) {
      const text = await invokeGemini(fallbackModel);
      return { text, modelUsed: fallbackModel };
    }

    throw lastError;
  }

  function parseJsonObject(raw: string): any {
    const cleaned = raw
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    return JSON.parse(cleaned);
  }

  function normalizeIntakePayload(raw: any) {
    const validNeeds = new Set(['sleep', 'food', 'transport', 'work', 'paperwork', 'money', 'other']);
    const validUrgency = new Set(['urgent', 'soon', 'later']);
    const validStatus = new Set(['open', 'in_progress', 'met']);
    const validRoutes = new Set(['georgia_vault', 'translator', 'resume_builder', 'tracker', 'decision_tree']);

    const extractedRaw = raw?.extracted || {};
    const planRaw = raw?.plan || {};

    return {
      reflection: typeof raw?.reflection === 'string' ? raw.reflection.trim() : '',
      nextQuestion: typeof raw?.nextQuestion === 'string' ? raw.nextQuestion.trim() : '',
      readyForPlan: Boolean(raw?.readyForPlan),
      extracted: {
        displayName: typeof extractedRaw.displayName === 'string' ? extractedRaw.displayName.trim() : '',
        rawExperience: typeof extractedRaw.rawExperience === 'string' ? extractedRaw.rawExperience.trim() : '',
        targetRoleOrGoal:
          typeof extractedRaw.targetRoleOrGoal === 'string' ? extractedRaw.targetRoleOrGoal.trim() : '',
        completedSteps: Array.isArray(extractedRaw.completedSteps)
          ? extractedRaw.completedSteps.filter((s: unknown) => typeof s === 'string' && s.trim().length > 0)
          : [],
        needs: Array.isArray(extractedRaw.needs)
          ? extractedRaw.needs
              .filter((n: any) => n && typeof n === 'object' && validNeeds.has(n.need))
              .map((n: any) => ({
                need: n.need,
                urgency: validUrgency.has(n.urgency) ? n.urgency : 'soon',
                status: validStatus.has(n.status) ? n.status : 'open',
                summary: typeof n.summary === 'string' ? n.summary.trim() : '',
              }))
          : [],
      },
      plan: {
        summary: typeof planRaw.summary === 'string' ? planRaw.summary.trim() : '',
        steps: Array.isArray(planRaw.steps)
          ? planRaw.steps
              .filter((s: any) => s && typeof s === 'object' && validRoutes.has(s.routeMode))
              .map((s: any) => ({
                title: typeof s.title === 'string' ? s.title.trim() : '',
                detail: typeof s.detail === 'string' ? s.detail.trim() : '',
                routeMode: s.routeMode,
                vaultCategory: typeof s.vaultCategory === 'string' ? s.vaultCategory.trim() : '',
              }))
          : [],
      },
    };
  }

  async function callGroqIntake(params: {
    systemInstruction: string;
    userPrompt: string;
  }): Promise<string> {
    const groqKey = process.env.GROQ_API_KEY;
    if (!groqKey) {
      throw new Error('Groq API key is not configured.');
    }
    const groqModel = process.env.GROQ_INTAKE_MODEL || 'llama-3.3-70b-versatile';
    const jsonContractNote = `
Return ONLY a single valid JSON object matching this exact structure (no markdown, no extra text):
{
  "reflection": string,
  "nextQuestion": string,
  "readyForPlan": boolean,
  "extracted": {
    "displayName": string,
    "rawExperience": string,
    "targetRoleOrGoal": string,
    "completedSteps": string[],
    "needs": [{ "need": "sleep"|"food"|"transport"|"work"|"paperwork"|"money"|"other", "urgency": "urgent"|"soon"|"later", "status": "open"|"in_progress"|"met", "summary": string }]
  },
  "plan": {
    "summary": string,
    "steps": [{ "title": string, "detail": string, "routeMode": "georgia_vault"|"translator"|"resume_builder"|"tracker"|"decision_tree", "vaultCategory": string }]
  }
}`;

    return withTimeout(async (signal) => {
      const resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${groqKey}`,
        },
        body: JSON.stringify({
          model: groqModel,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: `${params.systemInstruction}\n${jsonContractNote}` },
            { role: 'user', content: params.userPrompt },
          ],
        }),
        signal,
      });

      if (!resp.ok) {
        const errBody = await resp.text().catch(() => '');
        const err = new Error(`Groq API failed with status ${resp.status}: ${errBody.slice(0, 200)}`);
        (err as any).status = resp.status;
        throw err;
      }

      const data = await resp.json();
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) {
        throw new Error('Groq API returned an empty response.');
      }
      return content.trim();
    }, AI_PROVIDER_TIMEOUT_MS);
  }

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
3. COMPETENCIES: List only skills evidenced by or directly implied by the input. Return up to 4 hard skills and 4 soft skills — fewer is correct when the input supports fewer. NEVER pad the lists with placeholders such as "[add skill]" or "[add soft skill]"; a placeholder is not a skill and must never appear in the competencies.
4. GA PATHWAYS: 2-3 Georgia / Atlanta / Macon corridor training resources, apprenticeship programs, or employer types the user can research. Frame them as leads to verify — never call any employer "verified", and never make claims about an organization's hiring practices.
5. SETTING GATE (hard rule): This tool serves people with criminal records. Georgia law (O.C.G.A. 31-7-350 to 31-7-358) bars people with serious violent felony convictions from employment in licensed facilities, and licensed healthcare facilities (hospitals, nursing homes, assisted living, clinics) are the wrong default target for this audience. NEVER set the commercial title to a role inside a licensed healthcare facility (no "Dietary Aide", no clinical or patient-care titles), and NEVER recommend hospital or healthcare-system employers or licensed clinical credentials (CNA, phlebotomy, sterile processing) as pathways. Translate the same skills to settings outside licensed facilities instead: food service experience becomes commercial kitchens — restaurants, catering, hotels, school and university dining, corporate cafeterias; facility support experience becomes hotels, warehouses, commercial laundry, and facilities operations.
6. Plain, direct language. Zero buzzwords, zero patronizing language.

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
        return res.json({ ...sanitizeTranslationResult(parsed), engineSource: 'ai' });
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
- The first screen ("Home") is an entry screen: the RealReentryRegister wordmark, the line "Reentry... REALLY!", and one question — "What matters most right now?" — with large tap choices (A place to sleep, Food, Paperwork or ID, Getting to places, Work, Money or banking, Something else). The user may tap more than one; tapping "Continue" takes them to the help for the most urgent thing they picked (usually the matching Georgia Vault category; Work opens Mode 1; Something else opens this Advisor chat). An "I have a profile — unlock it" line is also on that screen; tapping it opens the "Saved on this device" panel, where a cross-device profile unlocks with its access code + PIN (a recovery code covers a lost code or PIN). A session that starts with a profile already unlocked lands on the tailored home instead: a "Needs attention now" card, the work in progress, the tool cards, and a profile link. Every other session starts at the entry screen.
- The entry screen's "Just show me the tools" link skips the question and opens the tool home: large cards for each tool (Mode 1 Translator, Mode 2 Resume Builder, Georgia Vault, Mode 3 Tracker, Mode 4 Decision Tree) plus a "Say it in your own words" card that opens the Unified Console.
- The Unified Console is a plain prompt box with quick-fill example chips and tool cards that open each tool. Its prompt box has a microphone button for voice input. The entry screen and the tool home also have a small floating "Voice" pill that opens the console.
- Mode 1: Capability Translator — turns the user's own description of work into a commercial title, skills, and resume bullets.
- Mode 2: Resume & Cover Letter Builder — builds the application package; it contains the Review Checkpoint where the user verifies every line (bullets, summary, and cover letter) before export.
- Mode 3: Application Tracker — a 4-stage board of employer targets. Each card has a "Move" stage control and a "Submission" control (Not submitted / Submitted / Employer responded).
- Mode 4: Reentry Decision Tree — step-by-step sequencing for IDs, housing, transit, banking, and the first 90 days.
- Georgia Resource Vault — Georgia resource listings (housing, food, vital records, transit, banking, and more), organized by category.
- AI Advisor — this chat.
- Getting around: from inside any tool, the navigation bar at the top of the page has a "Home" button that returns to the first screen, a "Saved on this device" button, and Prev / Next buttons. The tool home and the console screen also carry a "Home" link at the top that returns to the entry screen. The console screen has three small text links at the bottom: "AI Advisor", "Saved on this device", and "Share".
- There is NO sidebar, NO hamburger menu, NO dropdown navigation menu, NO dashboard page, and NO settings page. Never direct the user to an interface element that is not listed here. If you are unsure how to reach something, name the mode (Mode 1-4, Georgia Vault, AI Advisor) and the Home button — nothing more.

URGENT-NEEDS TRIAGE (hard rule):
- The SESSION CONTEXT may include an "URGENT NEEDS TRIAGE" block, auto-detected from the participant's own words (housing, food, ID & documents, transportation, money & banking). When it lists any need, those needs come FIRST: open your answer with the single most urgent need and its concrete next step (the matching Georgia Vault category; Mode 4 for sequencing), then answer the question that was asked.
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
Translate the following duties or experience into MODE 1 Output format.
Rules: use only facts in the input; never pad skill lists with placeholders like "[add skill]"; and never target roles or employers inside licensed healthcare facilities (hospitals, nursing homes, assisted living) — Georgia bars many records from licensed-facility employment, so translate the same skills to non-healthcare settings (commercial kitchens, hotels, warehouses, facilities operations).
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
        return res.json({ mode: 'MODE 1', payload: sanitizeTranslationResult(parsed) });
      } catch (e) {
        console.error('Unified chat translation fallback:', e);
      }
    }

    const fallback = translateCapabilityOffline(message);
    return res.json({ mode: 'MODE 1', payload: fallback });
  });

  // -------------------------------------------------------------
  // CONVERSATIONAL INTAKE & STARTING PLAN ENDPOINT
  // -------------------------------------------------------------
  app.post('/api/intake-conversation', async (req, res) => {
    const { messages, forcePlan } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: 'Conversation messages are required.' });
    }

    const sanitizedMessages = messages
      .filter(
        (m: any) =>
          m &&
          (m.sender === 'user' || m.sender === 'assistant') &&
          typeof m.text === 'string' &&
          m.text.trim().length > 0
      )
      .map((m: any) => ({
        sender: m.sender as 'user' | 'assistant',
        text: m.text.trim().slice(0, 4000),
      }));

    const userTurns = sanitizedMessages.filter((m) => m.sender === 'user');
    if (userTurns.length === 0) {
      return res.status(400).json({ error: 'At least one user reply is required.' });
    }

    const ai = getGeminiClient();
    const INTAKE_PRIMARY_MODEL = process.env.GEMINI_INTAKE_MODEL || 'gemini-4-hydrogen';
    const INTAKE_FALLBACK_MODEL =
      process.env.GEMINI_INTAKE_FALLBACK_MODEL || 'gemini-3.1-flash-lite';
    const transcript = sanitizedMessages
      .map((m) => `${m.sender === 'user' ? 'PERSON' : 'INTAKE'}: ${m.text}`)
      .join('\n\n');

    const systemInstruction = `You run the intake conversation for RealReentryRegister (always written as one word: RealReentryRegister) in Georgia.

HARD COPY RULES:
- Never use "we", "our", "us", or "let's" anywhere in any field.
- Write in plain, direct third-person or passive language.
- No coaching jargon, no invented statistics, no hype or sales language, no emojis.
- Anti-fabrication: treat ONLY what the person stated as true. Never invent employers, dates, documents, skills, wages, or steps they did not state.

CONVERSATION RULES:
1. "reflection": Reflect back briefly and clearly what was understood from the person's latest words and overall situation. Stick strictly to what they said.
2. Ask ONE clarifying question at a time ("nextQuestion") to fill gaps about immediate stability (housing, food, ID/vital records, transit, money) vs. what steps are already done vs. work background/goals.
3. Keep clarifying until there is enough to build an honest, ordered starting plan — OR if the person already gave comprehensive answers, OR after 3+ user replies, OR when "Force plan now" is true.
4. When not ready yet (readyForPlan = false): provide "reflection" and ONE clear "nextQuestion", and leave "plan.summary" as "" and "plan.steps" as [].
5. When ready (readyForPlan = true): set "nextQuestion" to "", and build "plan" with:
   - "summary": concise overview grounded strictly in what the person shared.
   - "steps": 2 to 5 ordered steps prioritized urgent-needs-first (housing, food, paperwork/ID, transit, money before work tools). Each step routes into one existing tool via "routeMode":
     * "georgia_vault" -> MUST include exact "vaultCategory" from: "Housing & Support", "Food Assistance", "Vital Records & DDS", "Transit & Mobility", "Second Chance Banking", "Employment & Job Placement", "Apprenticeships & Trades", "Legal Aid", "Healthcare".
     * "decision_tree" -> step-by-step ID/housing/transit/banking sequencing.
     * "translator" -> turn institutional/life work duties into employer language.
     * "resume_builder" -> build a resume and cover letter.
     * "tracker" -> track job applications or employer targets.
6. "extracted": capture only stated facts:
   - "displayName": name/nickname only if given, else "".
   - "rawExperience": concise summary of work/skills/duties stated by the person, else "".
   - "targetRoleOrGoal": job or goal stated, else "".
   - "completedSteps": list of steps the person already completed, else [].
   - "needs": array of { need: "sleep"|"food"|"transport"|"work"|"paperwork"|"money"|"other", urgency: "urgent"|"soon"|"later", status: "open"|"in_progress"|"met", summary: string }.`;

    const userPrompt = `Force plan now: ${Boolean(forcePlan)}\nUser turns so far: ${userTurns.length}\n\nCONVERSATION SO FAR:\n${transcript}`;

    // Layer 1–3: Gemini primary -> quiet retry -> Gemini fallback model
    if (ai) {
      try {
        const { text } = await callGeminiWithResilience({
          ai,
          primaryModel: INTAKE_PRIMARY_MODEL,
          fallbackModel: INTAKE_FALLBACK_MODEL,
          contents: userPrompt,
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                reflection: { type: Type.STRING },
                nextQuestion: { type: Type.STRING },
                readyForPlan: { type: Type.BOOLEAN },
                extracted: {
                  type: Type.OBJECT,
                  properties: {
                    displayName: { type: Type.STRING },
                    rawExperience: { type: Type.STRING },
                    targetRoleOrGoal: { type: Type.STRING },
                    completedSteps: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    needs: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          need: {
                            type: Type.STRING,
                            enum: ['sleep', 'food', 'transport', 'work', 'paperwork', 'money', 'other'],
                          },
                          urgency: {
                            type: Type.STRING,
                            enum: ['urgent', 'soon', 'later'],
                          },
                          status: {
                            type: Type.STRING,
                            enum: ['open', 'in_progress', 'met'],
                          },
                          summary: { type: Type.STRING },
                        },
                        required: ['need', 'urgency', 'status', 'summary'],
                      },
                    },
                  },
                  required: ['displayName', 'rawExperience', 'targetRoleOrGoal', 'completedSteps', 'needs'],
                },
                plan: {
                  type: Type.OBJECT,
                  properties: {
                    summary: { type: Type.STRING },
                    steps: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          title: { type: Type.STRING },
                          detail: { type: Type.STRING },
                          routeMode: {
                            type: Type.STRING,
                            enum: ['georgia_vault', 'translator', 'resume_builder', 'tracker', 'decision_tree'],
                          },
                          vaultCategory: { type: Type.STRING },
                        },
                        required: ['title', 'detail', 'routeMode', 'vaultCategory'],
                      },
                    },
                  },
                  required: ['summary', 'steps'],
                },
              },
              required: ['reflection', 'nextQuestion', 'readyForPlan', 'extracted', 'plan'],
            },
          },
        });
        const parsed = normalizeIntakePayload(parseJsonObject(text));
        return res.json(parsed);
      } catch (geminiErr) {
        console.warn('Gemini intake primary + retry + fallback unavailable, trying Groq:', geminiErr);
      }
    }

    // Layer 4: Groq OpenAI-compatible provider fallback
    if (process.env.GROQ_API_KEY) {
      try {
        const groqRaw = await callGroqIntake({ systemInstruction, userPrompt });
        const parsed = normalizeIntakePayload(parseJsonObject(groqRaw));
        return res.json(parsed);
      } catch (groqErr) {
        console.warn('Groq intake fallback failed:', groqErr);
      }
    }

    return res.status(503).json({
      error: 'AI providers are temporarily unavailable.',
      providersUnavailable: true,
    });
  });

  // -------------------------------------------------------------
  // HUMAN REVIEW SUBMISSIONS (Ivy's design, Dec 4, 2026)
  //
  // A user can submit their Engine work for a human review. The packet
  // carries the user's answers VERBATIM plus the Engine's generated
  // output, labeled separately. Delivery to the founder's inbox is by
  // email, through whichever transport is configured:
  //   1. REVIEW_WEBHOOK_URL — POST the packet JSON to a webhook that
  //      emails it (Zapier/Make/etc.), or
  //   2. REVIEW_SMTP_HOST/PORT/USER/PASS + REVIEW_MAIL_FROM — SMTP.
  // REVIEW_INBOX sets the destination. If nothing is configured the
  // endpoint answers 503 and the client says plainly that review
  // requests are not open yet — a submission is NEVER acknowledged as
  // received unless a transport accepted it.
  // -------------------------------------------------------------
  app.post('/api/human-review', async (req, res) => {
    const { consent, contactMethod, contact, packet } = req.body || {};
    if (consent !== true) {
      return res.status(400).json({ error: 'Consent is required before anything is sent.' });
    }
    if (contactMethod !== 'email' && contactMethod !== 'text') {
      return res.status(400).json({ error: 'Choose whether the reply should come by email or by text.' });
    }
    const contactStr = typeof contact === 'string' ? contact.trim() : '';
    const contactOk =
      contactMethod === 'email'
        ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactStr)
        : contactStr.replace(/\D/g, '').length >= 7;
    if (!contactOk) {
      return res.status(400).json({ error: 'Enter a valid contact for the reply.' });
    }
    const answers = Array.isArray(packet?.answers)
      ? packet.answers
          .filter((a: any) => a && typeof a.text === 'string' && a.text.trim().length > 0)
          .slice(0, 60)
          .map((a: any) => ({
            prompt: String(a.prompt || '').slice(0, 2000),
            text: String(a.text).slice(0, 6000),
          }))
      : [];
    if (answers.length === 0) {
      return res.status(400).json({ error: 'There are no answers to send yet.' });
    }
    const generated = Array.isArray(packet?.generated)
      ? packet.generated
          .filter((g: any) => g && typeof g.text === 'string' && g.text.trim().length > 0)
          .slice(0, 10)
          .map((g: any) => ({
            label: String(g.label || 'Generated output').slice(0, 200),
            text: String(g.text).slice(0, 12000),
          }))
      : [];

    const inbox = process.env.REVIEW_INBOX || '';
    const webhookUrl = process.env.REVIEW_WEBHOOK_URL || '';
    const smtpHost = process.env.REVIEW_SMTP_HOST || '';
    const brevoKey = process.env.REVIEW_BREVO_API_KEY || '';
    if (!inbox || (!webhookUrl && !smtpHost && !brevoKey)) {
      return res.status(503).json({
        error: 'Human review is not open yet.',
        reviewUnavailable: true,
      });
    }

    const lines: string[] = [
      'A RealReentryRegister user asked for a human review.',
      '',
      `Reply by: ${contactMethod === 'email' ? 'email' : 'text'} — ${contactStr}`,
      '(That contact was given for this review only.)',
      '',
      '=== THE PERSON\'S OWN ANSWERS (verbatim, in order) ===',
      '',
    ];
    answers.forEach((a: { prompt: string; text: string }, i: number) => {
      lines.push(`--- Answer ${i + 1} ---`);
      if (a.prompt) lines.push(`Question shown: ${a.prompt}`);
      lines.push(a.text);
      lines.push('');
    });
    if (generated.length > 0) {
      lines.push('=== GENERATED BY THE ENGINE (labeled, not the person\'s words) ===', '');
      generated.forEach((g: { label: string; text: string }) => {
        lines.push(`--- ${g.label} ---`);
        lines.push(g.text);
        lines.push('');
      });
    }
    const bodyText = lines.join('\n');

    try {
      if (webhookUrl) {
        const hookResp = await fetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            to: inbox,
            subject: 'RealReentryRegister — human review request',
            contactMethod,
            contact: contactStr,
            answers,
            generated,
            text: bodyText,
          }),
        });
        if (!hookResp.ok) throw new Error(`Review webhook answered ${hookResp.status}`);
      } else if (brevoKey) {
        const brevoResp = await fetch('https://api.brevo.com/v3/smtp/email', {
          method: 'POST',
          headers: {
            'api-key': brevoKey,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            sender: {
              name: 'RealReentryRegister',
              email: process.env.REVIEW_MAIL_FROM || 'realreentryregister@gmail.com',
            },
            to: [{ email: inbox }],
            subject: 'RealReentryRegister \u2014 human review request',
            textContent: bodyText,
            ...(contactMethod === 'email' ? { replyTo: { email: contactStr } } : {}),
          }),
        });
        if (!brevoResp.ok) {
          throw new Error(`Review Brevo delivery answered ${brevoResp.status}`);
        }
      } else {
        const nodemailer = (await import('nodemailer')).default;
        const port = Number(process.env.REVIEW_SMTP_PORT || 587);
        const transport = nodemailer.createTransport({
          host: smtpHost,
          port,
          secure: port === 465,
          auth: {
            user: process.env.REVIEW_SMTP_USER || '',
            pass: process.env.REVIEW_SMTP_PASS || '',
          },
        });
        await transport.sendMail({
          from: process.env.REVIEW_MAIL_FROM || process.env.REVIEW_SMTP_USER,
          to: inbox,
          replyTo: contactMethod === 'email' ? contactStr : undefined,
          subject: 'RealReentryRegister — human review request',
          text: bodyText,
        });
      }
      return res.json({ ok: true });
    } catch (err) {
      console.error('Human review delivery failed:', err);
      return res.status(502).json({
        error: 'The review request could not be delivered. Nothing was sent — please try again later.',
      });
    }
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
    const noCacheHeaders = (res: express.Response) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    };
    const noCacheFiles = new Set([
      '/sw.js',
      '/index.html',
      '/manifest.json',
      '/icon.svg',
      '/favicon.ico',
      '/apple-touch-icon.png',
      '/pwa-192x192.png',
      '/pwa-512x512.png',
      '/pwa-maskable-512x512.png',
    ]);

    app.use('/assets', express.static(path.join(distPath, 'assets'), {
      maxAge: '1y',
      immutable: true,
    }));

    app.use(express.static(distPath, {
      index: false,
      setHeaders: (res, filePath) => {
        const rel = '/' + path.relative(distPath, filePath).replace(/\\/g, '/');
        if (noCacheFiles.has(rel)) {
          noCacheHeaders(res);
        }
      },
    }));

    app.get('*', (req, res) => {
      noCacheHeaders(res);
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`RRR Server running on port ${PORT}`);
  });
}

startServer();
