// === DOM Elements ===
const tokenInput = document.getElementById('tokenInput');
const guildInput = document.getElementById('guildInput');
const channelInput = document.getElementById('channelInput');
const toggleToken = document.getElementById('toggleToken');
const fetchBtn = document.getElementById('fetchBtn');
const statusBar = document.getElementById('statusBar');
const guildInfo = document.getElementById('guildInfo');
const channelInfo = document.getElementById('channelInfo');
const totalMessages = document.getElementById('totalMessages');
const totalFiles = document.getElementById('totalFiles');
const totalSize = document.getElementById('totalSize');
const loadingSection = document.getElementById('loadingSection');
const loadingSub = document.getElementById('loadingSub');
const toolbar = document.getElementById('toolbar');
const selectAllBtn = document.getElementById('selectAllBtn');
const downloadSelectedBtn = document.getElementById('downloadSelectedBtn');
const selectedCount = document.getElementById('selectedCount');
const downloadIconTemplate = downloadSelectedBtn.querySelector('svg').cloneNode(true);
const downloadSelectedIcon = () => downloadIconTemplate.cloneNode(true);
const fileGrid = document.getElementById('fileGrid');
const emptyState = document.getElementById('emptyState');
const toast = document.getElementById('toast');
const toastMsg = document.getElementById('toastMsg');
const searchInput = document.getElementById('searchInput');
const searchCount = document.getElementById('searchCount');
const sortBtn = document.getElementById('sortBtn');
const sortMenu = document.getElementById('sortMenu');
const sortLabel = document.getElementById('sortLabel');
const advancedToggle = document.getElementById('advancedToggle');
const advancedFilters = document.getElementById('advancedFilters');
const applyAdvanced = document.getElementById('applyAdvanced');
const resetAdvanced = document.getElementById('resetAdvanced');
const advFilterResult = document.getElementById('advFilterResult');
const statsBar = document.getElementById('statsBar');
const statsChips = document.getElementById('statsChips');
const languageSelect = document.getElementById('languageSelect');
const previousZipInput = document.getElementById('previousZipInput');
const clearPreviousZipBtn = document.getElementById('clearPreviousZipBtn');

previousZipInput.addEventListener('change', () => {
  clearPreviousZipBtn.hidden = !previousZipInput.files.length;
});
clearPreviousZipBtn.addEventListener('click', () => {
  previousZipInput.value = '';
  clearPreviousZipBtn.hidden = true;
});

const localeCodes = { en: 'en-US', fr: 'fr-FR', es: 'es-ES', nl: 'nl-NL' };
const supportedLocales = Object.keys(localeCodes);
function detectLocale() {
  for (const preference of navigator.languages || [navigator.language]) {
    const locale = supportedLocales.find(code => preference.toLowerCase() === code || preference.toLowerCase().startsWith(`${code}-`));
    if (locale) return locale;
  }
  return 'en';
}
let activeLocale = 'en';
try {
  const savedLocale = localStorage.getItem('discord-file-downloader-locale');
  activeLocale = supportedLocales.includes(savedLocale) ? savedLocale : detectLocale();
} catch { activeLocale = detectLocale(); }

function t(key, values = {}) {
  const template = window.APP_LOCALES[activeLocale]?.[key] ?? window.APP_LOCALES.en[key] ?? key;
  return template.replace(/\{([\w]+)\}/g, (match, name) => values[name] == null ? match : String(values[name]));
}

function formatNumber(value) { return new Intl.NumberFormat(localeCodes[activeLocale]).format(value); }
function plural(key, count, values = {}) {
  const category = new Intl.PluralRules(localeCodes[activeLocale]).select(count);
  return t(`${key}.${category}`, { ...values, count: formatNumber(count) });
}

function renderLoadingMessage() {
  const values = loadingMessage.key === 'scan.progress'
    ? { messages: plural('count.messages', loadingMessage.values.messages), files: plural('count.files', loadingMessage.values.files), seconds: loadingMessage.values.seconds }
    : loadingMessage.values;
  loadingSub.textContent = t(loadingMessage.key, values);
}

function setLoadingMessage(key, values = {}) {
  loadingMessage = { key, values };
  renderLoadingMessage();
}

function formatAdvancedSummary(parts) {
  return parts.map(part => t(part.key, {
    ...part.values,
    ...(part.values.date ? { date: new Intl.DateTimeFormat(localeCodes[activeLocale], { dateStyle: 'short' }).format(part.values.date) } : {})
  }));
}

