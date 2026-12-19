const isAdminRoute = window.location.pathname.replace(/\/+$/, '') === '/admin';

const state = {
  items: [],
  unlockedTokens: new Map(), // itemId -> unlockToken (kept only in tab memory)
  counts: { all: 0, public: 0, protected: 0, private: 0 },
  category: 'all',
  search: '',
  isAdmin: false,
  usingDefaultPassword: false,
  maxFileSizeMb: 500,
  highlightedItemId: new URLSearchParams(window.location.search).get('item') || '',
  pendingDeleteItem: null,
  pendingUnlockItem: null,
  eventSource: null,
  liveEventsEnabled: true,
  pollTimer: null,
};

const SAFE_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
]);

const els = {
  brandLink: document.getElementById('brandLink'),
  liveBadge: document.getElementById('liveBadge'),
  liveLabel: document.getElementById('liveLabel'),
  themeToggle: document.getElementById('themeToggle'),
  themeIconSun: document.getElementById('themeIconSun'),
  themeIconMoon: document.getElementById('themeIconMoon'),
  adminPromptBanner: document.getElementById('adminPromptBanner'),
  openAdminLoginBtn: document.getElementById('openAdminLoginBtn'),
  adminBanner: document.getElementById('adminBanner'),
  openAdminFromBanner: document.getElementById('openAdminFromBanner'),

  dropForm: document.getElementById('dropForm'),
  titleInput: document.getElementById('titleInput'),
  senderInput: document.getElementById('senderInput'),
  passwordFieldWrap: document.getElementById('passwordFieldWrap'),
  itemPasswordLabel: document.getElementById('itemPasswordLabel'),
  itemPasswordHint: document.getElementById('itemPasswordHint'),
  itemPasswordInput: document.getElementById('itemPasswordInput'),
  linkInput: document.getElementById('linkInput'),
  contentInput: document.getElementById('contentInput'),
  wordCounter: document.getElementById('wordCounter'),
  maxSizeLabel: document.getElementById('maxSizeLabel'),
  dropzone: document.getElementById('dropzone'),
  fileInput: document.getElementById('fileInput'),
  dropzoneEmpty: document.getElementById('dropzoneEmpty'),
  dropzoneSelected: document.getElementById('dropzoneSelected'),
  selectedFileName: document.getElementById('selectedFileName'),
  selectedFileSize: document.getElementById('selectedFileSize'),
  clearFileBtn: document.getElementById('clearFileBtn'),
  uploadProgress: document.getElementById('uploadProgress'),
  uploadStatusText: document.getElementById('uploadStatusText'),
  uploadPercent: document.getElementById('uploadPercent'),
  uploadProgressBar: document.getElementById('uploadProgressBar'),
  formError: document.getElementById('formError'),
  submitBtn: document.getElementById('submitBtn'),

  searchInput: document.getElementById('searchInput'),
  tabBtns: Array.from(document.querySelectorAll('.filter-chip')),
  countAll: document.getElementById('countAll'),
  countPublic: document.getElementById('countPublic'),
  countProtected: document.getElementById('countProtected'),
  countPrivate: document.getElementById('countPrivate'),
  mobileTotalCount: document.getElementById('mobileTotalCount'),
  dropsList: document.getElementById('dropsList'),
  emptyState: document.getElementById('emptyState'),
  emptyTitle: document.getElementById('emptyTitle'),
  emptyDesc: document.getElementById('emptyDesc'),

  readerModal: document.getElementById('readerModal'),
  readerBadge: document.getElementById('readerBadge'),
  readerModalTitle: document.getElementById('readerModalTitle'),
  readerModalMeta: document.getElementById('readerModalMeta'),
  readerModalBody: document.getElementById('readerModalBody'),

  unlockModal: document.getElementById('unlockModal'),
  unlockModalTitle: document.getElementById('unlockModalTitle'),
  unlockModalDesc: document.getElementById('unlockModalDesc'),
  unlockModalForm: document.getElementById('unlockModalForm'),
  unlockPwdInput: document.getElementById('unlockPwdInput'),
  unlockModalError: document.getElementById('unlockModalError'),
  unlockSubmitBtn: document.getElementById('unlockSubmitBtn'),

  deleteModal: document.getElementById('deleteModal'),
  deleteModalTitle: document.getElementById('deleteModalTitle'),
  deleteModalDesc: document.getElementById('deleteModalDesc'),
  deleteModalForm: document.getElementById('deleteModalForm'),
  deleteModalPwdWrap: document.getElementById('deleteModalPwdWrap'),
  deleteModalPwdInput: document.getElementById('deleteModalPwdInput'),
  deleteModalError: document.getElementById('deleteModalError'),
  confirmDeleteBtn: document.getElementById('confirmDeleteBtn'),

  adminModal: document.getElementById('adminModal'),
  adminModalTitle: document.getElementById('adminModalTitle'),
  adminLoginForm: document.getElementById('adminLoginForm'),
  adminLoginPwd: document.getElementById('adminLoginPwd'),
  adminLoginError: document.getElementById('adminLoginError'),
  adminSettingsView: document.getElementById('adminSettingsView'),
  defaultPwdWarning: document.getElementById('defaultPwdWarning'),
  adminChangePwdForm: document.getElementById('adminChangePwdForm'),
  currentAdminPwd: document.getElementById('currentAdminPwd'),
  newAdminPwd: document.getElementById('newAdminPwd'),
  adminPwdChangeError: document.getElementById('adminPwdChangeError'),
  adminPwdChangeSuccess: document.getElementById('adminPwdChangeSuccess'),
  adminLogoutBtn: document.getElementById('adminLogoutBtn'),

  toastContainer: document.getElementById('toastContainer'),
};

