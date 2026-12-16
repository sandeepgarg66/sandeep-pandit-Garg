import { GoogleGenAI, Type } from '@google/genai';
import type { RoleStoreAdapter, VerifiedCallerToken } from './firebaseAdmin.ts';
import { RoleServiceHttpError, resolveVerifiedEducator } from './roleService.ts';
import {
  DEFAULT_QUESTION_MARKS,
  resolveQuestionMarks,
  validatePositiveMarks
} from '../src/lib/questionMarks.ts';

export const GEMINI_QUESTION_MODEL = 'gemini-4-hydrogen';

export function isGeminiQuestionGenerationEnabled(
  value: unknown = process.env.GEMINI_QUESTION_GENERATION_ENABLED
): boolean {
  return typeof value === 'string' && value.trim().toLowerCase() === 'true';
}

export interface AiGenerateRequestBody {
  subject?: unknown;
  topic?: unknown;
  count?: unknown;
  difficulty?: unknown;
  language?: unknown;
  instructionsOrSource?: unknown;
  defaultMarks?: unknown;
}

export interface ValidatedAiGenerateInput {
  subject: string;
  topic: string;
  count: number;
  difficulty: 'Easy' | 'Medium' | 'Hard';
  language: 'English' | 'Hindi' | 'Both';
  instructionsOrSource: string;
  defaultMarks: number;
}

export interface GeneratedMcqItem {
  statement: string;
  statementHindi?: string;
  options: {
    A: string;
    B: string;
    C: string;
    D: string;
  };
  correctAnswer: 'A' | 'B' | 'C' | 'D';
  explanation: string;
  subject: string;
  topic: string;
  difficulty: 'Easy' | 'Medium' | 'Hard';
  marks: number;
}

export function validateAiGenerateInput(body: AiGenerateRequestBody): ValidatedAiGenerateInput {
  const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
  const topic = typeof body.topic === 'string' ? body.topic.trim() : '';

  if (!subject || subject.length > 120) {
    throw new RoleServiceHttpError(
      400,
      'Valid Subject (1–120 characters) is required. / मान्य विषय (Subject) दर्ज करना आवश्यक है।'
    );
  }
  if (!topic || topic.length > 160) {
    throw new RoleServiceHttpError(
      400,
      'Valid Topic (1–160 characters) is required. / मान्य टॉपिक दर्ज करना आवश्यक है।'
    );
  }

  const rawCount = Number(body.count ?? 5);
  if (!Number.isInteger(rawCount) || rawCount < 1 || rawCount > 50) {
    throw new RoleServiceHttpError(
      400,
      'Question count must be an integer between 1 and 50. / प्रश्नों की संख्या 1 से 50 के बीच होनी चाहिए।'
    );
  }

  const difficultyRaw = typeof body.difficulty === 'string' ? body.difficulty.trim() : 'Medium';
  const difficulty: 'Easy' | 'Medium' | 'Hard' =
    difficultyRaw === 'Easy' || difficultyRaw === 'Medium' || difficultyRaw === 'Hard'
      ? difficultyRaw
      : 'Medium';

  const languageRaw = typeof body.language === 'string' ? body.language.trim() : 'Both';
  const language: 'English' | 'Hindi' | 'Both' =
    languageRaw === 'English' || languageRaw === 'Hindi' || languageRaw === 'Both'
      ? languageRaw
      : 'Both';

  const instructionsOrSource =
    typeof body.instructionsOrSource === 'string'
      ? body.instructionsOrSource.trim().slice(0, 8000)
      : '';

  let defaultMarks = DEFAULT_QUESTION_MARKS;
  if (body.defaultMarks !== undefined && body.defaultMarks !== '') {
    const marksCheck = validatePositiveMarks(body.defaultMarks);
    if (!marksCheck.valid || marksCheck.value === undefined) {
      throw new RoleServiceHttpError(400, marksCheck.error || 'Marks must be a positive number.');
    }
    defaultMarks = marksCheck.value;
  }

  return {
    subject,
    topic,
    count: rawCount,
    difficulty,
    language,
    instructionsOrSource,
    defaultMarks
  };
}

