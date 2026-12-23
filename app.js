import { DB } from './db.js';
import { encryptBackupObject, decryptBackupFileText } from './crypto.js';

const APP_VERSION = '4.3.20';

function showDatabaseProgress(title, message = 'Przygotowywanie…', percent = 2) {
  const overlay = document.getElementById('database-progress-overlay');
  if (!overlay) return;
  document.getElementById('database-progress-title').textContent = title;
  updateDatabaseProgress(percent, message);
  overlay.classList.add('is-visible');
  overlay.setAttribute('aria-hidden', 'false');
}
function updateDatabaseProgress(percent, message) {
  const bar = document.getElementById('database-progress-bar');
  const label = document.getElementById('database-progress-message');
  const number = document.getElementById('database-progress-percent');
  if (bar) bar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  if (label) label.textContent = message || 'Przetwarzanie…';
  if (number) number.textContent = `${Math.max(0, Math.min(100, Math.round(percent)))}%`;
}
function hideDatabaseProgress() {
  const overlay = document.getElementById('database-progress-overlay');
  if (!overlay) return;
  overlay.classList.remove('is-visible');
  overlay.setAttribute('aria-hidden', 'true');
}
const databaseProgressCallback = (percent, message) => updateDatabaseProgress(percent, message);
const nextPaint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

let swRegistration = null;
let swReloadPending = false;
if ('serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    try {
      swRegistration = await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
      swRegistration.update().catch(() => {});
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        // Przeładuj stronę tylko, gdy nowy worker przejął kontrolę w wyniku
        // naszej aktualizacji (btn-check-update ustawia flagę). Bez tego guardu
        // pierwsza aktywacja SW też wywołałaby reload, a przy błędzie instalacji
        // moglibyśmy wejść w pętlę przeładowań.
        if (!swReloadPending) return;
        swReloadPending = false;
        window.location.reload();
      });
    } catch (err) { console.error('Nie udało się zarejestrować Service Workera:', err); }
  });
}

function formatDateISO(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function todayISO() {
  return formatDateISO(new Date());
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Zdjęcia trafiają do atrybutu src w szablonach HTML — przepuszczamy wyłącznie data:image base64.
function safeImageSrc(value) {
  const v = String(value || '');
  return /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+\/=]*$/i.test(v) ? v : '';
}

// Dwuklik myszy i dwa szybkie dotknięcia w PWA.
// Aktywacja dotykowa jest ograniczona do tego samego wiersza i pomija przyciski.
function bindRowDoubleActivate(row, callback) {
  let lastTouch = null;
  let lastActivation = 0;

  const activate = () => {
    const now = Date.now();
    if (now - lastActivation < 450) return;
    lastActivation = now;
    callback();
  };

  row.addEventListener('dblclick', (event) => {
    if (event.target.closest('button, a, input, select, textarea')) return;
    activate();
  });

  row.addEventListener('pointerup', (event) => {
    if (event.pointerType !== 'touch') return;
    if (event.target.closest('button, a, input, select, textarea')) {
      lastTouch = null;
      return;
    }

    const now = Date.now();
    const current = { time: now, x: event.clientX, y: event.clientY };
    if (lastTouch && now - lastTouch.time <= 350 &&
        Math.hypot(current.x - lastTouch.x, current.y - lastTouch.y) <= 28) {
      lastTouch = null;
      event.preventDefault();
      activate();
    } else {
      lastTouch = current;
    }
  });
}

// Oczyszczanie treści edytora: zachowuje bezpieczne formatowanie potrzebne
// raportom (zwłaszcza żółte przychody i pomarańczowe koszty), usuwa aktywny HTML.
function sanitizeRichHtml(html) {
  const parsed = new DOMParser().parseFromString(String(html || ''), 'text/html');
  const allowedTags = new Set([
    'B', 'STRONG', 'I', 'EM', 'U', 'P', 'BR', 'DIV', 'SPAN',
    'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE'
  ]);
  const blockedTags = new Set([
    'SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'MATH',
    'FORM', 'INPUT', 'BUTTON', 'LINK', 'META', 'VIDEO', 'AUDIO'
  ]);

  const safeColor = (value) => {
    const v = String(value || '').trim().toLowerCase();
    if (/^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/.test(v)) return v;
    if (/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/.test(v)) return v;
    return '';
  };

  const cleanNode = (node) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      if (blockedTags.has(child.tagName)) {
        child.remove();
        continue;
      }
      cleanNode(child);
      if (!allowedTags.has(child.tagName)) {
        child.replaceWith(...Array.from(child.childNodes));
        continue;
      }

      const style = child.getAttribute('style') || '';
      const parsedStyle = document.createElement('span');
      parsedStyle.setAttribute('style', style);
      const safeStyles = [];
      const bg = safeColor(parsedStyle.style.backgroundColor);
      const color = safeColor(parsedStyle.style.color);
      if (bg) safeStyles.push(`background-color:${bg}`);
      if (color) safeStyles.push(`color:${color}`);
      if (['bold', '600', '700', '800', '900'].includes(parsedStyle.style.fontWeight)) {
        safeStyles.push('font-weight:bold');
      }
      if (parsedStyle.style.fontStyle === 'italic') safeStyles.push('font-style:italic');
      if (parsedStyle.style.textDecorationLine === 'underline' || parsedStyle.style.textDecoration.includes('underline')) {
        safeStyles.push('text-decoration:underline');
      }
      if (child.tagName === 'PRE') {
        safeStyles.push('white-space:pre-wrap');
        safeStyles.push('font-family:monospace');
        safeStyles.push('margin:0');
      }
      for (const attr of Array.from(child.attributes)) child.removeAttribute(attr.name);
      if (safeStyles.length) child.setAttribute('style', safeStyles.join(';'));
    }
  };

  cleanNode(parsed.body);
  return parsed.body.innerHTML;
}

// =======================================================
// STAN APLIKACJI I SESJI
// =======================================================
const SYNC_DB_FILENAME = 'moje_biuro_db.enc.json';
const SYNC_DB_PREV_FILENAME = 'moje_biuro_db_prev.enc.json';

let selectedDate = todayISO();
let viewYear = new Date().getFullYear();
let viewMonth = new Date().getMonth();
let journalFullMonth = window.matchMedia('(min-width: 961px)').matches;

let visitSelectedDate = todayISO();
let visitYear = new Date().getFullYear();
let visitMonth = new Date().getMonth();
let visitFullMonth = window.matchMedia('(min-width: 961px)').matches;
let expandedVisitId = null;
let highlightedVisitId = null;

let selectedInvRowId = null;
let currentInvImageData = '';

let selectedFaRowId = null;
let currentFaImageData = '';

let selectedWycenaRowId = null;
let activeWycenaArchiveId = null;
let syncthingDirHandle = null;
let sessionPassword = null;
let pendingPasswordAction = null;

// =======================================================
// NAWIGACJA MENU BOCZNEGO
// =======================================================
function switchView(target) {
  document.body.classList.toggle('dashboard-active', target === 'pulpit');
  document.querySelectorAll('.menu-btn[data-view]').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === target);
  });
  document.querySelectorAll('.view-section').forEach((sec) => {
    sec.classList.toggle('active', sec.id === `view-${target}`);
  });
  if (target === 'pulpit') refreshDashboard();
  if (target === 'dziennik') refreshDziennik();
  if (target === 'finanse') refreshFinanse();
  if (target === 'wizyty') refreshWizyty();
  if (target === 'remanent') {
      loadRemanent();
      loadFixedAssets();
    }
  if (target === 'wyceny') loadWyceny();
  if (target === 'notatki') loadNotes();
  if (target === 'backup') refreshDatabaseSizeUI();
}

document.querySelectorAll('.menu-btn[data-view]').forEach((btn) => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});

// =======================================================
// PULPIT - CODZIENNE CENTRUM PRACY
// =======================================================
const dashboardMoney = (value) => `${(Number(value) || 0).toLocaleString('pl-PL', {minimumFractionDigits: 2, maximumFractionDigits: 2})} zł`;
async function refreshDashboard() {
  const date = todayISO();
  const dateObj = new Date(`${date}T12:00:00`);
  const dateLabel = dateObj.toLocaleDateString('pl-PL', {weekday:'long', day:'numeric', month:'long', year:'numeric'});
  document.getElementById('dashboard-date').textContent = dateLabel.charAt(0).toUpperCase() + dateLabel.slice(1);
  const [checklist, visits, notes, totals] = await Promise.all([
    DB.getDayChecklist(date), DB.getAllVisits(), DB.getAllNotes(), getFinanceMonth(date.slice(0,7))
  ]);
  const tasks = Array.isArray(checklist?.items) ? checklist.items : [];
  const done = tasks.filter(x => x.done).length;
  document.getElementById('dashboard-task-count').textContent = `${done}/${tasks.length} wykonane`;
  const taskBox = document.getElementById('dashboard-tasks');
  if (!tasks.length) taskBox.innerHTML = '<p class="dashboard-empty">Brak zadań na dziś. Możesz utworzyć listę w kalendarzu.</p>';
  else taskBox.innerHTML = tasks.map((item, index) => `<label class="dashboard-task ${item.done ? 'is-done' : ''}"><input type="checkbox" data-dashboard-task="${index}" ${item.done ? 'checked' : ''}><span>${escapeHtml(item.text)}</span></label>`).join('');

  const now = new Date();
  const todayTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const upcoming = visits.filter(v => {
    const visitDate = v.date || '';
    if (visitDate < date) return false;
    if (visitDate > date || v.all_day) return true;
    // Dzisiejsza wizyta godzinowa jest nadchodząca tylko wtedy, gdy jej godzina jeszcze nie minęła.
    const visitTime = String(v.time || '').trim();
    return !visitTime || visitTime > todayTime;
  }).sort((a,b) => ((a.date||'')+(a.all_day ? '00:00' : (a.time||'00:00'))).localeCompare((b.date||'')+(b.all_day ? '00:00' : (b.time||'00:00')))).slice(0,5);
  const visitBox = document.getElementById('dashboard-visits');
  const tomorrow = new Date(dateObj); tomorrow.setDate(tomorrow.getDate() + 1);
  const tomorrowISO = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth()+1).padStart(2,'0')}-${String(tomorrow.getDate()).padStart(2,'0')}`;
  visitBox.innerHTML = upcoming.length ? upcoming.map(v => {
    const isPrivate = v.type === 'prywatny';
    return `<button type="button" class="dashboard-row dashboard-visit-row ${isPrivate ? 'dashboard-visit-private' : 'dashboard-visit-business'}" data-dashboard-visit="${v.id}" data-dashboard-date="${escapeHtml(v.date || date)}"><span class="dashboard-date-chip">${v.date === date ? 'Dziś' : (v.date === tomorrowISO ? 'JUTRO' : new Date(`${v.date}T12:00:00`).toLocaleDateString('pl-PL',{day:'2-digit',month:'2-digit'}))}</span><span class="dashboard-row-main"><strong>${escapeHtml(v.address || v.description || 'Wizyta bez adresu')}</strong><small>${escapeHtml(v.all_day ? 'Cały dzień' : (v.time || 'Godzina nieustalona'))}</small><span class="dashboard-visit-type ${isPrivate ? 'is-private' : 'is-business'}">${isPrivate ? 'Prywatna' : 'Służbowa'}</span></span><span class="dashboard-arrow">›</span></button>`;
  }).join('') : '<p class="dashboard-empty">Brak zaplanowanych wizyt.</p>';

  const important = notes.filter(n => n.urgent || n.pinned).sort((a,b) => (Number(Boolean(b.urgent))*2+Number(Boolean(b.pinned))) - (Number(Boolean(a.urgent))*2+Number(Boolean(a.pinned)))).slice(0,5);
  const noteBox = document.getElementById('dashboard-notes');
  noteBox.innerHTML = important.length ? important.map(n => `<button type="button" class="dashboard-row" data-dashboard-note="${n.id}"><span class="dashboard-note-icon">${n.urgent ? '🔥' : '📌'}</span><span class="dashboard-row-main"><strong>${escapeHtml(n.title || 'Bez tytułu')}</strong><small>${escapeHtml((n.content || '').replace(/<[^>]*>/g,' ').slice(0,85))}</small></span><span class="dashboard-arrow">›</span></button>`).join('') : '<p class="dashboard-empty">Nie masz przypiętych ani pilnych notatek.</p>';

  const coloredProfit = (Number(totals.revenue) || 0) - (Number(totals.cost) || 0);
  const overallProfit = (Number(totals.journalRevenue) || 0) - (Number(totals.journalCost) || 0);
  document.getElementById('dashboard-finances').innerHTML = `<div class="dashboard-finance-profit"><span>Zysk</span><strong class="${coloredProfit >= 0 ? 'dashboard-positive' : 'dashboard-negative'}">${dashboardMoney(coloredProfit)}</strong></div><div class="dashboard-finance-profit"><span>Zysk całościowy</span><strong class="${overallProfit >= 0 ? 'dashboard-positive' : 'dashboard-negative'}">${dashboardMoney(overallProfit)}</strong></div>`;

  const currYear = new Date().getFullYear();
  const [invItems, fixedAssets] = await Promise.all([
    DB.getInventoryItems(currYear),
    DB.getFixedAssets()
  ]);

  const invTotal = invItems.reduce((sum, item) => sum + (Number(item.value) || 0), 0);
  const faTotal = fixedAssets.reduce((sum, asset) => sum + (Number(asset.value) || 0), 0);
  const combinedAssetsTotal = invTotal + faTotal;

  const remEl = document.getElementById('dash-remanent-value');
  const faEl = document.getElementById('dash-fixed-assets-value');
  const totalEl = document.getElementById('dash-assets-total-value');

  if (remEl) remEl.textContent = `${invTotal.toFixed(2)} zł`;
  if (faEl) faEl.textContent = `${faTotal.toFixed(2)} zł`;
  if (totalEl) totalEl.textContent = `${combinedAssetsTotal.toFixed(2)} zł`;

}

document.getElementById('dashboard-refresh').addEventListener('click', refreshDashboard);
document.getElementById('dashboard-add-task').addEventListener('click', () => openDayChecklist(todayISO()));
document.getElementById('floating-dashboard-home').addEventListener('click', () => switchView('pulpit'));

document.getElementById('dashboard-add-entry').addEventListener('click', () => document.getElementById('btn-add-entry')?.click());
document.getElementById('dashboard-add-visit').addEventListener('click', () => document.getElementById('btn-add-visit')?.click());
document.getElementById('dashboard-add-note').addEventListener('click', () => document.getElementById('btn-add-note')?.click());
document.getElementById('dashboard-open-visits').addEventListener('click', () => switchView('wizyty'));
document.getElementById('dashboard-open-notes').addEventListener('click', () => switchView('notatki'));
document.getElementById('dashboard-open-finances').addEventListener('click', () => switchView('finanse'));
document.getElementById('dashboard-open-checklist').addEventListener('click', () => { switchView('wizyty'); openDayChecklist(todayISO()); });
document.getElementById('dashboard-tasks').addEventListener('change', async (event) => {
  const input = event.target.closest('[data-dashboard-task]'); if (!input) return;
  const date = todayISO(); const list = await DB.getDayChecklist(date); if (!list || !Array.isArray(list.items)) return;
  const index = Number(input.dataset.dashboardTask); if (!list.items[index]) return;
  list.items[index].done = input.checked; await DB.saveDayChecklist(date, list.items); await refreshDashboard();
});
document.getElementById('dashboard-visits').addEventListener('click', (event) => {
  const row = event.target.closest('[data-dashboard-visit]'); if (!row) return;
  const date = row.dataset.dashboardDate; visitSelectedDate = date; const [y,m] = date.split('-').map(Number); visitYear=y; visitMonth=m-1; expandedVisitId = Number(row.dataset.dashboardVisit); highlightedVisitId = expandedVisitId; switchView('wizyty');
});
document.getElementById('dashboard-notes').addEventListener('click', async (event) => {
  const row = event.target.closest('[data-dashboard-note]'); if (!row) return;
  const note = (await DB.getAllNotes()).find(n => Number(n.id) === Number(row.dataset.dashboardNote)); if (note) openNotePreview(note);
});

// =======================================================
// 1. DZIENNIK PRAC
// =======================================================
const WEEKDAYS = ['Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'Sb', 'Nd'];
const MONTH_NAMES = [
  'Styczeń', 'Luty', 'Marzec', 'Kwiecień', 'Maj', 'Czerwiec',
  'Lipiec', 'Sierpień', 'Wrzesień', 'Październik', 'Listopad', 'Grudzień'
];

async function renderCalendar() {
  const grid = document.getElementById('cal-grid');
  const label = document.getElementById('cal-month-label');
  const toggle = document.getElementById('btn-toggle-journal-cal');
  const selected = new Date(`${selectedDate}T12:00:00`);
  const start = new Date(selected);
  const dow = (start.getDay() + 6) % 7;
  start.setDate(start.getDate() - dow);
  const eventsByYear = {};
  const getEvents = async (year) => {
    if (!eventsByYear[year]) eventsByYear[year] = await DB.getEventTypesByDate(String(year));
    return eventsByYear[year];
  };
  grid.innerHTML = '';
  for (const wd of WEEKDAYS) {
    const el = document.createElement('div');
    el.className = 'cal-weekday';
    el.textContent = wd;
    grid.appendChild(el);
  }
  const dates = [];
  if (journalFullMonth) {
    const first = new Date(viewYear, viewMonth, 1);
    const offset = (first.getDay() + 6) % 7;
    const days = new Date(viewYear, viewMonth + 1, 0).getDate();
    const total = Math.ceil((offset + days) / 7) * 7;
    for (let i = 0; i < total; i++) {
      const d = new Date(viewYear, viewMonth, 1 - offset + i);
      dates.push({ date: d, outside: d.getMonth() !== viewMonth });
    }
    label.textContent = `${MONTH_NAMES[viewMonth]} ${viewYear}`;
  } else {
    for (let i = 0; i < 14; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      dates.push({ date: d, outside: false });
    }
    const first = dates[0].date;
    const last = dates[13].date;
    const fmt = d => `${String(d.getDate()).padStart(2,'0')}.${String(d.getMonth()+1).padStart(2,'0')}`;
    // Rok podajemy tak, by obejmował oba końce zakresu (zakres może przechodzić przez Nowy Rok).
    const yearSuffix = first.getFullYear() === last.getFullYear()
      ? String(last.getFullYear())
      : `${first.getFullYear()}/${last.getFullYear()}`;
    label.textContent = `${fmt(first)} – ${fmt(last)} ${yearSuffix}`;
  }
  if (toggle) toggle.textContent = journalFullMonth ? '▲ Pokaż 2 tygodnie' : '▼ Pokaż cały miesiąc';
  for (const item of dates) {
    const d = item.date;
    const dateStr = formatDateISO(d);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cal-day';
    if (item.outside) btn.classList.add('other-month');
    if (dateStr === todayISO()) btn.classList.add('today');
    if (dateStr === selectedDate) btn.classList.add('selected');
    const num = document.createElement('span');
    num.textContent = d.getDate();
    btn.appendChild(num);
    const dots = document.createElement('div');
    dots.className = 'cal-dots';
    const events = await getEvents(d.getFullYear());
    const types = events[dateStr];
    if (types) {
      for (const t of ['przychod', 'koszt', 'zus', 'inne']) {
        if (types.has(t)) {
          const dot = document.createElement('span');
          dot.className = `dot dot-${t}`;
          dots.appendChild(dot);
        }
      }
    }
    btn.appendChild(dots);
    btn.addEventListener('click', () => {
      selectedDate = dateStr;
      viewYear = d.getFullYear();
      viewMonth = d.getMonth();
      document.getElementById('dziennik-search').value = '';
      refreshDziennik();
    });
    grid.appendChild(btn);
  }
}

async function loadEntriesTable() {
  const searchQ = document.getElementById('dziennik-search').value.trim();
  const tbody = document.getElementById('entries-table-body');
  tbody.innerHTML = '';

  let rows = [];
  if (searchQ) {
    rows = await DB.searchByAddress(searchQ);
    document.getElementById('selected-date-title').textContent = `Wyniki wyszukiwania: "${searchQ}" (${rows.length})`;
  } else {
    rows = await DB.getEntriesForDate(selectedDate);
    document.getElementById('selected-date-title').textContent = `Wpisy z dnia: ${selectedDate}`;
  }

  let dayNet = 0;
  for (const row of rows) {
    const rev = Number(row.revenue) || 0;
    const cost = Number(row.cost) || 0;
    dayNet += rev - cost;

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${escapeHtml(row.date)}</td>
      <td><strong>${escapeHtml(row.address)}</strong></td>
      <td class="num" style="color:#27ae60;">${rev.toFixed(2)} zł</td>
      <td class="num" style="color:#c0392b;">${cost.toFixed(2)} zł</td>
      <td class="entry-description">${sanitizeRichHtml(row.description_html)}</td>
      <td class="entry-photos-cell"></td>
      <td class="center">
        <button class="btn btn-neutral btn-sm btn-edit-entry" title="Edytuj">✏️</button>
        <button class="btn btn-danger btn-sm btn-del-entry" title="Usuń">🗑</button>
      </td>
    `;

    const photosCell = tr.querySelector('.entry-photos-cell');
    const rowPhotos = Array.isArray(row.photos) ? row.photos.map(normalizeNotePhoto).filter(Boolean) : [];
    if (rowPhotos.length) {
      const gallery = document.createElement('div');
      gallery.className = 'entry-photo-mini-grid';
      rowPhotos.forEach((photo, photoIndex) => {
        const thumb = document.createElement('button');
        thumb.type = 'button';
        thumb.className = 'entry-photo-mini';
        thumb.title = `Otwórz zdjęcie ${photoIndex + 1} z ${rowPhotos.length}`;
        const image = document.createElement('img');
        image.src = photo.dataUrl;
        image.alt = photo.name || 'Zdjęcie wpisu';
        thumb.appendChild(image);
        thumb.addEventListener('click', () => openNoteLightbox(rowPhotos, photoIndex));
        gallery.appendChild(thumb);
      });
      photosCell.appendChild(gallery);
    } else {
      photosCell.textContent = '—';
      photosCell.classList.add('muted');
    }

    tr.querySelector('.btn-edit-entry').addEventListener('click', () => openEntryModal(row));
    bindRowDoubleActivate(tr, () => openEntryModal(row));
    tr.querySelector('.btn-del-entry').addEventListener('click', async () => {
      if (confirm('Na pewno usunąć ten wpis?')) {
        await DB.deleteEntry(row.id);
        refreshDziennik();
      }
    });

    tbody.appendChild(tr);
  }

  const summaryBox = document.getElementById('entries-summary-box');
  if (searchQ) {
    // Wyniki mogą pochodzić z różnych dni/miesięcy — sumy byłyby mylące, więc je chowamy.
    if (summaryBox) summaryBox.style.display = 'none';
  } else {
    if (summaryBox) summaryBox.style.display = 'flex';
    document.getElementById('day-total-label').textContent = `${dayNet.toFixed(2)} zł`;
    const monthTotals = await DB.getMonthlyTotals(selectedDate.slice(0, 7));
    document.getElementById('month-total-label').textContent =
      `${(monthTotals.revenue - monthTotals.cost).toFixed(2)} zł`;
  }
}

