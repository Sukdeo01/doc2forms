import {
  getSettings,
  saveSettings,
  getGoogleSession,
  getDraft,
  saveDraft,
  clearDraft,
  getHistory,
  addHistoryEntry,
  clearHistory,
  saveLatestAnswerSheet
} from './services/storage.js';
import {
  parseFirebaseConfigInput,
  resolveFirebaseConfig,
  initFirebaseAuth,
  signInWithGoogleFirebase,
  signOutFirebase,
  AuthError
} from './services/firebaseAuth.js';
import {
  listDriveFiles,
  uploadFileToDrive,
  GOOGLE_DOC_MIME
} from './services/googleDrive.js';
import { createGoogleForm } from './services/googleForms.js';
import { createTeacherAnswerSheetGoogleDoc } from './services/answerSheet.js';
import { generateAppsScript } from './services/appsScriptGen.js';
import { parseLocalFile, parseDriveFile, parseRawText, extractReferenceText } from './parsers/index.js';
import {
  resolveEffectiveAIProvider,
  testAIConnection,
  fetchAvailableGeminiModels,
  PROVIDER_DEFAULTS
} from './parsers/aiParser.js';

const QUESTION_TYPES = [
  { value: 'SHORT_TEXT', label: 'Short Answer' },
  { value: 'PARAGRAPH', label: 'Paragraph' },
  { value: 'RADIO', label: 'Multiple Choice' },
  { value: 'CHECKBOX', label: 'Checkboxes' },
  { value: 'DROP_DOWN', label: 'Dropdown' },
  { value: 'SCALE', label: 'Linear Scale' },
  { value: 'DATE', label: 'Date' },
  { value: 'TIME', label: 'Time' },
  { value: 'PAGE_BREAK', label: 'Section Header' }
];

const CHOICE_TYPES = new Set(['RADIO', 'CHECKBOX', 'DROP_DOWN']);

const state = {
  activeView: 'workspace',
  activeSubtab: 'upload',
  taskMode: 'extract',
  parserMode: 'offline',
  styleReference: null,
  serverConfig: { firebase: null, serverAI: { available: false, provider: 'none', model: '' } },
  firebaseResolved: { config: null, source: 'none' },
  firebaseUser: null,
  settings: null,
  formModel: null,
  lastRawText: '',
  history: [],
  driveFilter: 'all',
  driveQuery: '',
  driveNextPageToken: '',
  driveFiles: [],
  createdFormResult: null
};

const $ = (id) => document.getElementById(id);

let bannerTimer = null;
function showBanner(message, type = 'info', autoHideMs = 6500) {
  const el = $('global-banner');
  el.textContent = message;
  el.className = `banner ${type}`;
  el.classList.remove('hidden');
  if (bannerTimer) clearTimeout(bannerTimer);
  if (autoHideMs > 0) {
    bannerTimer = setTimeout(() => el.classList.add('hidden'), autoHideMs);
  }
}

function hideBanner() {
  $('global-banner').classList.add('hidden');
}

function setLoading(isLoading, text = 'Working...') {
  const bar = $('loading-bar');
  if (isLoading) {
    $('loading-text').textContent = text;
    bar.classList.remove('hidden');
  } else {
    bar.classList.add('hidden');
  }
}

function switchView(viewName) {
  state.activeView = viewName;
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });
  document.querySelectorAll('.view-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `view-${viewName}`);
  });
}

function switchSubtab(subtabName) {
  state.activeSubtab = subtabName;
  document.querySelectorAll('.sub-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.subtab === subtabName);
  });
  document.querySelectorAll('.subtab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `subtab-${subtabName}`);
  });

  if (subtabName === 'drive' && hasActiveDriveSession() && state.driveFiles.length === 0) {
    loadDriveFiles(true);
  }
}

function hasActiveDriveSession() {
  const session = getGoogleSession();
  return Boolean(session?.accessToken && Date.now() < (session.expiresAt || 0) - 60000);
}

function setTaskMode(taskMode) {
  state.taskMode = taskMode === 'generate' ? 'generate' : 'extract';
  $('task-btn-extract').classList.toggle('active', state.taskMode === 'extract');
  $('task-btn-generate').classList.toggle('active', state.taskMode === 'generate');
  $('generator-config-card').classList.toggle('hidden', state.taskMode !== 'generate');

  const parseBtn = $('btn-parse-text');
  if (parseBtn) {
    parseBtn.textContent = state.taskMode === 'generate'
      ? 'Generate Questions from Text →'
      : 'Extract Questions →';
  }
}

function getGeneratorConfig() {
  return {
    multipleChoice: Math.max(0, parseInt($('gen-mc-count').value, 10) || 0),
    shortAnswer: Math.max(0, parseInt($('gen-sa-count').value, 10) || 0),
    longAnswer: Math.max(0, parseInt($('gen-la-count').value, 10) || 0),
    checkbox: Math.max(0, parseInt($('gen-cb-count').value, 10) || 0),
    trueFalse: Math.max(0, parseInt($('gen-tf-count').value, 10) || 0),
    gradeLevel: $('gen-grade-level').value,
    difficulty: $('gen-difficulty').value,
    customInstructions: $('gen-instructions').value.trim()
  };
}

function updateGeneratorTotalPill() {
  const cfg = getGeneratorConfig();
  const total = cfg.multipleChoice + cfg.shortAnswer + cfg.longAnswer + cfg.checkbox + cfg.trueFalse;
  $('gen-total-pill').textContent = `${total} question${total === 1 ? '' : 's'}`;
}

function getTeacherImportOptions() {
  const createAnswerSheet = $('opt-create-answer-sheet').checked;
  const keepStudentFormAnswerFree = createAnswerSheet && $('opt-student-answer-free').checked;
  return {
    taskMode: state.taskMode,
    generatorConfig: getGeneratorConfig(),
    styleReference: state.styleReference,
    createAnswerSheet,
    keepStudentFormAnswerFree,
    settings: state.settings,
    serverAI: state.serverConfig?.serverAI,
    onStatus: (msg) => setLoading(true, msg)
  };
}

function updateStyleReferenceUI() {
  const hasRef = Boolean(state.styleReference?.text);
  $('style-ref-badge').classList.toggle('hidden', !hasRef);
  $('btn-clear-style-ref').classList.toggle('hidden', !hasRef);
  const nameEl = $('style-ref-filename');
  if (hasRef) {
    nameEl.textContent = `Matching style & format from: ${state.styleReference.name}`;
    nameEl.classList.remove('hidden');
  } else {
    nameEl.textContent = '';
    nameEl.classList.add('hidden');
  }
}

