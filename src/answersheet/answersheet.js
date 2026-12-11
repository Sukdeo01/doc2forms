import { getLatestAnswerSheet, getDraft } from '../services/storage.js';
import {
  buildAnswerSheetData,
  generateAnswerSheetHtml,
  generateAnswerSheetPlainText,
  createTeacherAnswerSheetGoogleDoc
} from '../services/answerSheet.js';

let currentFormModel = null;

function showStatus(message, isError = false, linkUrl = '') {
  const banner = document.getElementById('status-banner');
  banner.textContent = '';
  banner.classList.remove('hidden', 'error');
  if (isError) banner.classList.add('error');

  const span = document.createElement('span');
  span.textContent = message;
  banner.appendChild(span);

  if (linkUrl) {
    const space = document.createTextNode(' ');
    const a = document.createElement('a');
    a.href = linkUrl;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = 'Open Google Doc ↗';
    a.style.fontWeight = '700';
    banner.append(space, a);
  }
}

function renderSheet(formModel) {
  const root = document.getElementById('sheet-root');
  root.textContent = '';

  if (!formModel || !Array.isArray(formModel.items) || formModel.items.length === 0) {
    const empty = document.createElement('p');
    empty.textContent = 'No assessment data found. Import or generate a form in the Doc2Form Workspace first.';
    root.appendChild(empty);
    return;
  }

  const data = buildAnswerSheetData(formModel);

  const header = document.createElement('div');
  header.className = 'sheet-header';

  const kicker = document.createElement('div');
  kicker.className = 'sheet-kicker';
  kicker.textContent = 'Teacher Answer Sheet & Grading Key';

  const h1 = document.createElement('h1');
  h1.className = 'sheet-title';
  h1.textContent = data.title;

  const meta = document.createElement('div');
  meta.className = 'sheet-meta';
  meta.textContent = [
    data.subtitle,
    `${data.totalQuestions} Questions`,
    `${data.totalPoints} Total Points`,
    `Generated ${data.generatedAt}`
  ].filter(Boolean).join(' · ');

  header.append(kicker, h1, meta);
  root.appendChild(header);

  const quickHeading = document.createElement('h2');
  quickHeading.className = 'section-heading';
  quickHeading.textContent = 'Quick-Scan Answer Key';
  root.appendChild(quickHeading);

  const table = document.createElement('table');
  table.className = 'key-table';
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  ['#', 'Type', 'Correct Answer / Key', 'Pts'].forEach((col, i) => {
    const th = document.createElement('th');
    th.textContent = col;
    if (i === 3) th.className = 'pts-cell';
    headRow.appendChild(th);
  });
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  data.entries.filter((e) => !e.isSection).forEach((entry) => {
    const tr = document.createElement('tr');

    const c1 = document.createElement('td');
    c1.textContent = `Q${entry.number}`;
    c1.style.fontWeight = '600';

    const c2 = document.createElement('td');
    c2.textContent = entry.typeLabel;

    const c3 = document.createElement('td');
    c3.className = 'ans-cell';
    c3.textContent = entry.quickAnswer;

    const c4 = document.createElement('td');
    c4.className = 'pts-cell';
    c4.textContent = String(entry.points);

    tr.append(c1, c2, c3, c4);
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  root.appendChild(table);

  const detailHeading = document.createElement('h2');
  detailHeading.className = 'section-heading';
  detailHeading.textContent = 'Detailed Key, Explanations & Rubrics';
  root.appendChild(detailHeading);

  data.entries.forEach((entry) => {
    if (entry.isSection) {
      const sec = document.createElement('div');
      sec.className = 'group-banner';
      sec.textContent = entry.title;
      if (entry.description) {
        const desc = document.createElement('div');
        desc.className = 'group-desc';
        desc.textContent = entry.description;
        sec.appendChild(desc);
      }
      root.appendChild(sec);
      return;
    }

    const block = document.createElement('div');
    block.className = 'q-block';

    const titleRow = document.createElement('div');
    titleRow.className = 'q-title-row';
    titleRow.textContent = `Q${entry.number}. ${entry.title}`;

    const typeMeta = document.createElement('span');
    typeMeta.className = 'q-type-meta';
    typeMeta.textContent = `(${entry.typeLabel} · ${entry.points} pt${entry.points === 1 ? '' : 's'})`;
    titleRow.appendChild(typeMeta);
    block.appendChild(titleRow);

    if (entry.options.length > 0) {
      const correctSet = new Set(entry.correctAnswers);
      const ul = document.createElement('ul');
      ul.className = 'opt-list';
      entry.options.forEach((opt, idx) => {
        const li = document.createElement('li');
        const isCorrect = correctSet.has(opt);
        li.className = `opt-item${isCorrect ? ' correct' : ''}`;
        const letter = String.fromCharCode(65 + idx);
        li.textContent = `${isCorrect ? '✓ ' : ''}${letter}) ${opt}`;
        ul.appendChild(li);
      });
      block.appendChild(ul);
    } else if (entry.correctAnswers.length > 0) {
      const ansDiv = document.createElement('div');
      ansDiv.className = 'expected-ans';
      ansDiv.textContent = `Expected Answer: ${entry.correctAnswers.join(' / ')}`;
      block.appendChild(ansDiv);
    }

    if (entry.explanation) {
      const rub = document.createElement('div');
      rub.className = 'rubric-box';
      const strong = document.createElement('strong');
      strong.textContent = 'Explanation / Rubric: ';
      const txt = document.createTextNode(entry.explanation);
      rub.append(strong, txt);
      block.appendChild(rub);
    }

    root.appendChild(block);
  });
}

function bindToolbar() {
  document.getElementById('btn-print-pdf').addEventListener('click', () => {
    window.print();
  });

  document.getElementById('btn-copy-text').addEventListener('click', async () => {
    if (!currentFormModel) return;
    const text = generateAnswerSheetPlainText(currentFormModel);
    await navigator.clipboard.writeText(text);
    showStatus('Plain-text Teacher Answer Key copied to clipboard.');
  });

  document.getElementById('btn-download-doc').addEventListener('click', () => {
    if (!currentFormModel) return;
    const html = generateAnswerSheetHtml(currentFormModel, { forGoogleDoc: true });
    const blob = new Blob([html], { type: 'application/msword' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = (currentFormModel.title || 'answer_sheet').replace(/[^a-z0-9_-]+/gi, '_').toLowerCase();
    a.href = url;
    a.download = `${safeName}_teacher_answer_sheet.doc`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showStatus('Downloaded Word-compatible (.doc) Teacher Answer Sheet.');
  });

  document.getElementById('btn-save-gdoc').addEventListener('click', async () => {
    if (!currentFormModel) return;
    try {
      showStatus('Creating Google Doc in your Google Drive...');
      const doc = await createTeacherAnswerSheetGoogleDoc(currentFormModel);
      showStatus('Saved Teacher Answer Sheet to Google Docs!', false, doc.editUrl);
    } catch (err) {
      showStatus(err.message || 'Sign in with Google on the main Doc2Form page first to save directly to Google Docs.', true);
    }
  });
}

async function init() {
  bindToolbar();
  currentFormModel = getLatestAnswerSheet() || getDraft();
  renderSheet(currentFormModel);
}

init();
