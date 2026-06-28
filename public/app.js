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

// === State ===
let allFiles = [];
let filteredFiles = [];
let selectedFiles = new Set();
let currentFilter = 'all';
let currentSort = { key: 'date', dir: 'desc' };
let currentSearch = '';
let advFilters = { sizeMin: null, sizeMax: null, dateFrom: null, dateTo: null, exts: [], author: '' };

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

function log(level, message) {
  const now = new Date();
  const time = now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const entry = document.createElement('div');
  entry.className = 'log-entry';
  entry.innerHTML = `<span class="log-time">${time}</span><span class="log-level ${level}">${level}</span><span class="log-message">${message}</span>`;
  logBody.appendChild(entry);
  logBody.scrollTop = logBody.scrollHeight;
  logLines++;
  logCount.textContent = `${logLines} ligne${logLines > 1 ? 's' : ''}`;
}
logToggle.addEventListener('click', () => { logBody.classList.toggle('collapsed'); logToggle.textContent = logBody.classList.contains('collapsed') ? '▶' : '▼'; });
logClear.addEventListener('click', () => { logBody.innerHTML = ''; logLines = 0; logCount.textContent = '0 lignes'; });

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
function showToast(msg, isError = false) {
  toastMsg.textContent = msg;
  toast.className = 'toast show' + (isError ? ' error' : '');
  setTimeout(() => { toast.className = 'toast'; }, 3500);
}

// === Formatting ===
function formatSize(bytes) {
  if (bytes == null) return '—';
  if (bytes === 0) return '0 B';
  const k = 1024, sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

function formatDate(isoStr) {
  return new Date(isoStr).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit' });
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
    log('debug', `Recherche: "<span class="accent">${currentSearch || '*'}</span>" — <span class="num">${filteredFiles.length}</span> résultats`);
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
    const labels = { date: 'Date', name: 'Nom', size: 'Taille', type: 'Type', author: 'Auteur' };
    sortLabel.textContent = `${labels[currentSort.key]} ${arrows[currentSort.dir]}`;
    sortMenu.classList.remove('show');
    applyAllFilters();
    log('debug', `Tri: <span class="accent">${labels[currentSort.key]} ${arrows[currentSort.dir]}</span>`);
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
  if (advFilters.dateFrom) parts.push(`depuis ${dateFrom}`);
  if (advFilters.dateTo) parts.push(`jusqu'à ${dateTo}`);
  if (advFilters.exts.length) parts.push(`ext: ${advFilters.exts.join(', ')}`);
  if (advFilters.author) parts.push(`auteur: ${advFilters.author}`);

  advFilterResult.textContent = `${filteredFiles.length} résultats` + (parts.length ? ` (${parts.join(' · ')})` : '');
  log('info', `Filtres avancés: ${parts.join(' · ') || 'aucun'} — <span class="num">${filteredFiles.length}</span> résultats`);
});

