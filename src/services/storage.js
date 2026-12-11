const SETTINGS_KEY = 'doc2form_settings_v1';
const DRAFT_KEY = 'doc2form_draft_v1';
const HISTORY_KEY = 'doc2form_history_v1';
const ANSWER_SHEET_KEY = 'doc2form_latest_answer_sheet_v1';
const SESSION_KEY = 'doc2form_google_session_v1';

const DEFAULT_SETTINGS = {
  aiProvider: 'none', // 'none' | 'server' | 'gemini' | 'openai'
  aiApiKey: '',
  aiModel: 'gemini-3.5-flash-lite',
  defaultQuizMode: 'auto', // 'auto' | 'on' | 'off'
  autoOpenForm: true,
  defaultCreateAnswerSheet: true,
  defaultGradeLevel: 'High School',
  defaultDifficulty: 'Medium',
  firebaseConfigOverride: null
};

const MAX_HISTORY = 30;

function readJson(storage, key, fallback) {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJson(storage, key, value) {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    // ignore quota / restricted storage errors
  }
}

export function getSettings() {
  const stored = readJson(typeof localStorage !== 'undefined' ? localStorage : null, SETTINGS_KEY, {});
  const merged = { ...DEFAULT_SETTINGS, ...(stored || {}) };
  if (merged.aiModel === 'gemini-2.5-flash' || merged.aiModel === 'models/gemini-2.5-flash') {
    merged.aiModel = 'gemini-3.5-flash-lite';
    writeJson(typeof localStorage !== 'undefined' ? localStorage : null, SETTINGS_KEY, merged);
  }
  return merged;
}

export function saveSettings(partial) {
  const next = { ...getSettings(), ...(partial || {}) };
  writeJson(typeof localStorage !== 'undefined' ? localStorage : null, SETTINGS_KEY, next);
  return next;
}

export function getGoogleSession() {
  return readJson(typeof sessionStorage !== 'undefined' ? sessionStorage : null, SESSION_KEY, null);
}

export function saveGoogleSession(session) {
  writeJson(typeof sessionStorage !== 'undefined' ? sessionStorage : null, SESSION_KEY, session);
  return session;
}

export function clearGoogleSession() {
  try {
    sessionStorage?.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
}

export function getDraft() {
  return readJson(typeof localStorage !== 'undefined' ? localStorage : null, DRAFT_KEY, null);
}

export function saveDraft(formModel) {
  writeJson(typeof localStorage !== 'undefined' ? localStorage : null, DRAFT_KEY, formModel);
}

export function clearDraft() {
  try {
    localStorage?.removeItem(DRAFT_KEY);
  } catch {
    // ignore
  }
}

export function getHistory() {
  const list = readJson(typeof localStorage !== 'undefined' ? localStorage : null, HISTORY_KEY, []);
  return Array.isArray(list) ? list : [];
}

export function addHistoryEntry(entry) {
  const current = getHistory();
  const next = [entry, ...current.filter((item) => item.formId !== entry.formId)].slice(0, MAX_HISTORY);
  writeJson(typeof localStorage !== 'undefined' ? localStorage : null, HISTORY_KEY, next);
  return next;
}

export function clearHistory() {
  writeJson(typeof localStorage !== 'undefined' ? localStorage : null, HISTORY_KEY, []);
}

export function saveLatestAnswerSheet(formModel) {
  writeJson(typeof localStorage !== 'undefined' ? localStorage : null, ANSWER_SHEET_KEY, formModel);
}

export function getLatestAnswerSheet() {
  return readJson(typeof localStorage !== 'undefined' ? localStorage : null, ANSWER_SHEET_KEY, null);
}