async function refreshDziennik() {
  const todayButton = document.getElementById('btn-today');
  const now = new Date();
  const isDifferentMonthView = journalFullMonth && (viewYear !== now.getFullYear() || viewMonth !== now.getMonth());
  if (todayButton) todayButton.hidden = (selectedDate === todayISO() && !isDifferentMonthView);
  await renderCalendar();
  await loadEntriesTable();
}

function normalizeHexColor(cssColor) {
  if (!cssColor) return '';
  const c = cssColor.trim().toLowerCase();
  if (c.startsWith('#')) {
    if (c.length === 4) return '#' + c[1] + c[1] + c[2] + c[2] + c[3] + c[3];
    return c;
  }
  const rgbMatch = c.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (rgbMatch) {
    const r = Number(rgbMatch[1]).toString(16).padStart(2, '0');
    const g = Number(rgbMatch[2]).toString(16).padStart(2, '0');
    const b = Number(rgbMatch[3]).toString(16).padStart(2, '0');
    return `#${r}${g}${b}`;
  }
  return c;
}

function extractColoredNumbersAndShops(htmlList) {
  let totalYellow = 0;
  let totalOrange = 0;
  let totalRed = 0;
  const shopStats = {};
  const container = document.createElement('div');

  for (const html of htmlList) {
    if (!html) continue;
    container.innerHTML = sanitizeRichHtml(html);
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_ELEMENT, null);
    let node;
    while ((node = walker.nextNode())) {
      const bg = normalizeHexColor(node.style && node.style.backgroundColor);
      if (!bg) continue;
      const text = (node.textContent || '').trim();
      if (!text) continue;

      if (bg === '#ffff00') {
        const nums = text.match(/\d+[.,]\d+|\d+/g) || [];
        for (const n of nums) {
          const val = parseFloat(n.replace(',', '.'));
          if (!isNaN(val)) totalYellow += val;
        }
      } else if (bg === '#ffaa00') {
        const nums = text.match(/\d+[.,]\d+|\d+/g) || [];
        for (const n of nums) {
          const val = parseFloat(n.replace(',', '.'));
          if (!isNaN(val)) totalOrange += val;
        }
      } else if (bg === '#e74c3c') {
        const nums = text.match(/\d+[.,]\d+|\d+/g) || [];
        for (const n of nums) {
          const val = parseFloat(n.replace(',', '.'));
          if (!isNaN(val)) totalRed += val;
        }
      } else if (bg === '#55ffff') {
        const cleanPhrase = text.replace(/\s+/g, ' ').toUpperCase();
        if (cleanPhrase) shopStats[cleanPhrase] = (shopStats[cleanPhrase] || 0) + 1;
      }
    }
  }

  return { totalYellow, totalOrange, totalRed, shopStats };
}

const financeMoney = (value) => `${(Number(value) || 0).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} zł`;
const financeMonthLabel = (month) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('pl-PL', { month: 'short' }).replace('.', '');
};

function countOrangeOccurrences(rows) {
  const container = document.createElement('div');
  let count = 0;
  for (const row of rows) {
    if (!row.description_html) continue;
    container.innerHTML = sanitizeRichHtml(row.description_html);
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_ELEMENT, null);
    const orangeNodes = [];
    let node;
    while ((node = walker.nextNode())) {
      if (normalizeHexColor(node.style && node.style.backgroundColor) !== '#ffaa00') continue;
      // Nie licz zagnieżdżonych elementów pomarańczowych jako osobnych pozycji.
      let parent = node.parentElement;
      let nestedInOrange = false;
      while (parent && parent !== container) {
        if (normalizeHexColor(parent.style && parent.style.backgroundColor) === '#ffaa00') {
          nestedInOrange = true;
          break;
        }
        parent = parent.parentElement;
      }
      if (!nestedInOrange && (node.textContent || '').trim()) orangeNodes.push(node);
    }
    if (!orangeNodes.length) continue;
    // ZUS ma dwie pomarańczowe pozycje (społeczne i FP), ale jest jednym kosztem/wystąpieniem.
    if ((row.address || '').toLowerCase().includes('zus')) count += 1;
    else count += orangeNodes.length;
  }
  return count;
}

function summarizeFinanceRows(rows) {
  const colored = extractColoredNumbersAndShops(rows.map(row => row.description_html || ''));
  return {
    revenue: colored.totalYellow,
    cost: colored.totalOrange,
    card: colored.totalRed,
    orangeCount: countOrangeOccurrences(rows),
    journalRevenue: rows.reduce((sum, row) => sum + (Number(row.revenue) || 0), 0),
    journalCost: rows.reduce((sum, row) => sum + (Number(row.cost) || 0), 0)
  };
}

async function getFinanceMonth(month) {
  const rows = await DB.getTransactionsForMonth(month);
  return summarizeFinanceRows(rows);
}

async function refreshFinanse() {
  const year = Number(document.getElementById('finance-year-select').value || new Date().getFullYear());
  const taxRateRaw = parseFloat(await DB.getSetting('tax_level', '12'));
  const taxRate = Number.isFinite(taxRateRaw) ? taxRateRaw / 100 : 0.12;
  const yearlyRows = await DB.getTransactionsForYear(year);

  const emptyEl = document.getElementById('finance-empty-state');
  const contentEl = document.getElementById('finance-year-content');
  if (yearlyRows.length === 0) {
    if (emptyEl) emptyEl.style.display = 'flex';
    if (contentEl) contentEl.style.display = 'none';
    return;
  }
  if (emptyEl) emptyEl.style.display = 'none';
  if (contentEl) contentEl.style.display = 'flex';

  const yearlyTotals = summarizeFinanceRows(yearlyRows);
  const yearlyProfit = yearlyTotals.revenue - yearlyTotals.cost;
  const yearlyTax = yearlyProfit > 0 ? yearlyProfit * taxRate : 0;
  const journalProfit = yearlyTotals.journalRevenue - yearlyTotals.journalCost - yearlyTax;

  const [currInvItems, prevInvItems] = await Promise.all([
    DB.getInventoryItems(year),
    DB.getInventoryItems(year - 1)
  ]);
  const currInvTotal = sumInventoryValue(currInvItems);
  const prevInvTotal = sumInventoryValue(prevInvItems);
  const invDiff = currInvTotal - prevInvTotal;

  const taxFreeAmount = 30000;
  const adjustedIncome = yearlyProfit + invDiff;
  const taxableBase = Math.max(0, adjustedIncome - taxFreeAmount);
  const dueTax = taxableBase * taxRate;
  const taxDiff = dueTax - yearlyTax;

  const invTaxBox = document.getElementById('finance-inventory-tax-box');
  if (invTaxBox) {
    const diffClass = taxDiff > 0 ? 'negative' : taxDiff < 0 ? 'positive' : '';
    const diffLabel = taxDiff > 0
      ? `Do dopłaty: ${financeMoney(taxDiff)}`
      : taxDiff < 0
        ? `Nadpłata: ${financeMoney(Math.abs(taxDiff))}`
        : `Brak różnicy: ${financeMoney(0)}`;

    invTaxBox.innerHTML = `
      <div class="finance-inventory-tax-item">
        <span>Remanent na koniec ${year - 1}</span>
        <strong>${financeMoney(prevInvTotal)}</strong>
      </div>
      <div class="finance-inventory-tax-item">
        <span>Remanent na koniec ${year}</span>
        <strong>${financeMoney(currInvTotal)}</strong>
      </div>
      <div class="finance-inventory-tax-item">
        <span>Różnica remanentów (${year} − ${year - 1})</span>
        <strong class="${invDiff >= 0 ? 'positive' : 'negative'}">${invDiff >= 0 ? '+' : ''}${financeMoney(invDiff)}</strong>
      </div>
      <div class="finance-inventory-tax-item">
        <span>Podatek z wyliczenia rocznego<br/><small>(przychody − koszty, <u>bez</u> kwoty wolnej)</small></span>
        <strong>${financeMoney(yearlyTax)}</strong>
      </div>
      <div class="finance-inventory-tax-item">
        <span>Podstawa opodatkowania<br/><small>(zysk + różnica remanentów − 30 000,00 zł wolne)</small></span>
        <strong>${financeMoney(taxableBase)}</strong>
      </div>
      <div class="finance-inventory-tax-item">
        <span>Podatek należny<br/><small>(z korektą remanentów <u>i</u> kwotą wolną)</small></span>
        <strong>${financeMoney(dueTax)}</strong>
      </div>
      <div class="finance-inventory-tax-item finance-inventory-tax-highlight">
        <span>Różnica podatku</span>
        <strong class="${diffClass}">${diffLabel}</strong>
      </div>
    `;
  }

  document.getElementById('finance-revenue').textContent = financeMoney(yearlyTotals.revenue);
  document.getElementById('finance-cost').textContent = financeMoney(yearlyTotals.cost);
  document.getElementById('finance-profit').textContent = financeMoney(yearlyProfit);
  document.getElementById('finance-tax').textContent = financeMoney(yearlyTax);
  document.getElementById('finance-net').textContent = financeMoney(yearlyProfit - yearlyTax);
  document.getElementById('finance-journal-revenue').textContent = financeMoney(yearlyTotals.journalRevenue);
  document.getElementById('finance-journal-cost').textContent = financeMoney(yearlyTotals.journalCost);
  document.getElementById('finance-journal-tax').textContent = financeMoney(yearlyTax);
  document.getElementById('finance-journal-profit').textContent = financeMoney(journalProfit);
  document.getElementById('finance-orange-count').textContent = String(yearlyTotals.orangeCount);

  const coloredYearBody = document.getElementById('finance-year-colored-body');
  const journalYearBody = document.getElementById('finance-year-journal-body');
  coloredYearBody.innerHTML = '';
  journalYearBody.innerHTML = '';
  const monthly = [];
  for (let m = 1; m <= 12; m++) {
    const key = `${year}-${String(m).padStart(2, '0')}`;
    const values = await getFinanceMonth(key);
    const coloredProfit = values.revenue - values.cost;
    const coloredTax = coloredProfit > 0 ? coloredProfit * taxRate : 0;
    const coloredNet = coloredProfit - coloredTax;
    const journalNet = values.journalRevenue - values.journalCost - coloredTax;
    monthly.push({ month: key, ...values, profit: coloredProfit, tax: coloredTax, net: coloredNet, journalNet });

    const coloredTr = document.createElement('tr');
    coloredTr.innerHTML = `<td>${financeMonthLabel(key)}</td><td class="num">${financeMoney(values.revenue)}</td><td class="num">${financeMoney(values.cost)}</td><td class="num">${financeMoney(coloredProfit)}</td><td class="num">${financeMoney(coloredTax)}</td><td class="num">${financeMoney(coloredNet)}</td>`;
    coloredYearBody.appendChild(coloredTr);

    const journalTr = document.createElement('tr');
    journalTr.innerHTML = `<td>${financeMonthLabel(key)}</td><td class="num">${financeMoney(values.journalRevenue)}</td><td class="num">${financeMoney(values.journalCost)}</td><td class="num">${financeMoney(coloredTax)}</td><td class="num">${financeMoney(journalNet)}</td>`;
    journalYearBody.appendChild(journalTr);
  }

  const oficialSummary = [
    `przychód ${financeMoney(yearlyTotals.revenue)}`,
    `koszt ${financeMoney(yearlyTotals.cost)}`,
    `zysk przed podatkiem ${financeMoney(yearlyProfit)}`,
    `podatek ${financeMoney(yearlyTax)}`,
    `zysk ${financeMoney(yearlyProfit - yearlyTax)}`
  ];
  document.getElementById('finance-year-colored-total').textContent = oficialSummary.join('\n\n');

  const nonOficialSummary = [
    `przychód ${financeMoney(yearlyTotals.journalRevenue)}`,
    `koszt ${financeMoney(yearlyTotals.journalCost)}`,
    `podatek ${financeMoney(yearlyTax)}`,
    `zysk ${financeMoney(journalProfit)}`
  ];
  document.getElementById('finance-year-journal-total').textContent = nonOficialSummary.join('\n\n');

  const maxValue = Math.max(1, ...monthly.flatMap(x => [x.revenue, x.cost]));
  const chart = document.getElementById('finance-last12-chart');
  chart.innerHTML = monthly.map(item => {
    const revW = Math.max(0, item.revenue / maxValue * 100);
    const costW = Math.max(0, item.cost / maxValue * 100);
    return `<div class="finance-bar-row"><span class="finance-bar-label">${financeMonthLabel(item.month)}</span><div class="finance-bar-track"><div class="finance-bar revenue" style="width:${revW}%"></div><div class="finance-bar cost" style="width:${costW}%"></div></div><span class="finance-bar-value">${financeMoney(item.net)}</span></div>`;
  }).join('');

  const journalMaxValue = Math.max(1, ...monthly.flatMap(x => [x.journalRevenue, x.journalCost]));
  const journalChart = document.getElementById('finance-last12-journal-chart');
  journalChart.innerHTML = monthly.map(item => {
    const revW = Math.max(0, item.journalRevenue / journalMaxValue * 100);
    const costW = Math.max(0, item.journalCost / journalMaxValue * 100);
    return `<div class="finance-bar-row"><span class="finance-bar-label">${financeMonthLabel(item.month)}</span><div class="finance-bar-track"><div class="finance-bar revenue" style="width:${revW}%"></div><div class="finance-bar cost" style="width:${costW}%"></div></div><span class="finance-bar-value">${financeMoney(item.journalNet)}</span></div>`;
  }).join('');

  const now = new Date();
  const currentKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const prevDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const prevKey = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}`;
  const [current, previous] = await Promise.all([getFinanceMonth(currentKey), getFinanceMonth(prevKey)]);

  const renderMonthCompare = (targetId, currentValue, previousValue, label) => {
    const delta = currentValue - previousValue;
    const deltaPct = previousValue !== 0 ? (delta / Math.abs(previousValue)) * 100 : null;
    document.getElementById(targetId).innerHTML = `
      <div class="finance-compare-grid">
        <div><small>${financeMonthLabel(currentKey)} ${currentKey.slice(0,4)}</small><strong>${financeMoney(currentValue)}</strong></div>
        <div><small>${financeMonthLabel(prevKey)} ${prevKey.slice(0,4)}</small><strong>${financeMoney(previousValue)}</strong></div>
      </div>
      <div class="finance-delta ${delta >= 0 ? 'positive' : 'negative'}">Zmiana zysku (${label}): ${delta >= 0 ? '+' : ''}${financeMoney(delta)}${deltaPct === null ? '' : ` (${deltaPct >= 0 ? '+' : ''}${deltaPct.toFixed(1).replace('.', ',')}%)`}</div>`;
  };
  const currentColoredProfit = current.revenue - current.cost;
  const previousColoredProfit = previous.revenue - previous.cost;
  const currentColoredTax = currentColoredProfit > 0 ? currentColoredProfit * taxRate : 0;
  const previousColoredTax = previousColoredProfit > 0 ? previousColoredProfit * taxRate : 0;
  renderMonthCompare('finance-month-compare', currentColoredProfit - currentColoredTax, previousColoredProfit - previousColoredTax, `po odjęciu podatku`);
  renderMonthCompare(
    'finance-month-compare-journal',
    current.journalRevenue - current.journalCost - currentColoredTax,
    previous.journalRevenue - previous.journalCost - previousColoredTax, `po odjęciu podatku`
  );

  const cardShare = yearlyTotals.revenue > 0 ? yearlyTotals.card / yearlyTotals.revenue * 100 : 0;
  document.getElementById('finance-payment-share').innerHTML = `
    <div class="finance-payment-total">${financeMoney(yearlyTotals.card)}</div>
    <div class="finance-payment-track"><div style="width:${Math.min(100, Math.max(0, cardShare))}%"></div></div>
    <div class="finance-payment-caption">${cardShare.toFixed(1).replace('.', ',')}% przychodów oznaczonych jako karta/BLIK</div>`;
}

function sumInventoryValue(items) {
  if (!Array.isArray(items) || !items.length) return 0;
  return items.reduce((sum, item) => {
    if (item && item.value !== undefined && item.value !== null && item.value !== '') {
      return sum + (Number(item.value) || 0);
    }
    const qty = Number(item?.quantity) || 0;
    const price = Number(item?.purchase_price) || 0;
    return sum + qty * price;
  }, 0);
}

function debounce(fn, delay = 250) {
  let timerId = null;
  return (...args) => {
    clearTimeout(timerId);
    timerId = setTimeout(() => fn(...args), delay);
  };
}

async function generateReport(isYearly = false) {
  const year = Number(selectedDate.slice(0, 4)) || new Date().getFullYear();
  const monthStr = selectedDate.slice(0, 7);
  const periodLabel = isYearly ? String(year) : monthStr;

  const descriptions = isYearly
    ? await DB.getDescriptionsForYear(year)
    : await DB.getAllDescriptionsForMonth(monthStr);

  const { totalYellow, totalOrange, totalRed, shopStats } = extractColoredNumbersAndShops(descriptions);
  const taxRate = (parseFloat(await DB.getSetting('tax_level', '12')) || 12) / 100;
  const storeMargin = parseFloat(await DB.getSetting('store_margin', '20')) || 20;

  const diff = totalYellow - totalOrange;
  const tax = diff > 0 ? diff * taxRate : 0;

  let shopsHtml = isYearly ? 'Brak poleceń ze sklepów w tym roku.' : 'Brak poleceń ze sklepów.';
  const entries = Object.entries(shopStats).sort((a, b) => b[1] - a[1]);
  if (entries.length > 0) {
    const lines = [isYearly ? 'Podsumowanie prowizji sklepów (roczne):' : 'Podsumowanie prowizji sklepów:'];
    let totalBlue = 0;
    for (const [phrase, count] of entries) {
      totalBlue += count;
      lines.push(`<span style="background-color:#55ffff; color:#000;">${escapeHtml(phrase)}: ${count} szt.</span>`);
    }
    const totalMarginVal = totalBlue * storeMargin;
    lines.push('----------------------------------------');
    lines.push(
      `ŁĄCZNIE: <span style="background-color:#55ffff; color:#000;">${totalBlue} szt.</span> | ` +
      `KWOTA: <span style="background-color:#55ffff; color:#000;">${totalMarginVal.toFixed(2)} zł</span>`
    );
    shopsHtml = lines.join('\n');
  }

  const titlePrefix = isYearly ? 'RAPORT ROCZNY' : 'RAPORT MIESIĘCZNY';
  const summaryHtml = `<pre style="font-family:'Courier New', monospace; font-size:13px; white-space:pre-wrap; margin:0;">
<span style="background-color:#E5E5E5; color:#000;">////////////////////////////////////////</span>
<b>${isYearly ? 'Raport roczny' : 'Raport miesięczny'}:    ${periodLabel}</b>
========================================
Przychody:            <span style="background-color:#ffff00; color:#000;">${totalYellow.toFixed(2).padStart(10)} zł</span>
W tym bezgotówkowo:   <span style="background-color:#e74c3c; color:#fff;">${totalRed.toFixed(2).padStart(10)} zł</span>

Koszty:               <span style="background-color:#ffaa00; color:#000;">${totalOrange.toFixed(2).padStart(10)} zł</span>
----------------------------------------
ZYSK:                 <span style="background-color:#008000; color:#fff;">${diff.toFixed(2).padStart(10)} zł</span>
PODATEK (${Math.round(taxRate * 100)}%):        <span style="background-color:#FF0000; color:#fff;">${tax.toFixed(2).padStart(10)} zł</span>