function applyTranslations() {
  document.documentElement.lang = activeLocale;
  languageSelect.value = activeLocale;
  document.querySelectorAll('[data-i18n]').forEach(element => {
    const key = element.dataset.i18n;
    element.textContent = key === 'download.selected'
      ? t(key, { count: formatNumber(selectedFiles.size) })
      : t(key);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach(element => { element.placeholder = t(element.dataset.i18nPlaceholder); });
  document.querySelectorAll('[data-i18n-title]').forEach(element => { element.title = t(element.dataset.i18nTitle); });
  sortLabel.textContent = `${t(`sort.${currentSort.key}`)} ${currentSort.dir === 'asc' ? '↑' : '↓'}`;
  selectAllBtn.textContent = t(filteredFiles.length > 0 && filteredFiles.every(file => selectedFiles.has(file.id)) ? 'selection.none' : 'selection.all');
  logCount.textContent = plural('console.count', logLines);
  if (loadingSection.style.display !== 'none') renderLoadingMessage();
  if (advancedSummaryApplied) {
    advFilterResult.textContent = plural('count.results', filteredFiles.length) + ` (${formatAdvancedSummary(advancedSummaryParts).join(' · ')})`;
  }
}

languageSelect.value = activeLocale;
languageSelect.addEventListener('change', () => {
  if (!supportedLocales.includes(languageSelect.value)) return;
  activeLocale = languageSelect.value;
  try { localStorage.setItem('discord-file-downloader-locale', activeLocale); } catch { /* Storage may be unavailable in private contexts. */ }
  applyTranslations();
  updateTypeCounts();
  applyAllFilters();
});

// === State ===
let allFiles = [];
let filteredFiles = [];
let selectedFiles = new Set();
let serverId = '';
let serverName = '';
let channelName = '';
let currentFilter = 'all';
let currentSort = { key: 'date', dir: 'desc' };
let currentSearch = '';
let advFilters = { sizeMin: null, sizeMax: null, dateFrom: null, dateTo: null, exts: [], author: '' };
let advancedSummaryParts = [];
let advancedSummaryApplied = false;
let loadingMessage = { key: 'loading.attachments', values: {} };

// Pagination
const PAGE_SIZE = 200;
let renderedCount = 0;
let isRendering = false;

// === Log Panel ===
const logBody = document.getElementById('logBody');
const logCount = document.getElementById('logCount');
const logToggle = document.getElementById('logToggle');
const logClear = document.getElementById('logClear');
let logLines = 0;
const logEntries = [];

function log(level, key, values = {}) {
  const now = new Date();
  const time = new Intl.DateTimeFormat(localeCodes[activeLocale], { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(now);
  const entry = document.createElement('div');
  entry.className = 'log-entry';
  const timeNode = document.createElement('span');
  timeNode.className = 'log-time';
  timeNode.textContent = time;
  const levelNode = document.createElement('span');
  levelNode.className = `log-level ${level}`;
  levelNode.textContent = t(`log.${level}`);
  const messageNode = document.createElement('span');
  messageNode.className = 'log-message';
  messageNode.textContent = t(key, values);
  entry.append(timeNode, levelNode, messageNode);
  logEntries.push({ level, key, values, entry });
  logBody.appendChild(entry);
  logBody.scrollTop = logBody.scrollHeight;
  logLines++;
  logCount.textContent = plural('console.count', logLines);
}
logToggle.addEventListener('click', () => {
  logBody.classList.toggle('collapsed');
  const collapsed = logBody.classList.contains('collapsed');
  logToggle.textContent = collapsed ? '▶' : '▼';
  logToggle.title = t(collapsed ? 'console.expand' : 'console.collapse');
});
logClear.addEventListener('click', () => { logBody.replaceChildren(); logEntries.length = 0; logLines = 0; logCount.textContent = plural('console.count', 0); });
applyTranslations();

// === Particles ===
(function createParticles() {
  const c = document.getElementById('particles');
  for (let i = 0; i < 20; i++) {
    const p = document.createElement('div'); p.classList.add('particle');
    const s = Math.random() * 4 + 2;
    p.style.cssText = `width:${s}px;height:${s}px;left:${Math.random()*100}%;animation-duration:${Math.random()*15+10}s;animation-delay:${Math.random()*10}s;opacity:${Math.random()*0.3+0.1}`;
    c.appendChild(p);
  }
})();

// === Toggle Token ===
toggleToken.addEventListener('click', () => { tokenInput.type = tokenInput.type === 'password' ? 'text' : 'password'; });

// === Toast ===
let toastTimeout;
function showToast(msg, isError = false) {
  clearTimeout(toastTimeout);
  toastMsg.textContent = msg;
  toast.className = 'toast show' + (isError ? ' error' : '');
  toastTimeout = setTimeout(() => { toast.className = 'toast'; }, 3500);
}

function showPersistentToast(msg) {
  clearTimeout(toastTimeout);
  toastMsg.textContent = msg;
  toast.className = 'toast show';
}

function formatEta(seconds) {
  const units = seconds >= 86400
    ? ['day', 86400]
    : seconds >= 3600
      ? ['hour', 3600]
      : seconds >= 60
        ? ['minute', 60]
        : ['second', 1];
  return new Intl.NumberFormat(localeCodes[activeLocale], {
    style: 'unit', unit: units[0], unitDisplay: 'short', maximumFractionDigits: 0
  }).format(Math.ceil(seconds / units[1]));
}

function estimateRemainingSeconds(totalBytes, fileCount, status, now) {
  const bytesPerSecond = 5 * 1024 * 1024;
  if (totalBytes <= 0) {
    const completedFiles = status?.completedFiles || 0;
    const elapsedSeconds = status?.startedAt ? Math.max(0, (now - status.startedAt) / 1000) : 0;
    const averageFileSeconds = completedFiles ? elapsedSeconds / completedFiles : 0.85;
    return Math.max(0, fileCount - completedFiles) * Math.max(0.85, averageFileSeconds);
  }
  const initialEstimate = totalBytes / bytesPerSecond + Math.max(0, fileCount - 1) * 0.85;
  if (!status?.startedAt) return Math.max(1, initialEstimate);

  const elapsedSeconds = Math.max(0, (now - status.startedAt) / 1000);
  const transferredBytes = status.transferredBytes || 0;
  if (transferredBytes > 0 && elapsedSeconds > 0) {
    const observedRate = transferredBytes / elapsedSeconds;
    return Math.max(0, (totalBytes - transferredBytes) / observedRate);
  }
  return Math.max(0, initialEstimate - elapsedSeconds);
}

async function monitorZipDownload(sessionId, totalBytes, fileCount) {
  showPersistentToast(t('download.zipEta', { time: formatEta(estimateRemainingSeconds(totalBytes, fileCount, null, Date.now())) }));
  while (true) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    try {
      const response = await fetch(`/api/download-status/${sessionId}`);
      if (!response.ok) throw new Error('Download status unavailable');
      const status = await response.json();

      if (status.completed) {
        showToast(t('download.zipComplete'));
        return;
      }
      if (status.failed) {
        showToast(t('download.zipInterrupted'), true);
        return;
      }

      const secondsLeft = estimateRemainingSeconds(totalBytes, fileCount, status, Date.now());
      showPersistentToast(t('download.zipEta', { time: formatEta(secondsLeft) }));
    } catch {
      showToast(t('download.zipStatusError'), true);
      return;
    }
  }
}

// === Formatting ===
function formatSize(bytes) {
  if (bytes == null) return '—';
  if (bytes === 0) return '0 B';
  const k = 1024, sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return new Intl.NumberFormat(localeCodes[activeLocale], { maximumFractionDigits: 1 }).format(bytes / Math.pow(k, i)) + ' ' + sizes[i];
}

function formatDate(isoStr) {
  return new Intl.DateTimeFormat(localeCodes[activeLocale], { day: '2-digit', month: '2-digit', year: '2-digit' }).format(new Date(isoStr));
}

function getFileCategory(contentType, filename) {
  if (!contentType || contentType === 'unknown') contentType = '';
  const ct = contentType.toLowerCase().split(';')[0].trim();
  let ext = '';
  if (filename) { const parts = filename.split('?')[0].split('.'); if (parts.length > 1) ext = parts.pop().toLowerCase(); }
  const imageExts = ['png','jpg','jpeg','gif','webp','bmp','svg','ico','tiff','tif','avif','jfif','psd'];
  const videoExts = ['mp4','webm','mov','avi','mkv','flv','wmv','m4v','mpg','mpeg','3gp','ts'];
  const audioExts = ['mp3','wav','ogg','flac','aac','m4a','wma','opus','mid','midi'];
  if (ct.startsWith('image/') || imageExts.includes(ext)) return 'image';
  if (ct.startsWith('video/') || videoExts.includes(ext)) return 'video';
  if (ct.startsWith('audio/') || audioExts.includes(ext)) return 'audio';
  return 'other';
}

function getFileExt(filename) {
  if (!filename) return '';
  const parts = filename.split('?')[0].split('.');
  return parts.length > 1 ? parts.pop().toLowerCase() : '';
}

function getFileExtLabel(filename) {
  const ext = getFileExt(filename).toUpperCase();
  return ext ? (ext.length <= 5 ? ext : ext.substring(0, 4)) : '?';
}

function isPreviewable(contentType, filename) { return getFileCategory(contentType, filename) === 'image'; }

// =====================================================
// SEARCH
// =====================================================
let searchDebounce = null;
searchInput.addEventListener('input', () => {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => {
    currentSearch = searchInput.value.trim().toLowerCase();
    applyAllFilters();
    log('debug', 'search.log', { query: currentSearch || '*', count: formatNumber(filteredFiles.length) });
  }, 250);
});

// =====================================================
// SORT
// =====================================================
sortBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  sortMenu.classList.toggle('show');
});
document.addEventListener('click', (e) => {
  if (!document.getElementById('sortDropdown').contains(e.target)) sortMenu.classList.remove('show');
});
document.querySelectorAll('.sort-option').forEach(opt => {
  opt.addEventListener('click', () => {
    document.querySelectorAll('.sort-option').forEach(o => o.classList.remove('active'));
    opt.classList.add('active');
    currentSort = { key: opt.dataset.sort, dir: opt.dataset.dir };
    const arrows = { asc: '↑', desc: '↓' };
    const label = t(`sort.${currentSort.key}`);
    sortLabel.textContent = `${label} ${arrows[currentSort.dir]}`;
    sortMenu.classList.remove('show');
    applyAllFilters();
    log('debug', 'sort.log', { value: `${label} ${arrows[currentSort.dir]}` });
  });
});