function showToast(message, isError = false) {
  const toast = document.createElement('div');
  toast.className = `toast${isError ? ' toast-error' : ''}`;
  toast.textContent = message;
  els.toastContainer.appendChild(toast);
  setTimeout(() => toast.remove(), 3000);
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 10 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function countWords(text) {
  if (!text) return 0;
  let count = 0;
  let inWord = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    const ws = c === 32 || c === 9 || c === 10 || c === 13 || c === 11 || c === 12;
    if (ws) {
      inWord = false;
    } else if (!inWord) {
      inWord = true;
      count += 1;
    }
  }
  return count;
}

function formatRelativeTime(iso) {
  const date = new Date(iso);
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 15) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return date.toLocaleDateString();
}

function getFileExtLabel(filename) {
  const parts = String(filename || '').split('.');
  if (parts.length < 2) return 'FILE';
  const ext = parts.pop().trim().toUpperCase();
  return ext.slice(0, 5) || 'FILE';
}

function getDownloadUrl(item, inline = false) {
  const params = new URLSearchParams();
  if (inline) params.set('inline', '1');
  const token = state.unlockedTokens.get(item.id);
  if (token) params.set('token', token);
  const qs = params.toString();
  return `/api/items/${encodeURIComponent(item.id)}/download${qs ? `?${qs}` : ''}`;
}

async function copyText(text, triggerBtn = null, toastMessage = 'Copied to clipboard') {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    if (triggerBtn) {
      const original = triggerBtn.dataset.origLabel || triggerBtn.textContent;
      triggerBtn.dataset.origLabel = original;
      triggerBtn.textContent = 'Copied ✓';
      clearTimeout(triggerBtn._copyTimer);
      triggerBtn._copyTimer = setTimeout(() => {
        triggerBtn.textContent = original;
      }, 1400);
    }
    showToast(toastMessage);
  } catch {
    showToast('Copy failed — please copy manually.', true);
  }
}

function downloadTextAsFile(filenameBase, text) {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const safeBase = (filenameBase || 'note').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 60);
  a.href = url;
  a.download = `${safeBase || 'note'}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function appendLinkifiedText(container, text) {
  const urlRegex = /https?:\/\/[^\s<>"'`]+/gi;
  let lastIdx = 0;
  let match;

  while ((match = urlRegex.exec(text)) !== null) {
    if (match.index > lastIdx) {
      container.appendChild(document.createTextNode(text.slice(lastIdx, match.index)));
    }
    let rawUrl = match[0];
    let trailing = '';
    while (/[.,!?;:)\]]$/.test(rawUrl)) {
      trailing = rawUrl.slice(-1) + trailing;
      rawUrl = rawUrl.slice(0, -1);
    }

    let validUrl = null;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        validUrl = parsed.toString();
      }
    } catch {
      validUrl = null;
    }

    if (validUrl) {
      const a = document.createElement('a');
      a.href = validUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = rawUrl;
      container.appendChild(a);
      if (trailing) container.appendChild(document.createTextNode(trailing));
    } else {
      container.appendChild(document.createTextNode(match[0]));
    }
    lastIdx = urlRegex.lastIndex;
  }

  if (lastIdx < text.length) {
    container.appendChild(document.createTextNode(text.slice(lastIdx)));
  }
}

// Theme
function initTheme() {
  const saved = localStorage.getItem('nav_theme') || localStorage.getItem('navdrop_theme');
  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  applyTheme(saved || (prefersDark ? 'dark' : 'light'));
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('nav_theme', theme);
  els.themeIconSun.classList.toggle('hidden', theme !== 'dark');
  els.themeIconMoon.classList.toggle('hidden', theme === 'dark');
}

els.themeToggle.addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme') || 'light';
  applyTheme(cur === 'dark' ? 'light' : 'dark');
});

// Modals
function openModal(id) {
  document.getElementById(id)?.classList.remove('hidden');
}

function closeModal(id) {
  document.getElementById(id)?.classList.add('hidden');
}

document.addEventListener('click', (e) => {
  const closeId = e.target?.getAttribute?.('data-close-modal');
  if (closeId) {
    closeModal(closeId);
    return;
  }
  if (e.target.classList?.contains('modal-overlay')) {
    e.target.classList.add('hidden');
  }
  const toggleTargetId = e.target?.getAttribute?.('data-toggle-pwd');
  if (toggleTargetId) {
    const input = document.getElementById(toggleTargetId);
    if (input) {
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      e.target.textContent = showing ? 'Show' : 'Hide';
    }
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    for (const modal of document.querySelectorAll('.modal-overlay')) {
      modal.classList.add('hidden');
    }
  }
});

// Visibility selector & smooth password drawer
function getSelectedCategory() {
  return els.dropForm.querySelector('input[name="category"]:checked')?.value || 'public';
}