========================================
${shopsHtml}
</pre>`;

  let targetDate = selectedDate;
  if (isYearly) {
    targetDate = `${year}-12-31`;
  } else {
    const [y, m] = monthStr.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    targetDate = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  }

  openEntryModal({
    id: '',
    date: targetDate,
    address: `${titlePrefix}: ${periodLabel}`,
    revenue: 0,
    cost: Number(tax.toFixed(2)),
    description_html: summaryHtml
  });
}

// Modal wpisu dziennika
const entryModal = document.getElementById('entry-modal');
const entryEditor = document.getElementById('entry-editor');
let entryDraftPhotos = [];

function renderEntryPhotoPreview() {
  const host = document.getElementById('entry-photo-preview');
  host.innerHTML = '';
  entryDraftPhotos.forEach((rawPhoto, index) => {
    const photo = normalizeNotePhoto(rawPhoto);
    if (!photo) return;
    const item = document.createElement('div');
    item.className = 'note-photo-thumb';
    const img = document.createElement('img');
    img.src = photo.dataUrl;
    img.alt = photo.name || 'Zdjęcie wpisu';
    img.title = 'Kliknij, aby powiększyć';
    img.addEventListener('click', () => openNoteLightbox(entryDraftPhotos, index));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '✕';
    remove.title = 'Usuń zdjęcie';
    remove.addEventListener('click', () => {
      entryDraftPhotos.splice(index, 1);
      renderEntryPhotoPreview();
      scheduleFormDraftSave();
    });
    item.append(img, remove);
    host.appendChild(item);
  });
}

function openEntryModal(row = null) {
  document.getElementById('entry-modal-title').textContent = row && row.id ? 'Edytuj wpis' : 'Nowy wpis';
  document.getElementById('entry-id').value = row && row.id ? row.id : '';
  document.getElementById('entry-date').value = row ? row.date : selectedDate;
  document.getElementById('entry-address').value = row ? row.address : '';
  document.getElementById('entry-revenue').value = row && Number(row.revenue) ? String(row.revenue).replace('.', ',') : '';
  document.getElementById('entry-cost').value = row && Number(row.cost) ? String(row.cost).replace('.', ',') : '';
  ['entry-revenue', 'entry-cost'].forEach((id) => setFieldError(document.getElementById(id), ''));
  entryEditor.innerHTML = row ? sanitizeRichHtml(row.description_html) : '';
  entryDraftPhotos = row && Array.isArray(row.photos) ? row.photos.map(normalizeNotePhoto).filter(Boolean) : [];
  document.getElementById('entry-photos-input').value = '';
  renderEntryPhotoPreview();
  savedEditorRange = null;
  entryModal.classList.add('open');
  document.getElementById('entry-address').focus();
}

let savedEditorRange = null;

function saveEditorSelection() {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  let container = range.commonAncestorContainer;
  if (!container) return;
  if (!(container instanceof Node)) {
    container = range.startContainer;
  }
  if (!(container instanceof Node)) return;
  const targetNode = container.nodeType === Node.TEXT_NODE ? container.parentNode : container;
  if (targetNode && entryEditor.contains(targetNode)) {
    savedEditorRange = range.cloneRange();
  }
}

function restoreEditorSelection() {
  if (!savedEditorRange) return false;
  const selection = window.getSelection();
  if (!selection) return false;
  entryEditor.focus();
  selection.removeAllRanges();
  selection.addRange(savedEditorRange);
  return true;
}

function applyEditorColors(fg, bg) {
  if (!restoreEditorSelection()) return;
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  if (!entryEditor.contains(range.commonAncestorContainer)) return;
  const span = document.createElement('span');
  span.style.color = fg;
  span.style.backgroundColor = bg;
  if (!range.collapsed) {
    span.appendChild(range.extractContents());
    range.insertNode(span);
    range.setStartAfter(span);
    range.collapse(true);
  } else {
    span.innerHTML = '&nbsp;';
    range.insertNode(span);
    range.setStartAfter(span);
    range.collapse(true);
  }
  selection.removeAllRanges();
  selection.addRange(range);
  savedEditorRange = range.cloneRange();
  entryEditor.focus();
}

entryEditor.addEventListener('mouseup', saveEditorSelection);
entryEditor.addEventListener('keyup', saveEditorSelection);
entryEditor.addEventListener('touchend', () => setTimeout(saveEditorSelection, 0), { passive: true });
document.addEventListener('selectionchange', saveEditorSelection);

document.querySelectorAll('.editor-toolbar [data-cmd]').forEach((btn) => {
  btn.addEventListener('mousedown', (event) => event.preventDefault());
  btn.addEventListener('click', () => {
    restoreEditorSelection();
    document.execCommand(btn.dataset.cmd, false, null);
    saveEditorSelection();
  });
});

document.querySelectorAll('.preset-btn').forEach((btn) => {
  btn.addEventListener('mousedown', (event) => event.preventDefault());
  btn.addEventListener('click', () => applyEditorColors(btn.dataset.fg, btn.dataset.bg));
});

['entry-bg-color', 'entry-fg-color'].forEach((id) => {
  const control = document.getElementById(id);
  control.addEventListener('pointerdown', saveEditorSelection);
  control.addEventListener('focus', saveEditorSelection);
});
document.getElementById('btn-apply-custom-colors').addEventListener('mousedown', (event) => event.preventDefault());
document.getElementById('btn-apply-custom-colors').addEventListener('click', () => {
  applyEditorColors(document.getElementById('entry-fg-color').value, document.getElementById('entry-bg-color').value);
});

document.getElementById('btn-add-entry').addEventListener('click', () => openEntryModal(null));
document.getElementById('btn-cancel-entry').addEventListener('click', () => entryModal.classList.remove('open'));

// Pełnoekranowe pisanie (wpis dziennika i notatka)
const smallScreen = window.matchMedia('(max-width: 960px)');

// wysokość widocznego obszaru, czyli ekranu bez klawiatury telefonu
function syncVisibleArea() {
  const vv = window.visualViewport;
  if (!vv) return;
  document.documentElement.style.setProperty('--vv-top', `${vv.offsetTop}px`);
  document.documentElement.style.setProperty('--vv-height', `${vv.height}px`);
}
window.visualViewport?.addEventListener('resize', syncVisibleArea);
window.visualViewport?.addEventListener('scroll', syncVisibleArea);

function setTextFullscreen(box, on) {
  const toggle = box.querySelector('.text-fs-toggle');
  syncVisibleArea();
  box.classList.toggle('is-fs', on);
  toggle.textContent = on ? '✕ Zmniejsz' : '⛶ Powiększ';
  toggle.setAttribute('aria-pressed', String(on));
}

document.querySelectorAll('.text-fs').forEach((box) => {
  const field = box.querySelector('textarea, [contenteditable="true"]');
  const toggle = box.querySelector('.text-fs-toggle');

  // na telefonie i tablecie powiększamy po dotknięciu pola
  field.addEventListener('click', () => {
    if (smallScreen.matches && !box.classList.contains('is-fs')) setTextFullscreen(box, true);
  });

  toggle.addEventListener('mousedown', (event) => event.preventDefault());
  toggle.addEventListener('click', () => {
    const on = !box.classList.contains('is-fs');
    setTextFullscreen(box, on);
    if (on) field.focus();
    else field.blur(); // chowa klawiaturę
  });

  // zamknięcie okna zawsze kończy tryb pełnoekranowy
  const modal = box.closest('.modal-backdrop');
  new MutationObserver(() => {
    if (!modal.classList.contains('open')) setTextFullscreen(box, false);
  }).observe(modal, { attributes: true, attributeFilter: ['class'] });
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  document.querySelectorAll('.text-fs.is-fs').forEach((box) => setTextFullscreen(box, false));
});

// Zdjęcia zapisujemy jako WebP 93%, bez zmiany wymiarów.
// Jeśli przeglądarka nie obsługuje dekodowania/enkodowania danego formatu,
// zachowujemy oryginalny plik zamiast ryzykować utratę zdjęcia.
const PHOTO_WEBP_QUALITY = 0.93;

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Nie udało się odczytać zdjęcia.'));
    reader.readAsDataURL(file);
  });
}

async function prepareOptimizedPhoto(file) {
  const original = {
    dataUrl: await readFileAsDataUrl(file),
    name: file.name,
    type: file.type || 'application/octet-stream',
    size: file.size
  };

  if (!['image/jpeg', 'image/png', 'image/webp'].includes((file.type || '').toLowerCase())) return original;
  if (typeof createImageBitmap !== 'function') return original;

  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
    if (!bitmap.width || !bitmap.height) return original;

    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) return original;
    context.drawImage(bitmap, 0, 0);

    const webpBlob = await new Promise((resolve) => {
      canvas.toBlob(resolve, 'image/webp', PHOTO_WEBP_QUALITY);
    });
    if (!webpBlob || webpBlob.type !== 'image/webp') return original;

    const dataUrl = await readFileAsDataUrl(webpBlob);
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'zdjecie';
    return {
      dataUrl,
      name: `${baseName}.webp`,
      type: 'image/webp',
      size: webpBlob.size,
      originalSize: file.size,
      width: bitmap.width,
      height: bitmap.height
    };
  } catch (error) {
    console.warn('Nie udało się skompresować zdjęcia do WebP — zachowano oryginał.', error);
    return original;
  } finally {
    if (bitmap && typeof bitmap.close === 'function') bitmap.close();
  }
}

document.getElementById('entry-photos-input').addEventListener('change', async (event) => {
  const files = Array.from(event.target.files || []);
  const addButton = document.getElementById('entry-photos-input');
  addButton.disabled = true;
  try {
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue;
      const photo = await prepareOptimizedPhoto(file);
      entryDraftPhotos.push(photo);
    }
  } catch (error) {
    alert(error.message || 'Nie udało się dodać zdjęcia.');
  } finally {
    addButton.disabled = false;
    event.target.value = '';
    renderEntryPhotoPreview();
    scheduleFormDraftSave();
  }
});

function validateHighlightedAmounts() {
  const normalizeColor = (value) => {
    const color = String(value || '').toLowerCase().replace(/\s+/g, '');
    if (color === 'yellow' || color === 'rgb(255,255,0)') return '#ffff00';
    if (color === 'orange' || color === 'rgb(255,170,0)') return '#ffaa00';
    if (color === 'rgb(231,76,60)') return '#e74c3c';
    return color;
  };
  const amountColors = new Set(['#ffff00', '#ffaa00', '#e74c3c']);
  const highlighted = [...entryEditor.querySelectorAll('[style]')].filter((el) =>
    amountColors.has(normalizeColor(el.style.backgroundColor))
  );

  const highlightedRoots = highlighted.filter((el) => {
    const ownColor = normalizeColor(el.style.backgroundColor);
    return !highlighted.some((parent) =>
      parent !== el &&
      normalizeColor(parent.style.backgroundColor) === ownColor &&
      parent.contains(el)
    );
  });

  for (const el of highlightedRoots) {
    const fragmentText = (el.textContent || '')
      .normalize('NFKC')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .trim();
    const amountMatch = fragmentText.match(/(?:^|\s)(\d+(?:,\d{1,2})?)$/);
    const textBeforeAmount = amountMatch
      ? fragmentText.slice(0, amountMatch.index).trimEnd()
      : '';
    const splitNumber = /[\d,.]$/.test(textBeforeAmount);
    if (!amountMatch || splitNumber) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      entryEditor.focus();
      alert(`Niepoprawna kwota w kolorowym fragmencie opisu: "${fragmentText}".\n\nKolorowy fragment powinien kończyć się kwotą zawierającą wyłącznie cyfry i opcjonalnie przecinek, np. „Rachunek 48,43”.`);
      return false;
    }
  }
  return true;
}

function setFieldError(input, message) {
  document.getElementById(`${input.id}-error`).textContent = message;
  input.setAttribute('aria-invalid', message ? 'true' : 'false');
}

['entry-revenue', 'entry-cost'].forEach((id) => {
  const input = document.getElementById(id);
  input.addEventListener('input', () => setFieldError(input, ''));
});

function parseJournalAmount(input, label) {
  const raw = input.value;
  setFieldError(input, '');
  if (raw.trim() === '') return 0;
  if (!/^\d+(,\d{1,2})?$/.test(raw)) {
    setFieldError(input, `${label}: błędna kwota. Wpisz np. 300,50 (bez kropek i spacji).`);
    return null;
  }
  return Number(raw.replace(',', '.'));
}

document.getElementById('btn-save-entry').addEventListener('click', async () => {
  if (!validateHighlightedAmounts()) return;

  const revenueInput = document.getElementById('entry-revenue');
  const costInput = document.getElementById('entry-cost');
  const revenue = parseJournalAmount(revenueInput, 'Przychód');
  const cost = parseJournalAmount(costInput, 'Koszt');
  if (revenue === null || cost === null) {
    (revenue === null ? revenueInput : costInput).focus();
    return;
  }

  const id = document.getElementById('entry-id').value;
  const payload = {
    date: document.getElementById('entry-date').value || selectedDate,
    address: document.getElementById('entry-address').value.trim(),
    revenue,
    cost,
    description_html: sanitizeRichHtml(entryEditor.innerHTML),
    photos: entryDraftPhotos.map((photo) => ({ ...photo }))
  };

  if (id) {
    await DB.updateEntry(id, payload);
  } else {
    await DB.addEntry(payload);
  }

  selectedDate = payload.date;
  const [y, m] = selectedDate.split('-').map(Number);
  viewYear = y;
  viewMonth = m - 1;

  entryModal.classList.remove('open');
  refreshDziennik();
});

// =======================================================
// 2. KALENDARZ / WIZYTY + PRZENIEŚ DO DZIENNIKA
// =======================================================
function parseTimeToMinutes(tStr) {
  if (!tStr) return null;
  const m = tStr.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}

function minutesToSlotKey(mins) {
  const s = Math.floor(mins / 30) * 30;
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

async function renderVisitCalendar(allVisits, allChecklists = []) {
  const grid = document.getElementById('vcal-grid');
  const label = document.getElementById('vcal-month-label');
  label.textContent = `${MONTH_NAMES[visitMonth]} ${visitYear}`;
  const visitToggle = document.getElementById('btn-toggle-vcal');
  if (visitToggle) visitToggle.textContent = visitFullMonth ? '▲ Zwiń do 2 tygodni' : '▼ Rozwiń pełny miesiąc';
  grid.innerHTML = '';

  for (const wd of WEEKDAYS) {
    const el = document.createElement('div');
    el.className = 'cal-weekday';
    el.textContent = wd;
    grid.appendChild(el);
  }

  const todayStr = todayISO();
  const cells = [];

  if (!visitFullMonth) {
    // Okno 2-tygodniowe kotwiczymy w wybranym dniu (jak w kalendarzu dziennika),
    // a nie w dzisiejszej dacie — dzięki temu ◀ ▶ i wybór dnia przesuwają widok.
    const anchor = new Date(`${visitSelectedDate}T12:00:00`);
    const startOfWeek = new Date(anchor);
    let dow = startOfWeek.getDay() - 1;
    if (dow === -1) dow = 6;
    startOfWeek.setDate(startOfWeek.getDate() - dow);

    const endOfWeek = new Date(startOfWeek);
    endOfWeek.setDate(endOfWeek.getDate() + 13);
    const fmt = (d) => `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`;
    label.textContent = `${fmt(startOfWeek)} – ${fmt(endOfWeek)} ${endOfWeek.getFullYear()}`;

    for (let i = 0; i < 14; i++) {
      const dObj = new Date(startOfWeek);
      dObj.setDate(dObj.getDate() + i);
      cells.push({ dateStr: formatDateISO(dObj), dayNum: dObj.getDate(), empty: false });
    }
  } else {
    label.textContent = `${MONTH_NAMES[visitMonth]} ${visitYear}`;
    const first = new Date(visitYear, visitMonth, 1);
    const last = new Date(visitYear, visitMonth + 1, 0);
    let offset = first.getDay() - 1;
    if (offset === -1) offset = 6;
    for (let i = 0; i < offset; i++) cells.push({ empty: true });
    for (let d = 1; d <= last.getDate(); d++) {
      const m = String(visitMonth + 1).padStart(2, '0');
      const dayStr = String(d).padStart(2, '0');
      cells.push({ dateStr: `${visitYear}-${m}-${dayStr}`, dayNum: d, empty: false });
    }
  }

  for (const c of cells) {
    const div = document.createElement('div');
    if (c.empty) {
      div.className = 'visit-cell empty';
      grid.appendChild(div);
      continue;
    }

    const dayVisits = allVisits.filter((v) => v.date === c.dateStr);
    div.className = 'visit-cell';
    if (c.dateStr === visitSelectedDate) div.classList.add('selected');
    if (c.dateStr === todayStr) div.classList.add('today');

    const hasSluzb = dayVisits.some((v) => v.all_day && v.type !== 'prywatny');
    const hasPriv = dayVisits.some((v) => v.all_day && v.type === 'prywatny');
    if (hasSluzb && hasPriv) div.classList.add('allday-both');
    else if (hasSluzb) div.classList.add('allday-sluzbowy');
    else if (hasPriv) div.classList.add('allday-prywatny');

    const topSpan = document.createElement('span');
    topSpan.textContent = c.dayNum;
    div.appendChild(topSpan);
    const dayChecklist = allChecklists.find((x) => x.date === c.dateStr);
    if (dayChecklist && Array.isArray(dayChecklist.items) && dayChecklist.items.length) {
      const marker = document.createElement('span');
      marker.className = `checklist-day-marker ${dayChecklist.items.every((x) => x.done) ? 'complete' : 'pending'}`;
      marker.textContent = '✓';
      marker.title = `Lista zadań: ${dayChecklist.items.filter((x) => x.done).length}/${dayChecklist.items.length}`;
      div.appendChild(marker);
    }

    const timed = dayVisits.filter((v) => !v.all_day);
    if (timed.length > 0) {
      const dots = document.createElement('div');
      dots.className = 'visit-dots';
      timed.slice(0, 4).forEach((v) => {
        const dot = document.createElement('span');
        dot.className = `vdot ${v.type === 'prywatny' ? 'private' : ''}`;
        dots.appendChild(dot);
      });
      div.appendChild(dots);
    }

    let longPressTimer = null;
    let longPressTriggered = false;
    let touchGesture = false;

    const startLongPress = () => {
      if (longPressTimer) clearTimeout(longPressTimer);
      longPressTriggered = false;
      longPressTimer = setTimeout(() => {
        longPressTimer = null;
        longPressTriggered = true;
        openDayChecklist(c.dateStr);
      }, 600);
    };
    const cancelLongPress = () => {
      if (longPressTimer) clearTimeout(longPressTimer);
      longPressTimer = null;
    };

    div.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'touch') return;
      if (event.button !== undefined && event.button !== 0) return;
      startLongPress();
    });
    div.addEventListener('pointerup', cancelLongPress);
    div.addEventListener('pointercancel', cancelLongPress);
    div.addEventListener('pointerleave', cancelLongPress);

    div.addEventListener('touchstart', (event) => {
      touchGesture = true;
      if (event.touches.length !== 1) {
        cancelLongPress();
        return;
      }
      startLongPress();
    }, { passive: true });
    div.addEventListener('touchmove', cancelLongPress, { passive: true });
    div.addEventListener('touchend', cancelLongPress, { passive: true });
    div.addEventListener('touchcancel', cancelLongPress, { passive: true });
    div.addEventListener('contextmenu', (event) => {
      if (touchGesture) event.preventDefault();
    });
    div.addEventListener('click', () => {
      if (longPressTriggered) {
        longPressTriggered = false;
        touchGesture = false;
        return;
      }
      touchGesture = false;
      visitSelectedDate = c.dateStr;
      const [y, m] = c.dateStr.split('-').map(Number);
      visitYear = y;
      visitMonth = m - 1;
      expandedVisitId = null;
      highlightedVisitId = null;
      refreshWizyty();
    });

    grid.appendChild(div);
  }
}

function buildVisitChip(v) {
  const isPriv = v.type === 'prywatny';
  const isHi = highlightedVisitId === v.id;
  const timeLabel = v.all_day ? 'Cały dzień' : (v.time || '');
  return `
    <div class="visit-chip ${isPriv ? 'prywatny' : ''} ${isHi ? 'highlighted' : ''}" data-visit-id="${v.id}">
      ${timeLabel ? `<strong>🕒 ${escapeHtml(timeLabel)}</strong> ` : ''}
      <span>${escapeHtml(v.address || 'Brak adresu')}</span>
      ${v.description ? `<div style="color:#555; font-size:calc(11.5px * var(--app-font-scale, 1)); margin-top:2px;">${escapeHtml(v.description)}</div>` : ''}
    </div>
  `;
}

function buildVisitPopover(v) {
  const isPriv = v.type === 'prywatny';
  const address = String(v.address || '').trim();
  const phone = String(v.client || '').trim();
  const phoneHref = phone.replace(/[^+\d]/g, '');
  const addressLink = address
    ? `<a class="visit-action-link visit-geo-link" href="geo:0,0?q=${encodeURIComponent(address)}" aria-label="Otwórz adres na mapie">${escapeHtml(address)} ↗</a>`
    : 'Brak adresu';
  const phoneLink = phone && phone !== 'Brak numeru' && phoneHref.replace(/\D/g, '').length >= 3
    ? `<a class="visit-action-link visit-tel-link" href="tel:${escapeHtml(phoneHref)}">${escapeHtml(phone)} ↗</a>`
    : escapeHtml(phone || 'Brak numeru');
  return `
    <div class="visit-popover ${isPriv ? 'prywatny' : ''}" data-popover-id="${v.id}">
      <div class="row-gap" style="justify-content:space-between; margin-bottom:6px;">
        <strong style="color:${isPriv ? '#2980b9' : '#d35400'};">
          ${v.all_day ? '📅 Cały dzień' : `🕒 ${escapeHtml(v.time || '')}`} · ${addressLink}
        </strong>
        <button type="button" class="btn btn-neutral btn-sm btn-close-pop">✕</button>
      </div>
      <div style="font-size:calc(13px * var(--app-font-scale, 1)); margin-bottom:4px;">📞 ${phoneLink}</div>
      ${v.description ? `<div style="font-size:calc(13px * var(--app-font-scale, 1)); color:#444; white-space:pre-wrap; margin-bottom:8px;">${escapeHtml(v.description)}</div>` : ''}
      <div class="row-gap">
        <button type="button" class="btn btn-warning btn-sm btn-edit-visit" data-id="${v.id}">✏️ Edytuj</button>
        <button type="button" class="btn btn-teal btn-sm btn-copy-visit" data-id="${v.id}">📋 Kopiuj</button>
        <button type="button" class="btn btn-purple btn-sm btn-move-to-journal" data-id="${v.id}">📋 Przenieś do Dziennika</button>
        <button type="button" class="btn btn-danger btn-sm btn-del-visit" data-id="${v.id}">🗑️ Usuń</button>
      </div>
    </div>
  `;
}

async function moveVisitToJournal(visit) {
  if (!visit) return;
  selectedDate = visit.date || todayISO();
  const [y, m] = selectedDate.split('-').map(Number);
  viewYear = y;
  viewMonth = m - 1;

  switchView('dziennik');

  const descParts = [];
  if (visit.time) descParts.push(`Godz. ${visit.time}`);
  if (visit.client && visit.client !== 'Brak numeru') descParts.push(`Tel.: ${visit.client}`);
  if (visit.description) descParts.push(visit.description);

  openEntryModal({
    id: '',
    date: selectedDate,
    address: visit.address || '',
    revenue: 0,
    cost: 0,
    description_html: descParts.length ? escapeHtml(descParts.join(' | ')) : ''
  });
}

async function refreshWizyty() {
  const [allVisits, allChecklists] = await Promise.all([DB.getAllVisits(), DB.getAllDayChecklists()]);
  await renderVisitCalendar(allVisits, allChecklists);

  document.getElementById('visit-selected-day-title').textContent = visitSelectedDate;
  const visitTodayButton = document.getElementById('btn-visit-today');
  const now = new Date();
  const isDifferentVisitMonth = visitFullMonth && (visitYear !== now.getFullYear() || visitMonth !== now.getMonth());
  if (visitTodayButton) visitTodayButton.hidden = (visitSelectedDate === todayISO() && !isDifferentVisitMonth);
  const dayVisits = allVisits.filter((v) => v.date === visitSelectedDate);

  const alldayZone = document.getElementById('visit-allday-zone');
  const allDayList = dayVisits.filter((v) => v.all_day);
  if (allDayList.length > 0) {
    alldayZone.innerHTML = `<strong style="font-size:calc(12px * var(--app-font-scale, 1)); color:#e67e22;">📅 Cały dzień:</strong>` +
      allDayList.map((v) => buildVisitChip(v) + (expandedVisitId === v.id ? buildVisitPopover(v) : '')).join('');
  } else {
    alldayZone.innerHTML = '';
  }

  const startMin = 7 * 60;
  const endMin = 19 * 60;
  const slots = new Map();
  const slotKeys = [];
  for (let m = startMin; m <= endMin; m += 30) {
    const k = minutesToSlotKey(m);
    slotKeys.push(k);
    slots.set(k, []);
  }
  const early = [];
  const late = [];

  for (const v of dayVisits.filter((x) => !x.all_day)) {
    const mins = parseTimeToMinutes(v.time);
    if (mins === null || mins < startMin) early.push(v);
    else if (mins > endMin) late.push(v);
    else slots.get(minutesToSlotKey(mins)).push(v);
  }

  const isToday = visitSelectedDate === todayISO();
  const nowMins = now.getHours() * 60 + now.getMinutes();
  const activeSlot = isToday && nowMins >= startMin && nowMins <= endMin ? minutesToSlotKey(nowMins) : null;

  let html = '';
  const dayChecklist = allChecklists.find((x) => x.date === visitSelectedDate);
  if (dayChecklist && Array.isArray(dayChecklist.items) && dayChecklist.items.length) {
    const doneCount = dayChecklist.items.filter((x) => x.done).length;
    const complete = doneCount === dayChecklist.items.length;
    html += `<button type="button" class="day-checklist-chip ${complete ? 'complete' : 'pending'}" id="btn-open-day-checklist">
      <span class="checklist-chip-icon">${complete ? '✓' : '☑'}</span>
      <span><strong>Lista zadań</strong><small>${doneCount} z ${dayChecklist.items.length} wykonanych</small></span>
      <span class="checklist-chip-arrow">›</span>
    </button>`;
  }
  if (early.length > 0) {
    html += `<div class="visit-overflow-section visit-overflow-early">
      <div class="visit-overflow-title">⏫ Przed 07:00</div>
      <div class="row-gap">${early.map((v) => buildVisitChip(v)).join('')}</div>
      ${early.map((v) => (expandedVisitId === v.id ? buildVisitPopover(v) : '')).join('')}
    </div>`;
  }

  for (const key of slotKeys) {
    const isHour = key.endsWith(':00');
    const list = slots.get(key) || [];
    const slotStart = parseTimeToMinutes(key);
    let nowLineHtml = '';
    if (activeSlot === key && slotStart !== null) {
      const pct = Math.max(0, Math.min(100, ((nowMins - slotStart) / 30) * 100));
      nowLineHtml = `<div class="now-line" style="top:${pct}%;"></div>`;
    }

    html += `
      <div class="slot-row ${isHour ? 'is-hour' : ''}">
        ${nowLineHtml}
        <div class="slot-time-col" data-slot-time="${key}">${isHour ? key : ''}</div>
        <div class="slot-events-col" data-slot-time="${key}">${list.map((v) => buildVisitChip(v)).join('')}</div>
      </div>
      ${list.map((v) => (expandedVisitId === v.id ? buildVisitPopover(v) : '')).join('')}
    `;
  }

  if (late.length > 0) {
    html += `<div class="visit-overflow-section visit-overflow-late">
      <div class="visit-overflow-title">⏬ Po 19:00</div>
      <div class="row-gap">${late.map((v) => buildVisitChip(v)).join('')}</div>
      ${late.map((v) => (expandedVisitId === v.id ? buildVisitPopover(v) : '')).join('')}
    </div>`;
  }

  const timeline = document.getElementById('visit-timeline');
  timeline.innerHTML = html;
  const checklistButton = document.getElementById('btn-open-day-checklist');
  if (checklistButton) checklistButton.addEventListener('click', () => openDayChecklist(visitSelectedDate));

  document.querySelectorAll('#view-wizyty .visit-chip').forEach((chip) => {
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      const vid = Number(chip.dataset.visitId);
      expandedVisitId = expandedVisitId === vid ? null : vid;
      refreshWizyty();
    });
  });

  document.querySelectorAll('#view-wizyty [data-slot-time]').forEach((col) => {
    col.addEventListener('click', (e) => {
      if (e.target.closest('.visit-chip')) return;
      openVisitModal(null, col.dataset.slotTime);
    });
  });

  document.querySelectorAll('#view-wizyty .btn-close-pop').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      expandedVisitId = null;
      refreshWizyty();
    });
  });

  document.querySelectorAll('#view-wizyty .btn-edit-visit').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = allVisits.find((x) => x.id === Number(btn.dataset.id));
      if (v) openVisitModal(v);
    });
  });

  document.querySelectorAll('#view-wizyty .btn-copy-visit').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = allVisits.find((x) => x.id === Number(btn.dataset.id));
      if (v) openVisitModal({ ...v, id: '', date: visitSelectedDate });
    });
  });

  document.querySelectorAll('#view-wizyty .btn-move-to-journal').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = allVisits.find((x) => x.id === Number(btn.dataset.id));
      if (v) moveVisitToJournal(v);
    });
  });

  document.querySelectorAll('#view-wizyty .btn-del-visit').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (confirm('Usunąć tę wizytę?')) {
        await DB.deleteVisit(Number(btn.dataset.id));
        if (expandedVisitId === Number(btn.dataset.id)) expandedVisitId = null;
        refreshWizyty();
      }
    });
  });
}

// === CHECKLISTA DNIA ===
let activeChecklistDate = null;
let checklistDraft = [];

function renderChecklistEditor() {
  const list = document.getElementById('day-checklist-items');
  const pending = checklistDraft.filter((item) => !item.done);
  const completed = checklistDraft.filter((item) => item.done);
  checklistDraft = [...pending, ...completed];
  list.innerHTML = checklistDraft.map((item, index) => `
    <div class="checklist-edit-row ${item.done ? 'is-done' : ''}" data-task-index="${index}">
      <input type="checkbox" class="checklist-task-done" ${item.done ? 'checked' : ''} aria-label="Oznacz jako wykonane" />
      <input type="text" class="checklist-task-text" value="${escapeHtml(item.text)}" placeholder="Co trzeba zrobić?" aria-label="Treść zadania" />
      <button type="button" class="btn btn-danger btn-sm checklist-task-delete" aria-label="Usuń zadanie">✕</button>
    </div>`).join('');
  document.getElementById('day-checklist-progress').textContent =
    `${completed.length} z ${checklistDraft.length} wykonanych`;
}

async function openDayChecklist(date) {
  activeChecklistDate = date;
  const existing = await DB.getDayChecklist(date);
  checklistDraft = existing && Array.isArray(existing.items)
    ? existing.items.map((item) => ({ ...item }))
    : [];
  const savedChecklistDraft = await DB.getSetting('active_checklist_draft', null);
  if (savedChecklistDraft && savedChecklistDraft.date === date && Array.isArray(savedChecklistDraft.items)) {
    checklistDraft = savedChecklistDraft.items.map((item) => ({ ...item }));
  }
  document.getElementById('day-checklist-new-task').value = savedChecklistDraft?.date === date ? (savedChecklistDraft.pendingText || '') : '';
  document.getElementById('day-checklist-title').textContent = `Zadania na ${date}`;
  renderChecklistEditor();
  document.getElementById('day-checklist-modal').classList.add('open');
  setTimeout(() => document.getElementById('day-checklist-new-task').focus(), 50);
}

function closeDayChecklist() {
  document.getElementById('day-checklist-modal').classList.remove('open');
  DB.saveRawSetting('active_checklist_draft', null).catch(() => {});
  activeChecklistDate = null;
}

document.getElementById('btn-day-checklist-add').addEventListener('click', () => {
  const input = document.getElementById('day-checklist-new-task');
  const text = input.value.trim();
  if (!text) return;
  checklistDraft.push({ id: `task-${Date.now()}`, text, done: false });
  if (activeChecklistDate) DB.saveRawSetting('active_checklist_draft', { date: activeChecklistDate, items: checklistDraft, pendingText: '' }).catch(() => {});
  input.value = '';
  renderChecklistEditor();
  input.focus();
});

document.getElementById('day-checklist-new-task').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    document.getElementById('btn-day-checklist-add').click();
  }
});
document.getElementById('day-checklist-new-task').addEventListener('input', (event) => {
  if (activeChecklistDate) DB.saveRawSetting('active_checklist_draft', {
    date: activeChecklistDate, items: checklistDraft, pendingText: event.target.value
  }).catch(() => {});
});

document.getElementById('day-checklist-items').addEventListener('input', (event) => {
  const row = event.target.closest('.checklist-edit-row');
  if (!row || !event.target.classList.contains('checklist-task-text')) return;
  checklistDraft[Number(row.dataset.taskIndex)].text = event.target.value;
  DB.saveRawSetting('active_checklist_draft', { date: activeChecklistDate, items: checklistDraft, pendingText: document.getElementById('day-checklist-new-task').value }).catch(() => {});
});

document.getElementById('day-checklist-items').addEventListener('change', (event) => {
  const row = event.target.closest('.checklist-edit-row');
  if (!row || !event.target.classList.contains('checklist-task-done')) return;
  checklistDraft[Number(row.dataset.taskIndex)].done = event.target.checked;
  DB.saveRawSetting('active_checklist_draft', { date: activeChecklistDate, items: checklistDraft, pendingText: document.getElementById('day-checklist-new-task').value }).catch(() => {});
  renderChecklistEditor();
});

document.getElementById('day-checklist-items').addEventListener('click', (event) => {
  const button = event.target.closest('.checklist-task-delete');
  if (!button) return;
  const row = button.closest('.checklist-edit-row');
  checklistDraft.splice(Number(row.dataset.taskIndex), 1);
  if (activeChecklistDate) DB.saveRawSetting('active_checklist_draft', { date: activeChecklistDate, items: checklistDraft, pendingText: document.getElementById('day-checklist-new-task').value }).catch(() => {});
  renderChecklistEditor();
});

document.getElementById('btn-day-checklist-cancel').addEventListener('click', closeDayChecklist);
document.getElementById('btn-day-checklist-cancel-bottom').addEventListener('click', closeDayChecklist);
document.getElementById('btn-day-checklist-save').addEventListener('click', async () => {
  const cleaned = checklistDraft.map((item) => ({ ...item, text: item.text.trim() })).filter((item) => item.text);
  await DB.saveDayChecklist(activeChecklistDate, cleaned);
  closeDayChecklist();
  await refreshWizyty();
  await refreshDashboard();
});
document.getElementById('btn-day-checklist-delete').addEventListener('click', async () => {
  if (!activeChecklistDate || !confirm('Usunąć całą listę zadań dla tego dnia?')) return;
  await DB.deleteDayChecklist(activeChecklistDate);
  closeDayChecklist();
  await refreshWizyty();
});

const visitModal = document.getElementById('visit-modal');

function openVisitModal(v = null, defaultTime = '10:00') {
  document.getElementById('visit-modal-title').textContent = v && v.id ? 'Edytuj wizytę' : 'Nowa wizyta';
  document.getElementById('visit-id').value = v && v.id ? v.id : '';
  document.getElementById('visit-type').value = v ? (v.type || 'sluzbowy') : 'sluzbowy';
  document.getElementById('visit-date').value = v ? (v.date || visitSelectedDate) : visitSelectedDate;
  const isAllDay = v ? Boolean(v.all_day) : false;
  document.getElementById('visit-all-day').checked = isAllDay;
  document.getElementById('visit-time').disabled = isAllDay;
  document.getElementById('visit-time').value = v ? (v.time || defaultTime) : defaultTime;
  document.getElementById('visit-client').value = v ? (v.client === 'Brak numeru' ? '' : (v.client || '')) : '';
  document.getElementById('visit-address').value = v ? (v.address || '') : '';
  document.getElementById('visit-desc').value = v ? (v.description || '') : '';
  visitModal.classList.add('open');
}

document.getElementById('visit-all-day').addEventListener('change', (e) => {
  document.getElementById('visit-time').disabled = e.target.checked;
});

document.getElementById('btn-add-visit').addEventListener('click', () => openVisitModal(null, '10:00'));
document.getElementById('btn-cancel-visit').addEventListener('click', () => visitModal.classList.remove('open'));

document.getElementById('btn-save-visit').addEventListener('click', async () => {
  const id = document.getElementById('visit-id').value;
  const payload = {
    type: document.getElementById('visit-type').value,
    date: document.getElementById('visit-date').value || visitSelectedDate,
    all_day: document.getElementById('visit-all-day').checked,
    time: document.getElementById('visit-time').value,
    client: document.getElementById('visit-client').value.trim() || 'Brak numeru',
    address: document.getElementById('visit-address').value.trim(),
    description: document.getElementById('visit-desc').value.trim()
  };

  if (id) await DB.updateVisit(id, payload);
  else await DB.addVisit(payload);

  visitSelectedDate = payload.date;
  const [y, m] = visitSelectedDate.split('-').map(Number);
  visitYear = y;
  visitMonth = m - 1;
  visitModal.classList.remove('open');
  refreshWizyty();
});

// Wyszukiwarka wizyt i notatek
document.getElementById('visit-global-search').addEventListener('input', async (e) => {
  const q = e.target.value.trim().toLowerCase();
  const panel = document.getElementById('visit-search-results');
  if (!q) {
    panel.style.display = 'none';
    panel.innerHTML = '';
    return;
  }

  const [visits, notes] = await Promise.all([DB.getAllVisits(), DB.getAllNotes()]);
  const vHits = visits.filter((v) =>
    `${v.date || ''} ${v.time || ''} ${v.client || ''} ${v.address || ''} ${v.description || ''}`.toLowerCase().includes(q)
  ).slice(0, 6);
  const nHits = notes.filter((n) =>
    `${n.title || ''} ${n.content || ''}`.toLowerCase().includes(q)
  ).slice(0, 6);

  panel.style.display = 'flex';
  if (!vHits.length && !nHits.length) {
    panel.innerHTML = '<div style="font-size:calc(12px * var(--app-font-scale, 1)); color:#7f8c8d;">Brak wyników.</div>';
    return;
  }

  let html = '';
  if (vHits.length) {
    html += `<div style="font-size:calc(11px * var(--app-font-scale, 1)); font-weight:700; color:#e67e22;">📅 Wizyty (${vHits.length})</div>`;
    vHits.forEach((v) => {
      html += `<button type="button" class="btn btn-neutral btn-sm" style="justify-content:flex-start; text-align:left;" data-jump-visit="${v.id}" data-jump-date="${v.date}">
        ${escapeHtml(v.date)} ${escapeHtml(v.time || 'Cały dzień')} · ${escapeHtml(v.address || 'Brak adresu')}
      </button>`;
    });
  }
  if (nHits.length) {
    html += `<div style="font-size:calc(11px * var(--app-font-scale, 1)); font-weight:700; color:#2980b9; margin-top:4px;">🗒️ Notatki (${nHits.length})</div>`;
    nHits.forEach((n) => {
      html += `<button type="button" class="btn btn-neutral btn-sm" style="justify-content:flex-start; text-align:left;" data-jump-note="${n.id}">
        ${escapeHtml(n.title)} — ${escapeHtml((n.content || '').slice(0, 45))}
      </button>`;
    });
  }
  panel.innerHTML = html;

  panel.querySelectorAll('[data-jump-visit]').forEach((b) => {
    b.addEventListener('click', () => {
      visitSelectedDate = b.dataset.jumpDate;
      expandedVisitId = Number(b.dataset.jumpVisit);
      highlightedVisitId = Number(b.dataset.jumpVisit);
      panel.style.display = 'none';
      refreshWizyty();
    });
  });

  panel.querySelectorAll('[data-jump-note]').forEach((b) => {
    b.addEventListener('click', () => {
      panel.style.display = 'none';
      switchView('notatki');
    });
  });
});

// =======================================================
// 3. REMANENT (INWENTARZ)
// =======================================================
async function loadRemanent() {
  const year = Number(document.getElementById('remanent-year-select').value);
  const filterQ = document.getElementById('remanent-search').value.trim().toLowerCase();
  const threshold = parseInt(await DB.getSetting('low_stock_threshold', '3'), 10) || 3;

  const items = await DB.getInventoryItems(year);
  const tbody = document.getElementById('remanent-table-body');
  tbody.innerHTML = '';
  
  const copyBanner = document.getElementById('remanent-copy-banner');
  const copyInfo = document.getElementById('remanent-copy-info');
  const copyBtn = document.getElementById('btn-copy-prev-remanent');

  if (copyBanner && copyInfo && copyBtn) {
    if (items.length === 0 && !filterQ) {
      const prevYear = year - 1;
      const prevItems = await DB.getInventoryItems(prevYear);
      if (prevItems.length > 0) {
        copyInfo.textContent = `Brak pozycji w spisie z natury za rok ${year}. Znaleziono ${prevItems.length} pozycji z roku ${prevYear}.`;
        copyBtn.textContent = `📋 Skopiuj remanent z 31.12.${prevYear} (${prevItems.length} pozycji)`;
        copyBtn.dataset.fromYear = String(prevYear);
        copyBtn.dataset.toYear = String(year);
        copyBanner.style.display = 'block';
      } else {
        copyBanner.style.display = 'none';
      }
    } else {
      copyBanner.style.display = 'none';
    }
  }

  let totalValue = 0;
  let displayedLp = 0; // Numeracja widocznych wierszy, niezależna od filtra.

  items.forEach((item, idx) => {
    totalValue += Number(item.value) || 0;
    if (filterQ && !(item.name || '').toLowerCase().includes(filterQ)) return;

    displayedLp += 1;

    const qty = Number(item.quantity) || 0;
    const actual = Number(item.actual_quantity) || 0;
    const price = Number(item.purchase_price) || 0;
    const val = Number(item.value) || 0;
    const diff = actual - qty;

    const tr = document.createElement('tr');
    tr.dataset.id = item.id;
    if (item.id === selectedInvRowId) tr.classList.add('selected-row');
    if (qty === 0) tr.classList.add('zero-stock');
    else if (qty <= threshold) tr.classList.add('low-stock');

    const diffColor = diff > 0 ? '#27ae60' : diff < 0 ? '#e74c3c' : '#2c3e50';
    const imgTag = safeImageSrc(item.image_data) ? `<img src="${safeImageSrc(item.image_data)}" class="thumb-img" alt="" />` : '';

    tr.innerHTML = `
      <td>${displayedLp}</td>
      <td>${imgTag}<strong>${escapeHtml(item.name)}</strong></td>
      <td class="center">${escapeHtml(item.unit)}</td>
      <td class="num">${price.toFixed(2)}</td>
      <td class="num">${qty.toFixed(3)}</td>
      <td class="num">${val.toFixed(2)}</td>
      <td class="num">${actual.toFixed(3)}</td>
      <td class="num" style="color:${diffColor}; font-weight:700;">${diff >= 0 ? '+' : ''}${diff.toFixed(3)}</td>
      <td class="center">
        <button class="btn btn-neutral btn-sm btn-edit-inv">✏️</button>
        <button class="btn btn-danger btn-sm btn-del-inv">🗑</button>
      </td>
    `;

    tr.addEventListener('click', () => {
      selectedInvRowId = item.id;
      document.querySelectorAll('#remanent-table-body tr').forEach((r) => r.classList.remove('selected-row'));
      tr.classList.add('selected-row');
    });
    bindRowDoubleActivate(tr, () => openInvModal(item));

    tr.querySelector('.btn-edit-inv').addEventListener('click', (e) => {
      e.stopPropagation();
      openInvModal(item);
    });

    tr.querySelector('.btn-del-inv').addEventListener('click', async (e) => {
      e.stopPropagation();
      if (confirm(`Usunąć towar "${item.name}"?`)) {
        await DB.deleteInventoryItem(item.id);
        loadRemanent();
      }
    });

    tbody.appendChild(tr);
  });

  document.getElementById('remanent-total-label').textContent = `ŁĄCZNA WARTOŚĆ SPISU: ${totalValue.toFixed(2)} zł`;
}

async function moveInventoryRow(direction) {
  if (!selectedInvRowId) return;
  const year = Number(document.getElementById('remanent-year-select').value);
  const items = await DB.getInventoryItems(year);
  const idx = items.findIndex((x) => x.id === selectedInvRowId);
  if (idx === -1) return;
  const newIdx = idx + direction;
  if (newIdx < 0 || newIdx >= items.length) return;

  const ids = items.map((x) => x.id);
  const [moved] = ids.splice(idx, 1);
  ids.splice(newIdx, 0, moved);
  await DB.updateInventoryLps(ids);
  loadRemanent();
}

const invModal = document.getElementById('inv-modal');

function recalcInvModal() {
  const price = parseFloat(document.getElementById('inv-price').value) || 0;
  const qty = parseFloat(document.getElementById('inv-qty').value) || 0;
  const actual = parseFloat(document.getElementById('inv-actual').value) || 0;
  const val = price * qty;
  const diff = actual - qty;

  document.getElementById('inv-calc-value').textContent = `${val.toFixed(2)} zł`;
  const diffEl = document.getElementById('inv-calc-diff');
  diffEl.textContent = `${diff >= 0 ? '+' : ''}${diff.toFixed(3)}`;
  diffEl.style.color = diff > 0 ? '#27ae60' : diff < 0 ? '#e74c3c' : '#2c3e50';
}

function openInvModal(item = null) {
  document.getElementById('inv-modal-title').textContent = item ? 'Edytuj towar' : 'Dodaj towar';
  document.getElementById('inv-id').value = item ? item.id : '';
  document.getElementById('inv-name').value = item ? item.name : '';
  document.getElementById('inv-unit').value = item ? item.unit : 'szt.';
  document.getElementById('inv-price').value = item ? item.purchase_price : 0;
  document.getElementById('inv-qty').value = item ? item.quantity : 0;
  document.getElementById('inv-actual').value = item ? item.actual_quantity : 0;
  document.getElementById('inv-image-file').value = '';

  currentInvImageData = item && item.image_data ? item.image_data : '';
  const prev = document.getElementById('inv-image-preview');
  if (currentInvImageData) {
    prev.src = currentInvImageData;
    prev.style.display = 'inline-block';
  } else {
    prev.style.display = 'none';
  }

  recalcInvModal();
  invModal.classList.add('open');
  document.getElementById('inv-name').focus();
}

document.getElementById('inv-price').addEventListener('input', recalcInvModal);
document.getElementById('inv-qty').addEventListener('input', recalcInvModal);
document.getElementById('inv-actual').addEventListener('input', recalcInvModal);

// Przyciski + / - przy polach ilości w formularzu towaru
function changeInputValue(inputId, delta) {
  const input = document.getElementById(inputId);
  const current = parseFloat(input.value) || 0;
  // zaokrąglenie do 3 miejsc (np. kg), bez schodzenia poniżej zera
  input.value = Math.max(0, Math.round((current + delta) * 1000) / 1000);
  // to samo zdarzenie co przy ręcznym wpisaniu: przelicza wartość i różnicę
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

document.querySelectorAll('[data-step-target]').forEach((btn) => {
  btn.addEventListener('click', () => {
    changeInputValue(btn.dataset.stepTarget, Number(btn.dataset.step));
  });
});

document.getElementById('inv-image-file').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const maxDim = 120;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      currentInvImageData = canvas.toDataURL('image/jpeg', 0.75);
      scheduleFormDraftSave();
      const prev = document.getElementById('inv-image-preview');
      prev.src = currentInvImageData;
      prev.style.display = 'inline-block';
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
});

document.getElementById('btn-clear-inv-img').addEventListener('click', () => {
  currentInvImageData = '';
  document.getElementById('inv-image-file').value = '';
  document.getElementById('inv-image-preview').style.display = 'none';
  scheduleFormDraftSave();
});

document.getElementById('btn-add-inv').addEventListener('click', () => openInvModal(null));
document.getElementById('btn-goto-fixed-assets').addEventListener('click', () => {
  const card = document.getElementById('fixed-assets-table-body').closest('.panel-card');
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
});
document.getElementById('btn-cancel-inv').addEventListener('click', () => invModal.classList.remove('open'));
document.getElementById('btn-inv-up').addEventListener('click', () => moveInventoryRow(-1));
document.getElementById('btn-inv-down').addEventListener('click', () => moveInventoryRow(1));

document.getElementById('btn-save-inv').addEventListener('click', async () => {
  const id = document.getElementById('inv-id').value;
  const year = Number(document.getElementById('remanent-year-select').value);
  const payload = {
    year,
    name: document.getElementById('inv-name').value.trim(),
    unit: document.getElementById('inv-unit').value.trim() || 'szt.',
    purchase_price: parseFloat(document.getElementById('inv-price').value) || 0,
    quantity: parseFloat(document.getElementById('inv-qty').value) || 0,
    actual_quantity: parseFloat(document.getElementById('inv-actual').value) || 0,
    image_data: currentInvImageData
  };

  if (!payload.name) {
    alert('Podaj nazwę towaru.');
    return;
  }

  if (id) {
    await DB.updateInventoryItem(id, payload);
  } else {
    const existing = await DB.getInventoryItems(year);
    payload.lp = existing.length + 1;
    await DB.addInventoryItem(payload);
  }

  invModal.classList.remove('open');
  loadRemanent();
});

// Obsługa przycisku kopiowania remanentu z poprzedniego roku
document.getElementById('btn-copy-prev-remanent')?.addEventListener('click', async (e) => {
  const fromYear = Number(e.currentTarget.dataset.fromYear);
  const toYear = Number(e.currentTarget.dataset.toYear);
  if (!fromYear || !toYear) return;

  if (!confirm(`Skopiować 1:1 wszystkie pozycje z remanentu za rok ${fromYear} do roku ${toYear}?`)) {
    return;
  }

  const copiedCount = await DB.copyInventoryYear(fromYear, toYear);
  await loadRemanent();
  if (copiedCount === 0) {
    alert(`Nie skopiowano pozycji — remanent za rok ${toYear} ma już zapisane pozycje lub rok ${fromYear} jest pusty.`);
    return;
  }
  alert(`Skopiowano ${copiedCount} pozycji do remanentu za rok ${toYear}.`);
});

// =======================================================
// 3B. ŚRODKI TRWAŁE FIRMY
// =======================================================
const FA_CONDITION_META = {
  nowy: { label: 'Nowy', cls: 'fa-badge-nowy' },
  'używany': { label: 'Używany', cls: 'fa-badge-uzywany' },
  'zużyty': { label: 'Zużyty', cls: 'fa-badge-zuzyty' },
  w_likwidacji: { label: 'W likwidacji', cls: 'fa-badge-likwidacja' }
};

function formatFaDate(dateStr) {
  if (!dateStr) return '—';
  const parts = String(dateStr).split('-');
  if (parts.length === 3) return `${parts[2]}.${parts[1]}.${parts[0]}`;
  return dateStr;
}

async function loadFixedAssets() {
  const tbody = document.getElementById('fixed-assets-table-body');
  if (!tbody) return;

  const filterQ = (document.getElementById('fixed-assets-search')?.value || '').trim().toLowerCase();
  const assets = await DB.getFixedAssets();
  tbody.innerHTML = '';

  let totalValue = 0;
  let displayedLp = 0;

  assets.forEach((asset) => {
    const val = Number(asset.value) || 0;
    totalValue += val;

    const hay = `${asset.name || ''} ${asset.invoice_number || ''} ${asset.notes || ''}`.toLowerCase();
    if (filterQ && !hay.includes(filterQ)) return;

    displayedLp += 1;
    const cond = FA_CONDITION_META[asset.condition] || FA_CONDITION_META['używany'];
    const imgTag = safeImageSrc(asset.image_data) ? `<img src="${safeImageSrc(asset.image_data)}" class="thumb-img" alt="" />` : '';
    const notesTag = asset.notes ? `<div style="font-size:calc(11.5px * var(--app-font-scale, 1)); color:#666;">${escapeHtml(asset.notes)}</div>` : '';

    const tr = document.createElement('tr');
    tr.dataset.id = asset.id;
    if (asset.id === selectedFaRowId) tr.classList.add('selected-row');

    tr.innerHTML = `
      <td>${displayedLp}</td>
      <td>${imgTag}<strong>${escapeHtml(asset.name)}</strong>${notesTag}</td>
      <td class="center">${escapeHtml(formatFaDate(asset.purchase_date))}</td>
      <td class="center"><span class="fa-badge ${cond.cls}">${cond.label}</span></td>
      <td>${escapeHtml(asset.invoice_number || '—')}</td>
      <td class="num">${val.toFixed(2)} zł</td>
      <td class="center">
        <button class="btn btn-neutral btn-sm btn-edit-fa">✏️</button>
        <button class="btn btn-danger btn-sm btn-del-fa">🗑</button>
      </td>
    `;

    tr.addEventListener('click', () => {
      selectedFaRowId = asset.id;
      document.querySelectorAll('#fixed-assets-table-body tr').forEach((r) => r.classList.remove('selected-row'));
      tr.classList.add('selected-row');
    });
    bindRowDoubleActivate(tr, () => openFaModal(asset));

    tr.querySelector('.btn-edit-fa').addEventListener('click', (e) => {
      e.stopPropagation();
      openFaModal(asset);
    });

    tr.querySelector('.btn-del-fa').addEventListener('click', async (e) => {
      e.stopPropagation();
      if (confirm(`Usunąć środek trwały "${asset.name}"?`)) {
        await DB.deleteFixedAsset(asset.id);
        loadFixedAssets();
      }
    });

    tbody.appendChild(tr);
  });

  const totalLabel = document.getElementById('fixed-assets-total-label');
  if (totalLabel) {
    totalLabel.textContent = `ŁĄCZNA WARTOŚĆ ŚRODKÓW TRWAŁYCH: ${totalValue.toFixed(2)} zł`;
  }
}

async function moveFixedAssetRow(direction) {
  if (!selectedFaRowId) return;
  const assets = await DB.getFixedAssets();
  const idx = assets.findIndex((x) => x.id === selectedFaRowId);
  if (idx === -1) return;
  const newIdx = idx + direction;
  if (newIdx < 0 || newIdx >= assets.length) return;

  const ids = assets.map((x) => x.id);
  const [moved] = ids.splice(idx, 1);
  ids.splice(newIdx, 0, moved);
  await DB.updateFixedAssetsLps(ids);
  loadFixedAssets();
}

const faModal = document.getElementById('fa-modal');

function openFaModal(asset = null) {
  if (!faModal) return;
  document.getElementById('fa-modal-title').textContent = asset ? 'Edytuj środek trwały' : 'Dodaj środek trwały';
  document.getElementById('fa-id').value = asset ? asset.id : '';
  document.getElementById('fa-name').value = asset ? asset.name : '';
  document.getElementById('fa-purchase-date').value = asset ? (asset.purchase_date || '') : new Date().toISOString().slice(0, 10);
  document.getElementById('fa-condition').value = asset ? (asset.condition || 'używany') : 'używany';
  document.getElementById('fa-invoice').value = asset ? (asset.invoice_number || '') : '';
  document.getElementById('fa-value').value = asset ? (Number(asset.value) || 0) : 0;
  document.getElementById('fa-notes').value = asset ? (asset.notes || '') : '';
  document.getElementById('fa-image-file').value = '';

  currentFaImageData = asset && asset.image_data ? asset.image_data : '';
  const prev = document.getElementById('fa-image-preview');
  if (currentFaImageData) {
    prev.src = currentFaImageData;
    prev.style.display = 'inline-block';
  } else {
    prev.style.display = 'none';
  }

  faModal.classList.add('open');
  document.getElementById('fa-name').focus();
}

document.getElementById('fa-image-file')?.addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const maxDim = 120;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      currentFaImageData = canvas.toDataURL('image/jpeg', 0.75);
      const prev = document.getElementById('fa-image-preview');
      prev.src = currentFaImageData;
      prev.style.display = 'inline-block';
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
});

document.getElementById('btn-clear-fa-img')?.addEventListener('click', () => {
  currentFaImageData = '';
  document.getElementById('fa-image-file').value = '';
  document.getElementById('fa-image-preview').style.display = 'none';
});

document.getElementById('btn-add-fa')?.addEventListener('click', () => openFaModal(null));
document.getElementById('btn-cancel-fa')?.addEventListener('click', () => faModal?.classList.remove('open'));
document.getElementById('btn-fa-up')?.addEventListener('click', () => moveFixedAssetRow(-1));
document.getElementById('btn-fa-down')?.addEventListener('click', () => moveFixedAssetRow(1));
document.getElementById('fixed-assets-search')?.addEventListener('input', () => loadFixedAssets());

document.getElementById('btn-save-fa')?.addEventListener('click', async () => {
  const id = document.getElementById('fa-id').value;
  const payload = {
    name: document.getElementById('fa-name').value.trim(),
    purchase_date: document.getElementById('fa-purchase-date').value,
    condition: document.getElementById('fa-condition').value || 'używany',
    invoice_number: document.getElementById('fa-invoice').value.trim(),
    value: parseFloat(document.getElementById('fa-value').value) || 0,
    notes: document.getElementById('fa-notes').value.trim(),
    image_data: currentFaImageData
  };

  if (!payload.name) {
    alert('Podaj nazwę środka trwałego.');
    return;
  }

  if (id) {
    await DB.updateFixedAsset(id, payload);
  } else {
    const existing = await DB.getFixedAssets();
    payload.lp = existing.length + 1;
    await DB.addFixedAsset(payload);
  }

  faModal?.classList.remove('open');
  loadFixedAssets();
});

document.getElementById('btn-print-fa')?.addEventListener('click', async () => {
  const assets = await DB.getFixedAssets();
  const printDate = prompt('Podaj datę sporządzenia ewidencji środków trwałych (DD.MM.RRRR):', new Date().toLocaleDateString('pl-PL'));
  if (!printDate) return;

  let total = 0;
  const rowsHtml = assets.map((asset, idx) => {
    const val = Number(asset.value) || 0;
    total += val;
    const condLabel = (FA_CONDITION_META[asset.condition]?.label) || asset.condition || 'Używany';
    return `
      <tr>
        <td style="text-align:center;">${idx + 1}</td>
        <td>${escapeHtml(asset.name)}${asset.notes ? `<br/><small>${escapeHtml(asset.notes)}</small>` : ''}</td>
        <td style="text-align:center;">${escapeHtml(formatFaDate(asset.purchase_date))}</td>
        <td style="text-align:center;">${escapeHtml(condLabel)}</td>
        <td>${escapeHtml(asset.invoice_number || '—')}</td>
        <td style="text-align:right;">${val.toFixed(2)}</td>
      </tr>
    `;
  }).join('');

  const printArea = document.getElementById('print-area');
  printArea.style.display = 'block';
  printArea.innerHTML = `
    <h2 style="text-align:center; margin-bottom:4px;">EWIDENCJA ŚRODKÓW TRWAŁYCH</h2>
    <p style="text-align:center; margin-bottom:16px;">stan na dzień ${escapeHtml(printDate)} r.</p>
    <table style="width:100%; border-collapse:collapse; font-size:11px;" border="1">
      <thead>
        <tr style="background:#e5e5e5;">
          <th>Lp</th>
          <th>Nazwa środka trwałego</th>
          <th>Data zakupu</th>
          <th>Aktualny stan</th>
          <th>Nr faktury</th>
          <th>Wartość (zł)</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
        <tr>
          <td></td>
          <td colspan="3">Ewidencję zakończono na pozycji: ${assets.length}</td>
          <td style="text-align:right;"><strong>SUMA:</strong></td>
          <td style="text-align:right;"><strong>${total.toFixed(2)} zł</strong></td>
        </tr>
      </tbody>
    </table>
    <div style="display:flex; justify-content:space-around; margin-top:45px; font-size:11px; text-align:center;">
      <div>........................................<br/>podpis osoby sporządzającej</div>
      <div>........................................<br/>podpis właściciela</div>
    </div>
  `;

  window.print();
  printArea.style.display = 'none';
});


document.getElementById('btn-print-inv').addEventListener('click', async () => {
  const year = Number(document.getElementById('remanent-year-select').value);
  const items = await DB.getInventoryItems(year);
  const printDate = prompt('Podaj datę sporządzenia spisu (DD.MM.RRRR):', new Date().toLocaleDateString('pl-PL'));
  if (!printDate) return;

  let total = 0;
  const rowsHtml = items.map((item, idx) => {
    const qty = Number(item.quantity) || 0;
    const price = Number(item.purchase_price) || 0;
    const val = qty * price;
    total += val;
    return `
      <tr>
        <td style="text-align:center;">${idx + 1}</td>
        <td>${escapeHtml(item.name)}</td>
        <td style="text-align:center;">${escapeHtml(item.unit)}</td>
        <td style="text-align:right;">${qty.toFixed(3)}</td>
        <td style="text-align:right;">${price.toFixed(2)}</td>
        <td style="text-align:right;">${val.toFixed(2)}</td>
      </tr>
    `;
  }).join('');

  const printArea = document.getElementById('print-area');
  printArea.style.display = 'block';
  printArea.innerHTML = `
    <h2 style="text-align:center; margin-bottom:4px;">SPIS Z NATURY ZA ROK ${year}</h2>
    <p style="text-align:center; margin-bottom:16px;">sporządzony na dzień ${escapeHtml(printDate)} r.</p>
    <table style="width:100%; border-collapse:collapse; font-size:11px;" border="1">
      <thead>
        <tr style="background:#e5e5e5;">
          <th>Lp</th>
          <th>Rodzaj materiału lub towaru handlowego</th>
          <th>J.m.</th>
          <th>Ilość</th>
          <th>Cena jedn. (zł)</th>
          <th>Wartość razem (zł)</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
        <tr>
          <td></td>
          <td colspan="3">Spis zakończono na pozycji: ${items.length}</td>
          <td style="text-align:right;"><strong>SUMA:</strong></td>
          <td style="text-align:right;"><strong>${total.toFixed(2)} zł</strong></td>
        </tr>
      </tbody>
    </table>
    <div style="display:flex; justify-content:space-around; margin-top:45px; font-size:11px; text-align:center;">
      <div>........................................<br/>podpis osoby sporządzającej</div>
      <div>........................................<br/>podpis właściciela / komisji</div>
    </div>
  `;

  window.print();
  printArea.style.display = 'none';
});

// =======================================================
// 4. WYCENY (KREATOR + ARCHIWUM + PDF)
// =======================================================
document.getElementById('subtab-wycena-creator').addEventListener('click', () => {
  document.getElementById('subtab-wycena-creator').classList.add('active');
  document.getElementById('subtab-wycena-archive').classList.remove('active');
  document.getElementById('wycena-creator-panel').style.display = 'flex';
  document.getElementById('wycena-archive-panel').style.display = 'none';
  loadWyceny();
});

document.getElementById('subtab-wycena-archive').addEventListener('click', () => {
  document.getElementById('subtab-wycena-archive').classList.add('active');
  document.getElementById('subtab-wycena-creator').classList.remove('active');
  document.getElementById('wycena-archive-panel').style.display = 'flex';
  document.getElementById('wycena-creator-panel').style.display = 'none';
  refreshWycenaArchive();
});

async function loadWyceny() {
  const items = await DB.getValuationItems();
  const taxRaw = parseFloat(await DB.getSetting('tax_level', '12'));
  const healthRaw = parseFloat(await DB.getSetting('health_contribution_rate', '9'));
  const taxPct = Number.isFinite(taxRaw) ? taxRaw : 12;
  const healthPct = Number.isFinite(healthRaw) ? healthRaw : 9;
  const tbody = document.getElementById('wycena-table-body');
  tbody.innerHTML = '';

  let totalSale = 0;
  let totalPurchase = 0;

  for (const r of items) {
    const purchase = Number(r.purchase_price) || 0;
    const sale = Number(r.sale_price) || 0;
    const qty = Number(r.quantity) || 0;
    const val = Number(r.total_value) || (sale * qty);

    totalSale += val;
    totalPurchase += purchase * qty;

    const tr = document.createElement('tr');
    if (r.id === selectedWycenaRowId) tr.classList.add('selected-row');
    tr.innerHTML = `
      <td><strong>${escapeHtml(r.name)}</strong></td>
      <td class="num">${purchase.toFixed(2)} zł</td>
      <td class="num">${sale.toFixed(2)} zł</td>
      <td class="num">${qty.toFixed(2)}</td>
      <td class="num">${val.toFixed(2)} zł</td>
      <td>${escapeHtml(r.notes)}</td>
      <td class="center">
        <button class="btn btn-neutral btn-sm btn-edit-wyc">✎</button>
        <button class="btn btn-danger btn-sm btn-del-wyc">✕</button>
      </td>
    `;
    tr.addEventListener('click', () => {
      selectedWycenaRowId = r.id;
      document.querySelectorAll('#wycena-table-body tr').forEach((x) => x.classList.remove('selected-row'));
      tr.classList.add('selected-row');
    });
    bindRowDoubleActivate(tr, () => openWycenaItemModal(r));
    tr.querySelector('.btn-edit-wyc').addEventListener('click', (e) => {
      e.stopPropagation();
      openWycenaItemModal(r);
    });
    tr.querySelector('.btn-del-wyc').addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!confirm(`Usunąć pozycję "${r.name}" z wyceny?`)) return;
      await DB.deleteValuationItem(r.id);
      loadWyceny();
    });
    tbody.appendChild(tr);
  }

  const grossMargin = totalSale - totalPurchase;
  const tax = Math.max(0, grossMargin * (taxPct / 100));
  const health = Math.max(0, grossMargin * (healthPct / 100));
  const netProfit = grossMargin - tax - health;

  document.getElementById('wycena-sum-brutto').textContent = `WARTOŚĆ OFERTY (BRUTTO): ${totalSale.toFixed(2)} zł`;
  document.getElementById('wycena-sum-tax').textContent = `PODATEK (${taxPct}%): ${tax.toFixed(2)} zł`;
  document.getElementById('wycena-sum-health').textContent = `SKŁADKA ZDROWOTNA (${healthPct}%): ${health.toFixed(2)} zł`;
  document.getElementById('wycena-sum-net').textContent = `ZYSK: ${netProfit.toFixed(2)} zł`;
}

async function refreshWycenaArchive() {
  const arch = await DB.getValuationArchive();
  const tbody = document.getElementById('wycena-archive-body');
  tbody.innerHTML = '';

  for (const r of arch) {
    const tr = document.createElement('tr');
    const firstLine = (r.client_address || '').split('\n')[0] || 'Bez klienta';
    tr.innerHTML = `
      <td>${escapeHtml(r.archive_date || '')}</td>
      <td>${escapeHtml(firstLine)}</td>
      <td class="num">${(Number(r.total_value) || 0).toFixed(2)} zł</td>
      <td class="center">
        <button class="btn btn-primary btn-sm btn-res-arch">Przywróć</button>
        <button class="btn btn-danger btn-sm btn-del-arch">Usuń</button>
      </td>
    `;
    tr.querySelector('.btn-res-arch').addEventListener('click', async () => {
      if (!confirm('Przywrócić tę ofertę do kreatora?')) return;
      await DB.clearValuationItems();
      activeWycenaArchiveId = r.id;
      document.getElementById('wycena-client').value = r.client_address || '';
      const list = Array.isArray(r.items) ? r.items : [];
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        await DB.addValuationItem({
          position: i,
          name: it.name || '',
          purchase_price: it.purchase_price || 0,
          margin: it.margin || 0,
          sale_price: it.sale_price || 0,
          quantity: it.quantity || 1,
          notes: it.notes || ''
        });
      }
      document.getElementById('subtab-wycena-creator').click();
    });

    tr.querySelector('.btn-del-arch').addEventListener('click', async () => {
      await DB.deleteFromValuationArchive(r.id);
      refreshWycenaArchive();
    });

    tbody.appendChild(tr);
  }
}

const wycenaItemModal = document.getElementById('wycena-item-modal');

function recalcWycenaItemModal() {
  const purchase = parseFloat(document.getElementById('wycena-item-purchase').value) || 0;
  const margin = parseFloat(document.getElementById('wycena-item-margin').value) || 0;
  const sale = parseFloat(document.getElementById('wycena-item-sale').value) || 0;
  const qty = parseFloat(document.getElementById('wycena-item-qty').value) || 0;
  document.getElementById('wycena-item-total').textContent = `${(sale * qty).toFixed(2)} zł`;
  return { purchase, margin, sale, qty };
}

async function openWycenaItemModal(row = null) {
  const sel = document.getElementById('wycena-from-inv');
  sel.innerHTML = '<option value="">-- Wybierz towar z remanentu (opcjonalnie) --</option>';
  const currY = new Date().getFullYear();
  let inv = await DB.getInventoryItems(currY);
  if (!inv.length) inv = await DB.getInventoryItems(currY - 1);
  inv.forEach((it, idx) => {
    const opt = new Option(`${it.name} (${Number(it.purchase_price || 0).toFixed(2)} zł)`, String(idx));
    sel.add(opt);
  });

  sel.onchange = () => {
    const idx = parseInt(sel.value, 10);
    if (!isNaN(idx) && inv[idx]) {
      const p = Number(inv[idx].purchase_price) || 0;
      document.getElementById('wycena-item-name').value = inv[idx].name || '';
      document.getElementById('wycena-item-purchase').value = p;
      const m = parseFloat(document.getElementById('wycena-item-margin').value) || 0;
      document.getElementById('wycena-item-sale').value = (p * (1 + m / 100)).toFixed(2);
      recalcWycenaItemModal();
    }
  };

  document.getElementById('wycena-item-modal-title').textContent = row && row.id ? 'Edytuj pozycję' : 'Nowa pozycja';
  document.getElementById('wycena-item-id').value = row && row.id ? row.id : '';
  document.getElementById('wycena-item-name').value = row ? (row.name || '') : '';
  document.getElementById('wycena-item-notes').value = row ? (row.notes || '') : '';
  document.getElementById('wycena-item-purchase').value = row ? (row.purchase_price || 0) : 0;
  document.getElementById('wycena-item-margin').value = row ? (row.margin || 0) : 0;
  document.getElementById('wycena-item-sale').value = row ? (row.sale_price || 0) : 0;
  document.getElementById('wycena-item-qty').value = row ? (row.quantity || 1) : 1;
  recalcWycenaItemModal();
  wycenaItemModal.classList.add('open');
}

document.getElementById('wycena-item-purchase').addEventListener('input', () => {
  const p = parseFloat(document.getElementById('wycena-item-purchase').value) || 0;
  const m = parseFloat(document.getElementById('wycena-item-margin').value) || 0;
  document.getElementById('wycena-item-sale').value = (p * (1 + m / 100)).toFixed(2);
  recalcWycenaItemModal();
});

document.getElementById('wycena-item-margin').addEventListener('input', () => {
  const p = parseFloat(document.getElementById('wycena-item-purchase').value) || 0;
  const m = parseFloat(document.getElementById('wycena-item-margin').value) || 0;
  document.getElementById('wycena-item-sale').value = (p * (1 + m / 100)).toFixed(2);
  recalcWycenaItemModal();
});

document.getElementById('wycena-item-sale').addEventListener('input', () => {
  const p = parseFloat(document.getElementById('wycena-item-purchase').value) || 0;
  const s = parseFloat(document.getElementById('wycena-item-sale').value) || 0;
  if (p > 0) {
    document.getElementById('wycena-item-margin').value = (((s / p) - 1) * 100).toFixed(1);
  }
  recalcWycenaItemModal();
});

document.getElementById('wycena-item-qty').addEventListener('input', recalcWycenaItemModal);

document.getElementById('btn-add-wycena-item').addEventListener('click', () => openWycenaItemModal(null));
document.getElementById('btn-cancel-wycena-item').addEventListener('click', () => wycenaItemModal.classList.remove('open'));

document.getElementById('btn-save-wycena-item').addEventListener('click', async () => {
  const id = document.getElementById('wycena-item-id').value;
  const payload = {
    name: document.getElementById('wycena-item-name').value.trim(),
    notes: document.getElementById('wycena-item-notes').value.trim(),
    purchase_price: parseFloat(document.getElementById('wycena-item-purchase').value) || 0,
    margin: parseFloat(document.getElementById('wycena-item-margin').value) || 0,
    sale_price: parseFloat(document.getElementById('wycena-item-sale').value) || 0,
    quantity: parseFloat(document.getElementById('wycena-item-qty').value) || 0
  };
  if (id) await DB.updateValuationItem(id, payload);
  else {
    const existing = await DB.getValuationItems();
    payload.position = existing.length;
    await DB.addValuationItem(payload);
  }
  wycenaItemModal.classList.remove('open');
  loadWyceny();
});

document.getElementById('btn-wycena-clear').addEventListener('click', async () => {
  if (!confirm('Wyczyścić listę wyceny?')) return;
  await DB.clearValuationItems();
  activeWycenaArchiveId = null;
  document.getElementById('wycena-client').value = '';
  loadWyceny();
});

document.getElementById('btn-wycena-up').addEventListener('click', async () => {
  if (!selectedWycenaRowId) return;
  const items = await DB.getValuationItems();
  const idx = items.findIndex((x) => x.id === selectedWycenaRowId);
  if (idx > 0) {
    const ids = items.map((x) => x.id);
    [ids[idx - 1], ids[idx]] = [ids[idx], ids[idx - 1]];
    await DB.updateValuationPositions(ids);
    loadWyceny();
  }
});

document.getElementById('btn-wycena-down').addEventListener('click', async () => {
  if (!selectedWycenaRowId) return;
  const items = await DB.getValuationItems();
  const idx = items.findIndex((x) => x.id === selectedWycenaRowId);
  if (idx !== -1 && idx < items.length - 1) {
    const ids = items.map((x) => x.id);
    [ids[idx + 1], ids[idx]] = [ids[idx], ids[idx + 1]];
    await DB.updateValuationPositions(ids);
    loadWyceny();
  }
});

document.getElementById('btn-wycena-archive').addEventListener('click', async () => {
  const items = await DB.getValuationItems();
  const client = document.getElementById('wycena-client').value;
  const total = items.reduce((acc, r) => acc + (Number(r.total_value) || 0), 0);

  if (activeWycenaArchiveId !== null) {
    if (confirm('Zaktualizować istniejący wpis w archiwum? (Anuluj = zapisz jako nowy)')) {
      await DB.updateValuationInArchive(activeWycenaArchiveId, client, items, total);
      alert('Zaktualizowano wpis w archiwum.');
      return;
    }
  }
  await DB.saveValuationToArchive(client, items, total);
  activeWycenaArchiveId = null;
  alert('Oferta zapisana w archiwum.');
});

document.getElementById('btn-wycena-pdf').addEventListener('click', async () => {
  const items = await DB.getValuationItems();
  if (!items.length) return;
  const client = document.getElementById('wycena-client').value;
  let total = 0;
  const rowsHtml = items.map((it, i) => {
    const val = Number(it.total_value) || 0;
    total += val;
    return `
      <tr>
        <td style="text-align:center;">${i + 1}</td>
        <td>${escapeHtml(it.name)}${it.notes ? `<br/><small style="color:#555;">${escapeHtml(it.notes)}</small>` : ''}</td>
        <td style="text-align:right;">${(Number(it.sale_price) || 0).toFixed(2)}</td>
        <td style="text-align:right;">${(Number(it.quantity) || 0).toFixed(2)}</td>
        <td style="text-align:right;">${val.toFixed(2)}</td>
      </tr>
    `;
  }).join('');

  const printArea = document.getElementById('print-area');
  printArea.style.display = 'block';
  printArea.innerHTML = `
    <h2 style="text-align:center; margin-bottom:16px;">OFERTA HANDLOWA</h2>
    <p style="margin-bottom:4px; font-size:11px;"><strong>ZAMAWIAJĄCY / ADRESAT:</strong></p>
    <p style="margin-bottom:16px; white-space:pre-line;">${escapeHtml(client || '...')}</p>
    <table style="width:100%; border-collapse:collapse; font-size:11px;" border="1">
      <thead>
        <tr style="background:#e5e5e5;">
          <th>Lp</th>
          <th>Nazwa towaru / usługi</th>
          <th>Cena J.</th>
          <th>Ilość</th>
          <th>Wartość</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
        <tr>
          <td colspan="4" style="text-align:right;"><strong>SUMA:</strong></td>
          <td style="text-align:right;"><strong>${total.toFixed(2)} zł</strong></td>
        </tr>
      </tbody>
    </table>
  `;
  window.print();
  printArea.style.display = 'none';
});

// =======================================================
// 5. NOTATKI
// =======================================================
const noteModal = document.getElementById('note-modal');
let noteDraftPhotos = [];
let noteDraftChecklist = [];
let noteLightboxPhotos = [];
let noteLightboxIndex = 0;

function normalizeNotePhoto(photo) {
  if (typeof photo === 'string') return { dataUrl: photo, name: 'Zdjęcie' };
  if (photo && typeof photo === 'object') {
    const dataUrl = photo.dataUrl || photo.data_url || photo.src || '';
    return dataUrl ? { ...photo, dataUrl, name: photo.name || 'Zdjęcie' } : null;
  }
  return null;
}

function renderNotePhotoPreview() {
  const host = document.getElementById('note-photo-preview');
  host.innerHTML = '';
  noteDraftPhotos.forEach((rawPhoto, index) => {
    const photo = normalizeNotePhoto(rawPhoto);
    if (!photo) return;
    const item = document.createElement('div');
    item.className = 'note-photo-thumb';
    const img = document.createElement('img');
    img.src = photo.dataUrl;
    img.alt = photo.name;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '✕';
    remove.title = 'Usuń zdjęcie';
    remove.addEventListener('click', () => {
      noteDraftPhotos.splice(index, 1);
      renderNotePhotoPreview();
      scheduleFormDraftSave();
    });
    item.append(img, remove);
    host.appendChild(item);
  });
}

function renderNoteChecklistEditor() {
  const host = document.getElementById('note-checklist-items');
  if (!host) return;
  const pending = noteDraftChecklist.filter((item) => !item.done);
  const completed = noteDraftChecklist.filter((item) => item.done);
  noteDraftChecklist = [...pending, ...completed];
  host.innerHTML = noteDraftChecklist.map((item, index) => `
    <div class="note-checklist-edit-row ${item.done ? 'is-done' : ''}" data-task-index="${index}">
      <input type="checkbox" class="note-checklist-edit-done" ${item.done ? 'checked' : ''} aria-label="Oznacz zadanie jako wykonane" />
      <input type="text" class="note-checklist-edit-text" value="${escapeHtml(item.text)}" placeholder="Treść zadania..." aria-label="Treść zadania" />
      <button type="button" class="btn btn-danger btn-sm note-checklist-edit-delete" aria-label="Usuń zadanie">✕</button>
    </div>`).join('');
}

function openNoteModal(note = null) {
  noteModal.classList.remove('readonly-preview');
  document.getElementById('btn-save-note').style.display = '';
  document.getElementById('btn-cancel-note').textContent = 'Anuluj';
  document.getElementById('note-modal-title').textContent = note && note.id ? 'Edytuj notatkę' : 'Nowa notatka';
  document.getElementById('note-id').value = note && note.id ? note.id : '';
  document.getElementById('note-title').value = note ? (note.title || '') : '';
  document.getElementById('note-category').value = note ? (note.category || 'Ogólne') : 'Ogólne';
  document.getElementById('note-pinned').checked = note ? Boolean(note.pinned) : false;
  document.getElementById('note-urgent').checked = note ? Boolean(note.urgent) : false;
  document.getElementById('note-content').value = note ? (note.content || '') : '';
  noteDraftPhotos = note && Array.isArray(note.photos) ? note.photos.map(normalizeNotePhoto).filter(Boolean) : [];
  noteDraftChecklist = note && Array.isArray(note.checklist) ? note.checklist.map((item) => ({ ...item, text: String(item.text || ''), done: Boolean(item.done) })) : [];
  document.getElementById('note-photos-input').value = '';
  document.getElementById('note-checklist-new-task').value = '';
  renderNotePhotoPreview();
  renderNoteChecklistEditor();
  noteModal.classList.add('open');
}

function openNotePreview(note) {
  openNoteModal(note);
  noteModal.classList.add('readonly-preview');
  document.getElementById('note-modal-title').textContent = 'Podgląd notatki';
  document.getElementById('btn-save-note').style.display = 'none';
  document.getElementById('btn-cancel-note').textContent = 'Zamknij';
  ['note-title', 'note-category', 'note-pinned', 'note-urgent'].forEach(id => { document.getElementById(id).disabled = true; });
  document.getElementById('note-content').readOnly = true;
  document.querySelectorAll('#note-checklist-items input').forEach(input => { input.disabled = true; });
}

document.getElementById('btn-add-note').addEventListener('click', () => openNoteModal(null));
document.getElementById('btn-cancel-note').addEventListener('click', () => noteModal.classList.remove('open'));

function addNoteChecklistTask() {
  const input = document.getElementById('note-checklist-new-task');
  const text = input.value.trim();
  if (!text) return;
  noteDraftChecklist.push({ id: `note-task-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, text, done: false });
  input.value = '';
  renderNoteChecklistEditor();
  scheduleFormDraftSave();
  input.focus();
}
document.getElementById('btn-add-note-checklist-task').addEventListener('click', addNoteChecklistTask);
document.getElementById('note-checklist-new-task').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') { event.preventDefault(); addNoteChecklistTask(); }
});
document.getElementById('note-checklist-items').addEventListener('input', (event) => {
  const row = event.target.closest('.note-checklist-edit-row');
  if (!row || !event.target.classList.contains('note-checklist-edit-text')) return;
  const item = noteDraftChecklist[Number(row.dataset.taskIndex)];
  if (item) item.text = event.target.value;
  scheduleFormDraftSave();
});
document.getElementById('note-checklist-items').addEventListener('change', (event) => {
  const row = event.target.closest('.note-checklist-edit-row');
  if (!row || !event.target.classList.contains('note-checklist-edit-done')) return;
  const item = noteDraftChecklist[Number(row.dataset.taskIndex)];
  if (item) item.done = event.target.checked;
  renderNoteChecklistEditor();
  scheduleFormDraftSave();
});
document.getElementById('note-checklist-items').addEventListener('click', (event) => {
  const button = event.target.closest('.note-checklist-edit-delete');
  if (!button) return;
  const row = button.closest('.note-checklist-edit-row');
  noteDraftChecklist.splice(Number(row.dataset.taskIndex), 1);
  renderNoteChecklistEditor();
  scheduleFormDraftSave();
});