// =====================================================
// TYPE FILTER
// =====================================================
document.querySelectorAll('.filter-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentFilter = btn.dataset.filter;
    applyAllFilters();
  });
});

// =====================================================
// ADVANCED FILTERS
// =====================================================
advancedToggle.addEventListener('click', () => {
  advancedFilters.classList.toggle('show');
  advancedToggle.querySelector('svg').style.transform = advancedFilters.classList.contains('show') ? 'rotate(180deg)' : '';
});

applyAdvanced.addEventListener('click', () => {
  const sizeMinVal = document.getElementById('sizeMin').value;
  const sizeMinUnit = parseInt(document.getElementById('sizeMinUnit').value);
  const sizeMaxVal = document.getElementById('sizeMax').value;
  const sizeMaxUnit = parseInt(document.getElementById('sizeMaxUnit').value);
  const dateFrom = document.getElementById('dateFrom').value;
  const dateTo = document.getElementById('dateTo').value;
  const extFilter = document.getElementById('extFilter').value.trim();
  const authorFilter = document.getElementById('authorFilter').value.trim();

  advFilters = {
    sizeMin: sizeMinVal ? parseFloat(sizeMinVal) * sizeMinUnit : null,
    sizeMax: sizeMaxVal ? parseFloat(sizeMaxVal) * sizeMaxUnit : null,
    dateFrom: dateFrom ? new Date(dateFrom) : null,
    dateTo: dateTo ? new Date(dateTo + 'T23:59:59') : null,
    exts: extFilter ? extFilter.split(',').map(e => e.trim().toLowerCase().replace(/^\./, '')) : [],
    author: authorFilter.toLowerCase()
  };

  applyAllFilters();

  const parts = [];
  if (advFilters.sizeMin != null) parts.push(`≥ ${formatSize(advFilters.sizeMin)}`);
  if (advFilters.sizeMax != null) parts.push(`≤ ${formatSize(advFilters.sizeMax)}`);
  if (advFilters.dateFrom) parts.push({ key: 'advanced.since', values: { date: advFilters.dateFrom } });
  if (advFilters.dateTo) parts.push({ key: 'advanced.until', values: { date: advFilters.dateTo } });
  if (advFilters.exts.length) parts.push({ key: 'advanced.ext', values: { value: advFilters.exts.join(', ') } });
  if (advFilters.author) parts.push({ key: 'advanced.authorValue', values: { value: advFilters.author } });

  advancedSummaryParts = parts;
  advancedSummaryApplied = true;
  const formattedParts = formatAdvancedSummary(parts);
  advFilterResult.textContent = plural('count.results', filteredFiles.length) + (formattedParts.length ? ` (${formattedParts.join(' · ')})` : '');
  log('info', 'advanced.log', { count: plural('count.results', filteredFiles.length), details: formattedParts.join(' · ') || t('advanced.none') });
});