resetAdvanced.addEventListener('click', () => {
  document.getElementById('sizeMin').value = '';
  document.getElementById('sizeMax').value = '';
  document.getElementById('dateFrom').value = '';
  document.getElementById('dateTo').value = '';
  document.getElementById('extFilter').value = '';
  document.getElementById('authorFilter').value = '';
  advFilters = { sizeMin: null, sizeMax: null, dateFrom: null, dateTo: null, exts: [], author: '' };
  advFilterResult.textContent = '';
  applyAllFilters();
  log('debug', 'Filtres avancés réinitialisés');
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
  searchCount.textContent = currentSearch ? `${filteredFiles.length} résultat${filteredFiles.length !== 1 ? 's' : ''}` : '';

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

  document.getElementById('countAll').textContent = counts.all.toLocaleString('fr-FR');
  document.getElementById('countImage').textContent = counts.image.toLocaleString('fr-FR');
  document.getElementById('countVideo').textContent = counts.video.toLocaleString('fr-FR');
  document.getElementById('countAudio').textContent = counts.audio.toLocaleString('fr-FR');
  document.getElementById('countOther').textContent = counts.other.toLocaleString('fr-FR');

  // Stats chips
  statsChips.innerHTML = '';
  const types = [
    { key: 'image', icon: '🖼️', label: 'Images' },
    { key: 'video', icon: '🎬', label: 'Vidéos' },
    { key: 'audio', icon: '🎵', label: 'Audio' },
    { key: 'other', icon: '📄', label: 'Autres' }
  ];
  types.forEach(t => {
    if (counts[t.key] > 0) {
      const chip = document.createElement('div');
      chip.className = `stat-chip ${t.key}`;
      chip.innerHTML = `<span>${t.icon}</span> <span class="chip-value">${counts[t.key].toLocaleString('fr-FR')}</span> ${t.label} <span class="chip-size">(${formatSize(sizes[t.key])})</span>`;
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
    chip.innerHTML = `<span>🏷️</span> Top: ${topExts.map(([ext, cnt]) => `<span class="chip-value">.${ext}</span> (${cnt})`).join(', ')}`;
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

  if (!token) { log('error', 'Token manquant'); return showToast('Veuillez entrer votre token Discord', true); }
  if (!channelId) { log('error', 'Channel ID manquant'); return showToast("Veuillez entrer l'ID du salon", true); }

  fetchBtn.disabled = true;
  loadingSection.style.display = 'flex';
  statusBar.style.display = 'none';
  toolbar.style.display = 'none';
  statsBar.style.display = 'none';
  fileGrid.innerHTML = '';
  emptyState.style.display = 'none';
  allFiles = []; filteredFiles = []; selectedFiles.clear(); renderedCount = 0;
  searchInput.value = ''; currentSearch = '';

  log('info', `Démarrage du scan — Channel: <span class="accent">${channelId}</span>${guildId ? ` · Guild: <span class="accent">${guildId}</span>` : ''}`);

  try {
    if (guildId) {
      log('info', `Requête API: <span class="highlight">GET /guilds/${guildId}</span>`);
      loadingSub.textContent = 'Récupération des informations du serveur...';
      const guildRes = await fetch('/api/guild-info', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, guildId }) });
      if (guildRes.ok) {
        const guild = await guildRes.json();
        const icon = guild.icon ? `https://cdn.discordapp.com/icons/${guildId}/${guild.icon}.png?size=64` : null;
        guildInfo.querySelector('.guild-icon').style.backgroundImage = icon ? `url(${icon})` : 'none';
        guildInfo.querySelector('span').textContent = guild.name || guildId;
        log('success', `Serveur trouvé: <span class="highlight">${guild.name}</span>`);
      } else { log('warn', `Impossible de récupérer le serveur (HTTP ${guildRes.status})`); }
    }

    log('info', `Requête API: <span class="highlight">GET /channels/${channelId}</span>`);
    loadingSub.textContent = 'Récupération des informations du salon...';
    const channelRes = await fetch('/api/channel-info', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, channelId }) });
    if (channelRes.ok) {
      const channel = await channelRes.json();
      channelInfo.querySelectorAll('span')[1].textContent = channel.name || channelId;
      log('success', `Salon trouvé: <span class="highlight">#${channel.name}</span>`);
    } else { log('warn', `Impossible de récupérer le salon (HTTP ${channelRes.status})`); }

    log('scan', 'Ouverture du flux SSE pour le scan des messages...');
    loadingSub.textContent = 'Démarrage du scan...';
    const evtSource = new EventSource(`/api/fetch-files-stream?token=${encodeURIComponent(token)}&channelId=${encodeURIComponent(channelId)}`);
    const startTime = Date.now();

    evtSource.onmessage = (event) => {
      const data = JSON.parse(event.data);

      if (data.type === 'progress') {
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
        loadingSub.textContent = `${data.messagesScanned.toLocaleString('fr-FR')} messages · ${data.filesFound.toLocaleString('fr-FR')} fichiers · ${elapsed}s`;
        log('scan', `Batch #<span class="num">${data.batch}</span> — <span class="num">${data.messagesScanned.toLocaleString('fr-FR')}</span> messages · <span class="num">${data.filesFound.toLocaleString('fr-FR')}</span> fichiers · +<span class="num">${data.newFiles}</span> · ${elapsed}s`);
      }

      if (data.type === 'complete') {
        evtSource.close();
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        allFiles = data.files;
        totalMessages.textContent = data.totalMessages.toLocaleString('fr-FR');
        totalFiles.textContent = data.totalFiles.toLocaleString('fr-FR');
        const totalBytes = allFiles.reduce((s, f) => s + (f.size || 0), 0);
        totalSize.textContent = formatSize(totalBytes);

        log('success', `Scan terminé en <span class="num">${elapsed}s</span>`);
        log('info', `Résultat: <span class="num">${data.totalMessages.toLocaleString('fr-FR')}</span> messages · <span class="num">${data.totalFiles.toLocaleString('fr-FR')}</span> fichiers · <span class="num">${formatSize(totalBytes)}</span>`);

        updateTypeCounts();
        statusBar.style.display = 'flex';
        loadingSection.style.display = 'none';
        fetchBtn.disabled = false;

        if (allFiles.length === 0) { emptyState.style.display = 'flex'; log('warn', 'Aucun fichier trouvé'); }
        else { toolbar.style.display = 'flex'; applyAllFilters(); }
        showToast(`${data.totalFiles} fichier(s) trouvé(s) en ${elapsed}s`);
      }

      if (data.type === 'error') { evtSource.close(); loadingSection.style.display = 'none'; fetchBtn.disabled = false; log('error', `Erreur API: ${data.error}`); showToast(data.error, true); }
    };
    evtSource.onerror = () => { evtSource.close(); loadingSection.style.display = 'none'; fetchBtn.disabled = false; log('error', 'Connexion SSE perdue'); showToast('Connexion perdue', true); };
  } catch (err) { log('error', `Exception: ${err.message}`); showToast(err.message, true); loadingSection.style.display = 'none'; fetchBtn.disabled = false; }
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
  el.innerHTML = `<button class="btn-secondary load-more-btn" id="loadMoreBtn">Charger ${Math.min(PAGE_SIZE, remaining)} fichiers (${remaining} restants)</button>`;
  document.getElementById('loadMoreBtn').addEventListener('click', renderNextBatch);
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

  card.innerHTML = `
    <div class="file-card-check"></div>
    <div class="file-preview">
      ${preview
        ? `<img src="${file.proxy_url || file.url}" alt="${file.filename}" loading="lazy" onerror="this.style.display='none';this.parentElement.innerHTML='<div class=\\'file-type-icon ${category}\\'>${getFileExtLabel(file.filename)}</div>'">`
        : `<div class="file-type-icon ${category}">${getFileExtLabel(file.filename)}</div>`}
    </div>
    <div class="file-info">
      <div class="file-name" title="${file.filename}">${highlightSearch(file.filename)}</div>
      <div class="file-meta">
        <span class="file-size">${formatSize(file.size)}</span>
        <span class="file-type-tag ${category}">${ext || category}</span>
      </div>
    </div>
    <div class="file-author">
      <div class="file-author-avatar" style="${file.author_avatar ? `background-image:url(${file.author_avatar})` : ''}"></div>
      <span class="file-author-name">${file.author}</span>
      <span class="file-date">${formatDate(file.timestamp)}</span>
    </div>
    <div class="file-card-actions">
      <button class="btn-download-single" data-url="${file.url}" data-filename="${file.filename}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>
        </svg>
        Télécharger
      </button>
    </div>
  `;
  card.addEventListener('click', (e) => { if (!e.target.closest('.btn-download-single')) toggleSelect(file.id, card); });
  card.querySelector('.btn-download-single').addEventListener('click', (e) => { e.stopPropagation(); downloadFile(file.url, file.filename); });
  return card;
}

