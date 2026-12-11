import { getValidGoogleToken, AuthError } from './firebaseAuth.js';
import { clearGoogleSession } from './storage.js';

const FORMS_API = 'https://forms.googleapis.com/v1/forms';
const BATCH_CHUNK_SIZE = 40;
const GRADABLE_TYPES = new Set(['RADIO', 'CHECKBOX', 'DROP_DOWN', 'SHORT_TEXT']);
const CHOICE_TYPES = new Set(['RADIO', 'CHECKBOX', 'DROP_DOWN']);

export function sanitizeSingleLine(str) {
  if (typeof str !== 'string') return '';
  return str.replace(/[\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

function deduplicateOptions(options) {
  const seen = new Set();
  const result = [];
  for (const opt of Array.isArray(options) ? options : []) {
    const cleaned = sanitizeSingleLine(String(opt || ''));
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    result.push(cleaned);
  }
  return result.length > 0 ? result : ['Option 1'];
}

function clampScaleBounds(low, high) {
  const safeLow = Number(low) === 0 ? 0 : 1;
  let safeHigh = parseInt(high, 10);
  if (Number.isNaN(safeHigh)) safeHigh = 5;
  safeHigh = Math.max(2, Math.min(10, safeHigh));
  if (safeHigh <= safeLow) safeHigh = Math.max(2, safeLow + 1);
  return { low: safeLow, high: safeHigh };
}

export function buildBatchUpdateRequests(formModel) {
  const title = sanitizeSingleLine(formModel?.title || '') || 'Untitled Form';
  const description = typeof formModel?.description === 'string' ? formModel.description.trim() : '';
  const isQuiz = Boolean(formModel?.isQuiz);

  const infoAndSettingsRequests = [];
  if (description) {
    infoAndSettingsRequests.push({
      updateFormInfo: {
        info: { title, description },
        updateMask: 'title,description'
      }
    });
  }

  if (isQuiz) {
    infoAndSettingsRequests.push({
      updateSettings: {
        settings: { quizSettings: { isQuiz: true } },
        updateMask: 'quizSettings.isQuiz'
      }
    });
  }

  const includedItems = (formModel?.items || []).filter((item) => item && item.included !== false);
  const itemRequests = [];

  includedItems.forEach((rawItem, idx) => {
    const itemTitle = sanitizeSingleLine(rawItem.title || '') || `Question ${idx + 1}`;
    const itemDesc = typeof rawItem.description === 'string' ? rawItem.description.trim() : '';
    const type = rawItem.type || 'SHORT_TEXT';

    if (type === 'PAGE_BREAK') {
      const apiItem = {
        title: itemTitle,
        pageBreakItem: {}
      };
      if (itemDesc) apiItem.description = itemDesc;
      itemRequests.push({
        createItem: {
          item: apiItem,
          location: { index: idx }
        }
      });
      return;
    }

    const question = {
      required: Boolean(rawItem.required)
    };

    let validOptions = null;

    if (type === 'SHORT_TEXT') {
      question.textQuestion = { paragraph: false };
    } else if (type === 'PARAGRAPH') {
      question.textQuestion = { paragraph: true };
    } else if (CHOICE_TYPES.has(type)) {
      validOptions = deduplicateOptions(rawItem.options);
      question.choiceQuestion = {
        type,
        options: validOptions.map((value) => ({ value })),
        shuffle: false
      };
    } else if (type === 'SCALE') {
      const bounds = clampScaleBounds(rawItem.scaleLow, rawItem.scaleHigh);
      question.scaleQuestion = {
        low: bounds.low,
        high: bounds.high
      };
      const lowLabel = sanitizeSingleLine(rawItem.scaleLowLabel || '');
      const highLabel = sanitizeSingleLine(rawItem.scaleHighLabel || '');
      if (lowLabel) question.scaleQuestion.lowLabel = lowLabel;
      if (highLabel) question.scaleQuestion.highLabel = highLabel;
    } else if (type === 'DATE') {
      question.dateQuestion = { includeTime: false, includeYear: true };
    } else if (type === 'TIME') {
      question.timeQuestion = { duration: false };
    } else {
      question.textQuestion = { paragraph: false };
    }

    if (isQuiz && GRADABLE_TYPES.has(type)) {
      const pointValue = Math.max(0, Math.round(Number(rawItem.points ?? 1) || 0));
      const rawAnswers = Array.isArray(rawItem.correctAnswers) ? rawItem.correctAnswers : [];
      let cleanedAnswers = rawAnswers.map((a) => sanitizeSingleLine(String(a || ''))).filter(Boolean);

      if (CHOICE_TYPES.has(type) && validOptions) {
        const optionSet = new Set(validOptions);
        cleanedAnswers = cleanedAnswers.filter((ans) => optionSet.has(ans));
        if (type === 'RADIO' || type === 'DROP_DOWN') {
          cleanedAnswers = cleanedAnswers.slice(0, 1);
        }
      }

      const grading = { pointValue };
      if (cleanedAnswers.length > 0) {
        grading.correctAnswers = {
          answers: cleanedAnswers.map((value) => ({ value }))
        };
      }
      question.grading = grading;
    }

    const apiItem = {
      title: itemTitle,
      questionItem: { question }
    };
    if (itemDesc) apiItem.description = itemDesc;

    itemRequests.push({
      createItem: {
        item: apiItem,
        location: { index: idx }
      }
    });
  });

  return { infoAndSettingsRequests, itemRequests };
}

async function formsFetch(url, bodyObj) {
  const token = getValidGoogleToken();
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(bodyObj)
  });

  if (res.status === 401) {
    clearGoogleSession();
    throw new AuthError('AUTH_EXPIRED', 'Google authorization expired. Click "Sign in with Google" to reconnect.');
  }

  if (!res.ok) {
    let message = `Google Forms API error (${res.status})`;
    try {
      const errJson = await res.json();
      if (errJson?.error?.message) message = errJson.error.message;
    } catch {
      // ignore
    }
    throw new Error(message);
  }

  return res.json();
}

export async function createGoogleForm(formModel) {
  const title = sanitizeSingleLine(formModel?.title || '') || 'Untitled Form';
  const { infoAndSettingsRequests, itemRequests } = buildBatchUpdateRequests(formModel);

  const created = await formsFetch(FORMS_API, {
    info: {
      title,
      documentTitle: title
    }
  });

  const formId = created.formId;
  const batchUrl = `${FORMS_API}/${encodeURIComponent(formId)}:batchUpdate`;

  if (infoAndSettingsRequests.length > 0) {
    await formsFetch(batchUrl, { requests: infoAndSettingsRequests });
  }

  for (let i = 0; i < itemRequests.length; i += BATCH_CHUNK_SIZE) {
    const chunk = itemRequests.slice(i, i + BATCH_CHUNK_SIZE);
    await formsFetch(batchUrl, { requests: chunk });
  }

  return {
    formId,
    title,
    editUrl: `https://docs.google.com/forms/d/${formId}/edit`,
    responderUri: created.responderUri || `https://docs.google.com/forms/d/${formId}/viewform`,
    itemCount: itemRequests.length
  };
}