export interface GeneratedMcqResult {
  questions: GeneratedMcqItem[];
  rejectedOffTopicCount: number;
  rejectedReasons: string[];
  insufficientContext: boolean;
  insufficiencyReason?: string;
  warnings: string[];
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'about', 'which',
  'what', 'when', 'where', 'your', 'their', 'there', 'these', 'those', 'under',
  'over', 'between', 'among', 'during', 'using', 'based', 'study', 'studies',
  'general', 'topic', 'subject', 'chapter', 'unit', 'questions', 'question',
  'indian', 'india', 'notes', 'material', 'reference', 'focus', 'strictly',
  'please', 'create', 'generate', 'only', 'also', 'such', 'more', 'most', 'have',
  'been', 'being', 'will', 'would', 'should', 'could', 'are', 'was', 'were'
]);

const SUBJECT_BUCKETS: Record<string, { triggers: string[]; vocab: string[] }> = {
  polity: {
    triggers: ['polity', 'governance', 'constitution', 'civics', 'political', 'राजव्यवस्था', 'संविधान', 'नागरिक'],
    vocab: [
      'article', 'articles', 'constitution', 'constitutional', 'amendment', 'fundamental',
      'right', 'rights', 'directive', 'principles', 'dpsp', 'parliament', 'president',
      'governor', 'prime minister', 'cabinet', 'supreme court', 'high court', 'citizen',
      'citizenship', 'schedule', 'preamble', 'writ', 'habeas', 'mandamus', 'certiorari',
      'quo warranto', 'prohibition', 'lok sabha', 'rajya sabha', 'panchayat', 'municipality',
      'election', 'judiciary', 'legislature', 'executive', 'federal', 'union', 'sovereign',
      'secular', 'republic', 'equality', 'liberty', 'part iii', 'part iv', 'welfare state',
      'संविधान', 'अनुच्छेद', 'मौलिक', 'अधिकार', 'नीति', 'निर्देशक', 'संसद', 'राष्ट्रपति',
      'नागरिकता', 'न्यायालय', 'संशोधन', 'प्रस्तावना', 'अनुसूची', 'रिट', 'लोकसभा', 'राज्यसभा'
    ]
  },
  math_quant: {
    triggers: ['math', 'mathematics', 'quant', 'quantitative', 'aptitude', 'arithmetic', 'algebra', 'geometry', 'trigonometry', 'reasoning', 'गणित', 'तर्कशक्ति'],
    vocab: [
      'equation', 'ratio', 'proportion', 'percentage', 'average', 'speed', 'distance',
      'train', 'interest', 'profit', 'loss', 'triangle', 'circle', 'angle', 'matrix',
      'probability', 'permutation', 'combination', 'integral', 'derivative', 'गणित', 'अनुपात', 'प्रतिशत'
    ]
  },
  history: {
    triggers: ['history', 'heritage', 'culture', 'ancient', 'medieval', 'modern history', 'freedom struggle', 'इतिहास', 'सभ्यता'],
    vocab: [
      'dynasty', 'empire', 'king', 'emperor', 'reign', 'treaty', 'battle', 'war',
      'movement', 'congress', 'gandhi', 'british', 'mughal', 'maurya', 'gupta',
      'harappa', 'indus', 'vedic', 'revolt', 'independence', 'viceroy', 'governor-general',
      'सभ्यता', 'साम्राज्य', 'वंश', 'युद्ध', 'आंदोलन', 'संधि', 'स्वतंत्रता', 'क्रांति'
    ]
  },
  geography: {
    triggers: ['geography', 'environment', 'ecology', 'climate', 'भूगोल', 'पर्यावरण'],
    vocab: [
      'river', 'mountain', 'plateau', 'monsoon', 'latitude', 'longitude', 'climate',
      'soil', 'forest', 'biosphere', 'national park', 'ocean', 'current', 'tectonic',
      'glacier', 'delta', 'tributary', 'equator', 'tropic', 'नदी', 'पर्वत', 'जलवायु', 'मिट्टी', 'वन'
    ]
  },
  economy: {
    triggers: ['economy', 'economics', 'finance', 'banking', 'budget', 'fiscal', 'monetary', 'अर्थव्यवस्था', 'अर्थशास्त्र'],
    vocab: [
      'gdp', 'gnp', 'inflation', 'rbi', 'monetary', 'fiscal', 'deficit', 'budget',
      'tax', 'gst', 'repo', 'reverse repo', 'sebi', 'niti aayog', 'balance of payments',
      'tariff', 'subsidy', 'currency', 'मुद्रास्फीति', 'बजट', 'कर', 'बैंक', 'रिजर्व'
    ]
  },
  science: {
    triggers: ['science', 'physics', 'chemistry', 'biology', 'botany', 'zoology', 'विज्ञान', 'भौतिक', 'रसायन', 'जीव'],
    vocab: [
      'atom', 'molecule', 'cell', 'dna', 'rna', 'force', 'energy', 'velocity', 'acceleration',
      'refraction', 'reflection', 'lens', 'acid', 'base', 'ph', 'reaction', 'enzyme',
      'photosynthesis', 'mitochondria', 'newton', 'ohm', 'voltage', 'current', 'wavelength',
      'परमाणु', 'अणु', 'कोशिका', 'बल', 'ऊर्जा', 'प्रकाश', 'अम्ल', 'क्षार', 'प्रतिक्रिया'
    ]
  },
  computer: {
    triggers: ['computer', 'computing', 'information technology', 'software', 'networking', 'dbms', 'कंप्यूटर'],
    vocab: [
      'cpu', 'ram', 'rom', 'cache', 'operating system', 'protocol', 'tcp', 'http',
      'database', 'sql', 'algorithm', 'binary', 'compiler', 'memory', 'network', 'कंप्यूटर', 'डेटाबेस'
    ]
  }
};