resetAdvanced.addEventListener('click', () => {
  document.getElementById('sizeMin').value = '';
  document.getElementById('sizeMax').value = '';
  document.getElementById('dateFrom').value = '';
  document.getElementById('dateTo').value = '';
  document.getElementById('extFilter').value = '';
  document.getElementById('authorFilter').value = '';
  advFilters = { sizeMin: null, sizeMax: null, dateFrom: null, dateTo: null, exts: [], author: '' };
  advancedSummaryParts = [];
  advancedSummaryApplied = false;
  advFilterResult.textContent = '';
  applyAllFilters();
  log('debug', 'advanced.resetLog');
});

// =====================================================
// COMBINED FILTER + SORT PIPELINE
// =====================================================
function applyAllFilters() {
  let results = [...allFiles];

  // 1. Type filter
  if (currentFilter !== 'all') {
    results = results.filter(f => getFileCategory(f.content_type, f.filename) === currentFilter);
  }

  // 2. Search
  if (currentSearch) {
    results = results.filter(f => f.filename.toLowerCase().includes(currentSearch));
  }

  // 3. Advanced filters
  if (advFilters.sizeMin != null) results = results.filter(f => (f.size || 0) >= advFilters.sizeMin);
  if (advFilters.sizeMax != null) results = results.filter(f => (f.size || 0) <= advFilters.sizeMax);
  if (advFilters.dateFrom) results = results.filter(f => new Date(f.timestamp) >= advFilters.dateFrom);
  if (advFilters.dateTo) results = results.filter(f => new Date(f.timestamp) <= advFilters.dateTo);
  if (advFilters.exts.length > 0) results = results.filter(f => advFilters.exts.includes(getFileExt(f.filename)));
  if (advFilters.author) results = results.filter(f => f.author.toLowerCase().includes(advFilters.author));

  // 4. Sort
  results.sort((a, b) => {
    let cmp = 0;
    switch (currentSort.key) {
      case 'date':   cmp = new Date(a.timestamp) - new Date(b.timestamp); break;
      case 'name':   cmp = (a.filename || '').localeCompare(b.filename || ''); break;
      case 'size':   cmp = (a.size || 0) - (b.size || 0); break;
      case 'type':   cmp = getFileCategory(a.content_type, a.filename).localeCompare(getFileCategory(b.content_type, b.filename)); break;
      case 'author': cmp = (a.author || '').localeCompare(b.author || ''); break;
    }
    return currentSort.dir === 'desc' ? -cmp : cmp;
  });

  filteredFiles = results;
  searchCount.textContent = currentSearch ? plural('count.results', filteredFiles.length) : '';
  selectAllBtn.textContent = t(filteredFiles.length > 0 && filteredFiles.every(file => selectedFiles.has(file.id)) ? 'selection.none' : 'selection.all');

  renderedCount = 0;
  fileGrid.innerHTML = '';
  renderNextBatch();
  updateSelectedCount();
}