function syncCategoryUi() {
  const cat = getSelectedCategory();
  if (cat === 'protected') {
    els.passwordFieldWrap.classList.add('open');
    els.passwordFieldWrap.setAttribute('aria-hidden', 'false');
    els.itemPasswordLabel.textContent = 'Delete Password';
    els.itemPasswordHint.textContent = 'Anyone can view; password needed to delete';
    els.itemPasswordInput.placeholder = 'Set password for deletion...';
  } else if (cat === 'private') {
    els.passwordFieldWrap.classList.add('open');
    els.passwordFieldWrap.setAttribute('aria-hidden', 'false');
    els.itemPasswordLabel.textContent = 'Private Password';
    els.itemPasswordHint.textContent = 'Required to open, view & delete';
    els.itemPasswordInput.placeholder = 'Set password to lock this drop...';
  } else {
    els.passwordFieldWrap.classList.remove('open');
    els.passwordFieldWrap.setAttribute('aria-hidden', 'true');
    els.itemPasswordInput.value = '';
  }
}

for (const radio of els.dropForm.querySelectorAll('input[name="category"]')) {
  radio.addEventListener('change', syncCategoryUi);
}

// Word counter & auto-grow textarea
function updateWordCounter() {
  const val = els.contentInput.value;
  const words = countWords(val);
  els.wordCounter.textContent = `${words.toLocaleString()} words`;
  els.contentInput.style.height = 'auto';
  els.contentInput.style.height = `${Math.min(260, Math.max(92, els.contentInput.scrollHeight))}px`;
}

els.contentInput.addEventListener('input', updateWordCounter);

// File dropzone
function syncSelectedFile() {
  const file = els.fileInput.files?.[0];
  if (file) {
    els.selectedFileName.textContent = file.name;
    els.selectedFileSize.textContent = formatBytes(file.size);
    els.dropzoneEmpty.classList.add('hidden');
    els.dropzoneSelected.classList.remove('hidden');
  } else {
    els.dropzoneEmpty.classList.remove('hidden');
    els.dropzoneSelected.classList.add('hidden');
  }
}

els.dropzone.addEventListener('click', (e) => {
  if (e.target === els.clearFileBtn || els.clearFileBtn.contains(e.target)) return;
  els.fileInput.click();
});

els.dropzone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    els.fileInput.click();
  }
});

els.fileInput.addEventListener('change', syncSelectedFile);

els.clearFileBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  els.fileInput.value = '';
  syncSelectedFile();
});

els.dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  els.dropzone.classList.add('dragover');
});

els.dropzone.addEventListener('dragleave', () => {
  els.dropzone.classList.remove('dragover');
});

els.dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  els.dropzone.classList.remove('dragover');
  if (e.dataTransfer?.files?.length) {
    els.fileInput.files = e.dataTransfer.files;
    syncSelectedFile();
  }
});

// Submit Drop
els.dropForm.addEventListener('submit', (e) => {
  e.preventDefault();
  els.formError.classList.add('hidden');

  const title = els.titleInput.value.trim();
  const sender = els.senderInput.value.trim();
  const category = getSelectedCategory();
  const password = els.itemPasswordInput.value;
  const primaryLink = els.linkInput.value.trim();
  const content = els.contentInput.value;
  const file = els.fileInput.files?.[0] || null;

  if (!title) {
    showFormError('Title is required so people know who sent this and what it is.');
    els.titleInput.focus();
    return;
  }
  if ((category === 'protected' || category === 'private') && !password) {
    showFormError(`Please enter a password for this ${category === 'private' ? 'Private' : 'Protected'} drop.`);
    els.itemPasswordInput.focus();
    return;
  }
  if (!primaryLink && !content.trim() && !file) {
    showFormError('Add a Link, Text/Message, or File before sending.');
    return;
  }

  const formData = new FormData();
  formData.append('title', title);
  formData.append('sender', sender);
  formData.append('category', category);
  if (category === 'protected' || category === 'private') {
    formData.append('password', password);
  }
  if (primaryLink) formData.append('primaryLink', primaryLink);
  if (content) formData.append('content', content);
  if (file) formData.append('file', file);

  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/items');
  xhr.responseType = 'json';

  els.submitBtn.disabled = true;
  els.uploadProgress.classList.remove('hidden');
  els.uploadProgressBar.style.width = '0%';
  els.uploadPercent.textContent = '0%';
  els.uploadStatusText.textContent = file ? `Uploading ${file.name}...` : 'Saving drop...';

  xhr.upload.onprogress = (evt) => {
    if (evt.lengthComputable) {
      const pct = Math.round((evt.loaded / evt.total) * 100);
      els.uploadProgressBar.style.width = `${pct}%`;
      els.uploadPercent.textContent = `${pct}%`;
      if (file) {
        els.uploadStatusText.textContent = `Uploading ${formatBytes(evt.loaded)} / ${formatBytes(evt.total)}`;
      }
    }
  };

  xhr.onload = () => {
    els.submitBtn.disabled = false;
    els.uploadProgress.classList.add('hidden');
    const resp = xhr.response || {};

    if (xhr.status >= 200 && xhr.status < 300 && resp.ok) {
      els.dropForm.reset();
      syncCategoryUi();
      syncSelectedFile();
      updateWordCounter();
      showToast('Drop published');
      if (resp.counts) {
        state.counts = resp.counts;
        renderCounts();
      }
      if (resp.item) {
        upsertLocalItem(resp.item);
      } else {
        fetchItems();
      }
    } else {
      showFormError(resp.error || 'Upload failed.');
    }
  };

  xhr.onerror = () => {
    els.submitBtn.disabled = false;
    els.uploadProgress.classList.add('hidden');
    showFormError('Network error while uploading.');
  };

  xhr.send(formData);
});