function highlightSearch(text) {
  if (!currentSearch) return text;
  const idx = text.toLowerCase().indexOf(currentSearch);
  if (idx === -1) return text;
  return text.substring(0, idx) + `<mark style="background:var(--accent-glow);color:var(--text-primary);border-radius:2px;padding:0 2px">${text.substring(idx, idx + currentSearch.length)}</mark>` + text.substring(idx + currentSearch.length);
}

// =====================================================
// SELECTION
// =====================================================
function toggleSelect(fileId, card) {
  if (selectedFiles.has(fileId)) { selectedFiles.delete(fileId); card.classList.remove('selected'); }
  else { selectedFiles.add(fileId); card.classList.add('selected'); }
  updateSelectedCount();
}
function updateSelectedCount() { selectedCount.textContent = selectedFiles.size; downloadSelectedBtn.disabled = selectedFiles.size === 0; }

selectAllBtn.addEventListener('click', () => {
  const allSel = filteredFiles.length > 0 && filteredFiles.every(f => selectedFiles.has(f.id));
  if (allSel) { filteredFiles.forEach(f => selectedFiles.delete(f.id)); selectAllBtn.textContent = 'Tout sélectionner'; }
  else { filteredFiles.forEach(f => selectedFiles.add(f.id)); selectAllBtn.textContent = 'Tout désélectionner'; }
  document.querySelectorAll('.file-card').forEach(card => card.classList.toggle('selected', selectedFiles.has(card.dataset.fileId)));
  updateSelectedCount();
});