function detectSubjectBuckets(text: string): string[] {
  const lower = text.toLowerCase();
  const matched: string[] = [];
  for (const [bucket, cfg] of Object.entries(SUBJECT_BUCKETS)) {
    if (cfg.triggers.some(t => lower.includes(t))) {
      matched.push(bucket);
    }
  }
  return matched;
}

function extractSignificantTokens(text: string): string[] {
  const rawTokens = text
    .toLowerCase()
    .split(/[^a-z0-9\u0900-\u097f]+/i)
    .map(t => t.trim())
    .filter(t => t.length >= 4 && !STOP_WORDS.has(t));
  return Array.from(new Set(rawTokens)).slice(0, 60);
}

export function isQuestionRelevantToSubjectAndTopic(
  item: {
    statement: string;
    statementHindi?: string;
    options: { A: string; B: string; C: string; D: string };
    explanation: string;
    subject?: string;
    topic?: string;
  },
  input: Pick<ValidatedAiGenerateInput, 'subject' | 'topic' | 'language'> & { instructionsOrSource?: string }
): { valid: boolean; reason?: string } {
  // 1. Reject Option E / meta-option leakage inside A-D
  const optValues = [item.options.A, item.options.B, item.options.C, item.options.D];
  const optionEPattern = /\b(?:option\s*e|unattempted|no\s*response|skip\s*question)\b|अनुत्तरित/i;
  if (optValues.some(opt => optionEPattern.test(opt))) {
    return { valid: false, reason: 'Option E / unattempted placeholder injected into A-D options' };
  }

  // 2. Language parity checks
  const hasDevanagari = (s: string) => /[\u0900-\u097F]/.test(s);
  const hasLatin = (s: string) => /[A-Za-z]/.test(s);

  if (input.language === 'Both') {
    if (!hasLatin(item.statement)) {
      return { valid: false, reason: 'Bilingual mode requires English statement' };
    }
    if (!item.statementHindi || !hasDevanagari(item.statementHindi)) {
      return { valid: false, reason: 'Bilingual mode requires Hindi (Devanagari) statementHindi' };
    }
  } else if (input.language === 'Hindi') {
    if (!hasDevanagari(item.statement)) {
      return { valid: false, reason: 'Hindi mode requires Hindi (Devanagari) statement' };
    }
  } else if (input.language === 'English') {
    if (!hasLatin(item.statement)) {
      return { valid: false, reason: 'English mode requires English statement' };
    }
  }

  // 3. Reject conflicting AI-declared subject bucket
  const requestedText = `${input.subject} ${input.topic}`.toLowerCase();
  const requestedBuckets = detectSubjectBuckets(requestedText);
  const itemSubjectText = `${item.subject || ''} ${item.topic || ''}`.trim();
  const itemDeclaredBuckets = item.subject ? detectSubjectBuckets(item.subject) : [];

  if (
    requestedBuckets.length > 0 &&
    itemDeclaredBuckets.length > 0 &&
    !itemDeclaredBuckets.some(b => requestedBuckets.includes(b))
  ) {
    return {
      valid: false,
      reason: `Off-topic subject drift detected (requested "${input.subject}", received "${item.subject}")`
    };
  }

  const combinedItemText = [
    item.statement,
    item.statementHindi || '',
    item.options.A,
    item.options.B,
    item.options.C,
    item.options.D,
    item.explanation,
    itemSubjectText
  ]
    .join(' ')
    .toLowerCase();

  // 4. Reject quantitative word-problem drift when Math/Quant/Physics was NOT requested
  const sourceAndPromptText = `${input.subject} ${input.topic} ${input.instructionsOrSource || ''}`.toLowerCase();
  const allowsMathProblems =
    requestedBuckets.includes('math_quant') ||
    requestedBuckets.includes('science') ||
    /\b(?:train|speed|km\/h|interest|profit|loss|ratio|math|quant|aptitude)\b/.test(sourceAndPromptText);

  if (!allowsMathProblems) {
    const mathDriftRegex =
      /(?:\btrain\b.{0,45}\b(?:speed|km\/h|km\/hr|m\/s|crosses|platform|bridge)\b|\b(?:average speed|compound interest|simple interest|profit and loss|cost price|selling price|upstream|downstream|pipes and cisterns)\b|रेलगाड़ी.{0,45}(?:चाल|गति|किमी|प्लेटफार्म)|चक्रवृद्धि ब्याज|साधारण ब्याज)/i;
    if (mathDriftRegex.test(combinedItemText)) {
      return {
        valid: false,
        reason: `Off-topic Quantitative Aptitude question rejected for Subject "${input.subject}"`
      };
    }
  }

  // 5. Positive topical/domain keyword alignment check
  const candidateTokens = new Set<string>([
    ...extractSignificantTokens(input.subject),
    ...extractSignificantTokens(input.topic),
    ...extractSignificantTokens(input.instructionsOrSource || '')
  ]);

  for (const bucket of requestedBuckets) {
    for (const v of SUBJECT_BUCKETS[bucket].vocab) {
      candidateTokens.add(v.toLowerCase());
    }
  }

  if (candidateTokens.size >= 2) {
    let matchCount = 0;
    for (const tok of candidateTokens) {
      if (combinedItemText.includes(tok)) {
        matchCount++;
        if (matchCount >= 1) break;
      }
    }
    if (matchCount === 0) {
      return {
        valid: false,
        reason: `Question did not align with Subject "${input.subject}" / Topic "${input.topic}"`
      };
    }
  }

  return { valid: true };
}