document.getElementById('note-photos-input').addEventListener('change', async (event) => {
  const files = Array.from(event.target.files || []);
  const inputEl = event.target;
  inputEl.disabled = true;
  try {
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue;
      const photo = await prepareOptimizedPhoto(file);
      noteDraftPhotos.push(photo);
    }
  } catch (error) {
    alert(error.message || 'Nie udało się dodać zdjęcia.');
  } finally {
    inputEl.disabled = false;
    inputEl.value = '';
    renderNotePhotoPreview();
    scheduleFormDraftSave();
  }
});

document.getElementById('btn-save-note').addEventListener('click', async () => {
  const id = document.getElementById('note-id').value;
  const payload = {
    title: document.getElementById('note-title').value.trim() || 'Bez tytułu',
    category: document.getElementById('note-category').value.trim() || 'Ogólne',
    pinned: document.getElementById('note-pinned').checked,
    urgent: document.getElementById('note-urgent').checked,
    content: document.getElementById('note-content').value.trim(),
    checklist: noteDraftChecklist.map((item) => ({ ...item, text: String(item.text || '').trim() })).filter((item) => item.text),
    photos: noteDraftPhotos
  };
  if (id) await DB.updateNote(id, payload);
  else await DB.addNote(payload);
  noteModal.classList.remove('open');
  await loadNotes();
});

