const VALID_TYPES = new Set([
  'SHORT_TEXT',
  'PARAGRAPH',
  'RADIO',
  'CHECKBOX',
  'DROP_DOWN',
  'SCALE',
  'DATE',
  'TIME',
  'PAGE_BREAK'
]);

export const GEMINI_FALLBACK_CHAIN = [
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.5-pro',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash'
];

export const PROVIDER_DEFAULTS = {
  gemini: {
    label: 'Gemini',
    defaultModel: 'gemini-3.5-flash-lite'
  },
  groq: {
    label: 'Groq',
    url: 'https://api.groq.com/openai/v1/chat/completions',
    modelsUrl: 'https://api.groq.com/openai/v1/models',
    defaultModel: 'llama-3.3-70b-versatile'
  },
  openrouter: {
    label: 'OpenRouter',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    modelsUrl: 'https://openrouter.ai/api/v1/models',
    defaultModel: 'meta-llama/llama-3.3-70b-instruct:free'
  },
  openai: {
    label: 'OpenAI',
    url: 'https://api.openai.com/v1/chat/completions',
    modelsUrl: 'https://api.openai.com/v1/models',
    defaultModel: 'gpt-4o-mini'
  }
};

function makeId() {
  return `q_${Math.random().toString(36).slice(2, 10)}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const SYSTEM_INSTRUCTIONS = `You are a teacher-focused document-to-Google-Forms assistant. Extract or generate questions and return ONLY valid JSON matching this schema:
{
  "title": "Form title",
  "description": "Optional form description",
  "isQuiz": true or false,
  "items": [
    {
      "type": "SHORT_TEXT | PARAGRAPH | RADIO | CHECKBOX | DROP_DOWN | SCALE | DATE | TIME | PAGE_BREAK",
      "title": "Question or section title (single line, no numbering prefix like 1.)",
      "description": "Optional helper text",
      "required": false,
      "options": ["Option 1", "Option 2"],
      "correctAnswers": ["Option 1"],
      "explanation": "Brief answer rationale for objective questions, or model answer + grading rubric for SHORT_TEXT / PARAGRAPH",
      "points": 1,
      "scaleLow": 1,
      "scaleHigh": 5,
      "scaleLowLabel": "",
      "scaleHighLabel": ""
    }
  ]
}
Rules:
- Strip leading question numbers (like "1.", "Q1:") and option letters (like "A)", "B.") from titles and options.
- Set "isQuiz": true if the document has answer keys, points, or is a graded assessment.
- Use CHECKBOX if multiple answers can be selected ("select all that apply") or multiple correct answers exist.
- Use PAGE_BREAK for section headings.
- Always populate "explanation" with a concise rationale or grading rubric so a separate Teacher Answer Sheet can be generated.
- Return valid JSON only, with no markdown fences.`;

export function normalizeAIFormOutput(
  rawJson,
  {
    fallbackTitle = 'Converted Form',
    provider = 'gemini',
    defaultQuizMode = 'auto',
    createAnswerSheet = false,
    keepStudentFormAnswerFree = false,
    gradeLevel = '',
    difficulty = ''
  } = {}
) {
  const data = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
  const rawItems = Array.isArray(data?.items) ? data.items : [];

  const items = rawItems.map((item, idx) => {
    const type = VALID_TYPES.has(item?.type) ? item.type : 'SHORT_TEXT';
    const options = Array.isArray(item?.options)
      ? item.options.map((o) => String(o || '').trim()).filter(Boolean)
      : [];
    const correctAnswers = Array.isArray(item?.correctAnswers)
      ? item.correctAnswers.map((c) => String(c || '').trim()).filter(Boolean)
      : [];

    return {
      id: makeId(),
      included: true,
      type,
      title: String(item?.title || '').trim() || `Question ${idx + 1}`,
      description: String(item?.description || '').trim(),
      required: Boolean(item?.required),
      options,
      correctAnswers,
      explanation: String(item?.explanation || '').trim(),
      points: Math.max(0, Math.round(Number(item?.points ?? 1) || 0)),
      scaleLow: Number(item?.scaleLow) === 0 ? 0 : 1,
      scaleHigh: Math.max(2, Math.min(10, parseInt(item?.scaleHigh, 10) || 5)),
      scaleLowLabel: String(item?.scaleLowLabel || '').trim(),
      scaleHighLabel: String(item?.scaleHighLabel || '').trim()
    };
  });

  let isQuiz = Boolean(data?.isQuiz);
  if (defaultQuizMode === 'on') isQuiz = true;
  else if (defaultQuizMode === 'off') isQuiz = false;
  if (keepStudentFormAnswerFree) isQuiz = false;

  return {
    title: String(data?.title || '').trim() || fallbackTitle,
    description: String(data?.description || '').trim(),
    isQuiz,
    createAnswerSheet: Boolean(createAnswerSheet),
    gradeLevel: String(gradeLevel || '').trim(),
    difficulty: String(difficulty || '').trim(),
    sourceName: fallbackTitle,
    parserUsed: provider,
    items
  };
}

function stripJsonFences(text) {
  const trimmed = String(text || '').trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

export function normalizeGeminiModel(model) {
  const trimmed = String(model || '').trim().replace(/^models\//i, '');
  if (!trimmed || trimmed === 'gemini-2.5-flash') {
    return DEFAULT_GEMINI_MODEL;
  }
  return trimmed;
}

export function buildGeminiCandidateModels(preferredModel) {
  const first = normalizeGeminiModel(preferredModel);
  const seen = new Set();
  const out = [];
  for (const m of [first, ...GEMINI_FALLBACK_CHAIN]) {
    if (m && !seen.has(m)) {
      seen.add(m);
      out.push(m);
    }
  }
  return out;
}

export function isTransientOverloadError(status, message = '') {
  if ([429, 500, 502, 503, 504].includes(Number(status))) return true;
  return /high demand|overloaded|resource_exhausted|quota|rate limit|temporarily unavailable|try again/i.test(String(message));
}

function isModelUnavailableError(status, message = '') {
  if (Number(status) === 404) return true;
  return /not found|no longer available|not supported for generatecontent|is deprecated/i.test(String(message));
}

export function resolveEffectiveAIProvider(settings, serverAI) {
  const pref = settings?.aiProvider || 'none';
  if (pref === 'server') {
    return serverAI?.available ? { kind: 'server', provider: serverAI.provider, model: serverAI.model } : null;
  }
  if (['gemini', 'groq', 'openrouter', 'openai'].includes(pref) && (settings?.aiApiKey || '').trim()) {
    return {
      kind: 'direct',
      provider: pref,
      model: settings?.aiModel || PROVIDER_DEFAULTS[pref]?.defaultModel || ''
    };
  }
  if (serverAI?.available) {
    return { kind: 'server', provider: serverAI.provider, model: serverAI.model };
  }
  return null;
}

export async function fetchAvailableGeminiModels(apiKey) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('Enter your Gemini API key first.');

  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || `Failed to list Gemini models (${res.status})`);
  }

  const models = (Array.isArray(data?.models) ? data.models : [])
    .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
    .map((m) => String(m.name || '').replace(/^models\//i, ''))
    .filter((name) => name.startsWith('gemini-'));

  return [...new Set(models)];
}

async function callServerAI({ promptText, text, fileBase64, mimeType, fileName, provider, onStatus }) {
  if (onStatus) onStatus('Sending document to Cloud AI (with automatic retry & fallback)...');
  const res = await fetch('/api/ai', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstructions: SYSTEM_INSTRUCTIONS,
      promptText,
      text,
      fileBase64,
      mimeType,
      fileName,
      provider
    })
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload.ok) {
    throw new Error(payload?.error || `Cloud AI error (${res.status})`);
  }
  return { rawJson: payload.data, provider: payload.provider || provider || 'gemini' };
}

async function callGeminiDirect({ promptText, text, fileBase64, mimeType, fileName, settings, onStatus }) {
  const apiKey = (settings.aiApiKey || '').trim();
  if (!apiKey) throw new Error('Gemini API key is missing. Add it in Settings.');

  const candidates = buildGeminiCandidateModels(settings.aiModel);
  const parts = [{ text: `${SYSTEM_INSTRUCTIONS}\n\n${promptText || `Document name: ${fileName || 'Document'}`}` }];

  if (fileBase64 && mimeType) {
    parts.push({ inlineData: { mimeType, data: fileBase64 } });
    if (text && text.trim()) {
      parts.push({ text: `Extracted text reference:\n${text.slice(0, 40000)}` });
    }
  } else {
    parts.push({ text: `Source document content:\n${String(text || '').slice(0, 80000)}` });
  }

  let lastErr = null;
  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    for (let attempt = 0; attempt < 2; attempt++) {
      if (onStatus) {
        onStatus(
          i === 0 && attempt === 0
            ? `Running Gemini (${model})...`
            : `Busy — trying ${model}${attempt > 0 ? ' (retry)' : ''}...`
        );
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: 'application/json'
          }
        })
      });

      const payload = await res.json().catch(() => ({}));
      if (res.ok) {
        const textOut = payload?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!textOut) {
          lastErr = new Error(`Gemini (${model}) returned an empty response.`);
          break;
        }
        return { rawJson: JSON.parse(stripJsonFences(textOut)), provider: 'gemini' };
      }

      const msg = payload?.error?.message || `Gemini API error (${res.status})`;
      lastErr = new Error(msg);

      if (isModelUnavailableError(res.status, msg)) {
        break;
      }
      if (isTransientOverloadError(res.status, msg)) {
        if (attempt === 0) {
          if (onStatus) onStatus(`${model} is in high demand — retrying briefly...`);
          await sleep(1200);
          continue;
        }
        break;
      }
      throw lastErr;
    }
  }

  throw lastErr || new Error('All Gemini models are currently experiencing high demand. Try again shortly, switch to Groq/OpenRouter, or use Offline mode.');
}

async function callOpenAICompatibleDirect({ providerName, promptText, text, fileBase64, mimeType, fileName, settings, onStatus }) {
  const cfg = PROVIDER_DEFAULTS[providerName];
  const apiKey = (settings.aiApiKey || '').trim();
  const model = (settings.aiModel || cfg.defaultModel).trim();
  if (!apiKey) throw new Error(`${cfg.label} API key is missing. Add it in Settings.`);

  const userContent = [];
  if (providerName === 'openai' && fileBase64 && mimeType && mimeType.startsWith('image/')) {
    userContent.push({ type: 'text', text: promptText || `Process image (${fileName || 'image'}).` });
    userContent.push({ type: 'image_url', image_url: { url: `data:${mimeType};base64,${fileBase64}` } });
  } else {
    userContent.push({
      type: 'text',
      text: `${promptText || `Document name: ${fileName || 'Document'}`}\n\nSource document content:\n${String(text || '').slice(0, 80000)}`
    });
  }

  const headers = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json'
  };
  if (providerName === 'openrouter') {
    headers['HTTP-Referer'] = typeof location !== 'undefined' ? location.origin : 'https://doc2form.pages.dev';
    headers['X-Title'] = 'Doc2Form';
  }

  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (onStatus) {
      onStatus(attempt === 0 ? `Running ${cfg.label} (${model})...` : `${cfg.label} busy — retrying...`);
    }

    const bodyObj = {
      model,
      temperature: 0.2,
      messages: [
        { role: 'system', content: `${SYSTEM_INSTRUCTIONS}\n\nReturn ONLY a single valid JSON object.` },
        { role: 'user', content: userContent }
      ]
    };
    if (providerName === 'openai' || providerName === 'groq') {
      bodyObj.response_format = { type: 'json_object' };
    }

    const res = await fetch(cfg.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyObj)
    });

    const payload = await res.json().catch(() => ({}));
    if (res.ok) {
      const content = payload?.choices?.[0]?.message?.content;
      if (!content) throw new Error(`${cfg.label} returned an empty response.`);
      return { rawJson: JSON.parse(stripJsonFences(content)), provider: providerName };
    }

    const msg = payload?.error?.message || `${cfg.label} API error (${res.status})`;
    lastErr = new Error(msg);
    if (isTransientOverloadError(res.status, msg) && attempt === 0) {
      await sleep(1200);
      continue;
    }
    throw lastErr;
  }

  throw lastErr || new Error(`${cfg.label} request failed.`);
}

async function executeAI({ promptText, text, fileBase64, mimeType, fileName, settings, serverAI, onStatus }) {
  const resolved = resolveEffectiveAIProvider(settings, serverAI);
  if (!resolved) {
    throw new Error('AI is not configured. Deploy via GitHub with GEMINI_API_KEY in Cloudflare Pages, or enter a personal API key in Settings.');
  }

  if (resolved.kind === 'server') {
    return callServerAI({ promptText, text, fileBase64, mimeType, fileName, provider: resolved.provider, onStatus });
  }
  if (resolved.provider === 'gemini') {
    return callGeminiDirect({ promptText, text, fileBase64, mimeType, fileName, settings, onStatus });
  }
  return callOpenAICompatibleDirect({
    providerName: resolved.provider,
    promptText,
    text,
    fileBase64,
    mimeType,
    fileName,
    settings,
    onStatus
  });
}

function buildStyleReferenceBlock(styleReferenceText, styleReferenceName) {
  if (!styleReferenceText || !styleReferenceText.trim()) return '';
  return [
    `STYLE & FORMAT REFERENCE (${styleReferenceName || 'Existing Teacher Document'}):`,
    'Mirror the tone, question phrasing style, section organization, option structure, and point conventions of this reference document:',
    '--- BEGIN STYLE REFERENCE ---',
    styleReferenceText.slice(0, 18000),
    '--- END STYLE REFERENCE ---'
  ].join('\n');
}

export async function parseWithAI({
  text,
  fileBase64,
  mimeType,
  fileName,
  styleReferenceText = '',
  styleReferenceName = '',
  createAnswerSheet = false,
  keepStudentFormAnswerFree = false,
  settings,
  serverAI,
  onStatus
}) {
  const styleBlock = buildStyleReferenceBlock(styleReferenceText, styleReferenceName);
  const promptText = [
    `Task: Extract all existing questions and sections from "${fileName || 'Document'}" cleanly into the JSON schema.`,
    'For every question, infer or preserve the correctAnswers and provide a helpful teacher "explanation" (answer rationale or grading criteria).',
    styleBlock
  ].filter(Boolean).join('\n\n');

  const { rawJson, provider } = await executeAI({
    promptText,
    text,
    fileBase64,
    mimeType,
    fileName,
    settings,
    serverAI,
    onStatus
  });

  return normalizeAIFormOutput(rawJson, {
    fallbackTitle: (fileName || 'Converted Form').replace(/\.[a-z0-9]+$/i, ''),
    provider,
    defaultQuizMode: settings?.defaultQuizMode || 'auto',
    createAnswerSheet,
    keepStudentFormAnswerFree
  });
}

export async function generateAssessmentWithAI({
  text,
  fileBase64,
  mimeType,
  fileName,
  styleReferenceText = '',
  styleReferenceName = '',
  config = {},
  createAnswerSheet = true,
  keepStudentFormAnswerFree = false,
  settings,
  serverAI,
  onStatus
}) {
  const mc = Math.max(0, parseInt(config.multipleChoice ?? 5, 10) || 0);
  const cb = Math.max(0, parseInt(config.checkbox ?? 0, 10) || 0);
  const tf = Math.max(0, parseInt(config.trueFalse ?? 0, 10) || 0);
  const sa = Math.max(0, parseInt(config.shortAnswer ?? 2, 10) || 0);
  const la = Math.max(0, parseInt(config.longAnswer ?? 1, 10) || 0);
  const gradeLevel = config.gradeLevel || 'High School';
  const difficulty = config.difficulty || 'Medium';
  const customInstructions = String(config.customInstructions || '').trim();

  const countLines = [
    mc > 0 ? `- ${mc} Multiple Choice questions (type: "RADIO", 4 plausible options each, 1 correct answer, 1 pt each)` : null,
    cb > 0 ? `- ${cb} Multi-select Checkbox questions (type: "CHECKBOX", 4-5 options each, 2-3 correct answers, 2 pts each)` : null,
    tf > 0 ? `- ${tf} True/False questions (type: "RADIO", options: ["True", "False"], 1 pt each)` : null,
    sa > 0 ? `- ${sa} Short Answer questions (type: "SHORT_TEXT", 2 pts each)` : null,
    la > 0 ? `- ${la} Long Answer / Essay questions (type: "PARAGRAPH", 5 pts each)` : null
  ].filter(Boolean);

  if (countLines.length === 0) {
    throw new Error('Select at least 1 question to generate in the Question Mix.');
  }

  const styleBlock = buildStyleReferenceBlock(styleReferenceText, styleReferenceName);
  const promptText = [
    `Task: You are an expert teacher creating a Google Form assessment grounded ONLY in the provided study guide, reading, or academic paper ("${fileName || 'Study Material'}").`,
    `Target Grade Level: ${gradeLevel}`,
    `Difficulty: ${difficulty}`,
    'Required Question Mix (generate these exact counts, plus optional PAGE_BREAK section headers if appropriate):',
    countLines.join('\n'),
    customInstructions ? `Teacher Instructions: ${customInstructions}` : '',
    'Teacher Answer Key & Rubric Requirements:',
    '- Set "isQuiz": true.',
    '- For RADIO, CHECKBOX, and True/False: provide exact "correctAnswers" matching "options" and a concise rationale in "explanation".',
    '- For SHORT_TEXT: provide concise expected answer(s) in "correctAnswers" and grading guidance in "explanation".',
    '- For PARAGRAPH: leave "correctAnswers" as [] and put a clear Model Answer + Point Rubric in "explanation".',
    styleBlock
  ].filter(Boolean).join('\n\n');

  const { rawJson, provider } = await executeAI({
    promptText,
    text,
    fileBase64,
    mimeType,
    fileName,
    settings,
    serverAI,
    onStatus
  });

  return normalizeAIFormOutput(rawJson, {
    fallbackTitle: (fileName || 'Study Guide Assessment').replace(/\.[a-z0-9]+$/i, ''),
    provider,
    defaultQuizMode: settings?.defaultQuizMode || 'auto',
    createAnswerSheet,
    keepStudentFormAnswerFree,
    gradeLevel,
    difficulty
  });
}

export async function testAIConnection(settings, serverAI) {
  const provider = settings?.aiProvider;

  if (provider === 'server') {
    if (!serverAI?.available) {
      throw new Error('Server AI is not configured on Cloudflare Pages yet.');
    }
    const res = await fetch('/api/ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'test', provider: serverAI.provider })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      throw new Error(data?.error || `Server AI check failed (${res.status})`);
    }
    return `Connected to Cloudflare ${data.provider} (${data.model}${data.fallbackUsed ? ' via fallback' : ''})`;
  }

  const apiKey = (settings?.aiApiKey || '').trim();
  const model = (settings?.aiModel || '').trim();

  if (!provider || provider === 'none') {
    throw new Error('Select Shared Server AI, Gemini, Groq, OpenRouter, or OpenAI first.');
  }
  if (!apiKey) {
    throw new Error('Enter an API key first.');
  }

  if (provider === 'gemini') {
    const candidates = buildGeminiCandidateModels(model);
    let lastErr = null;
    for (const m of candidates) {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: 'Reply with OK' }] }],
            generationConfig: { maxOutputTokens: 8 }
          })
        }
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        return m === candidates[0]
          ? `Connected to Gemini (${m})`
          : `Connected to Gemini (${m} — fallback active while ${candidates[0]} is busy/unavailable)`;
      }
      const msg = data?.error?.message || `Gemini check failed (${res.status})`;
      lastErr = new Error(msg);
      if (!isTransientOverloadError(res.status, msg) && !isModelUnavailableError(res.status, msg)) {
        throw lastErr;
      }
    }
    throw lastErr || new Error('All Gemini models are currently busy.');
  }

  const cfg = PROVIDER_DEFAULTS[provider];
  if (!cfg) throw new Error(`Unsupported provider: ${provider}`);
  const m = model || cfg.defaultModel;
  const res = await fetch(cfg.modelsUrl, {
    headers: { Authorization: `Bearer ${apiKey}` }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || `${cfg.label} check failed (${res.status})`);
  }
  return `Connected to ${cfg.label} (model: ${m})`;
}