export function parseAndValidateGeminiPayload(
  rawText: string,
  defaults: Pick<ValidatedAiGenerateInput, 'subject' | 'topic' | 'difficulty' | 'language'> & {
    instructionsOrSource?: string;
    defaultMarks?: number;
  }
): GeneratedMcqResult {
  if (!rawText || !rawText.trim()) {
    throw new RoleServiceHttpError(
      502,
      'AI returned an empty response. Please try again. / AI से कोई प्रश्न प्राप्त नहीं हुआ, कृपया पुनः प्रयास करें।'
    );
  }

  let parsed: unknown;
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new RoleServiceHttpError(
      502,
      'AI response was not valid JSON. Please retry generation. / AI का उत्तर मान्य JSON में नहीं था, कृपया पुनः प्रयास करें।'
    );
  }

  const parsedObj =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;

  const insufficientContext = Boolean(parsedObj?.insufficientContext);
  const insufficiencyReason =
    typeof parsedObj?.insufficiencyReason === 'string' && parsedObj.insufficiencyReason.trim()
      ? parsedObj.insufficiencyReason.trim()
      : undefined;

  const rawArray = Array.isArray(parsed)
    ? parsed
    : parsedObj && Array.isArray(parsedObj.questions)
    ? (parsedObj.questions as unknown[])
    : null;

  if (!rawArray) {
    if (insufficientContext) {
      throw new RoleServiceHttpError(
        422,
        insufficiencyReason ||
          `दिए गए विषय "${defaults.subject}" / टॉपिक "${defaults.topic}" या Reference Material से सटीक प्रश्न बनाने के लिए पर्याप्त जानकारी उपलब्ध नहीं है। (Insufficient subject/topic context to generate accurate MCQs.)`
      );
    }
    throw new RoleServiceHttpError(
      502,
      'AI response did not contain a valid questions list. / AI उत्तर में प्रश्नों की सही सूची नहीं मिली।'
    );
  }

  const validQuestions: GeneratedMcqItem[] = [];
  const seenStatements = new Set<string>();
  const rejectedReasons: string[] = [];
  let rejectedOffTopicCount = 0;

  for (const entry of rawArray) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;

    const statement = typeof item.statement === 'string' ? item.statement.trim() : '';
    const statementHindiRaw =
      typeof item.statementHindi === 'string' && item.statementHindi.trim()
        ? item.statementHindi.trim()
        : undefined;
    const statementHindi = defaults.language === 'English' ? undefined : statementHindiRaw;

    const optsRaw = item.options && typeof item.options === 'object' ? (item.options as Record<string, unknown>) : null;
    if (!optsRaw) continue;

    const optA = typeof optsRaw.A === 'string' ? optsRaw.A.trim() : '';
    const optB = typeof optsRaw.B === 'string' ? optsRaw.B.trim() : '';
    const optC = typeof optsRaw.C === 'string' ? optsRaw.C.trim() : '';
    const optD = typeof optsRaw.D === 'string' ? optsRaw.D.trim() : '';
    const correctAnswer = typeof item.correctAnswer === 'string' ? item.correctAnswer.trim().toUpperCase() : '';
    const explanation = typeof item.explanation === 'string' ? item.explanation.trim() : '';

    if (!statement || !optA || !optB || !optC || !optD || !explanation) continue;
    if (correctAnswer !== 'A' && correctAnswer !== 'B' && correctAnswer !== 'C' && correctAnswer !== 'D') continue;

    // Ensure 4 distinct options
    const optSet = new Set([optA.toLowerCase(), optB.toLowerCase(), optC.toLowerCase(), optD.toLowerCase()]);
    if (optSet.size < 4) continue;

    const stmtNorm = statement.toLowerCase().replace(/\s+/g, ' ');
    if (seenStatements.has(stmtNorm)) continue;

    const aiItemSubject = typeof item.subject === 'string' ? item.subject.trim() : undefined;
    const aiItemTopic = typeof item.topic === 'string' ? item.topic.trim() : undefined;

    const relevance = isQuestionRelevantToSubjectAndTopic(
      {
        statement,
        statementHindi,
        options: { A: optA, B: optB, C: optC, D: optD },
        explanation,
        subject: aiItemSubject,
        topic: aiItemTopic
      },
      defaults
    );

    if (!relevance.valid) {
      rejectedOffTopicCount++;
      if (relevance.reason) rejectedReasons.push(relevance.reason);
      continue;
    }

    seenStatements.add(stmtNorm);

    const diffVal =
      item.difficulty === 'Easy' || item.difficulty === 'Medium' || item.difficulty === 'Hard'
        ? item.difficulty
        : defaults.difficulty;

    const fallbackMarks = resolveQuestionMarks(defaults.defaultMarks, DEFAULT_QUESTION_MARKS);
    const resolvedMarks = resolveQuestionMarks(item.marks, fallbackMarks);

    validQuestions.push({
      statement,
      ...(statementHindi ? { statementHindi } : {}),
      options: { A: optA, B: optB, C: optC, D: optD },
      correctAnswer,
      explanation,
      // Canonical subject & topic locked to teacher selection ONLY after relevance passes
      subject: defaults.subject,
      topic: defaults.topic,
      difficulty: diffVal,
      marks: resolvedMarks
    });
  }

  if (validQuestions.length === 0) {
    if (insufficientContext) {
      throw new RoleServiceHttpError(
        422,
        insufficiencyReason ||
          `दिए गए विषय "${defaults.subject}" / टॉपिक "${defaults.topic}" और Reference Material से पर्याप्त तथ्य नहीं मिले। कृपया स्पष्ट Reference Material या विषय विवरण दें। (Insufficient context to generate questions for "${defaults.subject} - ${defaults.topic}".)`
      );
    }
    if (rejectedOffTopicCount > 0) {
      throw new RoleServiceHttpError(
        422,
        `AI द्वारा बनाए गए प्रश्न चुने गए Subject ("${defaults.subject}") / Topic ("${defaults.topic}") से मेल नहीं खाते थे, इसलिए उन्हें रोक दिया गया। कृपया Topic या Reference Material को अधिक स्पष्ट लिखकर पुनः प्रयास करें। (Off-topic AI questions blocked: ${rejectedReasons[0] || 'subject/topic mismatch'}.)`
      );
    }
    throw new RoleServiceHttpError(
      502,
      'AI returned questions that failed 4-option MCQ validation. Please retry. / AI से प्राप्त प्रश्न 4-विकल्प मानकों पर खरे नहीं उतरे, कृपया पुनः प्रयास करें।'
    );
  }

  const warnings: string[] = [];
  if (rejectedOffTopicCount > 0) {
    warnings.push(
      `${rejectedOffTopicCount} off-topic or invalid question(s) were automatically filtered out to protect "${defaults.subject} — ${defaults.topic}" relevance.`
    );
  }
  if (insufficiencyReason) {
    warnings.push(insufficiencyReason);
  }

  return {
    questions: validQuestions,
    rejectedOffTopicCount,
    rejectedReasons,
    insufficientContext,
    insufficiencyReason,
    warnings
  };
}