let notePhotoZoom = 1;
let notePhotoPanX = 0;
let notePhotoPanY = 0;
const notePhotoPointers = new Map();
let notePhotoPinchStartDistance = 0;
let notePhotoPinchStartZoom = 1;
let notePhotoLastPointer = null;
let notePhotoSwipeStart = null;

const DEFAULT_NOTE_CATEGORIES = ['Ogólne', 'Dokumentacja', 'Rozliczenia', 'Sprzęt', 'Klient'];

function syncNoteCategoriesUI(notes = [], preferredFilter = null) {
  const filterSelect = document.getElementById('note-category-filter');
  const datalist = document.getElementById('note-category-options');

  const categories = [...DEFAULT_NOTE_CATEGORIES];
  const seen = new Set(categories.map((c) => c.toLowerCase()));

  for (const n of notes) {
    const cat = String(n.category || '').trim();
    if (!cat) continue;
    const key = cat.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      categories.push(cat);
    }
  }

  if (datalist) {
    datalist.innerHTML = categories
      .map((cat) => `<option value="${escapeHtml(cat)}"></option>`)
      .join('');
  }

  if (filterSelect) {
    const previousValue = preferredFilter !== null ? preferredFilter : filterSelect.value;
    const prevLower = String(previousValue || '').trim().toLowerCase();
    const matchedOption = categories.find((c) => c.toLowerCase() === prevLower);

    filterSelect.innerHTML = [
      '<option value="">Wszystkie kategorie</option>',
      ...categories.map((cat) => `<option value="${escapeHtml(cat)}">${escapeHtml(cat)}</option>`)
    ].join('');

    filterSelect.value = matchedOption || '';
  }
}