// =====================================================
// UPDATE TYPE COUNTS & STATS
// =====================================================
function updateTypeCounts() {
  const counts = { all: allFiles.length, image: 0, video: 0, audio: 0, other: 0 };
  const sizes = { image: 0, video: 0, audio: 0, other: 0 };

  allFiles.forEach(f => {
    const cat = getFileCategory(f.content_type, f.filename);
    counts[cat]++;
    sizes[cat] += f.size || 0;
  });

  document.getElementById('countAll').textContent = formatNumber(counts.all);
  document.getElementById('countImage').textContent = formatNumber(counts.image);
  document.getElementById('countVideo').textContent = formatNumber(counts.video);
  document.getElementById('countAudio').textContent = formatNumber(counts.audio);
  document.getElementById('countOther').textContent = formatNumber(counts.other);

  // Stats chips
  statsChips.innerHTML = '';
  const types = [
    { key: 'image', icon: '🖼️', label: 'filter.image' },
    { key: 'video', icon: '🎬', label: 'filter.video' },
    { key: 'audio', icon: '🎵', label: 'filter.audio' },
    { key: 'other', icon: '📄', label: 'filter.other' }
  ];
  types.forEach(t => {
    if (counts[t.key] > 0) {
      const chip = document.createElement('div');
      chip.className = `stat-chip ${t.key}`;
      chip.textContent = `${t.icon} ${formatNumber(counts[t.key])} ${window.APP_LOCALES[activeLocale][t.label]} (${formatSize(sizes[t.key])})`;
      statsChips.appendChild(chip);
    }
  });

  // Top extensions
  const extCounts = {};
  allFiles.forEach(f => {
    const ext = getFileExt(f.filename);
    if (ext) extCounts[ext] = (extCounts[ext] || 0) + 1;
  });
  const topExts = Object.entries(extCounts).sort((a, b) => b[1] - a[1]).slice(0, 8);
  if (topExts.length > 0) {
    const chip = document.createElement('div');
    chip.className = 'stat-chip';
    chip.textContent = `🏷️ ${t('stats.topExtensions')}: ${topExts.map(([ext, cnt]) => `.${ext} (${formatNumber(cnt)})`).join(', ')}`;
    statsChips.appendChild(chip);
  }

  statsBar.style.display = allFiles.length > 0 ? 'block' : 'none';
}