function setParserMode(mode) {
  const resolvedAI = resolveEffectiveAIProvider(state.settings, state.serverConfig?.serverAI);
  if (mode === 'ai' && !resolvedAI) {
    showBanner('Configure Cloudflare Server AI or add a Gemini/OpenAI API key in Settings to use AI Mode.', 'warning');
    switchView('settings');
    return;
  }
  state.parserMode = mode;
  $('mode-btn-offline').classList.toggle('active', mode === 'offline');
  $('mode-btn-ai').classList.toggle('active', mode === 'ai');
  updateHeaderPills();
}

function updateHeaderPills() {
  const modePill = $('parser-mode-pill');
  const resolvedAI = resolveEffectiveAIProvider(state.settings, state.serverConfig?.serverAI);
  if (state.parserMode === 'ai' && resolvedAI) {
    const label = PROVIDER_DEFAULTS[resolvedAI.provider]?.label || resolvedAI.provider;
    modePill.textContent = resolvedAI.kind === 'server' ? `Cloud ${label}` : `${label} AI`;
  } else {
    modePill.textContent = 'Offline';
  }
}

function updateAuthUI() {
  updateHeaderPills();
  const active = hasActiveDriveSession();
  const session = getGoogleSession();

  $('btn-google-signin').classList.toggle('hidden', active);
  $('user-chip').classList.toggle('hidden', !active);

  if (active && session) {
    $('user-email').textContent = session.email || session.displayName || 'Google Connected';
    const avatar = $('user-avatar');
    if (session.photoURL) {
      avatar.src = session.photoURL;
      avatar.classList.remove('hidden');
    } else {
      avatar.classList.add('hidden');
    }
  } else {
    $('btn-google-signin-label').textContent = state.firebaseUser
      ? 'Reconnect Google Drive'
      : 'Sign in with Google';
  }

  $('drive-auth-cta').classList.toggle('hidden', active);
  $('drive-browser').classList.toggle('hidden', !active);

  if (!active && !state.firebaseResolved.config) {
    $('drive-cta-desc').textContent = 'Set up Firebase Google Sign-In in Settings (one time) to unlock 1-click Google Drive browsing & saving.';
  } else if (!active && state.firebaseUser) {
    $('drive-cta-desc').textContent = `Signed in as ${state.firebaseUser.email || 'Google user'}. Click "Sign in with Google" to refresh your Drive & Forms token.`;
  } else {
    $('drive-cta-desc').textContent = 'Sign in with your Google account to browse Drive Docs, PDFs, and Word files, and save Google Forms directly to Drive.';
  }
}

function updateReviewBadge() {
  const included = (state.formModel?.items || []).filter((i) => i.included !== false && i.type !== 'PAGE_BREAK');
  $('review-count-badge').textContent = String(included.length);
  const totalPts = included.reduce((sum, i) => sum + Math.max(0, Math.round(Number(i.points ?? 1) || 0)), 0);
  const ptsPill = $('review-points-pill');
  if (ptsPill) {
    ptsPill.textContent = `${included.length} Qs · ${totalPts} pts`;
  }
}

function updateCreateButtonLabel() {
  const btn = $('btn-create-form');
  if (!btn) return;
  btn.textContent = state.formModel?.createAnswerSheet
    ? 'Create Form + Answer Sheet'
    : 'Create Google Form';
}

function persistDraft() {
  if (state.formModel) {
    saveDraft(state.formModel);
  } else {
    clearDraft();
  }
}

function applyParsedResult({ form, rawText = '', warnings = [] }) {
  state.formModel = form;
  state.lastRawText = rawText;
  state.createdFormResult = null;
  persistDraft();
  renderReviewWorkspace();

  if (warnings && warnings.length > 0) {
    showBanner(warnings[0], 'warning', 9000);
  } else {
    const qCount = form.items.filter((i) => i.type !== 'PAGE_BREAK').length;
    const verb = state.taskMode === 'generate' ? 'Generated' : 'Extracted';
    showBanner(`${verb} ${qCount} question${qCount === 1 ? '' : 's'} for "${form.title}".`, 'success', 4500);
  }
}

