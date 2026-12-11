const GEMINI_FALLBACK_CHAIN = [
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.5-pro',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash'
];

const OPENAI_COMPAT_CFG = {
  groq: {
    url: 'https://api.groq.com/openai/v1/chat/completions',
    modelsUrl: 'https://api.groq.com/openai/v1/models',
    defaultModel: 'llama-3.3-70b-versatile',
    label: 'Groq'
  },
  openrouter: {
    url: 'https://openrouter.ai/api/v1/chat/completions',
    modelsUrl: 'https://openrouter.ai/api/v1/models',
    defaultModel: 'meta-llama/llama-3.3-70b-instruct:free',
    label: 'OpenRouter'
  },
  openai: {
    url: 'https://api.openai.com/v1/chat/completions',
    modelsUrl: 'https://api.openai.com/v1/models',
    defaultModel: 'gpt-4o-mini',
    label: 'OpenAI'
  }
};

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    }
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stripJsonFences(text) {
  const trimmed = String(text || '').trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

function normalizeGeminiModel(model) {
  const trimmed = String(model || '').trim().replace(/^models\//i, '');
  if (!trimmed || trimmed === 'gemini-2.5-flash') {
    return 'gemini-3.5-flash-lite';
  }
  return trimmed;
}

function buildGeminiCandidateModels(preferred) {
  const first = normalizeGeminiModel(preferred);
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

function isTransientOverloadError(status, message = '') {
  if ([429, 500, 502, 503, 504].includes(Number(status))) return true;
  return /high demand|overloaded|resource_exhausted|quota|rate limit|temporarily unavailable|try again/i.test(String(message));
}

function isModelNotFoundOrUnavailable(status, message = '') {
  if (Number(status) === 404) return true;
  return /not found|no longer available|not supported for generatecontent|is deprecated/i.test(String(message));
}

async function runGeminiWithFallback({ env, systemInstructions, promptText, text, fileBase64, mimeType, fileName, isTest }) {
  const apiKey = env.GEMINI_API_KEY;
  const candidates = buildGeminiCandidateModels(env.GEMINI_MODEL || 'gemini-3.5-flash-lite');

  const parts = isTest
    ? [{ text: 'Reply with OK' }]
    : [{ text: `${systemInstructions}\n\n${promptText || `Document name: ${fileName || 'Document'}`}` }];

  if (!isTest) {
    if (fileBase64 && mimeType) {
      parts.push({ inlineData: { mimeType, data: fileBase64 } });
      if (text && text.trim()) {
        parts.push({ text: `Extracted text reference:\n${text.slice(0, 40000)}` });
      }
    } else {
      parts.push({ text: `Source document content:\n${String(text || '').slice(0, 80000)}` });
    }
  }

  let lastErr = null;
  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig: isTest
            ? { maxOutputTokens: 8 }
            : { temperature: 0.2, responseMimeType: 'application/json' }
        })
      });

      const payload = await res.json().catch(() => ({}));
      if (res.ok) {
        if (isTest) {
          return { data: { status: 'ok' }, provider: 'gemini', model, fallbackUsed: i > 0 };
        }
        const textOut = payload?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!textOut) {
          lastErr = new Error(`Gemini (${model}) returned an empty response.`);
          break;
        }
        return {
          data: JSON.parse(stripJsonFences(textOut)),
          provider: 'gemini',
          model,
          fallbackUsed: i > 0
        };
      }

      const msg = payload?.error?.message || `Gemini API error (${res.status})`;
      lastErr = new Error(msg);

      if (isModelNotFoundOrUnavailable(res.status, msg)) {
        break; // Skip immediately to next model in fallback chain
      }
      if (isTransientOverloadError(res.status, msg)) {
        if (attempt === 0) {
          await sleep(1200);
          continue; // Retry once on same model
        }
        break; // Move to next model in fallback chain
      }
      throw lastErr; // Non-transient auth/bad-request error
    }
  }

  throw lastErr || new Error('All Gemini models are currently busy.');
}

async function runOpenAICompatible({ providerName, apiKey, envModel, systemInstructions, promptText, text, fileBase64, mimeType, fileName, isTest }) {
  const cfg = OPENAI_COMPAT_CFG[providerName];
  const model = (envModel || cfg.defaultModel).trim();

  if (isTest) {
    const res = await fetch(cfg.modelsUrl, {
      headers: { Authorization: `Bearer ${apiKey}` }
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(payload?.error?.message || `${cfg.label} API error (${res.status})`);
    }
    return { data: { status: 'ok' }, provider: providerName, model, fallbackUsed: false };
  }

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
    headers['HTTP-Referer'] = 'https://doc2form.pages.dev';
    headers['X-Title'] = 'Doc2Form';
  }

  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const bodyObj = {
      model,
      temperature: 0.2,
      messages: [
        { role: 'system', content: `${systemInstructions}\n\nReturn ONLY a single valid JSON object.` },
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
      return {
        data: JSON.parse(stripJsonFences(content)),
        provider: providerName,
        model,
        fallbackUsed: false
      };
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

export async function onRequestPost(context) {
  const env = context.env || {};
  let body;
  try {
    body = await context.request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400);
  }

  const availableOrder = [];
  if (env.GEMINI_API_KEY) availableOrder.push('gemini');
  if (env.GROQ_API_KEY) availableOrder.push('groq');
  if (env.OPENROUTER_API_KEY) availableOrder.push('openrouter');
  if (env.OPENAI_API_KEY) availableOrder.push('openai');

  if (availableOrder.length === 0) {
    return jsonResponse(
      { ok: false, error: 'Server AI is not configured on Cloudflare Pages (set GEMINI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY, or OPENAI_API_KEY).' },
      503
    );
  }

  const requested = body?.provider;
  const ordered = requested && availableOrder.includes(requested)
    ? [requested, ...availableOrder.filter((p) => p !== requested)]
    : availableOrder;

  const isTest = body?.action === 'test';
  let lastErr = null;

  for (let idx = 0; idx < ordered.length; idx++) {
    const p = ordered[idx];
    // Skip non-Gemini fallback if there is no text content (e.g., scanned PDF/image with empty text)
    if (!isTest && idx > 0 && p !== 'gemini' && (!body.text || !String(body.text).trim())) {
      continue;
    }

    try {
      let result;
      if (p === 'gemini') {
        result = await runGeminiWithFallback({ env, ...body, isTest });
      } else {
        const keyMap = {
          groq: env.GROQ_API_KEY,
          openrouter: env.OPENROUTER_API_KEY,
          openai: env.OPENAI_API_KEY
        };
        const modelMap = {
          groq: env.GROQ_MODEL,
          openrouter: env.OPENROUTER_MODEL,
          openai: env.OPENAI_MODEL
        };
        result = await runOpenAICompatible({
          providerName: p,
          apiKey: keyMap[p],
          envModel: modelMap[p],
          ...body,
          isTest
        });
      }
      if (idx > 0) result.fallbackUsed = true;
      return jsonResponse({ ok: true, ...result }, 200);
    } catch (err) {
      lastErr = err;
      if (isTest) {
        return jsonResponse({ ok: false, error: err?.message || 'AI test failed.' }, 502);
      }
    }
  }

  return jsonResponse({ ok: false, error: lastErr?.message || 'All configured AI providers are busy.' }, 502);
}