export function parseAndValidateGeminiQuestions(
  rawText: string,
  defaults: Pick<ValidatedAiGenerateInput, 'subject' | 'topic' | 'difficulty' | 'language'> & {
    instructionsOrSource?: string;
    defaultMarks?: number;
  }
): GeneratedMcqItem[] {
  return parseAndValidateGeminiPayload(rawText, defaults).questions;
}

export function mapGeminiErrorToHttp(err: unknown): RoleServiceHttpError {
  if (err instanceof RoleServiceHttpError) return err;

  const msg = err instanceof Error ? err.message : String(err || '');
  const lower = msg.toLowerCase();

  if (lower.includes('429') || lower.includes('quota') || lower.includes('resource_exhausted') || lower.includes('rate')) {
    return new RoleServiceHttpError(
      429,
      'Gemini API quota or rate limit exceeded. Please wait a minute and retry. / Gemini API की सीमा समाप्त हो गई है, कृपया थोड़ी देर बाद पुनः प्रयास करें।'
    );
  }
  if (lower.includes('abort') || lower.includes('timeout') || lower.includes('timed out')) {
    return new RoleServiceHttpError(
      504,
      'AI question generation timed out. Try requesting fewer questions (5–10) at once. / प्रश्न जनरेट करने में समय समाप्त हो गया। एक बार में कम प्रश्न (5–10) चुनें।'
    );
  }
  if (lower.includes('api key') || lower.includes('api_key') || lower.includes('permission') || lower.includes('401') || lower.includes('403')) {
    return new RoleServiceHttpError(
      502,
      'Server Gemini API configuration could not be authenticated. Please verify GEMINI_API_KEY on the server. / सर्वर पर GEMINI_API_KEY सत्यापित नहीं हो सका।'
    );
  }

  return new RoleServiceHttpError(
    502,
    'Failed to generate questions from Gemini AI. Please retry shortly. / Gemini AI से प्रश्न बनाने में समस्या आई, कृपया पुनः प्रयास करें।'
  );
}