function renderReviewWorkspace() {
  updateReviewBadge();
  updateCreateButtonLabel();

  const hasModel = Boolean(state.formModel);
  $('review-empty').classList.toggle('hidden', hasModel);
  $('review-workspace').classList.toggle('hidden', !hasModel);

  if (!hasModel) return;

  const form = state.formModel;
  $('form-title-input').value = form.title || '';
  $('form-desc-input').value = form.description || '';
  $('form-quiz-toggle').checked = Boolean(form.isQuiz);
  $('form-answer-sheet-toggle').checked = Boolean(form.createAnswerSheet);

  const parserLabel = PROVIDER_DEFAULTS[form.parserUsed]?.label
    ? `${PROVIDER_DEFAULTS[form.parserUsed].label} AI`
    : 'Offline';
  $('parser-source-tag').textContent = `${parserLabel}${form.sourceName ? ` · ${form.sourceName}` : ''}`;

  const canAiReparse = Boolean(state.lastRawText && resolveEffectiveAIProvider(state.settings, state.serverConfig?.serverAI));
  $('btn-reparse-ai').classList.toggle('hidden', !canAiReparse);

  const successCard = $('form-success-card');
  if (state.createdFormResult) {
    successCard.classList.remove('hidden');
    $('form-success-meta').textContent = `"${state.createdFormResult.title}" (${state.createdFormResult.itemCount} items)`;
    $('link-form-edit').href = state.createdFormResult.editUrl;
    $('link-form-live').href = state.createdFormResult.responderUri;

    const gdocLink = $('link-answer-sheet-gdoc');
    const viewSheetBtn = $('btn-success-view-sheet');
    if (state.createdFormResult.answerSheetUrl) {
      gdocLink.href = state.createdFormResult.answerSheetUrl;
      gdocLink.classList.remove('hidden');
    } else {
      gdocLink.classList.add('hidden');
    }
    viewSheetBtn.classList.toggle('hidden', !form.createAnswerSheet);
  } else {
    successCard.classList.add('hidden');
  }

  const container = $('questions-container');
  container.textContent = '';

  let questionCounter = 0;
  form.items.forEach((item, index) => {
    const card = document.createElement('div');
    const isSection = item.type === 'PAGE_BREAK';
    card.className = `q-card${item.included === false ? ' excluded' : ''}${isSection ? ' is-section' : ''}`;

    const header = document.createElement('div');
    header.className = 'q-card-header';

    const left = document.createElement('div');
    left.className = 'q-card-left';

    const includeCb = document.createElement('input');
    includeCb.type = 'checkbox';
    includeCb.checked = item.included !== false;
    includeCb.title = 'Include in Google Form';
    includeCb.addEventListener('change', () => {
      item.included = includeCb.checked;
      card.classList.toggle('excluded', !item.included);
      updateReviewBadge();
      persistDraft();
    });

    const numBadge = document.createElement('span');
    numBadge.className = 'q-num';
    if (isSection) {
      numBadge.textContent = 'SEC';
    } else {
      questionCounter++;
      numBadge.textContent = `Q${questionCounter}`;
    }

    const typeSelect = document.createElement('select');
    typeSelect.className = 'select q-type-select';
    QUESTION_TYPES.forEach((opt) => {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      if (item.type === opt.value) o.selected = true;
      typeSelect.appendChild(o);
    });
    typeSelect.addEventListener('change', () => {
      item.type = typeSelect.value;
      if (CHOICE_TYPES.has(item.type) && (!item.options || item.options.length === 0)) {
        item.options = ['Option 1', 'Option 2'];
      }
      persistDraft();
      renderReviewWorkspace();
    });

    left.append(includeCb, numBadge, typeSelect);

    const controls = document.createElement('div');
    controls.className = 'q-card-controls';

    const btnUp = document.createElement('button');
    btnUp.type = 'button';
    btnUp.className = 'btn btn-ghost btn-xs';
    btnUp.textContent = '↑';
    btnUp.disabled = index === 0;
    btnUp.addEventListener('click', () => {
      if (index > 0) {
        [form.items[index - 1], form.items[index]] = [form.items[index], form.items[index - 1]];
        persistDraft();
        renderReviewWorkspace();
      }
    });

    const btnDown = document.createElement('button');
    btnDown.type = 'button';
    btnDown.className = 'btn btn-ghost btn-xs';
    btnDown.textContent = '↓';
    btnDown.disabled = index === form.items.length - 1;
    btnDown.addEventListener('click', () => {
      if (index < form.items.length - 1) {
        [form.items[index + 1], form.items[index]] = [form.items[index], form.items[index + 1]];
        persistDraft();
        renderReviewWorkspace();
      }
    });

    const btnDel = document.createElement('button');
    btnDel.type = 'button';
    btnDel.className = 'btn btn-ghost btn-xs danger-text';
    btnDel.textContent = '✕';
    btnDel.addEventListener('click', () => {
      form.items.splice(index, 1);
      persistDraft();
      renderReviewWorkspace();
    });

    controls.append(btnUp, btnDown, btnDel);
    header.append(left, controls);
    card.appendChild(header);

    const titleInput = document.createElement('input');
    titleInput.type = 'text';
    titleInput.className = 'input q-title-input';
    titleInput.placeholder = isSection ? 'Section Title' : 'Question text';
    titleInput.value = item.title || '';
    titleInput.addEventListener('input', () => {
      item.title = titleInput.value;
      persistDraft();
    });
    card.appendChild(titleInput);

    const descInput = document.createElement('input');
    descInput.type = 'text';
    descInput.className = 'input q-desc-input';
    descInput.placeholder = 'Optional helper text / instructions';
    descInput.value = item.description || '';
    descInput.addEventListener('input', () => {
      item.description = descInput.value;
      persistDraft();
    });
    card.appendChild(descInput);

    if (CHOICE_TYPES.has(item.type)) {
      const optsBox = document.createElement('div');
      optsBox.className = 'q-options-box';
      const opts = Array.isArray(item.options) ? item.options : [];
      const correctSet = new Set(item.correctAnswers || []);

      opts.forEach((optText, optIdx) => {
        const row = document.createElement('div');
        row.className = 'q-option-row';

        if (form.isQuiz || form.createAnswerSheet) {
          const correctInput = document.createElement('input');
          correctInput.className = 'q-correct-toggle';
          correctInput.type = item.type === 'CHECKBOX' ? 'checkbox' : 'radio';
          correctInput.name = `correct_${item.id}`;
          correctInput.checked = correctSet.has(optText);
          correctInput.title = 'Mark as correct answer';
          correctInput.addEventListener('change', () => {
            if (item.type === 'CHECKBOX') {
              const set = new Set(item.correctAnswers || []);
              if (correctInput.checked) set.add(optInput.value);
              else set.delete(optInput.value);
              item.correctAnswers = [...set];
            } else {
              item.correctAnswers = correctInput.checked ? [optInput.value] : [];
            }
            persistDraft();
          });
          row.appendChild(correctInput);
        }

        const optInput = document.createElement('input');
        optInput.type = 'text';
        optInput.className = 'input';
        optInput.value = optText;
        optInput.placeholder = `Option ${optIdx + 1}`;
        optInput.addEventListener('input', () => {
          const prevVal = item.options[optIdx];
          item.options[optIdx] = optInput.value;
          if (Array.isArray(item.correctAnswers)) {
            item.correctAnswers = item.correctAnswers.map((a) => (a === prevVal ? optInput.value : a));
          }
          persistDraft();
        });

        const rmBtn = document.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = 'btn btn-ghost btn-xs';
        rmBtn.textContent = '✕';
        rmBtn.addEventListener('click', () => {
          const removed = item.options[optIdx];
          item.options.splice(optIdx, 1);
          item.correctAnswers = (item.correctAnswers || []).filter((a) => a !== removed);
          persistDraft();
          renderReviewWorkspace();
        });

        row.append(optInput, rmBtn);
        optsBox.appendChild(row);
      });

      const addOptBtn = document.createElement('button');
      addOptBtn.type = 'button';
      addOptBtn.className = 'btn btn-ghost btn-xs';
      addOptBtn.textContent = '+ Add Option';
      addOptBtn.addEventListener('click', () => {
        if (!Array.isArray(item.options)) item.options = [];
        item.options.push(`Option ${item.options.length + 1}`);
        persistDraft();
        renderReviewWorkspace();
      });

      optsBox.appendChild(addOptBtn);
      card.appendChild(optsBox);
    }

    if (item.type === 'SCALE') {
      const scaleBox = document.createElement('div');
      scaleBox.className = 'q-scale-box';

      const boundsRow = document.createElement('div');
      boundsRow.className = 'q-scale-row';

      const lowSel = document.createElement('select');
      lowSel.className = 'select';
      [0, 1].forEach((val) => {
        const o = document.createElement('option');
        o.value = String(val);
        o.textContent = `Low: ${val}`;
        if ((Number(item.scaleLow) === 0 ? 0 : 1) === val) o.selected = true;
        lowSel.appendChild(o);
      });
      lowSel.addEventListener('change', () => {
        item.scaleLow = Number(lowSel.value);
        persistDraft();
      });

      const highSel = document.createElement('select');
      highSel.className = 'select';
      for (let v = 2; v <= 10; v++) {
        const o = document.createElement('option');
        o.value = String(v);
        o.textContent = `High: ${v}`;
        if ((parseInt(item.scaleHigh, 10) || 5) === v) o.selected = true;
        highSel.appendChild(o);
      }
      highSel.addEventListener('change', () => {
        item.scaleHigh = Number(highSel.value);
        persistDraft();
      });

      boundsRow.append(lowSel, highSel);

      const labelsRow = document.createElement('div');
      labelsRow.className = 'q-scale-row';

      const lowLabelIn = document.createElement('input');
      lowLabelIn.type = 'text';
      lowLabelIn.className = 'input';
      lowLabelIn.placeholder = 'Low label (optional)';
      lowLabelIn.value = item.scaleLowLabel || '';
      lowLabelIn.addEventListener('input', () => {
        item.scaleLowLabel = lowLabelIn.value;
        persistDraft();
      });

      const highLabelIn = document.createElement('input');
      highLabelIn.type = 'text';
      highLabelIn.className = 'input';
      highLabelIn.placeholder = 'High label (optional)';
      highLabelIn.value = item.scaleHighLabel || '';
      highLabelIn.addEventListener('input', () => {
        item.scaleHighLabel = highLabelIn.value;
        persistDraft();
      });

      labelsRow.append(lowLabelIn, highLabelIn);
      scaleBox.append(boundsRow, labelsRow);
      card.appendChild(scaleBox);
    }

    if ((form.isQuiz || form.createAnswerSheet) && item.type === 'SHORT_TEXT') {
      const ansIn = document.createElement('input');
      ansIn.type = 'text';
      ansIn.className = 'input q-desc-input';
      ansIn.placeholder = 'Expected answer(s), comma-separated (optional)';
      ansIn.value = (item.correctAnswers || []).join(', ');
      ansIn.addEventListener('input', () => {
        item.correctAnswers = ansIn.value.split(',').map((s) => s.trim()).filter(Boolean);
        persistDraft();
      });
      card.appendChild(ansIn);
    }

    if (!isSection && (form.isQuiz || form.createAnswerSheet || item.explanation)) {
      const expIn = document.createElement('textarea');
      expIn.rows = 2;
      expIn.className = 'textarea q-explanation-input';
      expIn.placeholder = item.type === 'PARAGRAPH'
        ? 'Teacher Model Answer & Grading Rubric (for Answer Sheet)...'
        : 'Teacher Explanation / Rationale (for Answer Sheet)...';
      expIn.value = item.explanation || '';
      expIn.addEventListener('input', () => {
        item.explanation = expIn.value;
        persistDraft();
      });
      card.appendChild(expIn);
    }

    if (!isSection) {
      const footer = document.createElement('div');
      footer.className = 'q-card-footer';

      const reqLabel = document.createElement('label');
      reqLabel.className = 'toggle-label';
      const reqCb = document.createElement('input');
      reqCb.type = 'checkbox';
      reqCb.checked = Boolean(item.required);
      reqCb.addEventListener('change', () => {
        item.required = reqCb.checked;
        persistDraft();
      });
      const reqSpan = document.createElement('span');
      reqSpan.textContent = 'Required';
      reqLabel.append(reqCb, reqSpan);
      footer.appendChild(reqLabel);

      if ((form.isQuiz || form.createAnswerSheet) && (CHOICE_TYPES.has(item.type) || item.type === 'SHORT_TEXT' || item.type === 'PARAGRAPH')) {
        const ptsWrap = document.createElement('label');
        ptsWrap.className = 'q-points-wrap';
        const ptsText = document.createElement('span');
        ptsText.textContent = 'Points:';
        const ptsIn = document.createElement('input');
        ptsIn.type = 'number';
        ptsIn.min = '0';
        ptsIn.max = '100';
        ptsIn.className = 'input q-points-input';
        ptsIn.value = String(item.points ?? 1);
        ptsIn.addEventListener('input', () => {
          item.points = Math.max(0, parseInt(ptsIn.value, 10) || 0);
          updateReviewBadge();
          persistDraft();
        });
        ptsWrap.append(ptsText, ptsIn);
        footer.appendChild(ptsWrap);
      }

      card.appendChild(footer);
    }

    container.appendChild(card);
  });
}