// =====================================================
// DOWNLOAD
// =====================================================
function downloadFile(url, filename) {
  log('info', `Téléchargement: <span class="highlight">${filename}</span>`);
  const a = document.createElement('a'); a.href = `/api/download?url=${encodeURIComponent(url)}&filename=${encodeURIComponent(filename)}`; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
}

downloadSelectedBtn.addEventListener('click', async () => {
  const files = allFiles.filter(f => selectedFiles.has(f.id));
  if (!files.length) return;
  const totalBytes = files.reduce((s, f) => s + (f.size || 0), 0);
  log('info', `Création ZIP: <span class="num">${files.length}</span> fichiers · <span class="num">${formatSize(totalBytes)}</span>`);
  downloadSelectedBtn.disabled = true;
  downloadSelectedBtn.innerHTML = `<div class="btn-spinner"></div>Préparation...`;
  try {
    const prepRes = await fetch('/api/prepare-zip', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files: files.map(f => ({ url: f.url, filename: f.filename })) }) });
    if (!prepRes.ok) throw new Error('Impossible de préparer le ZIP');
    const { sessionId } = await prepRes.json();
    log('success', `Session ZIP: <span class="accent">${sessionId.substring(0, 8)}...</span>`);
    log('warn', `⚠ ZIP de <span class="num">${formatSize(totalBytes)}</span> en téléchargement...`);
    window.location.href = `/api/download-zip/${sessionId}`;
    showToast(`ZIP en cours (${formatSize(totalBytes)})...`);
  } catch (err) { log('error', `Erreur ZIP: ${err.message}`); showToast('Erreur ZIP: ' + err.message, true); }
  finally {
    downloadSelectedBtn.disabled = false;
    downloadSelectedBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>Télécharger (<span id="selectedCount">${selectedFiles.size}</span>)`;
  }
});

// === Keyboard ===
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key === 'a' && document.activeElement.tagName !== 'INPUT') { e.preventDefault(); selectAllBtn.click(); }
  if (e.key === 'Enter' && document.activeElement.tagName === 'INPUT' && document.activeElement.id !== 'searchInput') fetchBtn.click();
  if (e.key === 'Escape') { sortMenu.classList.remove('show'); }
});