function resetNotePhotoZoom() {
  notePhotoZoom = 1;
  notePhotoPanX = 0;
  notePhotoPanY = 0;
  applyNotePhotoTransform();
}
function applyNotePhotoTransform() {
  const img = document.getElementById('note-photo-full');
  if (img) img.style.transform = `translate(${notePhotoPanX}px, ${notePhotoPanY}px) scale(${notePhotoZoom})`;
}
function setNotePhotoZoom(value) {
  notePhotoZoom = Math.max(1, Math.min(5, value));
  if (notePhotoZoom === 1) { notePhotoPanX = 0; notePhotoPanY = 0; }
  applyNotePhotoTransform();
}
function openNoteLightbox(photos, index = 0) {
  noteLightboxPhotos = photos.map(normalizeNotePhoto).filter(Boolean);
  if (!noteLightboxPhotos.length) return;
  noteLightboxIndex = Math.max(0, Math.min(index, noteLightboxPhotos.length - 1));
  renderNoteLightbox();
  document.getElementById('note-photo-lightbox').classList.add('open');
}
function renderNoteLightbox() {
  const photo = noteLightboxPhotos[noteLightboxIndex];
  const img = document.getElementById('note-photo-full');
  img.src = photo.dataUrl;
  img.alt = photo.name || 'Zdjęcie z notatki';
  img.style.transform = '';
  resetNotePhotoZoom();
  document.getElementById('note-photo-counter').textContent = `${noteLightboxIndex + 1} / ${noteLightboxPhotos.length}`;
  document.getElementById('note-photo-prev').disabled = noteLightboxPhotos.length < 2;
  document.getElementById('note-photo-next').disabled = noteLightboxPhotos.length < 2;
}
function moveNoteLightbox(delta) {
  if (!noteLightboxPhotos.length) return;
  noteLightboxIndex = (noteLightboxIndex + delta + noteLightboxPhotos.length) % noteLightboxPhotos.length;
  notePhotoPointers.clear();
  renderNoteLightbox();
}
function downloadCurrentNotePhoto() {
  const photo = noteLightboxPhotos[noteLightboxIndex];
  if (!photo || !photo.dataUrl) return;
  const link = document.createElement('a');
  const mime = (photo.dataUrl.match(/^data:([^;,]+)/i) || [])[1] || photo.type || 'image/jpeg';
  const extension = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic', 'image/heif': 'heif', 'image/avif': 'avif' })[mime.toLowerCase()] || 'img';
  const safeName = (photo.name || `zdjecie-${noteLightboxIndex + 1}`).replace(/[\\/:*?"<>|]+/g, '_');
  link.href = photo.dataUrl;
  link.download = safeName.includes('.') ? safeName : `${safeName}.${extension}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
}
function closeNoteLightbox() {
  document.getElementById('note-photo-lightbox').classList.remove('open');
  notePhotoPointers.clear();
}
document.getElementById('btn-close-note-lightbox').addEventListener('click', closeNoteLightbox);
document.getElementById('btn-download-note-photo').addEventListener('click', downloadCurrentNotePhoto);
document.getElementById('btn-photo-zoom-in').addEventListener('click', () => setNotePhotoZoom(notePhotoZoom + 0.5));
document.getElementById('btn-photo-zoom-out').addEventListener('click', () => setNotePhotoZoom(notePhotoZoom - 0.5));
document.getElementById('btn-photo-zoom-reset').addEventListener('click', resetNotePhotoZoom);
const notePhotoViewport = document.querySelector('.photo-lightbox-image-viewport');
notePhotoViewport.addEventListener('pointerdown', (event) => {
  notePhotoViewport.setPointerCapture(event.pointerId);
  notePhotoPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (notePhotoPointers.size === 1) {
    notePhotoLastPointer = { x: event.clientX, y: event.clientY };
    notePhotoSwipeStart = { x: event.clientX, y: event.clientY };
  } else if (notePhotoPointers.size === 2) {
    const pts = [...notePhotoPointers.values()];
    notePhotoPinchStartDistance = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    notePhotoPinchStartZoom = notePhotoZoom;
  }
});
notePhotoViewport.addEventListener('pointermove', (event) => {
  if (!notePhotoPointers.has(event.pointerId)) return;
  const previous = notePhotoPointers.get(event.pointerId);
  notePhotoPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (notePhotoPointers.size >= 2 && notePhotoPinchStartDistance > 0) {
    const pts = [...notePhotoPointers.values()];
    const distance = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    setNotePhotoZoom(notePhotoPinchStartZoom * distance / notePhotoPinchStartDistance);
  } else if (notePhotoPointers.size === 1 && notePhotoZoom > 1 && notePhotoLastPointer) {
    notePhotoPanX += event.clientX - previous.x;
    notePhotoPanY += event.clientY - previous.y;
    applyNotePhotoTransform();
  }
  notePhotoLastPointer = { x: event.clientX, y: event.clientY };
});
function finishNotePhotoPointer(event) {
  const start = notePhotoSwipeStart;
  notePhotoPointers.delete(event.pointerId);
  if (notePhotoPointers.size < 2) notePhotoPinchStartDistance = 0;
  if (notePhotoPointers.size === 0) {
    if (notePhotoZoom === 1 && start) {
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.2) moveNoteLightbox(dx < 0 ? 1 : -1);
    }
    notePhotoSwipeStart = null;
    notePhotoLastPointer = null;
  }
}
notePhotoViewport.addEventListener('pointerup', finishNotePhotoPointer);
notePhotoViewport.addEventListener('pointercancel', finishNotePhotoPointer);
document.getElementById('note-photo-prev').addEventListener('click', () => moveNoteLightbox(-1));
document.getElementById('note-photo-next').addEventListener('click', () => moveNoteLightbox(1));
document.addEventListener('keydown', (event) => {
  if (!document.getElementById('note-photo-lightbox').classList.contains('open')) return;
  if (event.key === 'Escape') closeNoteLightbox();
  if (event.key === 'ArrowLeft' && notePhotoZoom === 1) moveNoteLightbox(-1);
  if (event.key === 'ArrowRight' && notePhotoZoom === 1) moveNoteLightbox(1);
  if (event.key === '+' || event.key === '=') setNotePhotoZoom(notePhotoZoom + 0.5);
  if (event.key === '-') setNotePhotoZoom(notePhotoZoom - 0.5);
});

async function loadNotes() {
  const filterEl = document.getElementById('note-category-filter');
  const q = (document.getElementById('note-search').value || '').trim().toLowerCase();
  const list = await DB.getAllNotes();
  syncNoteCategoriesUI(list, filterEl ? filterEl.value : '');
  const catFilter = (filterEl?.value || '').trim().toLowerCase();

  const filtered = list
    .filter((n) => {
      const cat = String(n.category || 'Ogólne').toLowerCase();
      if (catFilter && cat !== catFilter) return false;
      if (!q) return true;
      return `${n.title || ''} ${n.content || ''} ${n.category || ''} ${(n.checklist || []).map((item) => item.text).join(' ')}`.toLowerCase().includes(q);
    })
    .sort((a, b) => {
      const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
      if (pinDiff !== 0) return pinDiff;
      return (a.order ?? 0) - (b.order ?? 0) || b.id - a.id;
    });

  const container = document.getElementById('notes-list');
  container.innerHTML = '';
  if (!filtered.length) {
    container.innerHTML = '<p style="color:#7f8c8d; text-align:center;">Brak notatek.</p>';
    return;
  }
  for (const n of filtered) {
    const photos = Array.isArray(n.photos) ? n.photos.map(normalizeNotePhoto).filter(Boolean) : [];
    const categoryLabel = escapeHtml(n.category || 'Ogólne');
    const div = document.createElement('div');
    const checklist = Array.isArray(n.checklist) ? n.checklist.filter((item) => String(item.text || '').trim()) : [];
    const checklistDone = checklist.filter((item) => item.done).length;
    const checklistComplete = checklist.length > 0 && checklistDone === checklist.length;
    div.className = `note-card ${n.urgent ? 'urgent' : ''} ${n.pinned ? 'pinned' : ''} ${checklist.length ? (checklistComplete ? 'note-checklist-complete' : 'note-checklist-pending') : ''}`;
    div.innerHTML = `
      <div class="row-gap" style="justify-content:space-between; margin-bottom:6px;">
        <div class="row-gap" style="gap:6px;">
          ${n.pinned ? '<span class="note-badge note-badge-pin">📌 Przypięta</span>' : ''}
          <strong>${n.urgent ? '🔥 ' : ''}${escapeHtml(n.title)}</strong>
          <span class="note-badge note-badge-cat">${categoryLabel}</span>
        </div>
        <small style="color:#7f8c8d;">${escapeHtml((n.created_at || '').slice(0, 16).replace('T', ' '))}</small>
      </div>
      <div style="white-space:pre-wrap; font-size:calc(13.5px * var(--app-font-scale, 1)); margin-bottom:8px;">${escapeHtml(n.content)}</div>
      ${checklist.length ? `<div class="note-checklist-card"><div class="note-checklist-heading"><strong>☑ Checklista</strong><small>${checklistDone} z ${checklist.length} wykonanych</small></div>${[...checklist.filter((item) => !item.done), ...checklist.filter((item) => item.done)].map((item) => `<label class="note-checklist-card-item ${item.done ? 'is-done' : ''}"><input type="checkbox" class="note-checklist-card-toggle" data-task-id="${escapeHtml(item.id || '')}" ${item.done ? 'checked' : ''}><span>${escapeHtml(item.text)}</span></label>`).join('')}</div>` : ''}
      ${photos.length ? `<div class="note-gallery" aria-label="Zdjęcia w notatce">${photos.map((p, i) => `<button type="button" class="note-gallery-item" data-photo-index="${i}" aria-label="Otwórz zdjęcie ${i + 1}"><img src="${escapeHtml(safeImageSrc(p.dataUrl))}" alt="${escapeHtml(p.name)}" loading="lazy"></button>`).join('')}</div>` : ''}
      <div class="row-gap">
        <button type="button" class="btn btn-neutral btn-sm btn-pin-note">${n.pinned ? '📌 Odepnij' : '📌 Przypnij'}</button>
        <button type="button" class="btn btn-neutral btn-sm btn-edit-note">Edytuj</button>
        <button type="button" class="btn btn-danger btn-sm btn-del-note">Usuń</button>
      </div>`;
    div.querySelector('.btn-pin-note').addEventListener('click', async () => {
      await DB.updateNote(n.id, { ...n, pinned: !n.pinned });
      loadNotes();
    });
    div.querySelectorAll('.note-checklist-card-toggle').forEach((checkbox) => {
      checkbox.addEventListener('change', async () => {
        const updatedChecklist = checklist.map((item) => ({ ...item, done: item.id === checkbox.dataset.taskId ? checkbox.checked : Boolean(item.done) }));
        const ordered = [...updatedChecklist.filter((item) => !item.done), ...updatedChecklist.filter((item) => item.done)];
        await DB.updateNote(n.id, { ...n, checklist: ordered });
        await loadNotes();
      });
    });
    div.querySelector('.btn-edit-note').addEventListener('click', () => openNoteModal(n));
    div.querySelector('.btn-del-note').addEventListener('click', async () => {
      if (confirm('Usunąć tę notatkę?')) {
        await DB.deleteNote(n.id);
        loadNotes();
      }
    });
    div.querySelectorAll('.note-gallery-item').forEach((button) => {
      button.addEventListener('click', () => openNoteLightbox(photos, Number(button.dataset.photoIndex)));
    });
    container.appendChild(div);
  }
}

// =======================================================
// 6. SESJA, SYNCTHING, KOPIA ZAPASOWA I USTAWIENIA
// =======================================================
async function updateAuthFolderUI() {
  const statusEl = document.getElementById('auth-folder-status');
  const grantBtn = document.getElementById('btn-auth-grant');
  if (!statusEl || !grantBtn) return;

  const localRev = Number(await DB.getSetting('local_revision', 0)) || 0;
  const dirtyNote = localRev > 0
    ? `<br/><span style="color:#d35400; font-weight:600;">⚠️ Lokalny licznik zmian (#${localRev}) — upewnij się, że otwierasz aktualny plik.</span>`
    : '';

  if (!syncthingDirHandle) {
    statusEl.innerHTML = `Brak połączonego folderu Syncthing. Wybierz folder lub wskaż plik ręcznie.${dirtyNote}`;
    grantBtn.style.display = 'none';
    return;
  }

  const perm = await syncthingDirHandle.queryPermission({ mode: 'readwrite' });
  if (perm === 'granted') {
    statusEl.innerHTML = `✅ Folder gotowy: <strong>${escapeHtml(syncthingDirHandle.name)}</strong>${dirtyNote}`;
    grantBtn.style.display = 'none';
  } else {
    statusEl.innerHTML = `⚠️ Folder <strong>${escapeHtml(syncthingDirHandle.name)}</strong> wymaga potwierdzenia zgody na tę sesję.${dirtyNote}`;
    grantBtn.style.display = 'inline-flex';
  }
}

document.getElementById('btn-auth-grant').addEventListener('click', async () => {
  if (!syncthingDirHandle) return;
  const res = await syncthingDirHandle.requestPermission({ mode: 'readwrite' });
  if (res === 'granted') await updateAuthFolderUI();
});

document.getElementById('btn-auth-pick-dir').addEventListener('click', async () => {
  if (!('showDirectoryPicker' in window)) {
    alert('Twoja przeglądarka nie obsługuje wyboru folderu. Użyj ręcznego wyboru pliku w opcjach awaryjnych.');
    return;
  }
  try {
    syncthingDirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
    await DB.saveRawSetting('syncthing_dir_handle', syncthingDirHandle);
    await updateAuthFolderUI();
  } catch (err) {
    if (err.name !== 'AbortError') alert('Błąd wyboru folderu: ' + err.message);
  }
});

const ACTIVE_SESSION_KEY = 'moje_biuro_active_session_v1';
const FORM_DRAFT_SETTING = 'active_form_draft';
const DRAFTABLE_MODAL_IDS = ['entry-modal', 'visit-modal', 'inv-modal', 'wycena-item-modal', 'note-modal'];
let recoverableLocalSession = false;
let sessionActiveInMemory = false;
let formDraftSaveTimer = null;

function isActiveSession() {
  if (sessionActiveInMemory) return true;
  try { return localStorage.getItem(ACTIVE_SESSION_KEY) === '1'; }
  catch (_) { return false; }
}

function markActiveSession() {
  sessionActiveInMemory = true;
  try { localStorage.setItem(ACTIVE_SESSION_KEY, '1'); } catch (err) {
    console.warn('Nie udało się oznaczyć aktywnej sesji:', err);
  }
}

function collectModalDraft(modal) {
  const fields = {};
  modal.querySelectorAll('input[id], textarea[id], select[id], [contenteditable="true"][id]').forEach((el) => {
    if (el.type === 'file' || el.type === 'password' || el.disabled) return;
    fields[el.id] = el.isContentEditable
      ? { kind: 'html', value: el.innerHTML }
      : el.type === 'checkbox' || el.type === 'radio'
        ? { kind: 'checked', value: el.checked }
        : { kind: 'value', value: el.value };
  });
  const draft = { modalId: modal.id, savedAt: new Date().toISOString(), fields };
  if (modal.id === 'inv-modal') draft.extras = { imageData: currentInvImageData };
  if (modal.id === 'note-modal') draft.extras = { photos: noteDraftPhotos.map((photo) => ({ ...photo })), checklist: noteDraftChecklist.map((item) => ({ ...item })) };
  if (modal.id === 'entry-modal') draft.extras = { photos: entryDraftPhotos.map((photo) => ({ ...photo })) };
  return draft;
}

async function persistOpenFormDraft() {
  const modal = DRAFTABLE_MODAL_IDS.map((id) => document.getElementById(id))
    .find((el) => el && el.classList.contains('open'));
  if (!modal) return;
  await DB.saveRawSetting(FORM_DRAFT_SETTING, collectModalDraft(modal));
}

function scheduleFormDraftSave() {
  if (!isActiveSession()) return;
  clearTimeout(formDraftSaveTimer);
  formDraftSaveTimer = setTimeout(() => { persistOpenFormDraft().catch((err) => console.warn('Błąd zapisu wersji roboczej:', err)); }, 180);
}

document.addEventListener('input', (event) => {
  if (event.target.closest('.modal-backdrop')) scheduleFormDraftSave();
});
document.addEventListener('change', (event) => {
  if (event.target.closest('.modal-backdrop')) scheduleFormDraftSave();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    clearTimeout(formDraftSaveTimer);
    persistOpenFormDraft().catch((err) => console.warn('Błąd zapisu wersji roboczej przy przejściu w tło:', err));
  }
});
window.addEventListener('pagehide', () => {
  clearTimeout(formDraftSaveTimer);
  persistOpenFormDraft().catch((err) => console.warn('Błąd zapisu wersji roboczej przy zamykaniu:', err));
});
window.addEventListener('beforeunload', (event) => {
  const hasOpenForm = DRAFTABLE_MODAL_IDS.some((id) => document.getElementById(id)?.classList.contains('open'))
    || document.getElementById('day-checklist-modal')?.classList.contains('open');
  if (hasOpenForm && isActiveSession()) {
    event.preventDefault();
    event.returnValue = '';
  }
});

async function restoreOpenFormDraft() {
  let draft = null;
  try { draft = await DB.getSetting(FORM_DRAFT_SETTING, null); } catch (_) {}
  let restoredForm = false;
  if (draft && DRAFTABLE_MODAL_IDS.includes(draft.modalId) && draft.fields) {
    const modal = document.getElementById(draft.modalId);
    if (modal) {
      Object.entries(draft.fields).forEach(([id, saved]) => {
        const el = document.getElementById(id);
        if (!el || !modal.contains(el) || !saved) return;
        if (saved.kind === 'html' && el.isContentEditable) el.innerHTML = saved.value;
        else if (saved.kind === 'checked' && (el.type === 'checkbox' || el.type === 'radio')) el.checked = Boolean(saved.value);
        else if (saved.kind === 'value' && el.type !== 'file' && el.type !== 'password') el.value = saved.value ?? '';
      });
      if (draft.modalId === 'inv-modal') {
        currentInvImageData = draft.extras?.imageData || '';
        const preview = document.getElementById('inv-image-preview');
        preview.src = currentInvImageData;
        preview.style.display = currentInvImageData ? 'inline-block' : 'none';
        recalcInvModal();
      }
      if (draft.modalId === 'note-modal') {
        noteDraftPhotos = Array.isArray(draft.extras?.photos) ? draft.extras.photos.map(normalizeNotePhoto).filter(Boolean) : [];
        noteDraftChecklist = Array.isArray(draft.extras?.checklist) ? draft.extras.checklist.map((item) => ({ ...item })) : [];
        renderNotePhotoPreview();
        renderNoteChecklistEditor();
      }
      if (draft.modalId === 'entry-modal') {
        entryDraftPhotos = Array.isArray(draft.extras?.photos) ? draft.extras.photos.map(normalizeNotePhoto).filter(Boolean) : [];
        document.getElementById('entry-photos-input').value = '';
        renderEntryPhotoPreview();
      }
      if (draft.modalId === 'wycena-item-modal') recalcWycenaItemModal();
      modal.classList.add('open');
      restoredForm = true;
    }
  }

  if (!restoredForm) {
    try {
      const checklist = await DB.getSetting('active_checklist_draft', null);
      if (checklist && checklist.date && Array.isArray(checklist.items)) {
        await openDayChecklist(checklist.date);
      }
    } catch (err) {
      console.warn('Nie udało się przywrócić roboczej checklisty:', err);
    }
  }
}

const draftModalObserver = new MutationObserver((mutations) => {
  for (const mutation of mutations) {
    if (mutation.attributeName !== 'class') continue;
    const modal = mutation.target;
    if (!DRAFTABLE_MODAL_IDS.includes(modal.id)) continue;
    const token = (Number(modal.dataset.draftStateToken) || 0) + 1;
    modal.dataset.draftStateToken = String(token);
    if (!modal.classList.contains('open')) {
      DB.getSetting(FORM_DRAFT_SETTING, null).then((draft) => {
        if (!modal.classList.contains('open') && Number(modal.dataset.draftStateToken) === token && draft && draft.modalId === modal.id) {
          return DB.saveRawSetting(FORM_DRAFT_SETTING, null);
        }
      }).catch(() => {});
    }
  }
});
DRAFTABLE_MODAL_IDS.forEach((id) => {
  const modal = document.getElementById(id);
  if (modal) draftModalObserver.observe(modal, { attributes: true, attributeFilter: ['class'] });
});

// =======================================================
// PANEL LINKÓW
// =======================================================
// Linki siedzą w ustawieniach, więc trafiają do eksportu i importu bazy.
let quickLinks = [];
let linksEditing = false;

async function loadLinks() {
  const saved = await DB.getSetting('quick_links', []);
  quickLinks = Array.isArray(saved) ? saved : [];
  resetLinkForm();
  renderLinks();
}

async function saveLinks() {
  await DB.saveRawSetting('quick_links', quickLinks);
  await DB.markDirty(); // zmiana ma zostać uwzględniona w kopii bazy
  renderLinks();
}

// dopisuje https:// i przepuszcza tylko adresy stron
function normalizeLinkUrl(value) {
  const raw = value.trim();
  if (!raw || /\s/.test(raw)) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch (_) {
    return null;
  }
}

function resetLinkForm() {
  document.getElementById('link-index').value = '';
  document.getElementById('link-name').value = '';
  document.getElementById('link-url').value = '';
  document.getElementById('link-error').textContent = '';
  document.getElementById('btn-link-save').textContent = 'Dodaj link';
  document.getElementById('btn-link-cancel').hidden = true;
}

function linkButton(label, title, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = label;
  btn.title = title;
  btn.setAttribute('aria-label', title);
  btn.addEventListener('click', onClick);
  return btn;
}

async function moveLink(index, step) {
  const target = index + step;
  if (target < 0 || target >= quickLinks.length) return;
  [quickLinks[index], quickLinks[target]] = [quickLinks[target], quickLinks[index]];
  resetLinkForm();
  await saveLinks();
}

function renderLinks() {
  const list = document.getElementById('links-list');
  list.textContent = '';
  if (!quickLinks.length) {
    const empty = document.createElement('li');
    empty.className = 'links-empty';
    empty.textContent = 'Brak linków. Kliknij ✏️, aby dodać.';
    list.append(empty);
    return;
  }
  quickLinks.forEach((item, index) => {
    const row = document.createElement('li');
    const link = document.createElement('a');
    link.textContent = item.name;
    link.title = item.url;
    link.href = normalizeLinkUrl(item.url) || '#';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    row.append(link);

    if (linksEditing) {
      const actions = document.createElement('span');
      actions.className = 'links-actions';
      actions.append(
        linkButton('▲', 'W górę', () => moveLink(index, -1)),
        linkButton('▼', 'W dół', () => moveLink(index, 1)),
        linkButton('✏️', 'Edytuj', () => {
          document.getElementById('link-index').value = String(index);
          document.getElementById('link-name').value = item.name;
          document.getElementById('link-url').value = item.url;
          document.getElementById('link-error').textContent = '';
          document.getElementById('btn-link-save').textContent = 'Zapisz';
          document.getElementById('btn-link-cancel').hidden = false;
          document.getElementById('link-name').focus();
        }),
        linkButton('🗑', 'Usuń', async () => {
          if (!confirm(`Usunąć link „${item.name}”?`)) return;
          quickLinks.splice(index, 1);
          resetLinkForm();
          await saveLinks();
        })
      );
      row.append(actions);
    }
    list.append(row);
  });
}

async function submitLink() {
  const url = normalizeLinkUrl(document.getElementById('link-url').value);
  if (!url) {
    document.getElementById('link-error').textContent = 'Błędny adres. Wpisz np. biznes.gov.pl';
    return;
  }
  const name = document.getElementById('link-name').value.trim() || new URL(url).hostname;
  const index = document.getElementById('link-index').value;
  if (index === '') quickLinks.push({ name, url });
  else quickLinks[Number(index)] = { name, url };
  resetLinkForm();
  await saveLinks();
}

document.getElementById('btn-link-save').addEventListener('click', submitLink);
document.getElementById('btn-link-cancel').addEventListener('click', resetLinkForm);
document.getElementById('links-form').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && event.target.tagName === 'INPUT') submitLink();
});