// =====================================================
// FETCH FILES (SSE)
// =====================================================
fetchBtn.addEventListener('click', async () => {
  const token = tokenInput.value.trim();
  const guildId = guildInput.value.trim();
  const channelId = channelInput.value.trim();

  if (!token) { log('error', 'scan.missingToken'); return showToast(t('scan.enterToken'), true); }
  if (!channelId) { log('error', 'scan.missingChannel'); return showToast(t('scan.enterChannel'), true); }

  let knownAttachmentIds = null;
  serverId = guildId;
  serverName = '';
  channelName = '';
  if (previousZipInput.files.length) {
    try {
      const metadata = await window.ZipMetadata.readMetadataFromFile(previousZipInput.files[0], channelId);
      knownAttachmentIds = new Set(metadata.attachmentIds);
    } catch (error) {
      log('error', 'scan.exception', { error: error.message });
      showToast(error.message, true);
      return;
    }
  }

  fetchBtn.disabled = true;
  loadingSection.style.display = 'flex';
  statusBar.style.display = 'none';
  toolbar.style.display = 'none';
  statsBar.style.display = 'none';
  fileGrid.innerHTML = '';
  emptyState.style.display = 'none';
  allFiles = []; filteredFiles = []; selectedFiles.clear(); renderedCount = 0;
  searchInput.value = ''; currentSearch = '';

  log('info', 'scan.start', { channel: channelId, guild: guildId ? t('scan.guildPart', { guild: guildId }) : '' });

  try {
    if (guildId) {
      log('info', 'scan.apiGuild', { id: guildId });
      setLoadingMessage('scan.guildLoading');
      const guildRes = await fetch('/api/guild-info', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, guildId }) });
      if (guildRes.ok) {
        const guild = await guildRes.json();
        serverName = guild.name || '';
        const icon = guild.icon ? `https://cdn.discordapp.com/icons/${guildId}/${guild.icon}.png?size=64` : null;
        guildInfo.querySelector('.guild-icon').style.backgroundImage = icon ? `url(${icon})` : 'none';
        guildInfo.querySelector('span').textContent = guild.name || guildId;
        log('success', 'scan.guildFound', { name: guild.name || guildId });
      } else { log('warn', 'scan.guildUnavailable', { status: guildRes.status }); }
    }

    log('info', 'scan.apiChannel', { id: channelId });
    setLoadingMessage('scan.channelLoading');
    const channelRes = await fetch('/api/channel-info', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, channelId }) });
    if (channelRes.ok) {
      const channel = await channelRes.json();
      channelName = channel.name || '';
      channelInfo.querySelectorAll('span')[1].textContent = channel.name || channelId;
      log('success', 'scan.channelFound', { name: channel.name || channelId });

      if (!serverId && channel.guild_id) {
        serverId = channel.guild_id;
        const guildRes = await fetch('/api/guild-info', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, guildId: serverId }) });
        if (guildRes.ok) {
          const guild = await guildRes.json();
          serverName = guild.name || '';
        } else { log('warn', 'scan.guildUnavailable', { status: guildRes.status }); }
      }
    } else { log('warn', 'scan.channelUnavailable', { status: channelRes.status }); }

    log('scan', 'scan.stream');
    setLoadingMessage('scan.starting');
    const evtSource = new EventSource(`/api/fetch-files-stream?token=${encodeURIComponent(token)}&channelId=${encodeURIComponent(channelId)}`);
    const startTime = Date.now();

    evtSource.onmessage = (event) => {
      const data = JSON.parse(event.data);

      if (data.type === 'progress') {
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
        setLoadingMessage('scan.progress', { messages: data.messagesScanned, files: data.filesFound, seconds: elapsed });
        log('scan', 'scan.batch', { batch: formatNumber(data.batch), messages: plural('count.messages', data.messagesScanned), files: plural('count.files', data.filesFound), newFiles: formatNumber(data.newFiles), seconds: elapsed });
      }

      if (data.type === 'complete') {
        evtSource.close();
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        allFiles = data.files;
        selectedFiles.clear();
        const newFiles = knownAttachmentIds
          ? window.ZipMetadata.getNewFiles(allFiles, knownAttachmentIds)
          : allFiles;
        newFiles.forEach(file => selectedFiles.add(file.id));
        totalMessages.textContent = formatNumber(data.totalMessages);
        totalFiles.textContent = formatNumber(data.totalFiles);
        const totalBytes = allFiles.reduce((s, f) => s + (f.size || 0), 0);
        totalSize.textContent = formatSize(totalBytes);

        log('success', 'scan.complete', { seconds: elapsed });
        log('info', 'scan.result', { messages: plural('count.messages', data.totalMessages), files: plural('count.files', data.totalFiles), size: formatSize(totalBytes) });
        if (knownAttachmentIds) {
          const downloadStatus = newFiles.length
            ? plural('incremental.toDownload', newFiles.length)
            : t('incremental.noFilesToDownload');
          log('info', 'incremental.comparisonLog', {
            found: formatNumber(data.totalFiles),
            previous: formatNumber(knownAttachmentIds.size),
            downloadStatus
          });
        }

        updateTypeCounts();
        statusBar.style.display = 'flex';
        loadingSection.style.display = 'none';
        fetchBtn.disabled = false;

        if (allFiles.length === 0) { emptyState.style.display = 'flex'; log('warn', 'scan.none'); }
        else { toolbar.style.display = 'flex'; applyAllFilters(); }
        if (!knownAttachmentIds) showToast(t('incremental.initialToast', { count: formatNumber(newFiles.length) }));
        else if (newFiles.length === 0) showToast(t('incremental.noNewFilesToast'));
        else showToast(t('incremental.newFilesToast', { newCount: formatNumber(newFiles.length), totalCount: formatNumber(data.totalFiles) }));
      }

      if (data.type === 'error') { evtSource.close(); loadingSection.style.display = 'none'; fetchBtn.disabled = false; log('error', 'scan.apiError', { error: data.error }); showToast(data.error, true); }
    };
    evtSource.onerror = () => { evtSource.close(); loadingSection.style.display = 'none'; fetchBtn.disabled = false; log('error', 'scan.connectionLost'); showToast(t('scan.connectionToast'), true); };
  } catch (err) { log('error', 'scan.exception', { error: err.message }); showToast(err.message, true); loadingSection.style.display = 'none'; fetchBtn.disabled = false; }
});