function renderHistory() {
  const list = $('history-list');
  list.textContent = '';

  if (!state.history.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-card';
    empty.innerHTML = '<div class="empty-icon">🕘</div><h3>No Forms Created Yet</h3><p>Google Forms you create will appear here for quick access.</p>';
    list.appendChild(empty);
    return;
  }

  state.history.forEach((entry) => {
    const card = document.createElement('div');
    card.className = 'history-item';

    const title = document.createElement('div');
    title.className = 'history-title';
    title.textContent = entry.title || 'Untitled Form';

    const meta = document.createElement('div');
    meta.className = 'history-meta';
    const dateStr = entry.createdAt ? new Date(entry.createdAt).toLocaleString() : '';
    meta.textContent = `${entry.itemCount || 0} items · ${dateStr}`;

    const links = document.createElement('div');
    links.className = 'history-links';

    const editLink = document.createElement('a');
    editLink.href = entry.editUrl;
    editLink.target = '_blank';
    editLink.rel = 'noopener';
    editLink.className = 'btn btn-primary btn-xs';
    editLink.textContent = 'Open Editor';

    const liveLink = document.createElement('a');
    liveLink.href = entry.responderUri;
    liveLink.target = '_blank';
    liveLink.rel = 'noopener';
    liveLink.className = 'btn btn-secondary btn-xs';
    liveLink.textContent = 'Live Form';

    links.append(editLink, liveLink);
    if (entry.answerSheetUrl) {
      const keyLink = document.createElement('a');
      keyLink.href = entry.answerSheetUrl;
      keyLink.target = '_blank';
      keyLink.rel = 'noopener';
      keyLink.className = 'btn btn-secondary btn-xs';
      keyLink.textContent = 'Teacher Key Doc';
      links.appendChild(keyLink);
    }

    card.append(title, meta, links);
    list.appendChild(card);
  });
}

async function handleSignInFlow() {
  if (!state.firebaseResolved.config) {
    showBanner('Configure Firebase Web App settings first (one-time setup) to enable Sign in with Google.', 'warning', 9000);
    switchView('settings');
    return;
  }

  setLoading(true, 'Signing in with Google via Firebase...');
  try {
    const session = await signInWithGoogleFirebase({
      loginHint: state.firebaseUser?.email || ''
    });
    updateAuthUI();
    showBanner(`Signed in as ${session.email || session.displayName || 'Google user'}.`, 'success', 4000);
    if (state.activeSubtab === 'drive') {
      await loadDriveFiles(true);
    }
  } catch (err) {
    showBanner(err.message || 'Google sign-in failed.', 'error', 9000);
  } finally {
    setLoading(false);
  }
}