function showFormError(msg) {
  els.formError.textContent = msg;
  els.formError.classList.remove('hidden');
}

// Fetch & Render Feed
let searchTimer = null;

async function fetchItems() {
  const params = new URLSearchParams();
  if (state.category && state.category !== 'all') params.set('category', state.category);
  if (state.search.trim()) params.set('search', state.search.trim());

  try {
    const res = await fetch(`/api/items?${params.toString()}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to load drops');

    // Keep currently unlocked private items visible in this session if still present
    const unlockedById = new Map(
      state.items.filter((x) => x.category === 'private' && !x.locked).map((x) => [x.id, x])
    );

    state.items = (data.items || []).map((serverItem) => {
      if (serverItem.category === 'private' && unlockedById.has(serverItem.id)) {
        const unlockedCopy = unlockedById.get(serverItem.id);
        return {
          ...unlockedCopy,
          requiresDeletePassword: serverItem.requiresDeletePassword,
        };
      }
      return serverItem;
    });

    state.counts = data.counts || state.counts;
    state.isAdmin = Boolean(data.isAdmin);
    state.liveEventsEnabled = data.liveEventsEnabled !== false;
    if (data.maxFileSizeMb) {
      state.maxFileSizeMb = data.maxFileSizeMb;
      els.maxSizeLabel.textContent = String(data.maxFileSizeMb);
    }

    renderAdminState();
    renderCounts();
    renderItems();
  } catch (err) {
    showToast(err.message || 'Could not load drops', true);
  }
}

function itemMatchesFilter(item) {
  if (state.category !== 'all' && item.category !== state.category) {
    return false;
  }
  const q = state.search.trim().toLowerCase();
  if (!q) return true;
  if (item.title.toLowerCase().includes(q) || (item.sender || '').toLowerCase().includes(q)) {
    return true;
  }
  if (item.locked) return false;
  return (
    (item.primaryLink || '').toLowerCase().includes(q) ||
    (item.content || '').toLowerCase().includes(q) ||
    (item.fileName || '').toLowerCase().includes(q)
  );
}

function upsertLocalItem(item) {
  const idx = state.items.findIndex((x) => x.id === item.id);
  if (idx !== -1) {
    state.items.splice(idx, 1);
  }
  if (itemMatchesFilter(item)) {
    state.items.unshift(item);
  }
  renderItems();
}

function renderCounts() {
  els.countAll.textContent = String(state.counts.all || 0);
  els.countPublic.textContent = String(state.counts.public || 0);
  els.countProtected.textContent = String(state.counts.protected || 0);
  els.countPrivate.textContent = String(state.counts.private || 0);
  els.mobileTotalCount.textContent = String(state.counts.all || 0);
}

function renderItems() {
  els.dropsList.innerHTML = '';

  if (state.items.length === 0) {
    els.emptyState.classList.remove('hidden');
    if (state.search.trim()) {
      els.emptyTitle.textContent = 'No matches';
      els.emptyDesc.textContent = 'Try a different keyword or switch tabs.';
    } else if (state.category !== 'all') {
      els.emptyTitle.textContent = `No ${state.category} drops yet`;
      els.emptyDesc.textContent = 'New items in this category will appear here automatically.';
    } else {
      els.emptyTitle.textContent = 'Nothing shared yet';
      els.emptyDesc.textContent = 'Use the form to drop a link, text note, or file. Anyone on the page can grab it right away.';
    }
    return;
  }

  els.emptyState.classList.add('hidden');
  const fragment = document.createDocumentFragment();
  for (const item of state.items) {
    fragment.appendChild(buildDropCard(item));
  }
  els.dropsList.appendChild(fragment);

  if (state.highlightedItemId) {
    const targetCard = els.dropsList.querySelector(`[data-item-id="${CSS.escape(state.highlightedItemId)}"]`);
    if (targetCard) {
      targetCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
}

function buildDropCard(item) {
  const card = document.createElement('article');
  card.className = `panel drop-card cat-${item.category}${state.highlightedItemId === item.id ? ' highlighted' : ''}`;
  card.dataset.itemId = item.id;

  const top = document.createElement('div');
  top.className = 'drop-top';

  const heading = document.createElement('div');
  heading.className = 'drop-heading';

  const h3 = document.createElement('h3');
  h3.className = 'drop-title';
  h3.textContent = item.title;
  heading.appendChild(h3);

  const meta = document.createElement('div');
  meta.className = 'drop-meta';

  const badge = document.createElement('span');
  badge.className = `cat-badge badge-${item.category}`;
  badge.textContent =
    item.category === 'public'
      ? 'Public'
      : item.category === 'protected'
      ? 'Protected'
      : 'Private';
  meta.appendChild(badge);

  if (item.sender) {
    const sender = document.createElement('span');
    sender.className = 'sender-pill';
    sender.textContent = `by ${item.sender}`;
    meta.appendChild(sender);
  }

  const time = document.createElement('time');
  time.dateTime = item.createdAt;
  time.title = new Date(item.createdAt).toLocaleString();
  time.textContent = formatRelativeTime(item.createdAt);
  meta.appendChild(time);

  heading.appendChild(meta);
  top.appendChild(heading);

  // If this is an unlocked Private drop, let user re-lock it cleanly
  if (item.category === 'private' && !item.locked) {
    const lockBtn = document.createElement('button');
    lockBtn.type = 'button';
    lockBtn.className = 'btn btn-ghost btn-xs';
    lockBtn.textContent = 'Lock';
    lockBtn.addEventListener('click', () => lockPrivateItem(item.id));
    top.appendChild(lockBtn);
  }

  card.appendChild(top);

  if (item.locked) {
    const lockedBox = document.createElement('div');
    lockedBox.className = 'private-locked-box';

    const msgWrap = document.createElement('div');
    msgWrap.className = 'private-locked-msg';
    msgWrap.innerHTML = `
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
        <path d="M7 11V7a5 5 0 0 1 10 0v4" />
      </svg>
    `;
    const txt = document.createElement('span');
    txt.textContent = item.hasFile
      ? 'Private drop & attachment — enter password to open.'
      : 'Private drop — enter password to view.';
    msgWrap.appendChild(txt);

    const unlockBtn = document.createElement('button');
    unlockBtn.type = 'button';
    unlockBtn.className = 'btn btn-unlock btn-xs';
    unlockBtn.textContent = 'Unlock with Password';
    unlockBtn.addEventListener('click', () => openUnlockModal(item));

    lockedBox.append(msgWrap, unlockBtn);
    card.appendChild(lockedBox);
  } else {
    if (item.primaryLink) {
      const linkRow = document.createElement('div');
      linkRow.className = 'link-row';

      const a = document.createElement('a');
      a.className = 'link-href';
      a.href = item.primaryLink;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = item.primaryLink;

      const acts = document.createElement('div');
      acts.className = 'inline-actions';

      const cpBtn = document.createElement('button');
      cpBtn.type = 'button';
      cpBtn.className = 'btn btn-secondary btn-xs';
      cpBtn.textContent = 'Copy';
      cpBtn.addEventListener('click', () => copyText(item.primaryLink, cpBtn, 'Link copied'));

      const openBtn = document.createElement('a');
      openBtn.className = 'btn btn-primary btn-xs';
      openBtn.href = item.primaryLink;
      openBtn.target = '_blank';
      openBtn.rel = 'noopener noreferrer';
      openBtn.textContent = 'Open ↗';

      acts.append(cpBtn, openBtn);
      linkRow.append(a, acts);
      card.appendChild(linkRow);
    }

    if (item.content && item.content.trim().length > 0) {
      const textBlock = document.createElement('div');
      textBlock.className = 'text-block';

      const bar = document.createElement('div');
      bar.className = 'text-bar';

      const countSpan = document.createElement('span');
      countSpan.className = 'text-count';
      countSpan.textContent = `${item.wordCount.toLocaleString()} words`;

      const acts = document.createElement('div');
      acts.className = 'inline-actions';

      const cpBtn = document.createElement('button');
      cpBtn.type = 'button';
      cpBtn.className = 'btn btn-secondary btn-xs';
      cpBtn.textContent = 'Copy';
      cpBtn.addEventListener('click', () => copyText(item.content, cpBtn, 'Text copied'));

      const txtBtn = document.createElement('button');
      txtBtn.type = 'button';
      txtBtn.className = 'btn btn-secondary btn-xs';
      txtBtn.textContent = '.txt';
      txtBtn.title = 'Download as text file';
      txtBtn.addEventListener('click', () => downloadTextAsFile(item.title, item.content));

      const expandBtn = document.createElement('button');
      expandBtn.type = 'button';
      expandBtn.className = 'btn btn-ghost btn-xs';
      expandBtn.textContent = 'Expand';
      expandBtn.addEventListener('click', () => openReaderModal(item));

      acts.append(cpBtn, txtBtn, expandBtn);
      bar.append(countSpan, acts);

      const body = document.createElement('div');
      body.className = 'text-body';
      const snippet =
        item.content.length > 2200
          ? `${item.content.slice(0, 2200)}\n\n… (click Expand or Copy for all ${item.wordCount.toLocaleString()} words)`
          : item.content;
      appendLinkifiedText(body, snippet);

      textBlock.append(bar, body);
      card.appendChild(textBlock);
    }

    if (item.hasFile) {
      if (SAFE_IMAGE_MIMES.has(item.fileMime)) {
        const imgThumb = document.createElement('div');
        imgThumb.className = 'img-thumb';
        imgThumb.title = 'View full image';
        const img = document.createElement('img');
        img.loading = 'lazy';
        img.alt = item.fileName || item.title;
        img.src = getDownloadUrl(item, true);
        imgThumb.appendChild(img);
        imgThumb.addEventListener('click', () => openReaderModal(item));
        card.appendChild(imgThumb);
      }

      const fileRow = document.createElement('div');
      fileRow.className = 'file-row';

      const info = document.createElement('div');
      info.className = 'file-info';

      const tag = document.createElement('span');
      tag.className = 'file-tag';
      tag.textContent = getFileExtLabel(item.fileName);

      const labelWrap = document.createElement('div');
      labelWrap.className = 'file-label-wrap';

      const nameEl = document.createElement('span');
      nameEl.className = 'file-label';
      nameEl.textContent = item.fileName;

      const sizeEl = document.createElement('span');
      sizeEl.className = 'file-bytes';
      sizeEl.textContent = formatBytes(item.fileSize);

      labelWrap.append(nameEl, sizeEl);
      info.append(tag, labelWrap);

      const dlBtn = document.createElement('a');
      dlBtn.className = 'btn btn-primary btn-xs';
      dlBtn.href = getDownloadUrl(item, false);
      dlBtn.download = item.fileName || 'download';
      dlBtn.textContent = 'Download';

      fileRow.append(info, dlBtn);
      card.appendChild(fileRow);
    }
  }

  // Card Footer
  const foot = document.createElement('div');
  foot.className = 'drop-foot';

  const adminActive = isAdminRoute && state.isAdmin;
  const rule = document.createElement('span');
  rule.className = 'drop-rule';
  if (item.category === 'public') {
    rule.textContent = 'Open to view & delete';
  } else if (item.category === 'protected') {
    rule.textContent = adminActive
      ? 'Protected · Admin can delete'
      : 'Open to view · Password to delete';
  } else {
    rule.textContent = adminActive
      ? 'Private · Password to open · Admin can delete'
      : 'Password required to open & delete';
  }

  const footActs = document.createElement('div');
  footActs.className = 'drop-foot-actions';

  const shareBtn = document.createElement('button');
  shareBtn.type = 'button';
  shareBtn.className = 'btn btn-ghost btn-xs';
  shareBtn.textContent = 'Share';
  shareBtn.addEventListener('click', () => {
    const shareUrl = `${window.location.origin}/?item=${encodeURIComponent(item.id)}`;
    copyText(shareUrl, shareBtn, 'Drop link copied');
  });
  footActs.appendChild(shareBtn);

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'btn btn-danger-ghost btn-xs';
  delBtn.textContent = adminActive && item.category !== 'public' ? 'Admin Delete' : 'Delete';
  delBtn.addEventListener('click', () => openDeleteModal(item));
  footActs.appendChild(delBtn);

  foot.append(rule, footActs);
  card.appendChild(foot);

  return card;
}

// Unlock Private Drop
function openUnlockModal(item) {
  state.pendingUnlockItem = item;
  els.unlockModalTitle.textContent = item.title;
  els.unlockModalDesc.textContent = 'Enter the password to view, copy, or download this Private drop.';
  els.unlockPwdInput.value = '';
  els.unlockModalError.classList.add('hidden');
  openModal('unlockModal');
  setTimeout(() => els.unlockPwdInput.focus(), 40);
}

els.unlockModalForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const item = state.pendingUnlockItem;
  if (!item) return;

  els.unlockModalError.classList.add('hidden');
  const password = els.unlockPwdInput.value;
  if (!password) {
    els.unlockModalError.textContent = 'Please enter the password.';
    els.unlockModalError.classList.remove('hidden');
    return;
  }

  els.unlockSubmitBtn.disabled = true;
  try {
    const res = await fetch(`/api/items/${encodeURIComponent(item.id)}/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not unlock drop.');

    if (data.unlockToken) {
      state.unlockedTokens.set(item.id, data.unlockToken);
    }
    const idx = state.items.findIndex((x) => x.id === item.id);
    if (idx !== -1 && data.item) {
      state.items[idx] = data.item;
    }
    closeModal('unlockModal');
    renderItems();
    showToast('Private drop unlocked');
  } catch (err) {
    els.unlockModalError.textContent = err.message;
    els.unlockModalError.classList.remove('hidden');
  } finally {
    els.unlockSubmitBtn.disabled = false;
  }
});