// =====================================================
// LAZY RENDER
// =====================================================
function renderNextBatch() {
  if (isRendering || renderedCount >= filteredFiles.length) return;
  isRendering = true;
  const fragment = document.createDocumentFragment();
  const end = Math.min(renderedCount + PAGE_SIZE, filteredFiles.length);
  for (let i = renderedCount; i < end; i++) fragment.appendChild(createFileCard(filteredFiles[i], i));
  fileGrid.appendChild(fragment);
  renderedCount = end;
  isRendering = false;
  const remaining = filteredFiles.length - renderedCount;
  if (remaining > 0) updateLoadMoreIndicator(remaining); else removeLoadMoreIndicator();
  emptyState.style.display = filteredFiles.length === 0 ? 'flex' : 'none';
}

function updateLoadMoreIndicator(remaining) {
  let el = document.getElementById('loadMoreIndicator');
  if (!el) { el = document.createElement('div'); el.id = 'loadMoreIndicator'; el.className = 'load-more-indicator'; fileGrid.parentElement.insertBefore(el, fileGrid.nextSibling); }
  el.replaceChildren();
  const button = document.createElement('button');
  button.className = 'btn-secondary load-more-btn';
  button.id = 'loadMoreBtn';
  button.textContent = t('count.loadMore', { batch: formatNumber(Math.min(PAGE_SIZE, remaining)), remaining: formatNumber(remaining) });
  button.addEventListener('click', renderNextBatch);
  el.appendChild(button);
}
function removeLoadMoreIndicator() { const el = document.getElementById('loadMoreIndicator'); if (el) el.remove(); }

window.addEventListener('scroll', () => {
  if (renderedCount >= filteredFiles.length) return;
  if (window.innerHeight + window.scrollY >= document.documentElement.offsetHeight - 600) renderNextBatch();
});

// =====================================================
// FILE CARD
// =====================================================
function createFileCard(file) {
  const card = document.createElement('div');
  card.className = 'file-card' + (selectedFiles.has(file.id) ? ' selected' : '');
  card.dataset.fileId = file.id;
  const category = getFileCategory(file.content_type, file.filename);
  const preview = isPreviewable(file.content_type, file.filename);
  const ext = getFileExt(file.filename);
  const check = document.createElement('div');
  check.className = 'file-card-check';
  const previewArea = document.createElement('div');
  previewArea.className = 'file-preview';
  const showFileIcon = () => {
    const icon = document.createElement('div');
    icon.className = `file-type-icon ${category}`;
    icon.textContent = getFileExtLabel(file.filename);
    previewArea.replaceChildren(icon);
  };
  if (preview) {
    const image = document.createElement('img');
    image.src = file.proxy_url || file.url;
    image.alt = file.filename || '';
    image.loading = 'lazy';
    image.addEventListener('error', () => showFileIcon(), { once: true });
    previewArea.appendChild(image);
  } else showFileIcon();

  const info = document.createElement('div');
  info.className = 'file-info';
  const name = document.createElement('div');
  name.className = 'file-name';
  name.title = file.filename || '';
  appendHighlightedText(name, file.filename || '');
  const meta = document.createElement('div');
  meta.className = 'file-meta';
  const size = document.createElement('span');
  size.className = 'file-size';
  size.textContent = formatSize(file.size);
  const type = document.createElement('span');
  type.className = `file-type-tag ${category}`;
  type.textContent = ext || t(`filter.${category}`);
  meta.append(size, type);
  info.append(name, meta);

  const author = document.createElement('div');
  author.className = 'file-author';
  const avatar = document.createElement('div');
  avatar.className = 'file-author-avatar';
  if (file.author_avatar) avatar.style.backgroundImage = `url("${file.author_avatar}")`;
  const authorName = document.createElement('span');
  authorName.className = 'file-author-name';
  authorName.textContent = file.author || '';
  const date = document.createElement('span');
  date.className = 'file-date';
  date.textContent = formatDate(file.timestamp);
  author.append(avatar, authorName, date);

  const actions = document.createElement('div');
  actions.className = 'file-card-actions';
  const downloadButton = document.createElement('button');
  downloadButton.className = 'btn-download-single';
  downloadButton.title = t('download.more');
  downloadButton.setAttribute('aria-label', `${t('download.more')}: ${file.filename || ''}`);
  downloadButton.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
  downloadButton.append(document.createTextNode(t('download.more')));
  actions.appendChild(downloadButton);
  card.append(check, previewArea, info, author, actions);
  card.addEventListener('click', (e) => { if (!e.target.closest('.btn-download-single')) toggleSelect(file.id, card); });
  downloadButton.addEventListener('click', (e) => { e.stopPropagation(); downloadFile(file.url, file.filename); });
  return card;
}