document.getElementById('btn-links-edit').addEventListener('click', (event) => {
  linksEditing = !linksEditing;
  event.currentTarget.setAttribute('aria-pressed', String(linksEditing));
  const panel = document.getElementById('links-panel');
  panel.classList.toggle('editing', linksEditing);
  if (linksEditing) setLinksCollapsed(false);
  resetLinkForm();
  renderLinks();
});

function setLinksCollapsed(collapsed) {
  document.getElementById('links-panel').classList.toggle('collapsed', collapsed);
  document.getElementById('btn-links-collapse').textContent = collapsed ? '«' : '»';
  try { localStorage.setItem('links_panel_collapsed', collapsed ? '1' : '0'); } catch (_) {}
}
document.getElementById('btn-links-collapse').addEventListener('click', () => {
  setLinksCollapsed(!document.getElementById('links-panel').classList.contains('collapsed'));
});

// Telefon i tablet: ten sam panel otwierany jako menu rozwijane
const linksMenuButton = document.getElementById('btn-links-menu');

function setLinksMenu(open) {
  const panel = document.getElementById('links-panel');
  if (open) {
    const top = document.querySelector('.sidebar').getBoundingClientRect().bottom;
    panel.style.setProperty('--links-top', `${top}px`);
  }
  panel.classList.toggle('mobile-open', open);
  linksMenuButton.setAttribute('aria-expanded', String(open));
}

linksMenuButton.addEventListener('click', () => {
  setLinksMenu(linksMenuButton.getAttribute('aria-expanded') !== 'true');
});

// dotknięcie poza menu je zamyka
document.addEventListener('pointerdown', (event) => {
  if (!event.target.closest('#links-panel, #btn-links-menu')) setLinksMenu(false);
});
document.getElementById('links-list').addEventListener('click', (event) => {
  if (event.target.closest('a')) setLinksMenu(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') setLinksMenu(false);
});
try { setLinksCollapsed(localStorage.getItem('links_panel_collapsed') === '1'); } catch (_) {}

async function finalizeSessionLogin(password) {
  if (!document.getElementById('database-progress-overlay')?.classList.contains('is-visible')) {
    showDatabaseProgress('Wczytywanie danych aplikacji', 'Ładowanie ustawień…', 70);
    await nextPaint();
  }
  markActiveSession();
  sessionPassword = password || null;
  document.getElementById('auth-password').value = '';
  document.getElementById('auth-manual-file').value = '';
  document.getElementById('auth-modal').classList.remove('open');

  const backupPassEl = document.getElementById('backup-password');
  if (backupPassEl) backupPassEl.value = password || '';

  await loadSettingsUI();
  await loadLinks();
  updateDatabaseProgress(78, 'Wczytywanie dziennika i kalendarza…');
  await refreshDziennik();
  await refreshWizyty();
  updateDatabaseProgress(92, 'Przygotowywanie pulpitu…');
  await refreshDashboard();
  await restoreOpenFormDraft();
  updateDatabaseProgress(100, 'Aplikacja jest gotowa.');
}

document.getElementById('btn-auth-resume').addEventListener('click', async () => {
  if (!recoverableLocalSession && !isActiveSession()) {
    document.getElementById('auth-resume-panel').style.display = 'none';
    return;
  }
  showDatabaseProgress('Wczytywanie lokalnej bazy', 'Otwieranie danych…', 8);
  await nextPaint();
  try {
    markActiveSession();
    await finalizeSessionLogin(null);
    updateDatabaseProgress(100, 'Baza została wczytana.');
  } catch (err) {
    alert('Nie udało się wznowić lokalnej sesji: ' + err.message);
  } finally {
    hideDatabaseProgress();
  }
});

document.getElementById('btn-auth-unlock').addEventListener('click', async () => {
  const pass = document.getElementById('auth-password').value;
  if (!pass) {
    alert('Wpisz hasło.');
    return;
  }

  const unlockBtn = document.getElementById('btn-auth-unlock');
  const origLabel = unlockBtn.textContent;
  unlockBtn.disabled = true;
  unlockBtn.textContent = 'Odszyfrowuję…';
  showDatabaseProgress('Otwieranie bazy danych', 'Odczytywanie pliku…', 3);
  await nextPaint();

  try {
    let fileText = null;
    const manualInput = document.getElementById('auth-manual-file');
    const targetFileName = document.getElementById('auth-db-filename').value.trim() || SYNC_DB_FILENAME;

    if (manualInput.files && manualInput.files[0]) {
      fileText = await manualInput.files[0].text();
    } else if (syncthingDirHandle) {
      let perm = await syncthingDirHandle.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        perm = await syncthingDirHandle.requestPermission({ mode: 'readwrite' });
      }
      if (perm !== 'granted') {
        alert('Brak uprawnień do folderu Syncthing.');
        return;
      }
      const fh = await syncthingDirHandle.getFileHandle(targetFileName);
      const file = await fh.getFile();
      fileText = await file.text();
    } else {
      alert('Wybierz folder Syncthing albo wskaż plik w opcjach awaryjnych.');
      return;
    }

    updateDatabaseProgress(15, 'Odszyfrowywanie bazy…');
    const snapshot = await decryptBackupFileText(fileText, pass);
    updateDatabaseProgress(25, 'Wczytywanie danych do pamięci lokalnej…');
    try {
      await DB.restoreFullSnapshot(snapshot, { force: false, onProgress: databaseProgressCallback });
    } catch (revErr) {
      if (revErr.code === 'OLDER_REVISION') {
        if (!confirm(`${revErr.message}\n\nCzy mimo to nadpisać lokalne dane starszym plikiem?`)) return;
        await DB.restoreFullSnapshot(snapshot, { force: true, onProgress: databaseProgressCallback });
      } else {
        throw revErr;
      }
    }

    await finalizeSessionLogin(pass);
  } catch (err) {
    alert('Nie udało się otworzyć bazy: ' + err.message);
  } finally {
    hideDatabaseProgress();
    unlockBtn.disabled = false;
    unlockBtn.textContent = origLabel;
  }
});

document.getElementById('btn-auth-new-db').addEventListener('click', async () => {
  const pass = document.getElementById('auth-password').value;
  if (!pass) {
    alert('Najpierw wpisz hasło główne powyżej, którym zabezpieczysz nową bazę.');
    return;
  }
  if (!confirm('Utworzyć nową, pustą bazę danych w tej sesji?')) return;
  showDatabaseProgress('Tworzenie nowej bazy danych', 'Przygotowywanie lokalnej bazy…', 10);
  await nextPaint();
  try {
    await DB.clearWorkingData();
    await finalizeSessionLogin(pass);
  } finally {
    hideDatabaseProgress();
  }
});

async function writeEncryptedDatabaseToDisk(password, customFilename = null) {
  showDatabaseProgress('Zapisywanie bazy danych', 'Przygotowywanie danych…', 3);
  await nextPaint();
  const snapshot = await DB.exportFullSnapshot({ onProgress: databaseProgressCallback });
  updateDatabaseProgress(65, 'Szyfrowanie danych…');
  const encryptedText = await encryptBackupObject(snapshot, password);
  updateDatabaseProgress(88, 'Zapisywanie zaszyfrowanego pliku…');
  const targetFileName = customFilename || document.getElementById('auth-db-filename').value.trim() || SYNC_DB_FILENAME;

  if (syncthingDirHandle) {
    let perm = await syncthingDirHandle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      perm = await syncthingDirHandle.requestPermission({ mode: 'readwrite' });
    }
    if (perm === 'granted') {
      if (!customFilename) {
        try {
          const oldFh = await syncthingDirHandle.getFileHandle(targetFileName);
          const oldText = await (await oldFh.getFile()).text();
          const prevFh = await syncthingDirHandle.getFileHandle(SYNC_DB_PREV_FILENAME, { create: true });
          const prevW = await prevFh.createWritable();
          await prevW.write(oldText);
          await prevW.close();
        } catch (rotErr) {
          if (rotErr.name !== 'NotFoundError') {
            console.warn('Błąd rotacji poprzedniej kopii _prev:', rotErr);
            alert('Uwaga: nie udało się zapisać kopii poprzedniej (_prev.enc.json). Kontynuuję zapis głównego pliku.');
          }
        }
      }

      const fh = await syncthingDirHandle.getFileHandle(targetFileName, { create: true });
      const w = await fh.createWritable();
      await w.write(encryptedText);
      await w.close();

      // Weryfikacja: odczyt zapisanego pliku, odszyfrowanie i porównanie rewizji.
      // Dopiero po tym lokalna baza może zostać bezpiecznie wyczyszczona.
      updateDatabaseProgress(94, 'Weryfikowanie zapisanego pliku…');
      let verified = null;
      try {
        const savedText = await (await fh.getFile()).text();
        verified = await decryptBackupFileText(savedText, password);
      } catch (verifyErr) {
        throw new Error('Nie udało się zweryfikować zapisanego pliku (' + verifyErr.message + '). Lokalna baza NIE została wyczyszczona.');
      }
      if (!verified || verified.revision !== snapshot.revision) {
        throw new Error('Zapisany plik nie zgadza się z bieżącym stanem bazy. Lokalna baza NIE została wyczyszczona.');
      }

      await DB.commitRevision(snapshot.revision);
      updateDatabaseProgress(100, 'Baza została zapisana.');
      return 'folder';
    }
    updateDatabaseProgress(90, 'Brak zgody na zapis do folderu — przygotowuję plik do pobrania…');
  }

  const blob = new Blob([encryptedText], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = targetFileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);

  await DB.commitRevision(snapshot.revision);
  updateDatabaseProgress(100, 'Baza została przygotowana do pobrania.');
  return 'download';
}