function lockPrivateItem(itemId) {
  state.unlockedTokens.delete(itemId);
  const idx = state.items.findIndex((x) => x.id === itemId);
  if (idx !== -1) {
    const cur = state.items[idx];
    state.items[idx] = {
      ...cur,
      primaryLink: '',
      content: '',
      wordCount: 0,
      fileName: '',
      fileSize: 0,
      fileMime: '',
      locked: true,
      canView: false,
    };
    renderItems();
    showToast('Private drop locked');
  }
}

// Reader Modal
function openReaderModal(item) {
  els.readerBadge.className = `cat-badge badge-${item.category}`;
  els.readerBadge.textContent =
    item.category === 'public' ? 'Public' : item.category === 'protected' ? 'Protected' : 'Private';
  els.readerModalTitle.textContent = item.title;
  els.readerModalMeta.textContent = [
    item.sender ? `by ${item.sender}` : '',
    new Date(item.createdAt).toLocaleString(),
    item.wordCount ? `${item.wordCount.toLocaleString()} words` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  els.readerModalBody.innerHTML = '';

  if (item.primaryLink) {
    const linkRow = document.createElement('div');
    linkRow.className = 'link-row';
    linkRow.style.marginBottom = '12px';

    const a = document.createElement('a');
    a.className = 'link-href';
    a.href = item.primaryLink;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = item.primaryLink;

    const acts = document.createElement('div');
    acts.className = 'inline-actions';
    const cp = document.createElement('button');
    cp.type = 'button';
    cp.className = 'btn btn-secondary btn-xs';
    cp.textContent = 'Copy';
    cp.addEventListener('click', () => copyText(item.primaryLink, cp, 'Link copied'));
    const op = document.createElement('a');
    op.className = 'btn btn-primary btn-xs';
    op.href = item.primaryLink;
    op.target = '_blank';
    op.rel = 'noopener noreferrer';
    op.textContent = 'Open ↗';
    acts.append(cp, op);
    linkRow.append(a, acts);
    els.readerModalBody.appendChild(linkRow);
  }

  if (item.content) {
    const toolbar = document.createElement('div');
    toolbar.className = 'inline-actions';
    toolbar.style.marginBottom = '10px';

    const cpBtn = document.createElement('button');
    cpBtn.type = 'button';
    cpBtn.className = 'btn btn-primary btn-xs';
    cpBtn.textContent = 'Copy Full Text';
    cpBtn.addEventListener('click', () => copyText(item.content, cpBtn, 'Full text copied'));

    const dlTxt = document.createElement('button');
    dlTxt.type = 'button';
    dlTxt.className = 'btn btn-secondary btn-xs';
    dlTxt.textContent = 'Download .txt';
    dlTxt.addEventListener('click', () => downloadTextAsFile(item.title, item.content));

    toolbar.append(cpBtn, dlTxt);
    els.readerModalBody.appendChild(toolbar);

    const pre = document.createElement('div');
    pre.className = 'reader-text';
    if (item.content.length <= 200000) {
      appendLinkifiedText(pre, item.content);
    } else {
      pre.textContent = item.content;
    }
    els.readerModalBody.appendChild(pre);
  }

  if (item.hasFile) {
    if (SAFE_IMAGE_MIMES.has(item.fileMime)) {
      const img = document.createElement('img');
      img.className = 'reader-image';
      img.alt = item.fileName || item.title;
      img.src = getDownloadUrl(item, true);
      els.readerModalBody.appendChild(img);
    }

    const dlRow = document.createElement('div');
    dlRow.className = 'modal-foot';
    const dl = document.createElement('a');
    dl.className = 'btn btn-primary btn-sm';
    dl.href = getDownloadUrl(item, false);
    dl.download = item.fileName || 'download';
    dl.textContent = `Download ${item.fileName} (${formatBytes(item.fileSize)})`;
    dlRow.appendChild(dl);
    els.readerModalBody.appendChild(dlRow);
  }

  openModal('readerModal');
}

// Delete Modal
function openDeleteModal(item) {
  state.pendingDeleteItem = item;
  els.deleteModalError.classList.add('hidden');
  els.deleteModalPwdInput.value = '';
  els.deleteModalTitle.textContent = `Delete "${item.title}"`;

  const adminActive = isAdminRoute && state.isAdmin;
  const needsPwd = (item.category === 'protected' || item.category === 'private') && !adminActive;
  if (needsPwd) {
    els.deleteModalDesc.textContent = `This ${item.category === 'private' ? 'Private' : 'Protected'} drop requires its password to delete.`;
    els.deleteModalPwdWrap.classList.remove('hidden');
    openModal('deleteModal');
    setTimeout(() => els.deleteModalPwdInput.focus(), 40);
  } else {
    els.deleteModalDesc.textContent =
      adminActive && item.category !== 'public'
        ? `Admin action: permanently delete this ${item.category} drop?`
        : 'Permanently delete this drop and any attached file?';
    els.deleteModalPwdWrap.classList.add('hidden');
    openModal('deleteModal');
  }
}

els.deleteModalForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const item = state.pendingDeleteItem;
  if (!item) return;

  els.deleteModalError.classList.add('hidden');
  const password = els.deleteModalPwdInput.value;
  const adminActive = isAdminRoute && state.isAdmin;
  const needsPwd = (item.category === 'protected' || item.category === 'private') && !adminActive;

  if (needsPwd && !password) {
    els.deleteModalError.textContent = 'Please enter the password.';
    els.deleteModalError.classList.remove('hidden');
    return;
  }

  els.confirmDeleteBtn.disabled = true;
  try {
    const res = await fetch(`/api/items/${encodeURIComponent(item.id)}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Delete failed.');

    state.unlockedTokens.delete(item.id);
    closeModal('deleteModal');
    state.items = state.items.filter((x) => x.id !== item.id);
    if (data.counts) state.counts = data.counts;
    renderCounts();
    renderItems();
    showToast('Drop deleted');
  } catch (err) {
    els.deleteModalError.textContent = err.message;
    els.deleteModalError.classList.remove('hidden');
  } finally {
    els.confirmDeleteBtn.disabled = false;
  }
});

// Search & Filters
els.searchInput.addEventListener('input', () => {
  state.search = els.searchInput.value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(fetchItems, 160);
});

for (const btn of els.tabBtns) {
  btn.addEventListener('click', () => {
    for (const b of els.tabBtns) {
      b.classList.remove('active');
      b.setAttribute('aria-selected', 'false');
    }
    btn.classList.add('active');
    btn.setAttribute('aria-selected', 'true');
    state.category = btn.dataset.category || 'all';
    fetchItems();
  });
}

// Admin flow (only active on /admin)
function renderAdminState() {
  if (!isAdminRoute) {
    els.adminBanner.classList.add('hidden');
    els.adminPromptBanner.classList.add('hidden');
    return;
  }
  if (state.isAdmin) {
    els.adminBanner.classList.remove('hidden');
    els.adminPromptBanner.classList.add('hidden');
  } else {
    els.adminBanner.classList.add('hidden');
    els.adminPromptBanner.classList.remove('hidden');
  }
}

async function openAdminModal() {
  if (!isAdminRoute) return;
  els.adminLoginError.classList.add('hidden');
  els.adminPwdChangeError.classList.add('hidden');
  els.adminPwdChangeSuccess.classList.add('hidden');

  try {
    const res = await fetch('/api/admin/status');
    const data = await res.json();
    state.isAdmin = Boolean(data.isAdmin);
    state.usingDefaultPassword = Boolean(data.usingDefaultPassword);
    renderAdminState();
  } catch {
    // ignore transient fetch errors
  }

  if (state.isAdmin) {
    els.adminModalTitle.textContent = 'Admin Settings';
    els.adminLoginForm.classList.add('hidden');
    els.adminSettingsView.classList.remove('hidden');
    els.defaultPwdWarning.classList.toggle('hidden', !state.usingDefaultPassword);
    els.currentAdminPwd.value = '';
    els.newAdminPwd.value = '';
  } else {
    els.adminModalTitle.textContent = 'Admin Login';
    els.adminLoginForm.classList.remove('hidden');
    els.adminSettingsView.classList.add('hidden');
    els.adminLoginPwd.value = '';
  }

  openModal('adminModal');
  if (!state.isAdmin) {
    setTimeout(() => els.adminLoginPwd.focus(), 40);
  }
}

els.openAdminLoginBtn.addEventListener('click', openAdminModal);
els.openAdminFromBanner.addEventListener('click', openAdminModal);

els.adminLoginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  els.adminLoginError.classList.add('hidden');

  try {
    const res = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: els.adminLoginPwd.value }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Login failed');

    state.isAdmin = true;
    state.usingDefaultPassword = Boolean(data.usingDefaultPassword);
    closeModal('adminModal');
    showToast('Admin mode active');
    connectLiveEvents();
    await fetchItems();
  } catch (err) {
    els.adminLoginError.textContent = err.message;
    els.adminLoginError.classList.remove('hidden');
  }
});

els.adminChangePwdForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  els.adminPwdChangeError.classList.add('hidden');
  els.adminPwdChangeSuccess.classList.add('hidden');

  try {
    const res = await fetch('/api/admin/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        currentPassword: els.currentAdminPwd.value,
        newPassword: els.newAdminPwd.value,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not update password');

    state.usingDefaultPassword = false;
    els.defaultPwdWarning.classList.add('hidden');
    els.adminChangePwdForm.reset();
    els.adminPwdChangeSuccess.classList.remove('hidden');
    showToast('Admin password updated');
  } catch (err) {
    els.adminPwdChangeError.textContent = err.message;
    els.adminPwdChangeError.classList.remove('hidden');
  }
});

els.adminLogoutBtn.addEventListener('click', async () => {
  await fetch('/api/admin/logout', { method: 'POST' });
  state.isAdmin = false;
  state.usingDefaultPassword = false;
  closeModal('adminModal');
  showToast('Logged out of Admin mode');
  connectLiveEvents();
  await fetchItems();
});

// Live SSE updates (with graceful auto-sync polling fallback on serverless/Vercel)
function connectLiveEvents() {
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }

  if (!state.liveEventsEnabled) {
    els.liveBadge.classList.add('connected');
    els.liveLabel.textContent = 'Synced';
    state.pollTimer = setInterval(() => {
      if (!document.hidden) {
        fetchItems();
      }
    }, 10000);
    return;
  }

  const es = new EventSource('/api/events');
  state.eventSource = es;

  es.addEventListener('connected', () => {
    els.liveBadge.classList.add('connected');
    els.liveLabel.textContent = 'Live';
  });

  es.addEventListener('item_created', (event) => {
    try {
      const payload = JSON.parse(event.data);
      if (payload.counts) {
        state.counts = payload.counts;
        renderCounts();
      }
      if (payload.item) {
        const alreadyExists = state.items.some((x) => x.id === payload.item.id);
        upsertLocalItem(payload.item);
        if (!alreadyExists) {
          showToast(`New drop: ${payload.item.title}`);
        }
      }
    } catch {
      fetchItems();
    }
  });

  es.addEventListener('item_deleted', (event) => {
    try {
      const payload = JSON.parse(event.data);
      if (payload.counts) {
        state.counts = payload.counts;
        renderCounts();
      }
      if (payload.id) {
        state.unlockedTokens.delete(payload.id);
        const had = state.items.some((x) => x.id === payload.id);
        if (had) {
          state.items = state.items.filter((x) => x.id !== payload.id);
          renderItems();
        }
      }
    } catch {
      fetchItems();
    }
  });

  es.onerror = () => {
    els.liveBadge.classList.remove('connected');
    els.liveLabel.textContent = 'Reconnecting';
  };
}

els.brandLink.addEventListener('click', (e) => {
  if (state.highlightedItemId) {
    e.preventDefault();
    state.highlightedItemId = '';
    window.history.replaceState({}, '', isAdminRoute ? '/admin' : '/');
    renderItems();
  }
});

initTheme();
syncCategoryUi();
updateWordCounter();
fetchItems().then(() => {
  if (isAdminRoute && !state.isAdmin) {
    openAdminModal();
  }
  connectLiveEvents();
});