function appendHighlightedText(element, text) {
  if (!currentSearch) { element.textContent = text; return; }
  const idx = text.toLowerCase().indexOf(currentSearch);
  if (idx === -1) { element.textContent = text; return; }
  element.append(document.createTextNode(text.substring(0, idx)));
  const match = document.createElement('mark');
  match.textContent = text.substring(idx, idx + currentSearch.length);
  element.append(match, document.createTextNode(text.substring(idx + currentSearch.length)));
}

// =====================================================
// SELECTION
// =====================================================
function toggleSelect(fileId, card) {
  if (selectedFiles.has(fileId)) { selectedFiles.delete(fileId); card.classList.remove('selected'); }
  else { selectedFiles.add(fileId); card.classList.add('selected'); }
  updateSelectedCount();
}
function updateSelectedCount() {
  selectedCount.textContent = selectedFiles.size;
  const label = downloadSelectedBtn.querySelector('[data-i18n="download.selected"]');
  if (label) label.textContent = t('download.selected', { count: formatNumber(selectedFiles.size) });
  downloadSelectedBtn.disabled = selectedFiles.size === 0;
}

selectAllBtn.addEventListener('click', () => {
  const allSel = filteredFiles.length > 0 && filteredFiles.every(f => selectedFiles.has(f.id));
  if (allSel) { filteredFiles.forEach(f => selectedFiles.delete(f.id)); selectAllBtn.textContent = t('selection.all'); }
  else { filteredFiles.forEach(f => selectedFiles.add(f.id)); selectAllBtn.textContent = t('selection.none'); }
  document.querySelectorAll('.file-card').forEach(card => card.classList.toggle('selected', selectedFiles.has(card.dataset.fileId)));
  updateSelectedCount();
});

// =====================================================
// DOWNLOAD
// =====================================================
function downloadFile(url, filename) {
  log('info', 'download.log', { filename });
  const a = document.createElement('a'); a.href = `/api/download?url=${encodeURIComponent(url)}&filename=${encodeURIComponent(filename)}`; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
}

downloadSelectedBtn.addEventListener('click', async () => {
  const files = allFiles.filter(f => selectedFiles.has(f.id));
  if (!files.length) return;
  const channelId = channelInput.value.trim();
  const totalBytes = files.reduce((s, f) => s + (f.size || 0), 0);
  log('info', 'download.createZip', { count: plural('count.files', files.length), size: formatSize(totalBytes) });
  downloadSelectedBtn.disabled = true;
  const spinner = document.createElement('div');
  spinner.className = 'btn-spinner';
  downloadSelectedBtn.replaceChildren(spinner, document.createTextNode(t('download.preparing')));
  try {
    const formData = new FormData();
    formData.append('payload', JSON.stringify({ channelId, serverId, serverName, channelName, files: files.map(f => ({ id: f.id, url: f.url, filename: f.filename, size: f.size })) }));
    if (previousZipInput.files.length) formData.append('previousZip', previousZipInput.files[0]);
    const prepRes = await fetch('/api/prepare-zip', { method: 'POST', body: formData });
    if (!prepRes.ok) {
      const error = await prepRes.json().catch(() => ({}));
      throw new Error(error.error || t('download.prepareError'));
    }
    const { sessionId } = await prepRes.json();
    log('success', 'download.zipSession', { id: sessionId.substring(0, 8) });
    log('warn', 'download.zipStarting', { size: formatSize(totalBytes) });
    window.location.href = `/api/download-zip/${sessionId}`;
    void monitorZipDownload(sessionId, totalBytes, files.length);
  } catch (err) { log('error', 'download.zipError', { error: err.message }); showToast(t('download.zipError', { error: err.message }), true); }
  finally {
    downloadSelectedBtn.disabled = false;
    const label = document.createElement('span');
    label.dataset.i18n = 'download.selected';
    label.textContent = t('download.selected', { count: formatNumber(selectedFiles.size) });
    downloadSelectedBtn.replaceChildren(downloadSelectedIcon(), label, selectedCount);
  }
});

// === Keyboard ===
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key === 'a' && document.activeElement.tagName !== 'INPUT') { e.preventDefault(); selectAllBtn.click(); }
  if (e.key === 'Enter' && document.activeElement.tagName === 'INPUT' && document.activeElement.id !== 'searchInput') fetchBtn.click();
  if (e.key === 'Escape') { sortMenu.classList.remove('show'); }
});