async function handleSignOutFlow() {
  await signOutFirebase();
  state.driveFiles = [];
  updateAuthUI();
  renderDriveFileList();
  showBanner('Signed out of Google.', 'info', 3000);
}

function getDriveIconForMime(mimeType) {
  if (mimeType === GOOGLE_DOC_MIME) return '📘';
  if (mimeType === 'application/pdf') return '📕';
  if (mimeType?.includes('word') || mimeType?.includes('document')) return '📝';
  return '📄';
}

function formatBytes(sizeStr) {
  const bytes = Number(sizeStr);
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderDriveFileList() {
  const list = $('drive-file-list');
  list.textContent = '';

  if (!state.driveFiles.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-card';
    empty.innerHTML = '<p>No matching documents found in Google Drive.</p>';
    list.appendChild(empty);
    $('btn-drive-more').classList.add('hidden');
    return;
  }

  state.driveFiles.forEach((file) => {
    const row = document.createElement('div');
    row.className = 'file-item';

    const left = document.createElement('div');
    left.className = 'file-item-left';

    const icon = document.createElement('span');
    icon.className = 'file-type-icon';
    icon.textContent = getDriveIconForMime(file.mimeType);

    const textWrap = document.createElement('div');
    textWrap.style.minWidth = '0';

    const nameEl = document.createElement('div');
    nameEl.className = 'file-item-name';
    nameEl.textContent = file.name;

    const metaEl = document.createElement('div');
    metaEl.className = 'file-item-meta';
    const dateStr = file.modifiedTime ? new Date(file.modifiedTime).toLocaleDateString() : '';
    const sizeStr = formatBytes(file.size);
    metaEl.textContent = [dateStr, sizeStr].filter(Boolean).join(' · ');

    textWrap.append(nameEl, metaEl);
    left.append(icon, textWrap);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-secondary btn-xs';
    btn.textContent = state.taskMode === 'generate' ? 'Generate' : 'Convert';

    row.append(left, btn);
    row.addEventListener('click', () => importDriveFileMeta(file));
    list.appendChild(row);
  });

  $('btn-drive-more').classList.toggle('hidden', !state.driveNextPageToken);
}

async function loadDriveFiles(reset = true) {
  if (!hasActiveDriveSession()) return;
  if (reset) {
    state.driveNextPageToken = '';
    state.driveFiles = [];
  }
  setLoading(true, 'Loading Google Drive files...');
  try {
    const data = await listDriveFiles({
      query: state.driveQuery,
      filter: state.driveFilter,
      pageToken: reset ? '' : state.driveNextPageToken
    });
    const incoming = Array.isArray(data.files) ? data.files : [];
    state.driveFiles = reset ? incoming : [...state.driveFiles, ...incoming];
    state.driveNextPageToken = data.nextPageToken || '';
    renderDriveFileList();
  } catch (err) {
    if (err instanceof AuthError) updateAuthUI();
    showBanner(err.message || 'Failed to load Google Drive files.', 'error');
  } finally {
    setLoading(false);
  }
}

async function importDriveFileMeta(fileMeta) {
  hideBanner();
  setLoading(true, `Importing "${fileMeta.name}" from Google Drive...`);
  try {
    const result = await parseDriveFile(fileMeta, {
      mode: state.parserMode,
      ...getTeacherImportOptions()
    });
    applyParsedResult(result);
  } catch (err) {
    if (err instanceof AuthError) updateAuthUI();
    showBanner(err.message || 'Failed to process Drive document.', 'error', 9000);
  } finally {
    setLoading(false);
  }
}

async function handleLocalFile(file) {
  if (!file) return;
  hideBanner();

  const saveToDrive = $('opt-save-to-drive').checked;
  const convertDocViaDrive = $('opt-convert-doc-drive').checked;

  if ((saveToDrive || convertDocViaDrive) && !hasActiveDriveSession()) {
    showBanner('Click "Sign in with Google" first to upload or convert via Google Drive.', 'warning');
    return;
  }

  setLoading(true, state.taskMode === 'generate' ? `Generating questions from "${file.name}"...` : `Reading "${file.name}"...`);
  try {
    if (saveToDrive) {
      await uploadFileToDrive(file, { convertToGoogleDoc: false });
    }
    const result = await parseLocalFile(file, {
      mode: state.parserMode,
      useDriveForDoc: convertDocViaDrive,
      ...getTeacherImportOptions()
    });
    applyParsedResult(result);
  } catch (err) {
    showBanner(err.message || 'Failed to process document.', 'error', 9000);
  } finally {
    setLoading(false);
  }
}

async function handleCreateGoogleForm() {
  if (!state.formModel) return;
  const included = (state.formModel.items || []).filter((i) => i.included !== false);
  if (included.length === 0) {
    showBanner('Select or add at least one question before creating a Google Form.', 'warning');
    return;
  }

  if (!hasActiveDriveSession()) {
    showBanner(
      'Click "Sign in with Google" in the top bar to save directly to Drive, or use "Apps Script" for zero-setup creation.',
      'warning',
      9000
    );
    return;
  }

  setLoading(true, state.formModel.createAnswerSheet ? 'Creating Google Form & Teacher Answer Sheet...' : 'Creating Google Form...');
  try {
    const res = await createGoogleForm(state.formModel);
    let answerSheetUrl = '';
    let answerSheetWarning = '';

    if (state.formModel.createAnswerSheet) {
      saveLatestAnswerSheet(state.formModel);
      try {
        const sheetDoc = await createTeacherAnswerSheetGoogleDoc(state.formModel);
        answerSheetUrl = sheetDoc.editUrl;
      } catch (sheetErr) {
        answerSheetWarning = sheetErr?.message || 'Could not save Answer Sheet Google Doc; use "Print / PDF Answer Sheet" instead.';
      }
    }

    state.createdFormResult = { ...res, answerSheetUrl };
    state.history = addHistoryEntry({
      formId: res.formId,
      title: res.title,
      editUrl: res.editUrl,
      responderUri: res.responderUri,
      answerSheetUrl,
      itemCount: res.itemCount,
      createdAt: Date.now()
    });

    renderHistory();
    renderReviewWorkspace();

    if (answerSheetWarning) {
      showBanner(`Form created! Note: ${answerSheetWarning}`, 'warning', 8000);
    } else if (answerSheetUrl) {
      showBanner(`Google Form & Teacher Answer Sheet Doc saved to your Drive!`, 'success', 6000);
    } else {
      showBanner(`Google Form "${res.title}" saved to your Drive!`, 'success', 6000);
    }

    if (state.settings?.autoOpenForm) {
      window.open(res.editUrl, '_blank', 'noopener');
      if (answerSheetUrl) {
        window.open(answerSheetUrl, '_blank', 'noopener');
      }
    }
  } catch (err) {
    if (err instanceof AuthError) updateAuthUI();
    showBanner(err.message || 'Failed to create Google Form.', 'error', 9000);
  } finally {
    setLoading(false);
  }
}

function openAnswerSheetViewer() {
  if (!state.formModel) return;
  saveLatestAnswerSheet(state.formModel);
  window.open('src/answersheet/answersheet.html', '_blank', 'noopener');
}

function openAppsScriptModal() {
  if (!state.formModel) return;
  $('apps-script-code').value = generateAppsScript(state.formModel);
  $('apps-script-modal').classList.remove('hidden');
}

function exportFormAsJson() {
  if (!state.formModel) return;
  const json = JSON.stringify(state.formModel, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const safeName = (state.formModel.title || 'doc2form').replace(/[^a-z0-9_-]+/gi, '_').toLowerCase();
  a.href = url;
  a.download = `${safeName}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function loadSampleQuiz() {
  setTaskMode('extract');
  setLoading(true, 'Loading sample quiz...');
  try {
    const res = await fetch('samples/sample-quiz.txt');
    const text = await res.text();
    const parsed = await parseRawText(text, {
      title: 'Sample Science & Feedback Quiz',
      mode: state.parserMode,
      ...getTeacherImportOptions()
    });
    applyParsedResult(parsed);
  } catch (err) {
    showBanner(err.message || 'Failed to load sample quiz.', 'error');
  } finally {
    setLoading(false);
  }
}

async function loadSampleStudyGuide() {
  setTaskMode('generate');
  setLoading(true, 'Generating assessment from sample study guide...');
  try {
    const res = await fetch('samples/sample-study-guide.txt');
    const text = await res.text();
    const parsed = await parseRawText(text, {
      title: 'Cellular Respiration Study Guide Assessment',
      mode: state.parserMode,
      ...getTeacherImportOptions()
    });
    applyParsedResult(parsed);
  } catch (err) {
    showBanner(err.message || 'Failed to generate from sample study guide.', 'error');
  } finally {
    setLoading(false);
  }
}

async function fetchServerConfig() {
  try {
    const res = await fetch('/api/config', { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      if (data && typeof data === 'object') {
        state.serverConfig = data;
      }
    }
  } catch {
    // Running statically or locally without Cloudflare Functions
  }
}

async function refreshFirebaseInitialization() {
  state.firebaseResolved = resolveFirebaseConfig(state.serverConfig, state.settings);
  const badge = $('firebase-status-badge');
  if (state.firebaseResolved.source === 'local') {
    badge.textContent = 'Configured (Browser)';
  } else if (state.firebaseResolved.source === 'cloudflare') {
    badge.textContent = 'Configured (Cloudflare)';
  } else if (state.firebaseResolved.source === 'config.js') {
    badge.textContent = 'Configured (config.js)';
  } else {
    badge.textContent = 'Not Configured';
  }

  try {
    await initFirebaseAuth(state.firebaseResolved.config, (user) => {
      state.firebaseUser = user;
      updateAuthUI();
    });
  } catch (err) {
    showBanner(`Firebase initialization warning: ${err.message}`, 'warning', 8000);
  }
  updateAuthUI();
}

function populateSettingsUI() {
  const s = state.settings;
  $('current-hostname-code').textContent = window.location.hostname || 'your-site.pages.dev';

  if (s.firebaseConfigOverride) {
    $('firebase-snippet-input').value = JSON.stringify(s.firebaseConfigOverride, null, 2);
  } else {
    $('firebase-snippet-input').value = '';
  }

  const serverAI = state.serverConfig?.serverAI;
  $('server-ai-badge').textContent = serverAI?.available
    ? `Active (${(serverAI.providers || [serverAI.provider]).join(', ')})`
    : 'Not Set on Server';

  const activeProvider = s.aiProvider || 'none';
  const isPersonal = ['gemini', 'groq', 'openrouter', 'openai'].includes(activeProvider);
  $('ai-provider-select').value = activeProvider;
  $('ai-apikey-input').value = s.aiApiKey || '';
  $('ai-model-input').value = s.aiModel || PROVIDER_DEFAULTS[activeProvider]?.defaultModel || 'gemini-3.5-flash-lite';
  $('ai-personal-fields').classList.toggle('hidden', !isPersonal);
  $('btn-fetch-models').classList.toggle('hidden', activeProvider !== 'gemini');

  $('pref-quiz-mode').value = s.defaultQuizMode || 'auto';
  $('pref-auto-open').checked = s.autoOpenForm !== false;
  $('pref-default-answer-sheet').checked = s.defaultCreateAnswerSheet !== false;
  $('pref-grade-level').value = s.defaultGradeLevel || 'High School';
  $('pref-difficulty').value = s.defaultDifficulty || 'Medium';

  $('opt-create-answer-sheet').checked = s.defaultCreateAnswerSheet !== false;
  $('answer-free-row').classList.toggle('hidden', !$('opt-create-answer-sheet').checked);
  $('gen-grade-level').value = s.defaultGradeLevel || 'High School';
  $('gen-difficulty').value = s.defaultDifficulty || 'Medium';
  updateGeneratorTotalPill();
}

function bindEvents() {
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  document.querySelectorAll('.sub-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchSubtab(btn.dataset.subtab));
  });

  $('parser-mode-pill').addEventListener('click', () => switchView('settings'));
  $('btn-google-signin').addEventListener('click', handleSignInFlow);
  $('btn-google-signout').addEventListener('click', handleSignOutFlow);

  $('task-btn-extract').addEventListener('click', () => setTaskMode('extract'));
  $('task-btn-generate').addEventListener('click', () => setTaskMode('generate'));

  ['gen-mc-count', 'gen-sa-count', 'gen-la-count', 'gen-cb-count', 'gen-tf-count'].forEach((id) => {
    $(id).addEventListener('input', updateGeneratorTotalPill);
  });

  const styleRefInput = $('style-ref-input');
  $('btn-attach-style-ref').addEventListener('click', () => styleRefInput.click());
  styleRefInput.addEventListener('change', async () => {
    const file = styleRefInput.files?.[0];
    styleRefInput.value = '';
    if (!file) return;
    setLoading(true, `Reading style reference "${file.name}"...`);
    try {
      state.styleReference = await extractReferenceText(file);
      updateStyleReferenceUI();
      showBanner(`Attached style reference "${file.name}".`, 'info', 3500);
    } catch (err) {
      showBanner(err.message || 'Could not read reference file.', 'error');
    } finally {
      setLoading(false);
    }
  });
  $('btn-clear-style-ref').addEventListener('click', () => {
    state.styleReference = null;
    updateStyleReferenceUI();
  });

  $('opt-create-answer-sheet').addEventListener('change', (e) => {
    $('answer-free-row').classList.toggle('hidden', !e.target.checked);
  });

  $('mode-btn-offline').addEventListener('click', () => setParserMode('offline'));
  $('mode-btn-ai').addEventListener('click', () => setParserMode('ai'));

  const dropzone = $('dropzone');
  const fileInput = $('file-input');
  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file) handleLocalFile(file);
  });
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) handleLocalFile(file);
  });

  $('btn-load-sample').addEventListener('click', loadSampleQuiz);
  $('btn-load-sample-guide').addEventListener('click', loadSampleStudyGuide);
  $('btn-hero-sample-quiz').addEventListener('click', loadSampleQuiz);
  $('btn-hero-sample-guide').addEventListener('click', loadSampleStudyGuide);

  // Drive subtab
  $('btn-drive-connect').addEventListener('click', handleSignInFlow);
  $('btn-drive-open-settings').addEventListener('click', () => switchView('settings'));
  $('btn-drive-refresh').addEventListener('click', () => loadDriveFiles(true));
  $('btn-drive-more').addEventListener('click', () => loadDriveFiles(false));

  let searchDebounce = null;
  $('drive-search-input').addEventListener('input', (e) => {
    state.driveQuery = e.target.value;
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => loadDriveFiles(true), 350);
  });

  document.querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      state.driveFilter = chip.dataset.filter;
      loadDriveFiles(true);
    });
  });

  const driveUploadInput = $('drive-upload-input');
  $('btn-drive-upload').addEventListener('click', () => driveUploadInput.click());
  driveUploadInput.addEventListener('change', async () => {
    const file = driveUploadInput.files?.[0];
    driveUploadInput.value = '';
    if (!file) return;
    setLoading(true, `Uploading "${file.name}" to Google Drive...`);
    try {
      await uploadFileToDrive(file);
      showBanner(`Uploaded "${file.name}" to Google Drive.`, 'success', 4000);
      await loadDriveFiles(true);
    } catch (err) {
      showBanner(err.message || 'Drive upload failed.', 'error');
      setLoading(false);
    }
  });

  // Paste subtab
  $('btn-paste-clear').addEventListener('click', () => {
    $('paste-title-input').value = '';
    $('paste-textarea').value = '';
  });

  $('btn-parse-text').addEventListener('click', async () => {
    const text = $('paste-textarea').value.trim();
    if (!text) {
      showBanner('Paste quiz text or a study guide first.', 'warning');
      return;
    }
    const title = $('paste-title-input').value.trim() || (state.taskMode === 'generate' ? 'Study Guide Assessment' : 'Pasted Document');
    setLoading(true, state.taskMode === 'generate' ? 'Generating questions...' : 'Extracting questions...');
    try {
      const parsed = await parseRawText(text, {
        title,
        mode: state.parserMode,
        ...getTeacherImportOptions()
      });
      applyParsedResult(parsed);
    } catch (err) {
      showBanner(err.message || 'Failed to parse text.', 'error');
    } finally {
      setLoading(false);
    }
  });

  // Review workspace
  $('btn-review-add-blank').addEventListener('click', () => {
    state.formModel = {
      title: 'Untitled Form',
      description: '',
      isQuiz: false,
      createAnswerSheet: $('opt-create-answer-sheet').checked,
      gradeLevel: $('gen-grade-level').value,
      difficulty: $('gen-difficulty').value,
      sourceName: 'Manual',
      parserUsed: 'offline',
      items: [
        {
          id: `q_${Math.random().toString(36).slice(2, 10)}`,
          included: true,
          type: 'RADIO',
          title: 'Question 1',
          description: '',
          required: false,
          options: ['Option 1', 'Option 2'],
          correctAnswers: [],
          explanation: '',
          points: 1,
          scaleLow: 1,
          scaleHigh: 5,
          scaleLowLabel: '',
          scaleHighLabel: ''
        }
      ]
    };
    state.createdFormResult = null;
    persistDraft();
    renderReviewWorkspace();
  });

  $('form-title-input').addEventListener('input', (e) => {
    if (!state.formModel) return;
    state.formModel.title = e.target.value;
    persistDraft();
  });

  $('form-desc-input').addEventListener('input', (e) => {
    if (!state.formModel) return;
    state.formModel.description = e.target.value;
    persistDraft();
  });

  $('form-quiz-toggle').addEventListener('change', (e) => {
    if (!state.formModel) return;
    state.formModel.isQuiz = e.target.checked;
    persistDraft();
    renderReviewWorkspace();
  });

  $('form-answer-sheet-toggle').addEventListener('change', (e) => {
    if (!state.formModel) return;
    state.formModel.createAnswerSheet = e.target.checked;
    persistDraft();
    renderReviewWorkspace();
  });

  $('btn-add-question').addEventListener('click', () => {
    if (!state.formModel) return;
    state.formModel.items.push({
      id: `q_${Math.random().toString(36).slice(2, 10)}`,
      included: true,
      type: 'RADIO',
      title: 'New Question',
      description: '',
      required: false,
      options: ['Option 1', 'Option 2'],
      correctAnswers: [],
      explanation: '',
      points: 1,
      scaleLow: 1,
      scaleHigh: 5,
      scaleLowLabel: '',
      scaleHighLabel: ''
    });
    persistDraft();
    renderReviewWorkspace();
  });

  $('btn-add-section').addEventListener('click', () => {
    if (!state.formModel) return;
    state.formModel.items.push({
      id: `q_${Math.random().toString(36).slice(2, 10)}`,
      included: true,
      type: 'PAGE_BREAK',
      title: 'New Section',
      description: '',
      required: false,
      options: [],
      correctAnswers: [],
      explanation: '',
      points: 0,
      scaleLow: 1,
      scaleHigh: 5,
      scaleLowLabel: '',
      scaleHighLabel: ''
    });
    persistDraft();
    renderReviewWorkspace();
  });

  $('btn-reparse-ai').addEventListener('click', async () => {
    if (!state.lastRawText) return;
    setLoading(true, state.taskMode === 'generate' ? 'Re-generating with AI...' : 'Re-running with AI...');
    try {
      const parsed = await parseRawText(state.lastRawText, {
        title: state.formModel?.title || 'Document',
        mode: 'ai',
        ...getTeacherImportOptions()
      });
      applyParsedResult(parsed);
    } catch (err) {
      showBanner(err.message || 'AI run failed.', 'error');
    } finally {
      setLoading(false);
    }
  });

  $('btn-clear-draft').addEventListener('click', () => {
    state.formModel = null;
    state.lastRawText = '';
    state.createdFormResult = null;
    clearDraft();
    renderReviewWorkspace();
  });

  $('btn-dismiss-success').addEventListener('click', () => {
    state.createdFormResult = null;
    renderReviewWorkspace();
  });

  $('btn-create-form').addEventListener('click', handleCreateGoogleForm);
  $('btn-view-answer-sheet').addEventListener('click', openAnswerSheetViewer);
  $('btn-success-view-sheet').addEventListener('click', openAnswerSheetViewer);
  $('btn-apps-script').addEventListener('click', openAppsScriptModal);
  $('btn-export-json').addEventListener('click', exportFormAsJson);

  $('btn-close-modal').addEventListener('click', () => $('apps-script-modal').classList.add('hidden'));
  $('btn-copy-script').addEventListener('click', async () => {
    await navigator.clipboard.writeText($('apps-script-code').value);
    showBanner('Apps Script copied! Paste into script.new and click Run.', 'success', 4000);
  });

  $('btn-clear-history').addEventListener('click', () => {
    clearHistory();
    state.history = [];
    renderHistory();
  });

  // Settings: Firebase
  $('btn-save-firebase').addEventListener('click', async () => {
    const raw = $('firebase-snippet-input').value;
    const parsed = parseFirebaseConfigInput(raw);
    if (!parsed) {
      showBanner('Could not parse Firebase config. Make sure apiKey, authDomain, projectId, and appId are present.', 'error', 7000);
      return;
    }
    state.settings = saveSettings({ firebaseConfigOverride: parsed });
    await refreshFirebaseInitialization();
    showBanner('Firebase config saved and initialized! You can now click "Sign in with Google".', 'success', 5000);
  });

  $('btn-clear-firebase').addEventListener('click', async () => {
    state.settings = saveSettings({ firebaseConfigOverride: null });
    $('firebase-snippet-input').value = '';
    await refreshFirebaseInitialization();
    showBanner('Cleared local Firebase config override.', 'info', 3500);
  });

  // Settings: AI
  $('ai-provider-select').addEventListener('change', (e) => {
    const provider = e.target.value;
    const isPersonal = ['gemini', 'groq', 'openrouter', 'openai'].includes(provider);
    $('ai-personal-fields').classList.toggle('hidden', !isPersonal);
    $('btn-fetch-models').classList.toggle('hidden', provider !== 'gemini');
    const modelInput = $('ai-model-input');
    if (PROVIDER_DEFAULTS[provider]) {
      modelInput.value = PROVIDER_DEFAULTS[provider].defaultModel;
      modelInput.placeholder = PROVIDER_DEFAULTS[provider].defaultModel;
    }
  });

  $('btn-fetch-models').addEventListener('click', async () => {
    const msgEl = $('ai-test-result');
    msgEl.classList.remove('hidden');
    msgEl.textContent = 'Fetching active Gemini models on your key...';
    try {
      const models = await fetchAvailableGeminiModels($('ai-apikey-input').value);
      const datalist = $('ai-model-suggestions');
      datalist.textContent = '';
      models.forEach((m) => {
        const opt = document.createElement('option');
        opt.value = m;
        datalist.appendChild(opt);
      });
      if (models.length > 0 && !models.includes($('ai-model-input').value.trim())) {
        $('ai-model-input').value = models[0];
      }
      msgEl.textContent = `✅ Found ${models.length} active Gemini models: ${models.slice(0, 5).join(', ')}${models.length > 5 ? '...' : ''}`;
    } catch (err) {
      msgEl.textContent = `❌ ${err.message}`;
    }
  });

  $('btn-toggle-apikey').addEventListener('click', () => {
    const input = $('ai-apikey-input');
    const isPwd = input.type === 'password';
    input.type = isPwd ? 'text' : 'password';
    $('btn-toggle-apikey').textContent = isPwd ? 'Hide' : 'Show';
  });

  $('btn-save-ai').addEventListener('click', () => {
    const aiProvider = $('ai-provider-select').value;
    const aiApiKey = $('ai-apikey-input').value.trim();
    const defaultModel = PROVIDER_DEFAULTS[aiProvider]?.defaultModel || 'gemini-3.5-flash-lite';
    const aiModel = $('ai-model-input').value.trim() || defaultModel;
    state.settings = saveSettings({ aiProvider, aiApiKey, aiModel });

    if (resolveEffectiveAIProvider(state.settings, state.serverConfig?.serverAI)) {
      setParserMode('ai');
    } else if (state.parserMode === 'ai') {
      setParserMode('offline');
    }
    renderReviewWorkspace();
    showBanner('AI settings saved.', 'success', 3500);
  });

  $('btn-test-ai').addEventListener('click', async () => {
    const msgEl = $('ai-test-result');
    msgEl.classList.remove('hidden');
    msgEl.textContent = 'Testing AI connection...';
    try {
      const result = await testAIConnection(
        {
          aiProvider: $('ai-provider-select').value,
          aiApiKey: $('ai-apikey-input').value.trim(),
          aiModel: $('ai-model-input').value.trim()
        },
        state.serverConfig?.serverAI
      );
      msgEl.textContent = `✅ ${result}`;
    } catch (err) {
      msgEl.textContent = `❌ ${err.message}`;
    }
  });

  // Settings: Teacher defaults
  $('pref-quiz-mode').addEventListener('change', (e) => {
    state.settings = saveSettings({ defaultQuizMode: e.target.value });
  });
  $('pref-auto-open').addEventListener('change', (e) => {
    state.settings = saveSettings({ autoOpenForm: e.target.checked });
  });
  $('pref-default-answer-sheet').addEventListener('change', (e) => {
    state.settings = saveSettings({ defaultCreateAnswerSheet: e.target.checked });
    $('opt-create-answer-sheet').checked = e.target.checked;
    $('answer-free-row').classList.toggle('hidden', !e.target.checked);
  });
  $('pref-grade-level').addEventListener('change', (e) => {
    state.settings = saveSettings({ defaultGradeLevel: e.target.value });
    $('gen-grade-level').value = e.target.value;
  });
  $('pref-difficulty').addEventListener('change', (e) => {
    state.settings = saveSettings({ defaultDifficulty: e.target.value });
    $('gen-difficulty').value = e.target.value;
  });
}

async function init() {
  state.settings = getSettings();
  state.formModel = getDraft();
  state.history = getHistory();

  await fetchServerConfig();
  populateSettingsUI();
  bindEvents();
  renderHistory();
  renderReviewWorkspace();

  await refreshFirebaseInitialization();

  if (resolveEffectiveAIProvider(state.settings, state.serverConfig?.serverAI)) {
    setParserMode('ai');
  } else {
    updateHeaderPills();
  }
}

init();