function buildQuestionPrompt(input: ValidatedAiGenerateInput): string {
  const languageDirective =
    input.language === 'Hindi'
      ? 'Write statement, all 4 options (A-D), and explanation strictly in clear academic Hindi (Devanagari script). Set statementHindi to the Hindi question or omit it.'
      : input.language === 'Both'
      ? 'Write statement, options (A-D), and explanation in clear academic English, AND ALWAYS provide an exact, semantically faithful Hindi (Devanagari) translation of the question in statementHindi.'
      : 'Write statement, options (A-D), and explanation strictly in clear academic English. Do NOT include statementHindi.';

  const hasReference = Boolean(input.instructionsOrSource && input.instructionsOrSource.trim());

  return [
    `Generate up to ${input.count} high-stakes Indian competitive examination Multiple Choice Questions (MCQs) STRICTLY locked to the Subject and Topic below.`,
    `LOCKED SUBJECT: "${input.subject}"`,
    `LOCKED TOPIC: "${input.topic}"`,
    `TARGET DIFFICULTY: "${input.difficulty}"`,
    `LANGUAGE MODE: "${input.language}" -> ${languageDirective}`,
    hasReference
      ? `PRIMARY REFERENCE MATERIAL / TEACHER INSTRUCTIONS:\n"""\n${input.instructionsOrSource}\n"""\nUse the Reference Material above as your PRIMARY authoritative source while staying strictly within "${input.subject}" and "${input.topic}".`
      : `Align strictly with authentic Indian competitive exam standards (UPSC, SSC, State PSC, or NCERT rigor) for "${input.subject}" -> "${input.topic}".`,
    'CRITICAL ANTI-DRIFT & QUALITY RULES:',
    `1. EVERY SINGLE QUESTION MUST BE DIRECTLY ABOUT "${input.subject}" AND "${input.topic}". NEVER generate unrelated subjects (for example, never output Quantitative Aptitude, train speed, profit & loss, or general math puzzles unless "${input.subject}" is Mathematics/Quantitative Aptitude).`,
    '2. If the provided Reference Material is unrelated to the Subject/Topic or lacks sufficient facts to build accurate MCQs, set "insufficientContext": true, explain why in "insufficiencyReason" (bilingual English + Hindi), and return "questions": []. NEVER fabricate off-topic filler questions.',
    '3. Every question MUST have exactly 4 factual, plausible, distinct options labeled A, B, C, and D.',
    '4. NEVER include "Option E", "Unattempted", "No response", or "None of the above" inside options A–D.',
    '5. Verify factual accuracy before setting correctAnswer ("A", "B", "C", or "D").',
    '6. Explanation must directly justify WHY the correct answer is right using verified constitutional articles, concepts, or facts from the topic/reference material.',
    `7. Every question's "subject" field must be "${input.subject}" and "topic" field must be "${input.topic}".`,
    '8. Do not repeat identical or near-identical questions.'
  ].join('\n');
}