async function performLogoutAndSave(pass) {
  const confirmButton = document.getElementById('btn-confirm-logout');
  confirmButton.disabled = true;
  confirmButton.textContent = 'Zapisuję kopię…';
  try {
    await persistOpenFormDraft();
    const mode = await writeEncryptedDatabaseToDisk(pass);
    if (mode === 'download') {
      const downloaded = confirm('Plik kopii został przekazany do pobrania. Sprawdź, czy pojawił się w folderze Pobrane. Czy potwierdzasz, że kopia jest już zapisana i możemy wyczyścić lokalną bazę?');
      if (!downloaded) return;
    }

    await DB.clearWorkingData();
    try { localStorage.removeItem(ACTIVE_SESSION_KEY); } catch (_) {}
    sessionActiveInMemory = false;
    sessionPassword = null;
    syncthingDirHandle = await DB.getSetting('syncthing_dir_handle', null);

    document.getElementById('entries-table-body').innerHTML = '';
    document.getElementById('notes-list').innerHTML = '';
    document.getElementById('remanent-table-body').innerHTML = '';
    document.getElementById('wycena-table-body').innerHTML = '';
    quickLinks = [];
    renderLinks();

    document.getElementById('logout-confirm-modal').classList.remove('open');
    document.getElementById('logout-password-modal').classList.remove('open');
    recoverableLocalSession = false;
    document.getElementById('auth-resume-panel').style.display = 'none';
    await updateAuthFolderUI();
    document.getElementById('auth-modal').classList.add('open');

    if (mode === 'folder') {
      alert('Baza została zaszyfrowana i zapisana w folderze Syncthing. Sesja zakończona, IndexedDB wyczyszczone.');
    } else {
      alert('Plik kopii został pobrany. Sesja zakończona, IndexedDB wyczyszczone. Pamiętaj, aby ręcznie podmienić plik w folderze Syncthing.');
    }
  } catch (err) {
    alert('Błąd podczas zapisu i wylogowania: ' + err.message);
  } finally {
    hideDatabaseProgress();
    confirmButton.disabled = false;
    confirmButton.textContent = 'Tak, zapisz i wyloguj';
  }
}

document.getElementById('btn-logout-save').addEventListener('click', () => {
  document.getElementById('logout-confirm-modal').classList.add('open');
});
document.getElementById('btn-cancel-logout').addEventListener('click', () => {
  document.getElementById('logout-confirm-modal').classList.remove('open');
});
document.getElementById('btn-confirm-logout').addEventListener('click', () => {
  if (sessionPassword) {
    performLogoutAndSave(sessionPassword);
    return;
  }
  document.getElementById('logout-confirm-modal').classList.remove('open');
  openBackupPasswordPrompt('logout');
});
document.getElementById('btn-cancel-logout-password').addEventListener('click', () => {
  pendingPasswordAction = null;
  document.getElementById('logout-password-modal').classList.remove('open');
});
function openBackupPasswordPrompt(action) {
  pendingPasswordAction = action;
  const title = document.getElementById('logout-password-title');
  const description = document.getElementById('logout-password-description');
  const submit = document.getElementById('btn-submit-logout-password');
  title.textContent = action === 'logout' ? 'Hasło do kopii przed wylogowaniem' : 'Hasło do kopii zapasowej';
  description.textContent = action === 'logout'
    ? 'Wpisz hasło do zaszyfrowania bazy i powtórz je, aby wykluczyć literówkę. Dane lokalne zostaną wyczyszczone dopiero po poprawnym zapisaniu kopii.'
    : 'Wpisz hasło do zaszyfrowania kopii i powtórz je, aby wykluczyć literówkę. Hasło będzie używane do kolejnych kopii w tej sesji.';
  submit.textContent = action === 'logout' ? 'Zapisz i wyloguj' : 'Zapisz hasło';
  document.getElementById('logout-password-input').value = '';
  document.getElementById('logout-password-confirm').value = '';
  document.getElementById('logout-password-modal').classList.add('open');
  document.getElementById('logout-password-input').focus();
}

document.getElementById('btn-submit-logout-password').addEventListener('click', () => {
  const pass = document.getElementById('logout-password-input').value;
  const confirmPass = document.getElementById('logout-password-confirm').value;
  if (!pass) { alert('Wpisz hasło do zaszyfrowania bazy.'); return; }
  if (pass !== confirmPass) {
    alert('Wpisane hasła różnią się. Sprawdź je i wpisz ponownie.');
    document.getElementById('logout-password-confirm').focus();
    return;
  }

  const action = pendingPasswordAction;
  pendingPasswordAction = null;
  sessionPassword = pass;
  const backupPassEl = document.getElementById('backup-password');
  if (backupPassEl) backupPassEl.value = pass;
  document.getElementById('logout-password-modal').classList.remove('open');

  if (action === 'logout') performLogoutAndSave(pass);
  else if (action === 'export') exportEncryptedBackup(pass);
});
document.getElementById('logout-password-input').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') document.getElementById('logout-password-confirm').focus();
});
document.getElementById('logout-password-confirm').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') document.getElementById('btn-submit-logout-password').click();
});

document.getElementById('btn-connect-syncthing').addEventListener('click', async () => {
  if (!('showDirectoryPicker' in window)) {
    alert('Twoja przeglądarka nie obsługuje showDirectoryPicker. Użyj eksportu pliku.');
    return;
  }
  try {
    syncthingDirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
    await DB.saveRawSetting('syncthing_dir_handle', syncthingDirHandle);
    await updateAuthFolderUI();
    alert('Folder Syncthing został podłączony i zapamiętany.');
  } catch (err) {
    if (err.name !== 'AbortError') alert('Błąd wyboru folderu: ' + err.message);
  }
});

async function exportEncryptedBackup(pass) {
  const exportBtn = document.getElementById('btn-export-encrypted');
  const origLabel = exportBtn.textContent;
  exportBtn.disabled = true;
  exportBtn.textContent = 'Szyfruję…';
  showDatabaseProgress('Tworzenie kopii zapasowej', 'Odczytywanie danych…', 3);
  await nextPaint();
  try {
    const snapshot = await DB.exportFullSnapshot({ onProgress: databaseProgressCallback });
    updateDatabaseProgress(65, 'Szyfrowanie kopii…');
    const encryptedText = await encryptBackupObject(snapshot, pass);
    updateDatabaseProgress(88, 'Zapisywanie pliku kopii…');
    const filename = `moje_biuro_backup_${todayISO()}.enc.json`;

    if (syncthingDirHandle) {
      try {
        const fh = await syncthingDirHandle.getFileHandle(filename, { create: true });
        const w = await fh.createWritable();
        await w.write(encryptedText);
        await w.close();
      } catch (e) {
        console.warn('Zapis do folderu Syncthing nieudany, pobieram plik:', e);
      }
    }

    const blob = new Blob([encryptedText], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);

    await DB.commitRevision(snapshot.revision);
    updateDatabaseProgress(100, 'Kopia zapasowa gotowa.');
  } catch (err) {
    alert('Błąd szyfrowania: ' + err.message);
  } finally {
    hideDatabaseProgress();
    exportBtn.disabled = false;
    exportBtn.textContent = origLabel;
  }
}

document.getElementById('btn-export-encrypted').addEventListener('click', async () => {
  const pass = document.getElementById('backup-password').value || sessionPassword;
  if (!pass) {
    openBackupPasswordPrompt('export');
    return;
  }
  await exportEncryptedBackup(pass);
});


function formatBytes(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1).replace('.', ',')} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2).replace('.', ',')} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2).replace('.', ',')} GB`;
}

async function refreshDatabaseSizeUI() {
  const box = document.getElementById('db-size-summary');
  if (!box) return;
  box.innerHTML = '<div style="color:#7f8c8d;">Obliczanie rozmiaru bazy…</div>';

  try {
    const stats = await DB.getDatabaseStats();
    const photoPct = stats.totalBytes > 0 ? Math.min(100, (stats.photoBytes / stats.totalBytes) * 100) : 0;
    const warningHtml = stats.totalBytes > 40 * 1024 * 1024
      ? `<div style="color:#c0392b; font-weight:700; font-size:calc(12px * var(--app-font-scale, 1));">⚠️ Baza przekracza 40 MB — eksport i szyfrowanie na telefonie mogą zająć kilka sekund.</div>`
      : '';

    const browserInfo = stats.browserUsageBytes !== null
      ? `<div style="font-size:calc(12px * var(--app-font-scale, 1)); color:#7f8c8d;">Zajętość pamięci przeglądarki (z cache PWA): <strong>${formatBytes(stats.browserUsageBytes)}</strong></div>`
      : '';

    box.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:baseline;">
        <span>Rozmiar danych bazy:</span>
        <strong style="font-size:calc(18px * var(--app-font-scale, 1));">${formatBytes(stats.totalBytes)}</strong>
      </div>
      <div style="height:10px; background:#ecf0f1; border-radius:999px; overflow:hidden;">
        <div style="height:100%; width:${photoPct.toFixed(1)}%; background:#e67e22;"></div>
      </div>
      <div style="display:flex; justify-content:space-between; font-size:calc(12px * var(--app-font-scale, 1)); color:#555;">
        <span>🖼️ Zdjęcia (${stats.photoCount} szt.): <strong>${formatBytes(stats.photoBytes)}</strong> (${photoPct.toFixed(0)}%)</span>
        <span>📝 Dane tekstowe (${stats.recordCount} rek.): <strong>${formatBytes(stats.textBytes)}</strong></span>
      </div>
      ${browserInfo}
      ${warningHtml}
    `;
  } catch (err) {
    box.innerHTML = `<div style="color:#c0392b;">Nie udało się obliczyć rozmiaru: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById('btn-refresh-db-size')?.addEventListener('click', refreshDatabaseSizeUI);

document.getElementById('btn-import-encrypted').addEventListener('click', async () => {
  const fileInput = document.getElementById('restore-file-input');
  const pass = document.getElementById('restore-password').value;
  if (!fileInput.files || !fileInput.files[0]) {
    alert('Wybierz plik kopii zapasowej (.enc.json).');
    return;
  }
  if (!pass) {
    alert('Podaj hasło do odszyfrowania pliku.');
    return;
  }

  const importBtn = document.getElementById('btn-import-encrypted');
  const origLabel = importBtn.textContent;
  importBtn.disabled = true;
  importBtn.textContent = 'Odszyfrowuję…';
  showDatabaseProgress('Przywracanie bazy danych', 'Odczytywanie pliku kopii…', 3);
  await nextPaint();

  try {
    const text = await fileInput.files[0].text();
    updateDatabaseProgress(12, 'Odszyfrowywanie kopii…');
    const snapshot = await decryptBackupFileText(text, pass);
    updateDatabaseProgress(22, 'Przygotowywanie lokalnej bazy…');
    try {
      await DB.restoreFullSnapshot(snapshot, { force: false, onProgress: databaseProgressCallback });
    } catch (revErr) {
      if (revErr.code === 'OLDER_REVISION') {
        if (!confirm(`${revErr.message}\n\nCzy mimo to nadpisać lokalne dane starszym plikiem?`)) return;
        await DB.restoreFullSnapshot(snapshot, { force: true, onProgress: databaseProgressCallback });
      } else {
        throw revErr;
      }
    }
    sessionPassword = pass;
    markActiveSession();
    await loadSettingsUI();
    await loadLinks();
    await refreshDziennik();
    await refreshWizyty();
    await loadRemanent();
    await loadWyceny();
    await loadNotes();
    updateDatabaseProgress(100, 'Baza została przywrócona.');
    alert('Kopia zapasowa została pomyślnie odszyfrowana i wczytana!');
  } catch (err) {
    alert(err.message);
  } finally {
    hideDatabaseProgress();
    importBtn.disabled = false;
    importBtn.textContent = origLabel;
  }
});

// Skalowanie czcionki działa wyłącznie przez CSS: wszystkie rozmiary w px są mnożone przez
// --app-font-scale (a rozmiary w rem skaluje font-size na <html>), więc wystarczy ustawić jedną zmienną.
function applyFontScale(value) {
  const scale = Math.min(1.3, Math.max(0.85, Number(value) || 1));
  document.documentElement.style.setProperty('--app-font-scale', String(scale));
}

function applyTheme(isDark) {
  document.documentElement.classList.toggle('dark-theme', !!isDark);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.content = isDark ? '#18212b' : '#2c3e50';
}

async function loadSettingsUI() {
  document.getElementById('set-tax').value = await DB.getSetting('tax_level', '12');
  document.getElementById('set-health').value = await DB.getSetting('health_contribution_rate', '9');
  document.getElementById('set-margin').value = await DB.getSetting('store_margin', '20');
  document.getElementById('set-low-stock').value = await DB.getSetting('low_stock_threshold', '3');
  const dark = (await DB.getSetting('dark_theme', 'false')) === 'true';
  const fontScale = await DB.getSetting('font_scale', '1');
  const fontSelect = document.getElementById('set-font-scale');
  if (fontSelect) fontSelect.value = fontScale;
  applyFontScale(fontScale);
  const themeToggle = document.getElementById('set-dark-theme');
  if (themeToggle) themeToggle.checked = dark;
  applyTheme(dark);
}

document.getElementById('set-font-scale').addEventListener('change', async (event) => {
  applyFontScale(event.target.value);
  await DB.saveSetting('font_scale', event.target.value);
});

document.getElementById('set-dark-theme').addEventListener('change', async (event) => {
  const enabled = event.target.checked;
  applyTheme(enabled);
  await DB.saveSetting('dark_theme', String(enabled));
});

document.getElementById('btn-save-settings').addEventListener('click', async () => {
  await DB.saveSetting('tax_level', document.getElementById('set-tax').value);
  await DB.saveSetting('health_contribution_rate', document.getElementById('set-health').value);
  await DB.saveSetting('store_margin', document.getElementById('set-margin').value);
  await DB.saveSetting('low_stock_threshold', document.getElementById('set-low-stock').value);
  await loadWyceny();
  alert('Ustawienia zapisane.');
});


// Informacje o wersji i aktualizacja aplikacji
document.getElementById('app-version').textContent = `Moje Biuro v${APP_VERSION}`;
document.getElementById('btn-check-update').addEventListener('click', async () => {
  const btn = document.getElementById('btn-check-update');
  btn.disabled = true; btn.textContent = 'Sprawdzam…';
  let updateFound = false;
  try {
    if (!('serviceWorker' in navigator)) throw new Error('Ta przeglądarka nie obsługuje aktualizacji PWA.');
    swRegistration = swRegistration || await navigator.serviceWorker.getRegistration('./');
    if (!swRegistration) swRegistration = await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
    const onUpdateFound = () => {
      updateFound = true;
      const worker = swRegistration.installing;
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) {
          swReloadPending = true;
          worker.postMessage({ type: 'SKIP_WAITING' });
        }
      });
    };
    swRegistration.addEventListener('updatefound', onUpdateFound, { once: true });
    swReloadPending = true;
    await swRegistration.update();
    if (swRegistration.waiting) {
      updateFound = true;
      swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
      btn.textContent = 'Instaluję aktualizację…';
      return;
    }
    if (swRegistration.installing) {
      updateFound = true;
      btn.textContent = 'Instaluję aktualizację…';
      return;
    }
    if (!updateFound) {
      swReloadPending = false;
      alert('Aplikacja jest aktualna.');
    }
  } catch (err) {
    swReloadPending = false;
    alert('Nie udało się sprawdzić aktualizacji: ' + err.message);
  } finally {
    if (!swReloadPending) { btn.disabled = false; btn.textContent = '🔄 Sprawdź / wymuś aktualizację'; }
  }
});

// =======================================================
// ZDARZENIA NAWIGACJI I INICJALIZACJA
// =======================================================
document.getElementById('cal-prev').addEventListener('click', () => {
  if (!journalFullMonth) {
    const d = new Date(`${selectedDate}T12:00:00`);
    d.setDate(d.getDate() - 14);
    selectedDate = formatDateISO(d);
    viewYear = d.getFullYear();
    viewMonth = d.getMonth();
  } else {
    viewMonth--;
    if (viewMonth < 0) { viewMonth = 11; viewYear--; }
  }
  refreshDziennik();
});

document.getElementById('cal-next').addEventListener('click', () => {
  if (!journalFullMonth) {
    const d = new Date(`${selectedDate}T12:00:00`);
    d.setDate(d.getDate() + 14);
    selectedDate = formatDateISO(d);
    viewYear = d.getFullYear();
    viewMonth = d.getMonth();
  } else {
    viewMonth++;
    if (viewMonth > 11) { viewMonth = 0; viewYear++; }
  }
  refreshDziennik();
});

document.getElementById('btn-today').addEventListener('click', () => {
  selectedDate = todayISO();
  const [y, m] = selectedDate.split('-').map(Number);
  viewYear = y;
  viewMonth = m - 1;
  document.getElementById('dziennik-search').value = '';
  refreshDziennik();
});

document.getElementById('btn-toggle-journal-cal').addEventListener('click', () => {
  journalFullMonth = !journalFullMonth;
  const [y, m] = selectedDate.split('-').map(Number);
  viewYear = y;
  viewMonth = m - 1;
  refreshDziennik();
});

const debouncedLoadEntriesTable = debounce(loadEntriesTable, 250);
const debouncedLoadRemanent = debounce(loadRemanent, 250);
const debouncedLoadNotes = debounce(loadNotes, 250);

document.getElementById('dziennik-search').addEventListener('input', debouncedLoadEntriesTable);
document.getElementById('btn-clear-search').addEventListener('click', () => {
  document.getElementById('dziennik-search').value = '';
  loadEntriesTable();
});

document.getElementById('remanent-search').addEventListener('input', debouncedLoadRemanent);
document.getElementById('note-search').addEventListener('input', debouncedLoadNotes);
document.getElementById('note-category-filter')?.addEventListener('change', loadNotes);

document.getElementById('btn-monthly-report').addEventListener('click', () => generateReport(false));
document.getElementById('btn-yearly-report').addEventListener('click', () => generateReport(true));

document.getElementById('btn-toggle-vcal').addEventListener('click', (e) => {
  visitFullMonth = !visitFullMonth;
  e.target.textContent = visitFullMonth ? '▲ Zwiń do 2 tygodni' : '▼ Rozwiń pełny miesiąc';
  refreshWizyty();
});

document.getElementById('vcal-prev').addEventListener('click', () => {
  if (!visitFullMonth) {
    const d = new Date(`${visitSelectedDate}T12:00:00`);
    d.setDate(d.getDate() - 14);
    visitSelectedDate = formatDateISO(d);
    visitYear = d.getFullYear();
    visitMonth = d.getMonth();
  } else {
    visitMonth--;
    if (visitMonth < 0) { visitMonth = 11; visitYear--; }
  }
  expandedVisitId = null;
  refreshWizyty();
});

document.getElementById('vcal-next').addEventListener('click', () => {
  if (!visitFullMonth) {
    const d = new Date(`${visitSelectedDate}T12:00:00`);
    d.setDate(d.getDate() + 14);
    visitSelectedDate = formatDateISO(d);
    visitYear = d.getFullYear();
    visitMonth = d.getMonth();
  } else {
    visitMonth++;
    if (visitMonth > 11) { visitMonth = 0; visitYear++; }
  }
  expandedVisitId = null;
  refreshWizyty();
});

document.getElementById('btn-visit-today').addEventListener('click', () => {
  visitSelectedDate = todayISO();
  const [y, m] = visitSelectedDate.split('-').map(Number);
  visitYear = y;
  visitMonth = m - 1;
  refreshWizyty();
});


function attachDaySwipe(element, getDate, setDate) {
  if (!element) return;
  let sx = 0, sy = 0, active = false;
  element.addEventListener('touchstart', (event) => {
    if (event.touches.length !== 1) return;
    sx = event.touches[0].clientX; sy = event.touches[0].clientY; active = true;
  }, { passive: true });
  element.addEventListener('touchend', (event) => {
    if (!active || !event.changedTouches.length) return;
    active = false;
    const dx = event.changedTouches[0].clientX - sx;
    const dy = event.changedTouches[0].clientY - sy;
    if (Math.abs(dx) < 55 || Math.abs(dx) < Math.abs(dy) * 1.35) return;
    const d = new Date(`${getDate()}T12:00:00`);
    d.setDate(d.getDate() + (dx < 0 ? 1 : -1));
    setDate(formatDateISO(d));
  }, { passive: true });
}

attachDaySwipe(document.querySelector('#view-wizyty .visits-day-panel'), () => visitSelectedDate, (date) => {
  visitSelectedDate = date;
  const [y, m] = date.split('-').map(Number); visitYear = y; visitMonth = m - 1;
  expandedVisitId = null; refreshWizyty();
});


async function init() {
  const currY = new Date().getFullYear();
  const remYearSel = document.getElementById('remanent-year-select');
  const financeYearSel = document.getElementById('finance-year-select');
  const financeTabs = Array.from(document.querySelectorAll('[data-finance-tab]'));
  const setFinanceTab = (name) => {
    financeTabs.forEach((tab) => {
      const active = tab.dataset.financeTab === name;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    document.querySelectorAll('[data-finance-panel]').forEach((panel) => {
      panel.classList.toggle('active', panel.dataset.financePanel === name);
    });
  };
  financeTabs.forEach((tab) => tab.addEventListener('click', () => setFinanceTab(tab.dataset.financeTab)));
  setFinanceTab('colored');

  for (let y = currY - 2; y <= currY + 4; y++) {
    const opt2 = new Option(String(y), String(y));
    const opt3 = new Option(String(y), String(y));
    if (y === currY) { opt2.selected = true; opt3.selected = true; }
    remYearSel.add(opt2);
    financeYearSel.add(opt3);
  }

  financeYearSel.addEventListener('change', refreshFinanse);
  remYearSel.addEventListener('change', loadRemanent);

  syncthingDirHandle = await DB.getSetting('syncthing_dir_handle', null);
  await updateAuthFolderUI();
  recoverableLocalSession = isActiveSession() || await DB.hasLocalData();
  document.getElementById('auth-resume-panel').style.display = recoverableLocalSession ? 'block' : 'none';
  document.getElementById('auth-password').focus();
}

function openRemanentFromDashboard(scrollToFixedAssets = false) {
  switchView('remanent');
  const remSection = document.getElementById('view-remanent');
  if (!remSection) return;

  if (scrollToFixedAssets) {
    setTimeout(() => {
      const faCard = document.getElementById('fixed-assets-table-body')?.closest('.panel-card');
      if (faCard) faCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  } else {
    remSection.scrollTop = 0;
  }
}

[
  { id: 'dash-remanent-card', scrollFa: false },
  { id: 'dash-assets-total-card', scrollFa: false },
  { id: 'dash-fixed-assets-card', scrollFa: true }
].forEach(({ id, scrollFa }) => {
  const card = document.getElementById(id);
  if (!card) return;
  card.addEventListener('click', () => openRemanentFromDashboard(scrollFa));
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openRemanentFromDashboard(scrollFa);
    }
  });
});

init();