export async function executeGenerateQuestions(params: {
  callerToken: VerifiedCallerToken;
  store: RoleStoreAdapter;
  body: AiGenerateRequestBody;
  generateFn?: (input: ValidatedAiGenerateInput) => Promise<string>;
}): Promise<{
  success: true;
  model: string;
  requestedCount: number;
  generatedCount: number;
  rejectedOffTopicCount: number;
  warnings: string[];
  questions: GeneratedMcqItem[];
}> {
  await resolveVerifiedEducator(params.callerToken, params.store);
  if (!isGeminiQuestionGenerationEnabled()) {
    throw new RoleServiceHttpError(
      503,
      'AI question generation is disabled until age and privacy eligibility are confirmed. Teachers can still add questions manually or import a file. / आयु और गोपनीयता पात्रता की पुष्टि होने तक AI से प्रश्न बनाना बंद है। शिक्षक प्रश्न स्वयं जोड़ सकते हैं या फ़ाइल इम्पोर्ट कर सकते हैं।'
    );
  }
  const input = validateAiGenerateInput(params.body);

  let rawResponseText: string;

  if (params.generateFn) {
    try {
      rawResponseText = await params.generateFn(input);
    } catch (err) {
      throw mapGeminiErrorToHttp(err);
    }
  } else {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      throw new RoleServiceHttpError(
        503,
        'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY to server environment variables to enable AI Question Generation. / सर्वर पर GEMINI_API_KEY सेट नहीं है।'
      );
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
    });

    try {
      const response = await ai.models.generateContent({
        model: GEMINI_QUESTION_MODEL,
        contents: buildQuestionPrompt(input),
        config: {
          abortSignal: AbortSignal.timeout(45000),
          systemInstruction:
            'You are a strict Indian competitive exam paper setter. Never drift away from the requested Subject, Topic, and Reference Material. Return strict JSON only. If context is insufficient or contradictory, return insufficientContext: true with an empty questions array rather than inventing off-topic questions.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              insufficientContext: { type: Type.BOOLEAN },
              insufficiencyReason: { type: Type.STRING },
              questions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    statement: { type: Type.STRING },
                    statementHindi: { type: Type.STRING },
                    options: {
                      type: Type.OBJECT,
                      properties: {
                        A: { type: Type.STRING },
                        B: { type: Type.STRING },
                        C: { type: Type.STRING },
                        D: { type: Type.STRING }
                      },
                      required: ['A', 'B', 'C', 'D']
                    },
                    correctAnswer: {
                      type: Type.STRING,
                      enum: ['A', 'B', 'C', 'D']
                    },
                    explanation: { type: Type.STRING },
                    subject: { type: Type.STRING },
                    topic: { type: Type.STRING },
                    difficulty: {
                      type: Type.STRING,
                      enum: ['Easy', 'Medium', 'Hard']
                    },
                    marks: { type: Type.NUMBER }
                  },
                  required: ['statement', 'options', 'correctAnswer', 'explanation', 'subject', 'topic', 'difficulty']
                }
              }
            },
            required: ['questions']
          }
        }
      });

      rawResponseText = response.text || '';
    } catch (err) {
      throw mapGeminiErrorToHttp(err);
    }
  }

  const parsedResult = parseAndValidateGeminiPayload(rawResponseText, input);
  const questions = parsedResult.questions.slice(0, input.count);

  return {
    success: true,
    model: GEMINI_QUESTION_MODEL,
    requestedCount: input.count,
    generatedCount: questions.length,
    rejectedOffTopicCount: parsedResult.rejectedOffTopicCount,
    warnings: parsedResult.warnings,
    questions
  };
}
