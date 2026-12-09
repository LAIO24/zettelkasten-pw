/**
 * ============================================================================
 * 卡片盒筆記（Zettelkasten）PWA — 核心前端邏輯（零編譯依賴 Vanilla JS）
 * 嚴格對接第一階段 GAS 後端 API 與 Google Gemini REST API
 * ============================================================================
 */

'use strict';

const STORAGE_KEYS = {
  SETTINGS: 'zk_settings_v1',
  CACHE: 'zk_cache_v1',
  BANNER_DISMISSED: 'zk_banner_dismissed_v1'
};

const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';
const DEPRECATED_GEMINI_MODELS = new Set(['gemini-4-hydrogen']);

const DEFAULT_SETTINGS = {
  gasUrl: '',
  geminiApiKey: '',
  geminiModel: DEFAULT_GEMINI_MODEL,
  customGeminiModel: '',
  theme: 'light',
  autoSaveVoice: false
};

const TAB_TITLES = {
  fleeting: '⚡ 閃念收件匣',
  cards: '🗂️ 正式卡片庫',
  graph: '🕸️ 知識關聯圖',
  settings: '⚙️ 設定頁'
};

const TAG_PALETTE = [
  '#2563EB', '#059669', '#D97706', '#7C3AED',
  '#DB2777', '#0891B2', '#EA580C', '#4F46E5',
  '#65A30D', '#BE123C'
];

const QUICK_REASONS = ['支持論點', '相反觀點', '跨領域類比', '案例補充', '延伸思考', '因果關聯'];

const state = {
  settings: { ...DEFAULT_SETTINGS },
  fleetingNotes: [],
  cards: [],
  edges: [],
  syncedAt: '',
  activeTab: 'fleeting',

  // 閃念狀態
  noteFilter: 'pending',

  // 卡片庫狀態
  cardSearch: '',
  cardTagFilter: '',
  mocOnly: false,
  multiselectMode: false,
  selectedCardIds: new Set(),

  // 圖譜狀態
  cy: null,
  graphColorByTag: false,
  graphHighlightOrphans: false,
  graphShowReasons: true,
  selectedGraphCardId: '',

  // 語音辨識狀態
  recognition: null,
  isRecording: false,
  voiceBaseText: '',
  speechSupported: false,

  // 同步中狀態
  isSyncing: false
};

/* ============================================================================
 * 1. 工具與格式輔助函式
 * ============================================================================ */

function $(id) {
  return document.getElementById(id);
}

function escapeHtml(str) {
  return String(str === null || str === undefined ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatNow() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return (
    d.getFullYear() + '-' +
    pad(d.getMonth() + 1) + '-' +
    pad(d.getDate()) + ' ' +
    pad(d.getHours()) + ':' +
    pad(d.getMinutes()) + ':' +
    pad(d.getSeconds())
  );
}

function generateLocalId(prefix) {
  const rand = (window.crypto && typeof window.crypto.randomUUID === 'function')
    ? window.crypto.randomUUID().replace(/-/g, '').slice(0, 12)
    : Math.random().toString(36).slice(2, 14);
  return `${prefix}_${Date.now()}_${rand}`;
}

function normalizeTags(rawTags) {
  if (rawTags === null || rawTags === undefined) return '';
  const rawStr = Array.isArray(rawTags) ? rawTags.join(',') : String(rawTags);
  const seen = new Set();
  const list = [];
  rawStr.replace(/，/g, ',').split(',').forEach((t) => {
    const cleaned = t.trim();
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      list.push(cleaned);
    }
  });
  return list.join(',');
}

function parseTagsArray(rawTags) {
  const norm = normalizeTags(rawTags);
  return norm ? norm.split(',') : [];
}

function normalizePairKey(a, b) {
  return a < b ? `${a}||${b}` : `${b}||${a}`;
}

function sortByNewest(items) {
  return [...items].sort((a, b) => {
    const ta = String(a.updatedAt || a.createdAt || '');
    const tb = String(b.updatedAt || b.createdAt || '');
    return tb.localeCompare(ta);
  });
}

function showToast(message, type = 'info', duration = 3000) {
  const container = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, duration);
}

async function copyTextToClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 繼續嘗試 fallback
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

/* ============================================================================
 * 2. LocalStorage 讀寫與主題設定
 * ============================================================================ */

function normalizeGeminiModel(model) {
  const cleaned = typeof model === 'string' ? model.trim() : '';
  if (!cleaned || DEPRECATED_GEMINI_MODELS.has(cleaned)) {
    return DEFAULT_GEMINI_MODEL;
  }
  return cleaned;
}

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SETTINGS);
    if (raw) {
      const parsed = JSON.parse(raw);
      state.settings = { ...DEFAULT_SETTINGS, ...parsed };
      const rawModel = typeof parsed.geminiModel === 'string' ? parsed.geminiModel.trim() : '';
      const rawCustomModel = typeof parsed.customGeminiModel === 'string' ? parsed.customGeminiModel.trim() : '';
      let migrated = false;

      if (!rawModel || DEPRECATED_GEMINI_MODELS.has(rawModel)) {
        state.settings.geminiModel = DEFAULT_GEMINI_MODEL;
        migrated = true;
      } else {
        state.settings.geminiModel = rawModel;
      }

      if (DEPRECATED_GEMINI_MODELS.has(rawCustomModel)) {
        state.settings.customGeminiModel = '';
        migrated = true;
      }

      if (migrated) {
        saveSettingsToStorage();
      }
    }
  } catch {
    state.settings = { ...DEFAULT_SETTINGS };
  }
}

function saveSettingsToStorage() {
  localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(state.settings));
}

function loadCacheFromStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.CACHE);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    state.fleetingNotes = Array.isArray(parsed.fleetingNotes) ? parsed.fleetingNotes : [];
    state.cards = Array.isArray(parsed.cards) ? parsed.cards : [];
    state.edges = Array.isArray(parsed.edges) ? parsed.edges : [];
    state.syncedAt = parsed.syncedAt || '';
  } catch {
    // 忽略損壞快取
  }
}

function saveCacheToStorage() {
  localStorage.setItem(
    STORAGE_KEYS.CACHE,
    JSON.stringify({
      fleetingNotes: state.fleetingNotes,
      cards: state.cards,
      edges: state.edges,
      syncedAt: state.syncedAt
    })
  );
}

function applyTheme(theme) {
  const valid = theme === 'dark' ? 'dark' : 'light';
  state.settings.theme = valid;
  if (valid === 'dark') {
    document.documentElement.setAttribute('data-theme', 'dark');
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', valid === 'dark' ? '#0B1220' : '#2563EB');
  }
  document.querySelectorAll('.theme-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.themeChoice === valid);
  });
}

function getActiveGeminiModel() {
  const custom = (state.settings.customGeminiModel || '').trim();
  return custom || normalizeGeminiModel(state.settings.geminiModel);
}

function hasGasUrl() {
  return Boolean((state.settings.gasUrl || '').trim());
}

function updateSyncBadge(statusType, text) {
  const badge = $('sync-badge');
  badge.classList.remove('is-syncing', 'is-synced', 'is-error');
  if (statusType) badge.classList.add(statusType);
  badge.textContent = text;
}

function refreshBannerAndSyncUi() {
  const banner = $('local-mode-banner');
  const dismissed = sessionStorage.getItem(STORAGE_KEYS.BANNER_DISMISSED) === '1';
  if (!hasGasUrl() && !dismissed) {
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }

  if (!hasGasUrl()) {
    updateSyncBadge('', '本地體驗中');
  } else if (state.syncedAt) {
    const shortTime = state.syncedAt.slice(5, 16);
    updateSyncBadge('is-synced', `已同步 ${shortTime}`);
    $('sync-badge').title = `最後同步時間：${state.syncedAt}`;
  } else {
    updateSyncBadge('', '尚未同步');
  }
}

/* ============================================================================
 * 3. GAS 後端 API 通訊層（嚴格遵守第一階段規範與防 CORS）
 * ============================================================================ */

async function gasGet(action) {
  const baseUrl = (state.settings.gasUrl || '').trim();
  if (!baseUrl) {
    throw new Error('尚未設定 GAS Web App URL');
  }
  const sep = baseUrl.includes('?') ? '&' : '?';
  const url = `${baseUrl}${sep}action=${encodeURIComponent(action)}&_ts=${Date.now()}`;

  const res = await fetch(url, {
    method: 'GET',
    redirect: 'follow'
  });

  if (!res.ok) {
    throw new Error(`HTTP 錯誤 (${res.status})`);
  }

  const json = await res.json();
  if (!json || json.success !== true) {
    throw new Error((json && json.error) || 'GAS API 回傳失敗');
  }
  return json.data;
}

async function gasPost(payload) {
  const baseUrl = (state.settings.gasUrl || '').trim();
  if (!baseUrl) {
    throw new Error('尚未設定 GAS Web App URL');
  }

  // 極重要：使用 text/plain;charset=utf-8 避免觸發 GAS 不支援的 OPTIONS 預檢請求
  const res = await fetch(baseUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/plain;charset=utf-8'
    },
    body: JSON.stringify(payload),
    redirect: 'follow'
  });

  if (!res.ok) {
    throw new Error(`HTTP 錯誤 (${res.status})`);
  }

  const json = await res.json();
  if (!json || json.success !== true) {
    throw new Error((json && json.error) || 'GAS API 寫入失敗');
  }
  return json.data;
}

/**
 * Stale-While-Revalidate：背景同步所有資料
 */
async function syncAllData({ silent = false } = {}) {
  if (!hasGasUrl()) {
    refreshBannerAndSyncUi();
    if (!silent) {
      showToast('目前為本地模式，請先到「⚙️ 設定」填入 GAS Web App URL', 'info');
    }
    return false;
  }

  if (state.isSyncing) return false;
  state.isSyncing = true;
  const syncBtn = $('btn-manual-sync');
  syncBtn.classList.add('is-spinning');
  updateSyncBadge('is-syncing', '同步中…');

  try {
    const data = await gasGet('getAllData');
    state.fleetingNotes = Array.isArray(data.fleetingNotes) ? data.fleetingNotes : [];
    state.cards = Array.isArray(data.cards) ? data.cards : [];
    state.edges = Array.isArray(data.edges) ? data.edges : [];
    state.syncedAt = data.syncedAt || formatNow();
    saveCacheToStorage();
    renderAllViews();
    refreshBannerAndSyncUi();
    if (!silent) {
      showToast(`同步成功（${state.cards.length} 張卡片）`, 'success');
    }
    return true;
  } catch (err) {
    updateSyncBadge('is-error', '同步失敗');
    if (!silent) {
      showToast(`同步失敗：${err.message}`, 'error', 4000);
    }
    return false;
  } finally {
    state.isSyncing = false;
    syncBtn.classList.remove('is-spinning');
  }
}

/* ---------- 寫入操作封裝（支援雲端同步 + 本地即時更新） ---------- */

async function apiSaveFleetingNote(input) {
  const now = formatNow();
  let savedNote;

  if (hasGasUrl()) {
    const res = await gasPost({
      action: 'saveFleetingNote',
      noteId: input.noteId || undefined,
      content: input.content,
      status: input.status || undefined
    });
    savedNote = res.note;
  } else {
    const idx = input.noteId
      ? state.fleetingNotes.findIndex((n) => n.noteId === input.noteId)
      : -1;
    if (idx !== -1) {
      const prev = state.fleetingNotes[idx];
      savedNote = {
        ...prev,
        content: input.content !== undefined ? input.content : prev.content,
        status: input.status || prev.status,
        updatedAt: now
      };
    } else {
      savedNote = {
        noteId: input.noteId || generateLocalId('NOTE'),
        content: String(input.content || ''),
        status: input.status || 'pending',
        createdAt: now,
        updatedAt: now
      };
    }
  }

  upsertLocalItem(state.fleetingNotes, 'noteId', savedNote);
  saveCacheToStorage();
  renderAllViews();
  return savedNote;
}

async function apiDeleteFleetingNote(noteId) {
  if (hasGasUrl()) {
    await gasPost({
      action: 'deleteFleetingNote',
      noteId
    });
  }
  state.fleetingNotes = state.fleetingNotes.filter((n) => n.noteId !== noteId);
  saveCacheToStorage();
  renderAllViews();
}

async function apiSaveCard(input) {
  const now = formatNow();
  const cleanTags = normalizeTags(input.tags);
  let savedCard;

  if (hasGasUrl()) {
    const res = await gasPost({
      action: 'saveCard',
      cardId: input.cardId || undefined,
      title: input.title,
      content: input.content,
      tags: cleanTags,
      isMOC: Boolean(input.isMOC),
      sourceNoteId: input.sourceNoteId || ''
    });
    savedCard = res.card;
  } else {
    const idx = input.cardId
      ? state.cards.findIndex((c) => c.cardId === input.cardId)
      : -1;
    if (idx !== -1) {
      const prev = state.cards[idx];
      savedCard = {
        ...prev,
        title: input.title !== undefined ? input.title : prev.title,
        content: input.content !== undefined ? input.content : prev.content,
        tags: cleanTags,
        isMOC: input.isMOC !== undefined ? Boolean(input.isMOC) : prev.isMOC,
        sourceNoteId: input.sourceNoteId !== undefined ? input.sourceNoteId : prev.sourceNoteId,
        updatedAt: now
      };
    } else {
      savedCard = {
        cardId: input.cardId || generateLocalId('CARD'),
        title: String(input.title || '').trim(),
        content: String(input.content || ''),
        tags: cleanTags,
        isMOC: Boolean(input.isMOC),
        sourceNoteId: String(input.sourceNoteId || ''),
        createdAt: now,
        updatedAt: now
      };
    }
  }

  upsertLocalItem(state.cards, 'cardId', savedCard);
  saveCacheToStorage();
  renderAllViews();
  return savedCard;
}

async function apiDeleteCard(cardId) {
  if (hasGasUrl()) {
    await gasPost({
      action: 'deleteCard',
      cardId
    });
  }
  state.cards = state.cards.filter((c) => c.cardId !== cardId);
  state.edges = state.edges.filter((e) => e.sourceCardId !== cardId && e.targetCardId !== cardId);
  state.selectedCardIds.delete(cardId);
  if (state.selectedGraphCardId === cardId) {
    hideGraphNodePopup();
  }
  saveCacheToStorage();
  renderAllViews();
}

async function apiBatchCreateCardsFromNote({ sourceNoteId, markNoteAsProcessed, cards }) {
  const now = formatNow();
  let createdCards = [];

  if (hasGasUrl()) {
    const res = await gasPost({
      action: 'batchCreateCardsFromNote',
      sourceNoteId: sourceNoteId || '',
      markNoteAsProcessed: Boolean(markNoteAsProcessed),
      cards: cards.map((c) => ({
        title: c.title,
        content: c.content,
        tags: normalizeTags(c.tags),
        isMOC: Boolean(c.isMOC),
        sourceNoteId: sourceNoteId || ''
      }))
    });
    createdCards = res.cards || [];
  } else {
    createdCards = cards.map((c) => ({
      cardId: generateLocalId('CARD'),
      title: String(c.title || '').trim(),
      content: String(c.content || ''),
      tags: normalizeTags(c.tags),
      isMOC: Boolean(c.isMOC),
      sourceNoteId: sourceNoteId || '',
      createdAt: now,
      updatedAt: now
    }));
  }

  createdCards.forEach((card) => upsertLocalItem(state.cards, 'cardId', card));

  if (sourceNoteId && markNoteAsProcessed) {
    const note = state.fleetingNotes.find((n) => n.noteId === sourceNoteId);
    if (note) {
      note.status = 'processed';
      note.updatedAt = now;
    }
  }

  saveCacheToStorage();
  renderAllViews();
  return createdCards;
}

async function apiSaveEdge(input) {
  const now = formatNow();
  let savedEdge;

  if (hasGasUrl()) {
    const res = await gasPost({
      action: 'saveEdge',
      edgeId: input.edgeId || undefined,
      sourceCardId: input.sourceCardId,
      targetCardId: input.targetCardId,
      reason: input.reason || ''
    });
    savedEdge = res.edge;
  } else {
    const pairKey = normalizePairKey(input.sourceCardId, input.targetCardId);
    const existing = state.edges.find(
      (e) => e.edgeId === input.edgeId || normalizePairKey(e.sourceCardId, e.targetCardId) === pairKey
    );
    if (existing) {
      existing.sourceCardId = input.sourceCardId;
      existing.targetCardId = input.targetCardId;
      existing.reason = input.reason || '';
      savedEdge = existing;
    } else {
      savedEdge = {
        edgeId: input.edgeId || generateLocalId('EDGE'),
        sourceCardId: input.sourceCardId,
        targetCardId: input.targetCardId,
        reason: String(input.reason || '').trim(),
        createdAt: now
      };
    }
  }

  upsertLocalEdge(savedEdge);
  saveCacheToStorage();
  renderAllViews();
  return savedEdge;
}

async function apiBatchSaveEdges(edgesInput) {
  const now = formatNow();
  let savedEdges = [];

  if (hasGasUrl()) {
    const res = await gasPost({
      action: 'batchSaveEdges',
      edges: edgesInput.map((e) => ({
        edgeId: e.edgeId || undefined,
        sourceCardId: e.sourceCardId,
        targetCardId: e.targetCardId,
        reason: e.reason || ''
      }))
    });
    savedEdges = res.edges || [];
  } else {
    savedEdges = edgesInput.map((e) => ({
      edgeId: e.edgeId || generateLocalId('EDGE'),
      sourceCardId: e.sourceCardId,
      targetCardId: e.targetCardId,
      reason: String(e.reason || '').trim(),
      createdAt: now
    }));
  }

  savedEdges.forEach((edge) => upsertLocalEdge(edge));
  saveCacheToStorage();
  renderAllViews();
  return savedEdges;
}

async function apiDeleteEdge(edgeId) {
  if (hasGasUrl()) {
    await gasPost({
      action: 'deleteEdge',
      edgeId
    });
  }
  state.edges = state.edges.filter((e) => e.edgeId !== edgeId);
  saveCacheToStorage();
  renderAllViews();
}

function upsertLocalItem(list, idKey, item) {
  if (!item || !item[idKey]) return;
  const idx = list.findIndex((x) => x[idKey] === item[idKey]);
  if (idx !== -1) {
    list[idx] = item;
  } else {
    list.unshift(item);
  }
}

function upsertLocalEdge(edge) {
  if (!edge || !edge.edgeId) return;
  const pairKey = normalizePairKey(edge.sourceCardId, edge.targetCardId);
  const idx = state.edges.findIndex(
    (e) => e.edgeId === edge.edgeId || normalizePairKey(e.sourceCardId, e.targetCardId) === pairKey
  );
  if (idx !== -1) {
    state.edges[idx] = edge;
  } else {
    state.edges.push(edge);
  }
}

/* ============================================================================
 * 4. Google Gemini API 呼叫層
 * ============================================================================ */

async function callGemini({ prompt, expectJson = false, temperature = 0.45 }) {
  const apiKey = (state.settings.geminiApiKey || '').trim();
  if (!apiKey) {
    throw new Error('尚未設定 Gemini API Key，請先至「⚙️ 設定」頁面填入金鑰。');
  }

  const modelId = getActiveGeminiModel();
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const body = {
    contents: [
      {
        role: 'user',
        parts: [{ text: prompt }]
      }
    ],
    generationConfig: {
      temperature
    }
  };

  if (expectJson) {
    body.generationConfig.responseMimeType = 'application/json';
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const apiMsg = (data && data.error && data.error.message) || `HTTP ${res.status}`;
    if (res.status === 404) {
      throw new Error(`找不到模型「${modelId}」（${apiMsg}）。請至「⚙️ 設定」更換模型或填入自訂模型代號。`);
    }
    throw new Error(`Gemini API 錯誤：${apiMsg}`);
  }

  const parts = data && data.candidates && data.candidates[0] &&
    data.candidates[0].content && data.candidates[0].content.parts;
  const text = Array.isArray(parts)
    ? parts.map((p) => p.text || '').join('\n').trim()
    : '';

  if (!text) {
    throw new Error('Gemini 回傳內容為空，請稍後重試。');
  }

  if (!expectJson) {
    return text;
  }

  return extractJsonFromText(text);
}

function extractJsonFromText(text) {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    }
    throw new Error('AI 回傳的格式無法解析為 JSON，請重試一次。');
  }
}

/* ============================================================================
 * 5. 共用彈窗系統
 * ============================================================================ */

function openModal({ title, bodyHtml = '', footerHtml = '' }) {
  $('modal-title').textContent = title;
  $('modal-body').onclick = null;
  $('modal-body').innerHTML = bodyHtml;
  $('modal-footer').innerHTML = footerHtml;
  $('modal-backdrop').classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}

function closeModal() {
  $('modal-backdrop').classList.add('hidden');
  $('modal-body').innerHTML = '';
  $('modal-footer').innerHTML = '';
  document.body.style.overflow = '';
}

/* ============================================================================
 * 6. 分頁一：閃念收件匣 ＋ 語音快記 ＋ AI 拆卡片
 * ============================================================================ */

function initVoiceRecognition() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const voiceBtn = $('btn-voice-capture');
  const fallbackHint = $('voice-fallback-hint');

  if (!SpeechRecognition) {
    state.speechSupported = false;
    fallbackHint.textContent = '此瀏覽器不支援網頁即時語音辨識，可直接點擊輸入框使用手機鍵盤麥克風輸入。';
    fallbackHint.classList.remove('hidden');
    return;
  }

  state.speechSupported = true;
  const recognition = new SpeechRecognition();
  recognition.lang = 'zh-TW';
  recognition.continuous = true;
  recognition.interimResults = true;

  recognition.onstart = () => {
    state.isRecording = true;
    state.voiceBaseText = $('fleeting-input').value.trim();
    voiceBtn.classList.add('is-recording');
    $('voice-btn-icon').textContent = '⏹️';
    $('voice-btn-label').textContent = '停止錄音';
    $('voice-status').classList.remove('hidden');
    $('voice-status-text').textContent = '正在聆聽（zh-TW）…請直接說話';
  };

  recognition.onresult = (event) => {
    let finalSegment = '';
    let interimSegment = '';

    for (let i = 0; i < event.results.length; i++) {
      const result = event.results[i];
      const transcript = result[0] ? result[0].transcript : '';
      if (result.isFinal) {
        finalSegment += transcript;
      } else {
        interimSegment += transcript;
      }
    }

    const prefix = state.voiceBaseText ? `${state.voiceBaseText}\n` : '';
    const combined = (finalSegment + interimSegment).trim();
    $('fleeting-input').value = prefix + combined;

    if (interimSegment.trim()) {
      $('voice-status-text').textContent = `辨識中：${interimSegment.trim()}`;
    } else {
      $('voice-status-text').textContent = '正在聆聽（zh-TW）…可繼續說話或點擊停止';
    }
  };

  recognition.onerror = (event) => {
    const errMap = {
      'not-allowed': '麥克風權限被拒絕，請至瀏覽器設定允許麥克風，或改用鍵盤語音輸入。',
      'no-speech': '未偵測到語音內容。',
      'audio-capture': '找不到可用的麥克風裝置。',
      'network': '語音辨識需要網路連線（Google 語音服務暫時無法使用）。'
    };
    const msg = errMap[event.error] || `語音辨識發生錯誤：${event.error}`;
    showToast(msg, 'error', 4000);
    stopVoiceCapture(false);
  };

  recognition.onend = () => {
    const wasRecording = state.isRecording;
    state.isRecording = false;
    voiceBtn.classList.remove('is-recording');
    $('voice-btn-icon').textContent = '🎙️';
    $('voice-btn-label').textContent = '語音快記';
    $('voice-status').classList.add('hidden');

    if (wasRecording && $('auto-save-voice').checked) {
      const text = $('fleeting-input').value.trim();
      if (text) {
        handleSaveNewFleetingNote();
      }
    }
  };

  state.recognition = recognition;
}

function toggleVoiceCapture() {
  if (!state.speechSupported || !state.recognition) {
    showToast('此瀏覽器不支援 Web Speech API，請改用鍵盤內建語音輸入 🎤', 'info', 3800);
    $('fleeting-input').focus();
    return;
  }

  if (state.isRecording) {
    stopVoiceCapture(true);
  } else {
    try {
      state.recognition.start();
    } catch {
      showToast('語音辨識正在啟動中，請稍候再試', 'info');
    }
  }
}

function stopVoiceCapture(allowAutoSave) {
  if (!state.recognition) return;
  if (!allowAutoSave) {
    state.isRecording = false;
  }
  try {
    state.recognition.stop();
  } catch {
    // 忽略重複停止錯誤
  }
}

async function handleSaveNewFleetingNote() {
  const inputEl = $('fleeting-input');
  const content = inputEl.value.trim();
  if (!content) {
    showToast('請先輸入或說出閃念內容', 'error');
    inputEl.focus();
    return;
  }

  const saveBtn = $('btn-save-fleeting');
  saveBtn.disabled = true;
  saveBtn.textContent = '儲存中…';

  try {
    await apiSaveFleetingNote({ content, status: 'pending' });
    inputEl.value = '';
    showToast('已存入閃念收件匣 ⚡', 'success');
  } catch (err) {
    showToast(`儲存失敗：${err.message}`, 'error', 4000);
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = '存入閃念';
  }
}

function renderFleetingView() {
  const pendingCount = state.fleetingNotes.filter((n) => n.status !== 'processed').length;
  const processedCount = state.fleetingNotes.filter((n) => n.status === 'processed').length;
  $('count-notes-pending').textContent = String(pendingCount);
  $('count-notes-processed').textContent = String(processedCount);
  $('count-notes-all').textContent = String(state.fleetingNotes.length);

  document.querySelectorAll('[data-note-filter]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.noteFilter === state.noteFilter);
  });

  const filtered = sortByNewest(state.fleetingNotes).filter((n) => {
    if (state.noteFilter === 'pending') return n.status !== 'processed';
    if (state.noteFilter === 'processed') return n.status === 'processed';
    return true;
  });

  const listEl = $('fleeting-list');
  if (filtered.length === 0) {
    const emptyMsg = state.noteFilter === 'pending'
      ? '太棒了！目前沒有待處理的閃念。'
      : '這裡還沒有任何閃念筆記。';
    listEl.innerHTML = `<div class="empty-state">${escapeHtml(emptyMsg)}</div>`;
    return;
  }

  listEl.innerHTML = filtered.map((note) => {
    const isProcessed = note.status === 'processed';
    return `
      <article class="card note-card" data-note-id="${escapeHtml(note.noteId)}">
        <div class="note-meta">
          <span class="status-badge ${isProcessed ? 'processed' : 'pending'}">
            ${isProcessed ? '✓ 已拆解處理' : '● 待處理'}
          </span>
          <span>${escapeHtml(note.updatedAt || note.createdAt || '')}</span>
        </div>
        <p class="note-content">${escapeHtml(note.content)}</p>
        <div class="note-actions">
          <div class="note-actions-left">
            <button type="button" class="btn btn-sm btn-ghost" data-note-action="edit">✏️ 編輯</button>
            <button type="button" class="btn btn-sm btn-ghost" data-note-action="toggle-status">
              ${isProcessed ? '↩️ 設為待處理' : '✓ 標記已處理'}
            </button>
            <button type="button" class="btn btn-sm btn-ghost" data-note-action="delete">🗑️</button>
          </div>
          <div class="note-actions-right">
            <button type="button" class="btn btn-sm btn-accent" data-note-action="ai-split">
              ✨ AI 幫我拆卡片
            </button>
          </div>
        </div>
      </article>
    `;
  }).join('');
}

function openEditNoteModal(note) {
  openModal({
    title: '✏️ 編輯閃念筆記',
    bodyHtml: `
      <div class="form-group">
        <label for="edit-note-content">閃念內容</label>
        <textarea id="edit-note-content" rows="6">${escapeHtml(note.content)}</textarea>
      </div>
      <div class="form-group">
        <label for="edit-note-status">狀態</label>
        <select id="edit-note-status">
          <option value="pending" ${note.status !== 'processed' ? 'selected' : ''}>待處理 (pending)</option>
          <option value="processed" ${note.status === 'processed' ? 'selected' : ''}>已處理 (processed)</option>
        </select>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-ghost" id="btn-cancel-modal">取消</button>
      <button type="button" class="btn btn-primary" id="btn-submit-edit-note">💾 儲存修改</button>
    `
  });

  $('btn-cancel-modal').addEventListener('click', closeModal);
  $('btn-submit-edit-note').addEventListener('click', async () => {
    const content = $('edit-note-content').value.trim();
    const status = $('edit-note-status').value;
    if (!content) {
      showToast('閃念內容不可為空', 'error');
      return;
    }
    const btn = $('btn-submit-edit-note');
    btn.disabled = true;
    btn.textContent = '儲存中…';
    try {
      await apiSaveFleetingNote({ noteId: note.noteId, content, status });
      closeModal();
      showToast('已更新閃念筆記', 'success');
    } catch (err) {
      showToast(`更新失敗：${err.message}`, 'error', 4000);
      btn.disabled = false;
      btn.textContent = '💾 儲存修改';
    }
  });
}

/* ---------- AI 按鈕 1：AI 幫我拆卡片 ---------- */

async function openAiSplitModal(note) {
  openModal({
    title: '✨ AI 幫我拆卡片',
    bodyHtml: `
      <div class="loading-box">
        <div class="spinner"></div>
        <div>正在請 <strong>${escapeHtml(getActiveGeminiModel())}</strong> 依原子化原則拆解靈感…</div>
      </div>
    `,
    footerHtml: `<button type="button" class="btn btn-ghost" id="btn-cancel-modal">關閉</button>`
  });
  $('btn-cancel-modal').addEventListener('click', closeModal);

  const prompt = [
    '你是一位精通盧曼卡片盒筆記法（Zettelkasten）的知識整理助手。',
    '請將以下「閃念筆記」依「原子化原則（一張卡片只講一個獨立、完整、可重組的概念）」拆解為 1 到多張正式永久卡片草稿。',
    '要求：',
    '1. 盡量保留使用者原本的語氣、關鍵詞彙與核心觀點，不要過度腔調化或捏造無關事實。',
    '2. 若內容本身已經是單一完整概念，拆成 1 張即可；若包含多個獨立概念或論點，請拆為多張。',
    '3. 全程使用繁體中文。',
    '4. 嚴格回傳以下 JSON 格式（不要輸出任何多餘文字）：',
    '{"cards":[{"title":"簡潔明確的卡片標題","content":"完整闡述這個單一概念的卡片內文","tags":["標籤1","標籤2"]}]}',
    '',
    '【原始閃念筆記】：',
    note.content
  ].join('\n');

  try {
    const parsed = await callGemini({ prompt, expectJson: true, temperature: 0.4 });
    const drafts = Array.isArray(parsed && parsed.cards) ? parsed.cards : [];
    if (drafts.length === 0) {
      throw new Error('AI 未產生任何卡片草稿，請重試。');
    }
    renderSplitDraftsModal(note, drafts);
  } catch (err) {
    openModal({
      title: '✨ AI 幫我拆卡片 — 失敗',
      bodyHtml: `<div class="status-feedback error">${escapeHtml(err.message)}</div>`,
      footerHtml: `<button type="button" class="btn btn-primary" id="btn-cancel-modal">知道了</button>`
    });
    $('btn-cancel-modal').addEventListener('click', closeModal);
  }
}

function renderSplitDraftsModal(note, drafts) {
  const renderDraftList = (items) => {
    return items.map((d, idx) => `
      <div class="draft-card-box" data-draft-idx="${idx}">
        <div class="draft-header">
          <strong>草稿卡片 #${idx + 1}</strong>
          <button type="button" class="btn btn-sm btn-ghost" data-remove-draft="${idx}">🗑️ 移除</button>
        </div>
        <div class="form-group">
          <label>標題</label>
          <input type="text" class="draft-title" value="${escapeHtml(d.title || '')}" />
        </div>
        <div class="form-group">
          <label>內文</label>
          <textarea class="draft-content" rows="4">${escapeHtml(d.content || '')}</textarea>
        </div>
        <div class="form-group">
          <label>標籤（逗號分隔）</label>
          <input type="text" class="draft-tags" value="${escapeHtml(normalizeTags(d.tags))}" />
        </div>
        <label class="checkbox-label">
          <input type="checkbox" class="draft-ismoc" ${d.isMOC ? 'checked' : ''} />
          <span>設為目錄卡（MOC）</span>
        </label>
      </div>
    `).join('');
  };

  openModal({
    title: '✨ 確認與微調拆解草稿',
    bodyHtml: `
      <div class="muted-hint">來源閃念：${escapeHtml(note.content.slice(0, 90))}${note.content.length > 90 ? '…' : ''}</div>
      <div id="split-drafts-container" class="item-list">
        ${renderDraftList(drafts)}
      </div>
      <button type="button" class="btn btn-sm btn-secondary" id="btn-add-empty-draft">＋ 手動增加一張草稿</button>
      <label class="checkbox-label">
        <input type="checkbox" id="split-mark-processed" checked />
        <span>存入後自動將此閃念標記為「已處理 (processed)」</span>
      </label>
    `,
    footerHtml: `
      <button type="button" class="btn btn-ghost" id="btn-cancel-modal">取消</button>
      <button type="button" class="btn btn-primary" id="btn-confirm-batch-cards">確認批次存入</button>
    `
  });

  const collectCurrentDrafts = () => {
    return Array.from(document.querySelectorAll('#split-drafts-container .draft-card-box')).map((box) => ({
      title: box.querySelector('.draft-title').value.trim(),
      content: box.querySelector('.draft-content').value.trim(),
      tags: box.querySelector('.draft-tags').value.trim(),
      isMOC: box.querySelector('.draft-ismoc').checked
    }));
  };

  const container = $('split-drafts-container');
  container.addEventListener('click', (e) => {
    const removeBtn = e.target.closest('[data-remove-draft]');
    if (!removeBtn) return;
    const boxes = container.querySelectorAll('.draft-card-box');
    if (boxes.length <= 1) {
      showToast('至少需保留一張卡片草稿', 'info');
      return;
    }
    removeBtn.closest('.draft-card-box').remove();
  });

  $('btn-add-empty-draft').addEventListener('click', () => {
    const current = collectCurrentDrafts();
    current.push({ title: '', content: '', tags: '', isMOC: false });
    container.innerHTML = renderDraftList(current);
  });

  $('btn-cancel-modal').addEventListener('click', closeModal);

  $('btn-confirm-batch-cards').addEventListener('click', async () => {
    const finalDrafts = collectCurrentDrafts();
    if (finalDrafts.length === 0) {
      showToast('請至少保留一張卡片', 'error');
      return;
    }
    const missingIdx = finalDrafts.findIndex((c) => !c.title);
    if (missingIdx !== -1) {
      showToast(`第 ${missingIdx + 1} 張卡片尚未填寫標題`, 'error');
      return;
    }

    const btn = $('btn-confirm-batch-cards');
    btn.disabled = true;
    btn.textContent = '批次寫入中…';

    try {
      const markProcessed = $('split-mark-processed').checked;
      const created = await apiBatchCreateCardsFromNote({
        sourceNoteId: note.noteId,
        markNoteAsProcessed: markProcessed,
        cards: finalDrafts
      });
      closeModal();
      showToast(`成功建立 ${created.length} 張正式卡片！`, 'success');
    } catch (err) {
      showToast(`批次存入失敗：${err.message}`, 'error', 4000);
      btn.disabled = false;
      btn.textContent = '確認批次存入';
    }
  });
}

/* ============================================================================
 * 7. 分頁二：正式卡片庫 ＋ 雙向連結 ＋ AI 找關聯 ＋ AI 排大綱
 * ============================================================================ */

function getCardEdges(cardId) {
  const outgoing = state.edges.filter((e) => e.sourceCardId === cardId);
  const incoming = state.edges.filter((e) => e.targetCardId === cardId);
  return { outgoing, incoming, total: outgoing.length + incoming.length };
}

function getAllUniqueTags() {
  const counts = new Map();
  state.cards.forEach((card) => {
    parseTagsArray(card.tags).forEach((tag) => {
      counts.set(tag, (counts.get(tag) || 0) + 1);
    });
  });
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hant'))
    .map(([tag, count]) => ({ tag, count }));
}

function renderCardsView() {
  // 標籤膠囊篩選
  const tagsWithCounts = getAllUniqueTags();
  const tagContainer = $('card-tag-filters');
  if (tagsWithCounts.length === 0) {
    tagContainer.innerHTML = '<span class="muted-hint">尚無標籤</span>';
  } else {
    tagContainer.innerHTML = [
      `<button type="button" class="tag-chip ${state.cardTagFilter === '' ? 'active' : ''}" data-tag-filter="">全部標籤</button>`,
      ...tagsWithCounts.map(({ tag, count }) => `
        <button type="button" class="tag-chip ${state.cardTagFilter === tag ? 'active' : ''}" data-tag-filter="${escapeHtml(tag)}">
          #${escapeHtml(tag)} (${count})
        </button>
      `)
    ].join('');
  }

  // 多選工具列狀態
  const multiBtn = $('btn-toggle-multiselect');
  multiBtn.classList.toggle('active-toggle', state.multiselectMode);
  multiBtn.setAttribute('aria-pressed', String(state.multiselectMode));
  $('multiselect-bar').classList.toggle('hidden', !state.multiselectMode);
  $('selected-count').textContent = String(state.selectedCardIds.size);
  $('btn-ai-outline').disabled = state.selectedCardIds.size < 2;

  // 清除搜尋鈕
  $('btn-clear-search').classList.toggle('hidden', !state.cardSearch);

  // 篩選卡片
  const q = state.cardSearch.trim().toLowerCase();
  const filtered = sortByNewest(state.cards).filter((card) => {
    if (state.mocOnly && !card.isMOC) return false;
    if (state.cardTagFilter) {
      const tags = parseTagsArray(card.tags);
      if (!tags.includes(state.cardTagFilter)) return false;
    }
    if (q) {
      const haystack = `${card.title || ''}\n${card.content || ''}\n${card.tags || ''}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  const listEl = $('cards-list');
  if (filtered.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state" style="grid-column: 1 / -1;">
        ${state.cards.length === 0 ? '卡片庫目前是空的，點擊上方「＋ 新增卡片」或從閃念拆解吧！' : '找不到符合條件的卡片。'}
      </div>
    `;
    return;
  }

  listEl.innerHTML = filtered.map((card) => {
    const tags = parseTagsArray(card.tags);
    const { total: linkCount } = getCardEdges(card.cardId);
    const isSelected = state.selectedCardIds.has(card.cardId);
    const excerpt = (card.content || '').replace(/\s+/g, ' ').trim() || '（無內文）';

    return `
      <article class="card z-card ${card.isMOC ? 'is-moc' : ''} ${isSelected ? 'is-selected' : ''}" data-card-id="${escapeHtml(card.cardId)}">
        <div class="z-card-top">
          <div class="z-card-title-row">
            ${state.multiselectMode ? `<input type="checkbox" class="z-card-checkbox" ${isSelected ? 'checked' : ''} aria-label="選取卡片 ${escapeHtml(card.title)}" />` : ''}
            <h3 class="z-card-title">${escapeHtml(card.title)}</h3>
          </div>
          ${card.isMOC ? '<span class="moc-badge">MOC 目錄</span>' : ''}
        </div>
        <p class="z-card-excerpt">${escapeHtml(excerpt)}</p>
        <div class="z-card-footer">
          <div class="badge-tags">
            ${tags.slice(0, 4).map((t) => `<span class="tag-pill">#${escapeHtml(t)}</span>`).join('')}
            ${tags.length > 4 ? `<span class="tag-pill">+${tags.length - 4}</span>` : ''}
          </div>
          <span class="link-count-pill">🔗 ${linkCount} 關聯</span>
        </div>
      </article>
    `;
  }).join('');
}

function openCardModal(cardId = null) {
  const existing = cardId ? state.cards.find((c) => c.cardId === cardId) : null;
  const isNew = !existing;
  const card = existing || {
    cardId: '',
    title: '',
    content: '',
    tags: '',
    isMOC: false,
    sourceNoteId: ''
  };

  const renderLinksSection = () => {
    if (isNew) {
      return '<div class="muted-hint">儲存這張新卡片後，即可進行雙向連結與「🔗 AI 幫我找關聯」。</div>';
    }

    const { outgoing, incoming } = getCardEdges(card.cardId);
    const cardMap = new Map(state.cards.map((c) => [c.cardId, c]));
    const otherCards = state.cards.filter((c) => c.cardId !== card.cardId);

    const renderEdgeRows = (edges, isOutgoing) => {
      if (edges.length === 0) {
        return '<div class="muted-hint">尚無紀錄</div>';
      }
      return edges.map((edge) => {
        const peerId = isOutgoing ? edge.targetCardId : edge.sourceCardId;
        const peerCard = cardMap.get(peerId);
        const peerTitle = peerCard ? peerCard.title : `(已移除卡片 ${peerId})`;
        return `
          <div class="edge-row">
            <div class="edge-row-main">
              <button type="button" class="edge-link-btn" data-jump-card="${escapeHtml(peerId)}">
                ${escapeHtml(peerTitle)}
              </button>
              <p class="edge-reason">${escapeHtml(edge.reason || '（未填寫關聯理由）')}</p>
            </div>
            <button type="button" class="btn btn-sm btn-ghost" data-delete-edge="${escapeHtml(edge.edgeId)}" title="移除關聯">🗑️</button>
          </div>
        `;
      }).join('');
    };

    const linkedIds = new Set([
      card.cardId,
      ...outgoing.map((e) => e.targetCardId),
      ...incoming.map((e) => e.sourceCardId)
    ]);
    const candidateOptions = otherCards
      .filter((c) => !linkedIds.has(c.cardId))
      .map((c) => `<option value="${escapeHtml(c.cardId)}">${escapeHtml(c.title)}</option>`)
      .join('');

    return `
      <div class="link-section-box">
        <div class="draft-header">
          <strong>🔗 雙向知識關聯（共 ${outgoing.length + incoming.length} 條）</strong>
          <button type="button" class="btn btn-sm btn-accent" id="btn-ai-find-links">🔗 AI 幫我找關聯</button>
        </div>

        ${card.isMOC && (outgoing.length + incoming.length > 0) ? `
          <button type="button" class="btn btn-sm btn-secondary" id="btn-moc-outline">
            📝 以本目錄與所有連結卡片排大綱
          </button>
        ` : ''}

        <div class="form-group">
          <label>➡️ 這張卡連到誰（${outgoing.length}）</label>
          <div class="item-list">${renderEdgeRows(outgoing, true)}</div>
        </div>

        <div class="form-group">
          <label>⬅️ 誰連到這張卡（${incoming.length}）</label>
          <div class="item-list">${renderEdgeRows(incoming, false)}</div>
        </div>

        <div class="form-group">
          <label for="manual-edge-target">＋ 手動新增關聯卡片</label>
          <select id="manual-edge-target">
            <option value="">選擇要連結的卡片…</option>
            ${candidateOptions}
          </select>
          <input id="manual-edge-reason" type="text" placeholder="關聯理由（例如：支持論點、相反觀點、案例補充）" />
          <div class="reason-chips">
            ${QUICK_REASONS.map((r) => `<button type="button" class="reason-chip" data-quick-reason="${escapeHtml(r)}">${escapeHtml(r)}</button>`).join('')}
          </div>
          <button type="button" class="btn btn-sm btn-secondary" id="btn-add-manual-edge">建立關聯</button>
        </div>
      </div>
    `;
  };

  openModal({
    title: isNew ? '＋ 新增正式卡片' : '🗂️ 卡片詳情與編輯',
    bodyHtml: `
      <div class="form-group">
        <label for="card-edit-title">卡片標題</label>
        <input id="card-edit-title" type="text" value="${escapeHtml(card.title)}" placeholder="卡片盒筆記為什麼要用自己的話重寫？" />
      </div>
      <div class="form-group">
        <label for="card-edit-content">卡片內容（支援 Markdown 純文字）</label>
        <textarea id="card-edit-content" rows="7" placeholder="只記一個核心概念即可。例如：單純複製貼上大腦沒有經過消化，過一週就會忘記；強迫自己用白話重寫一遍，才能真正內化並跟舊想法產生連結。">${escapeHtml(card.content)}</textarea>
      </div>
      <div class="form-group">
        <label for="card-edit-tags">標籤（以逗號分隔，如：閱讀,思考方法）</label>
        <input id="card-edit-tags" type="text" value="${escapeHtml(card.tags)}" placeholder="思考方法, 閱讀筆記, 學習技巧（用逗號分隔）" />
      </div>
      <label class="checkbox-label">
        <input id="card-edit-ismoc" type="checkbox" ${card.isMOC ? 'checked' : ''} />
        <span>設為目錄卡／索引頁（MOC）</span>
      </label>
      ${card.sourceNoteId ? `<div class="muted-hint">來源閃念 ID：<code>${escapeHtml(card.sourceNoteId)}</code></div>` : ''}
      ${renderLinksSection()}
    `,
    footerHtml: `
      ${!isNew ? '<button type="button" class="btn btn-danger-outline" id="btn-delete-card" style="margin-right:auto;">🗑️ 刪除卡片</button>' : ''}
      <button type="button" class="btn btn-ghost" id="btn-cancel-modal">取消</button>
      <button type="button" class="btn btn-primary" id="btn-save-card">💾 儲存卡片</button>
    `
  });

  $('btn-cancel-modal').addEventListener('click', closeModal);

  $('btn-save-card').addEventListener('click', async () => {
    const title = $('card-edit-title').value.trim();
    const content = $('card-edit-content').value;
    const tags = $('card-edit-tags').value;
    const isMOC = $('card-edit-ismoc').checked;

    if (!title) {
      showToast('卡片標題不可為空', 'error');
      $('card-edit-title').focus();
      return;
    }

    const btn = $('btn-save-card');
    btn.disabled = true;
    btn.textContent = '儲存中…';

    try {
      const saved = await apiSaveCard({
        cardId: card.cardId || undefined,
        title,
        content,
        tags,
        isMOC,
        sourceNoteId: card.sourceNoteId
      });
      closeModal();
      showToast(isNew ? '已建立新卡片' : '卡片已更新', 'success');
      if (isNew && saved && saved.cardId) {
        // 讓使用者知道可再打開建立關聯
      }
    } catch (err) {
      showToast(`儲存失敗：${err.message}`, 'error', 4000);
      btn.disabled = false;
      btn.textContent = '💾 儲存卡片';
    }
  });

  if (!isNew) {
    $('btn-delete-card').addEventListener('click', async () => {
      if (!window.confirm(`確定要刪除卡片「${card.title}」嗎？\n這也會連帶刪除所有連到這張卡片的關聯線。`)) {
        return;
      }
      const btn = $('btn-delete-card');
      btn.disabled = true;
      btn.textContent = '刪除中…';
      try {
        await apiDeleteCard(card.cardId);
        closeModal();
        showToast('已刪除卡片與相關連線', 'success');
      } catch (err) {
        showToast(`刪除失敗：${err.message}`, 'error', 4000);
        btn.disabled = false;
        btn.textContent = '🗑️ 刪除卡片';
      }
    });

    const aiLinksBtn = $('btn-ai-find-links');
    if (aiLinksBtn) {
      aiLinksBtn.addEventListener('click', () => {
        const currentCardSnapshot = {
          ...card,
          title: $('card-edit-title').value.trim() || card.title,
          content: $('card-edit-content').value,
          tags: $('card-edit-tags').value
        };
        openAiFindLinksModal(currentCardSnapshot);
      });
    }

    const mocOutlineBtn = $('btn-moc-outline');
    if (mocOutlineBtn) {
      mocOutlineBtn.addEventListener('click', () => {
        const { outgoing, incoming } = getCardEdges(card.cardId);
        const relatedIds = new Set([
          card.cardId,
          ...outgoing.map((e) => e.targetCardId),
          ...incoming.map((e) => e.sourceCardId)
        ]);
        const targetCards = state.cards.filter((c) => relatedIds.has(c.cardId));
        if (targetCards.length < 2) {
          showToast('此 MOC 目錄卡尚未連結其他卡片', 'info');
          return;
        }
        openAiOutlineModal(targetCards, `MOC 目錄：${card.title}`);
      });
    }

    const modalBody = $('modal-body');
    modalBody.onclick = async (e) => {
      const jumpBtn = e.target.closest('[data-jump-card]');
      if (jumpBtn) {
        const targetId = jumpBtn.dataset.jumpCard;
        if (state.cards.some((c) => c.cardId === targetId)) {
          openCardModal(targetId);
        } else {
          showToast('找不到該張關聯卡片', 'error');
        }
        return;
      }

      const delEdgeBtn = e.target.closest('[data-delete-edge]');
      if (delEdgeBtn) {
        const edgeId = delEdgeBtn.dataset.deleteEdge;
        delEdgeBtn.disabled = true;
        try {
          await apiDeleteEdge(edgeId);
          showToast('已移除關聯', 'success');
          openCardModal(card.cardId);
        } catch (err) {
          showToast(`移除失敗：${err.message}`, 'error');
          delEdgeBtn.disabled = false;
        }
        return;
      }

      const quickBtn = e.target.closest('[data-quick-reason]');
      if (quickBtn) {
        $('manual-edge-reason').value = quickBtn.dataset.quickReason;
      }
    };

    $('btn-add-manual-edge').addEventListener('click', async () => {
      const targetCardId = $('manual-edge-target').value;
      const reason = $('manual-edge-reason').value.trim();
      if (!targetCardId) {
        showToast('請先選擇要連結的卡片', 'error');
        return;
      }
      const btn = $('btn-add-manual-edge');
      btn.disabled = true;
      btn.textContent = '建立中…';
      try {
        await apiSaveEdge({
          sourceCardId: card.cardId,
          targetCardId,
          reason: reason || '相關概念連結'
        });
        showToast('已建立卡片關聯 🔗', 'success');
        openCardModal(card.cardId);
      } catch (err) {
        showToast(`建立失敗：${err.message}`, 'error');
        btn.disabled = false;
        btn.textContent = '建立關聯';
      }
    });
  }
}

/* ---------- AI 按鈕 2：AI 幫我找關聯 ---------- */

async function openAiFindLinksModal(card) {
  const { outgoing, incoming } = getCardEdges(card.cardId);
  const alreadyLinkedIds = new Set([
    card.cardId,
    ...outgoing.map((e) => e.targetCardId),
    ...incoming.map((e) => e.sourceCardId)
  ]);

  const candidates = state.cards.filter((c) => !alreadyLinkedIds.has(c.cardId));
  if (candidates.length === 0) {
    showToast('目前沒有其他尚未關聯的卡片可供配對', 'info');
    return;
  }

  openModal({
    title: '🔗 AI 幫我找關聯',
    bodyHtml: `
      <div class="loading-box">
        <div class="spinner"></div>
        <div>正在比對 <strong>${candidates.length}</strong> 張既有卡片，尋找最有價值的跨卡片連結…</div>
      </div>
    `,
    footerHtml: `<button type="button" class="btn btn-ghost" id="btn-cancel-modal">關閉</button>`
  });
  $('btn-cancel-modal').addEventListener('click', closeModal);

  const candidateCatalog = candidates.map((c) => ({
    cardId: c.cardId,
    title: c.title,
    tags: c.tags || ''
  }));

  const prompt = [
    '你是一位精通卡片盒筆記法（Zettelkasten）的研究夥伴。',
    '請根據【目前卡片】的標題、內容與標籤，從【既有卡片清單】中挑出 3 到 5 張最有關聯、最能激發洞見的舊卡片（若清單不足 3 張則挑出相關的即可）。',
    '關聯理由（reason）請用一句精簡的繁體中文說明為什麼要連在一起（例如：支持論點、相反觀點、跨領域類比、可作為案例補充）。',
    '嚴格回傳以下 JSON 格式：',
    '{"suggestions":[{"targetCardId":"目標cardId","reason":"一句繁體中文關聯理由"}]}',
    '',
    '【目前卡片】：',
    JSON.stringify({ title: card.title, content: card.content, tags: card.tags }),
    '',
    '【既有卡片清單】：',
    JSON.stringify(candidateCatalog)
  ].join('\n');

  try {
    const parsed = await callGemini({ prompt, expectJson: true, temperature: 0.35 });
    const rawList = Array.isArray(parsed && parsed.suggestions) ? parsed.suggestions : [];
    const candidateMap = new Map(candidates.map((c) => [c.cardId, c]));
    const seen = new Set();

    const validSuggestions = rawList.filter((item) => {
      if (!item || !item.targetCardId) return false;
      const id = String(item.targetCardId).trim();
      if (!candidateMap.has(id) || seen.has(id)) return false;
      seen.add(id);
      return true;
    }).map((item) => ({
      targetCardId: String(item.targetCardId).trim(),
      targetTitle: candidateMap.get(String(item.targetCardId).trim()).title,
      reason: String(item.reason || '').trim()
    }));

    if (validSuggestions.length === 0) {
      throw new Error('AI 未能找出明顯關聯的卡片，你可以手動挑選建立連結。');
    }

    openModal({
      title: `🔗 為「${card.title}」推薦的關聯`,
      bodyHtml: `
        <div class="muted-hint">勾選有道理的推薦，並可直接修改關聯理由後一次存入：</div>
        <div id="ai-suggestions-list" class="item-list">
          ${validSuggestions.map((s, idx) => `
            <div class="ai-suggestion-item" data-target-id="${escapeHtml(s.targetCardId)}">
              <input type="checkbox" id="sug-chk-${idx}" checked />
              <div class="ai-suggestion-body">
                <label for="sug-chk-${idx}"><strong>${escapeHtml(s.targetTitle)}</strong></label>
                <input type="text" class="sug-reason-input" value="${escapeHtml(s.reason)}" placeholder="關聯理由" />
              </div>
            </div>
          `).join('')}
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn btn-ghost" id="btn-back-card">返回卡片</button>
        <button type="button" class="btn btn-primary" id="btn-save-suggested-edges">確認批次建立關聯</button>
      `
    });

    $('btn-back-card').addEventListener('click', () => openCardModal(card.cardId));
    $('btn-save-suggested-edges').addEventListener('click', async () => {
      const selectedEdges = [];
      document.querySelectorAll('#ai-suggestions-list .ai-suggestion-item').forEach((row) => {
        const chk = row.querySelector('input[type="checkbox"]');
        if (chk && chk.checked) {
          selectedEdges.push({
            sourceCardId: card.cardId,
            targetCardId: row.dataset.targetId,
            reason: row.querySelector('.sug-reason-input').value.trim() || 'AI 推薦關聯'
          });
        }
      });

      if (selectedEdges.length === 0) {
        showToast('請至少勾選一筆關聯', 'info');
        return;
      }

      const btn = $('btn-save-suggested-edges');
      btn.disabled = true;
      btn.textContent = '寫入關聯中…';

      try {
        await apiBatchSaveEdges(selectedEdges);
        showToast(`已成功建立 ${selectedEdges.length} 條關聯 🔗`, 'success');
        openCardModal(card.cardId);
      } catch (err) {
        showToast(`建立關聯失敗：${err.message}`, 'error', 4000);
        btn.disabled = false;
        btn.textContent = '確認批次建立關聯';
      }
    });
  } catch (err) {
    openModal({
      title: '🔗 AI 幫我找關聯 — 失敗',
      bodyHtml: `<div class="status-feedback error">${escapeHtml(err.message)}</div>`,
      footerHtml: `<button type="button" class="btn btn-primary" id="btn-back-card">返回卡片</button>`
    });
    $('btn-back-card').addEventListener('click', () => openCardModal(card.cardId));
  }
}

/* ---------- AI 按鈕 3：AI 幫我排成文章大綱 ---------- */

async function openAiOutlineModal(cards, contextLabel = '多選卡片組合') {
  if (!Array.isArray(cards) || cards.length < 2) {
    showToast('請至少選取 2 張卡片來安排文章大綱', 'info');
    return;
  }

  openModal({
    title: '📝 AI 幫我排成文章大綱',
    bodyHtml: `
      <div class="loading-box">
        <div class="spinner"></div>
        <div>正在閱讀 <strong>${cards.length}</strong> 張卡片並組織寫作大綱…</div>
      </div>
    `,
    footerHtml: `<button type="button" class="btn btn-ghost" id="btn-cancel-modal">關閉</button>`
  });
  $('btn-cancel-modal').addEventListener('click', closeModal);

  const cardsPayload = cards.map((c, idx) => (
    `### 卡片 ${idx + 1}：${c.title}\n標籤：${c.tags || '無'}\n內容：\n${c.content || '（無內文）'}`
  )).join('\n\n---\n\n');

  const prompt = [
    '你是一位資深專欄作者與編輯，擅長將散落的卡片盒筆記串連成結構嚴謹、觀點鮮明的長文章。',
    `請依據以下 ${cards.length} 張卡片的內容，規劃一份可直接開始寫作的繁體中文 Markdown 文章大綱：`,
    '必須包含以下三個部分：',
    '1. **3 個建議文章標題**（分別呈現不同切角，例如洞察型、故事／問題型、實戰型）。',
    '2. **邏輯通順的段落大綱與重點摘要**（包含引言、主體論述段落與結語）。',
    '3. **明確引用標註**：在每一個段落中，用明確文字標註引用了哪幾張卡片（例如 `引用卡片：《卡片標題》`）。',
    '',
    '【素材卡片】：',
    cardsPayload
  ].join('\n');

  try {
    const markdownText = await callGemini({ prompt, expectJson: false, temperature: 0.55 });

    openModal({
      title: `📝 文章大綱（${escapeHtml(contextLabel)}）`,
      bodyHtml: `
        <div class="muted-hint">已整合 ${cards.length} 張卡片，可複製 Markdown 或直接存成一張 MOC／草稿卡片：</div>
        <div id="ai-outline-output" class="outline-box">${escapeHtml(markdownText)}</div>
      `,
      footerHtml: `
        <button type="button" class="btn btn-ghost" id="btn-cancel-modal">關閉</button>
        <button type="button" class="btn btn-secondary" id="btn-copy-outline">📋 一鍵複製 Markdown</button>
        <button type="button" class="btn btn-primary" id="btn-save-outline-card">💾 存成一張新卡片</button>
      `
    });

    $('btn-cancel-modal').addEventListener('click', closeModal);

    $('btn-copy-outline').addEventListener('click', async () => {
      const ok = await copyTextToClipboard(markdownText);
      showToast(ok ? '已複製 Markdown 大綱 📋' : '複製失敗，請手動選取複製', ok ? 'success' : 'error');
    });

    $('btn-save-outline-card').addEventListener('click', async () => {
      const btn = $('btn-save-outline-card');
      btn.disabled = true;
      btn.textContent = '儲存卡片中…';
      try {
        const defaultTitle = `文章大綱：${cards[0].title}${cards.length > 1 ? ` 等 ${cards.length} 卡` : ''}`;
        await apiSaveCard({
          title: defaultTitle,
          content: markdownText,
          tags: '文章大綱,寫作草稿',
          isMOC: true
        });
        closeModal();
        showToast('已將文章大綱存成新目錄卡！', 'success');
      } catch (err) {
        showToast(`儲存失敗：${err.message}`, 'error', 4000);
        btn.disabled = false;
        btn.textContent = '💾 存成一張新卡片';
      }
    });
  } catch (err) {
    openModal({
      title: '📝 AI 排文章大綱 — 失敗',
      bodyHtml: `<div class="status-feedback error">${escapeHtml(err.message)}</div>`,
      footerHtml: `<button type="button" class="btn btn-primary" id="btn-cancel-modal">知道了</button>`
    });
    $('btn-cancel-modal').addEventListener('click', closeModal);
  }
}

/* ============================================================================
 * 8. 分頁三：Cytoscape.js 互動知識關聯圖
 * ============================================================================ */

function getTagColorMap() {
  const map = new Map();
  const tags = getAllUniqueTags().map((t) => t.tag);
  tags.forEach((tag, idx) => {
    map.set(tag, TAG_PALETTE[idx % TAG_PALETTE.length]);
  });
  return map;
}

function getOrphanCardIds() {
  const connected = new Set();
  state.edges.forEach((e) => {
    connected.add(e.sourceCardId);
    connected.add(e.targetCardId);
  });
  return new Set(state.cards.filter((c) => !connected.has(c.cardId)).map((c) => c.cardId));
}

function renderGraphView() {
  const orphanIds = getOrphanCardIds();
  $('orphan-count-badge').textContent = String(orphanIds.size);

  $('btn-graph-color-tags').classList.toggle('active-toggle', state.graphColorByTag);
  $('btn-graph-color-tags').setAttribute('aria-pressed', String(state.graphColorByTag));

  $('btn-graph-orphans').classList.toggle('active-toggle', state.graphHighlightOrphans);
  $('btn-graph-orphans').setAttribute('aria-pressed', String(state.graphHighlightOrphans));

  $('btn-graph-toggle-reasons').classList.toggle('active-toggle', state.graphShowReasons);
  $('btn-graph-toggle-reasons').setAttribute('aria-pressed', String(state.graphShowReasons));

  const legendEl = $('graph-legend');
  const tagColorMap = getTagColorMap();
  if (state.graphColorByTag && tagColorMap.size > 0) {
    legendEl.classList.remove('hidden');
    legendEl.innerHTML = [...tagColorMap.entries()].slice(0, 12).map(([tag, color]) => `
      <span class="legend-item">
        <span class="legend-dot" style="background:${color}"></span>
        <span>#${escapeHtml(tag)}</span>
      </span>
    `).join('');
  } else {
    legendEl.classList.add('hidden');
    legendEl.innerHTML = '';
  }

  // 僅在圖譜分頁可見時才繪製，避免 0x0 畫布尺寸錯誤
  if (state.activeTab !== 'graph') return;

  const emptyEl = $('graph-empty-state');
  if (state.cards.length === 0) {
    emptyEl.classList.remove('hidden');
    if (state.cy) {
      state.cy.elements().remove();
    }
    return;
  }
  emptyEl.classList.add('hidden');

  if (typeof window.cytoscape !== 'function') {
    showToast('圖譜引擎載入中或目前離線無法讀取 Cytoscape CDN', 'error');
    return;
  }

  const isDark = state.settings.theme === 'dark';
  const cardIdSet = new Set(state.cards.map((c) => c.cardId));

  const nodes = state.cards.map((card) => {
    const tags = parseTagsArray(card.tags);
    const primaryTag = tags[0] || '';
    const isOrphan = orphanIds.has(card.cardId);

    let fillColor = card.isMOC ? '#F59E0B' : '#2563EB';
    if (state.graphColorByTag && primaryTag && tagColorMap.has(primaryTag)) {
      fillColor = tagColorMap.get(primaryTag);
    }
    if (state.graphHighlightOrphans && isOrphan) {
      fillColor = '#EF4444';
    }

    const classes = [];
    if (card.isMOC) classes.push('moc-node');
    if (state.graphHighlightOrphans) {
      classes.push(isOrphan ? 'orphan-highlight' : 'dimmed');
    }

    return {
      data: {
        id: card.cardId,
        label: card.title,
        fillColor,
        isMOC: Boolean(card.isMOC)
      },
      classes: classes.join(' ')
    };
  });

  const validEdges = state.edges
    .filter((e) => cardIdSet.has(e.sourceCardId) && cardIdSet.has(e.targetCardId))
    .map((edge) => ({
      data: {
        id: edge.edgeId,
        source: edge.sourceCardId,
        target: edge.targetCardId,
        reason: state.graphShowReasons ? (edge.reason || '') : ''
      },
      classes: state.graphHighlightOrphans ? 'dimmed' : ''
    }));

  const labelTextColor = isDark ? '#F8FAFC' : '#0F172A';
  const labelBgColor = isDark ? 'rgba(19, 28, 46, 0.92)' : 'rgba(255, 255, 255, 0.92)';
  const edgeLineColor = isDark ? '#64748B' : '#94A3B8';
  const edgeLabelBg = isDark ? '#1E293B' : '#FFFFFF';
  const edgeLabelBorder = isDark ? '#475569' : '#CBD5E1';
  const edgeLabelText = isDark ? '#E2E8F0' : '#334155';

  const styleRules = [
    {
      selector: 'node',
      style: {
        'width': 18,
        'height': 18,
        'background-color': 'data(fillColor)',
        'border-width': 2.5,
        'border-color': isDark ? '#0B1220' : '#FFFFFF',
        'label': 'data(label)',
        'font-size': 13,
        'font-weight': 700,
        'color': labelTextColor,
        'text-valign': 'bottom',
        'text-halign': 'center',
        'text-margin-y': 7,
        'text-wrap': 'wrap',
        'text-max-width': 140,
        'text-background-color': labelBgColor,
        'text-background-opacity': 0.92,
        'text-background-padding': '4px',
        'text-background-shape': 'roundrectangle',
        'z-index': 10
      }
    },
    {
      selector: 'node.moc-node',
      style: {
        'shape': 'diamond',
        'width': 26,
        'height': 26,
        'border-width': 3.5,
        'border-color': '#F59E0B',
        'font-size': 14,
        'z-index': 20
      }
    },
    {
      selector: 'node.orphan-highlight',
      style: {
        'width': 24,
        'height': 24,
        'border-width': 4,
        'border-color': '#FCA5A5',
        'z-index': 30
      }
    },
    {
      selector: 'node.dimmed',
      style: {
        'opacity': 0.22
      }
    },
    {
      selector: 'edge',
      style: {
        'width': 2,
        'curve-style': 'bezier',
        'control-point-step-size': 48,
        'line-color': edgeLineColor,
        'target-arrow-color': edgeLineColor,
        'target-arrow-shape': 'triangle',
        'arrow-scale': 0.85,
        'label': 'data(reason)',
        'font-size': 10.5,
        'font-weight': 600,
        'color': edgeLabelText,
        'text-rotation': 'none',
        'text-wrap': 'wrap',
        'text-max-width': 115,
        'text-background-color': edgeLabelBg,
        'text-background-opacity': 1,
        'text-background-padding': '3px',
        'text-background-shape': 'roundrectangle',
        'text-border-color': edgeLabelBorder,
        'text-border-width': 1,
        'text-border-opacity': 0.9
      }
    },
    {
      selector: 'edge[reason = ""]',
      style: {
        'text-background-opacity': 0,
        'text-border-width': 0
      }
    },
    {
      selector: 'edge.dimmed',
      style: {
        'opacity': 0.16
      }
    }
  ];

  if (!state.cy) {
    state.cy = window.cytoscape({
      container: $('cy-container'),
      elements: [...nodes, ...validEdges],
      style: styleRules,
      wheelSensitivity: 0.25,
      minZoom: 0.25,
      maxZoom: 2.8
    });

    state.cy.on('tap', 'node', (evt) => {
      const cardId = evt.target.id();
      showGraphNodePopup(cardId);
    });

    state.cy.on('tap', (evt) => {
      if (evt.target === state.cy) {
        hideGraphNodePopup();
      }
    });
  } else {
    state.cy.style(styleRules);
    state.cy.elements().remove();
    state.cy.add([...nodes, ...validEdges]);
  }

  state.cy.resize();
  runGraphLayout();
}

function runGraphLayout() {
  if (!state.cy || state.cy.nodes().length === 0) return;
  const layout = state.cy.layout({
    name: 'cose',
    animate: true,
    animationDuration: 420,
    fit: true,
    padding: 46,
    nodeRepulsion: 18000,
    idealEdgeLength: 165,
    edgeElasticity: 90,
    nestingFactor: 1.2,
    gravity: 0.35,
    numIter: 800
  });
  layout.run();
}

function showGraphNodePopup(cardId) {
  const card = state.cards.find((c) => c.cardId === cardId);
  if (!card) return;
  state.selectedGraphCardId = cardId;

  const tags = parseTagsArray(card.tags);
  const { total } = getCardEdges(cardId);

  $('popup-node-badges').innerHTML = [
    card.isMOC ? '<span class="moc-badge">MOC 目錄</span>' : '',
    ...tags.slice(0, 3).map((t) => `<span class="tag-pill">#${escapeHtml(t)}</span>`)
  ].join('');
  $('popup-node-title').textContent = card.title;
  $('popup-node-excerpt').textContent = (card.content || '').trim() || '（無內文）';
  $('popup-node-links').textContent = `🔗 已連結 ${total} 張卡片`;
  $('graph-node-popup').classList.remove('hidden');
}

function hideGraphNodePopup() {
  state.selectedGraphCardId = '';
  $('graph-node-popup').classList.add('hidden');
}

/* ============================================================================
 * 9. 分頁四：設定頁 ＋ 匯出匯入 JSON 備份
 * ============================================================================ */

function renderSettingsView() {
  $('setting-gas-url').value = state.settings.gasUrl || '';
  $('setting-gemini-key').value = state.settings.geminiApiKey || '';

  const modelSelect = $('setting-gemini-model');
  const modelValue = normalizeGeminiModel(state.settings.geminiModel);
  if ([...modelSelect.options].some((opt) => opt.value === modelValue)) {
    modelSelect.value = modelValue;
  } else {
    modelSelect.value = DEFAULT_GEMINI_MODEL;
  }

  $('setting-custom-model').value = state.settings.customGeminiModel || '';
  $('active-model-badge').textContent = getActiveGeminiModel();

  const pendingCount = state.fleetingNotes.filter((n) => n.status !== 'processed').length;
  $('settings-stats').innerHTML = `
    <div class="stat-box">
      <div class="stat-value">${state.fleetingNotes.length}</div>
      <div class="stat-label">閃念（${pendingCount} 待辦）</div>
    </div>
    <div class="stat-box">
      <div class="stat-value">${state.cards.length}</div>
      <div class="stat-label">正式卡片</div>
    </div>
    <div class="stat-box">
      <div class="stat-value">${state.edges.length}</div>
      <div class="stat-label">知識關聯</div>
    </div>
  `;
}

function saveSettingsFromForm() {
  state.settings.gasUrl = $('setting-gas-url').value.trim();
  state.settings.geminiApiKey = $('setting-gemini-key').value.trim();
  state.settings.geminiModel = $('setting-gemini-model').value;
  state.settings.customGeminiModel = $('setting-custom-model').value.trim();
  saveSettingsToStorage();

  $('active-model-badge').textContent = getActiveGeminiModel();
  refreshBannerAndSyncUi();
  showToast('設定已儲存於本機瀏覽器', 'success');
}

function exportJsonBackup() {
  const backup = {
    app: 'Zettelkasten-PWA',
    exportedAt: formatNow(),
    fleetingNotes: state.fleetingNotes,
    cards: state.cards,
    edges: state.edges
  };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const dateTag = formatNow().slice(0, 10);
  a.href = url;
  a.download = `zettelkasten-backup-${dateTag}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast('已匯出完整 JSON 備份（不含 API Key）', 'success');
}

function handleImportJsonFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result || ''));
      if (!parsed || !Array.isArray(parsed.cards) || !Array.isArray(parsed.fleetingNotes)) {
        throw new Error('JSON 檔案缺少 fleetingNotes 或 cards 陣列');
      }
      state.fleetingNotes = parsed.fleetingNotes;
      state.cards = parsed.cards;
      state.edges = Array.isArray(parsed.edges) ? parsed.edges : [];
      state.syncedAt = parsed.exportedAt || formatNow();
      saveCacheToStorage();
      renderAllViews();
      showToast(`已匯入 ${state.cards.length} 張卡片與 ${state.fleetingNotes.length} 則閃念`, 'success');
    } catch (err) {
      showToast(`匯入失敗：${err.message}`, 'error', 4000);
    }
  };
  reader.readAsText(file, 'utf-8');
}

/* ============================================================================
 * 10. 導覽切換與事件綁定
 * ============================================================================ */

function switchTab(tabName) {
  if (!TAB_TITLES[tabName]) return;
  state.activeTab = tabName;
  $('header-title').textContent = TAB_TITLES[tabName];

  document.querySelectorAll('.tab-view').forEach((sec) => {
    const match = sec.dataset.tab === tabName;
    sec.hidden = !match;
    sec.classList.toggle('active', match);
  });

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.nav === tabName);
  });

  if (tabName === 'graph') {
    requestAnimationFrame(() => renderGraphView());
  } else if (tabName === 'settings') {
    renderSettingsView();
  }
}

function renderAllViews() {
  renderFleetingView();
  renderCardsView();
  if (state.activeTab === 'graph') {
    renderGraphView();
  } else {
    $('orphan-count-badge').textContent = String(getOrphanCardIds().size);
  }
  if (state.activeTab === 'settings') {
    renderSettingsView();
  }
}

function bindEvents() {
  // 底部導覽切換
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.nav));
  });

  // 頂部同步與橫幅
  $('btn-manual-sync').addEventListener('click', () => syncAllData({ silent: false }));
  $('btn-go-settings').addEventListener('click', () => switchTab('settings'));
  $('btn-dismiss-banner').addEventListener('click', () => {
    sessionStorage.setItem(STORAGE_KEYS.BANNER_DISMISSED, '1');
    $('local-mode-banner').classList.add('hidden');
  });

  // 分頁一：閃念輸入與語音
  $('btn-voice-capture').addEventListener('click', toggleVoiceCapture);
  $('btn-save-fleeting').addEventListener('click', handleSaveNewFleetingNote);
  $('auto-save-voice').checked = Boolean(state.settings.autoSaveVoice);
  $('auto-save-voice').addEventListener('change', (e) => {
    state.settings.autoSaveVoice = e.target.checked;
    saveSettingsToStorage();
  });

  document.querySelectorAll('[data-note-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.noteFilter = btn.dataset.noteFilter;
      renderFleetingView();
    });
  });

  $('fleeting-list').addEventListener('click', async (e) => {
    const actionBtn = e.target.closest('[data-note-action]');
    if (!actionBtn) return;
    const cardEl = actionBtn.closest('[data-note-id]');
    if (!cardEl) return;
    const noteId = cardEl.dataset.noteId;
    const note = state.fleetingNotes.find((n) => n.noteId === noteId);
    if (!note) return;

    const action = actionBtn.dataset.noteAction;
    if (action === 'edit') {
      openEditNoteModal(note);
    } else if (action === 'toggle-status') {
      const nextStatus = note.status === 'processed' ? 'pending' : 'processed';
      actionBtn.disabled = true;
      try {
        await apiSaveFleetingNote({ noteId: note.noteId, content: note.content, status: nextStatus });
        showToast(nextStatus === 'processed' ? '已標記為已處理' : '已恢復為待處理', 'success');
      } catch (err) {
        showToast(`更新失敗：${err.message}`, 'error');
        actionBtn.disabled = false;
      }
    } else if (action === 'delete') {
      if (!window.confirm('確定要刪除這則閃念筆記嗎？')) return;
      actionBtn.disabled = true;
      try {
        await apiDeleteFleetingNote(noteId);
        showToast('已刪除閃念', 'success');
      } catch (err) {
        showToast(`刪除失敗：${err.message}`, 'error');
        actionBtn.disabled = false;
      }
    } else if (action === 'ai-split') {
      openAiSplitModal(note);
    }
  });

  // 分頁二：正式卡片庫
  $('card-search-input').addEventListener('input', (e) => {
    state.cardSearch = e.target.value;
    renderCardsView();
  });
  $('btn-clear-search').addEventListener('click', () => {
    state.cardSearch = '';
    $('card-search-input').value = '';
    renderCardsView();
  });
  $('toggle-moc-only').addEventListener('change', (e) => {
    state.mocOnly = e.target.checked;
    renderCardsView();
  });
  $('btn-new-card').addEventListener('click', () => openCardModal(null));
  $('btn-toggle-multiselect').addEventListener('click', () => {
    state.multiselectMode = !state.multiselectMode;
    if (!state.multiselectMode) {
      state.selectedCardIds.clear();
    }
    renderCardsView();
  });
  $('btn-clear-selection').addEventListener('click', () => {
    state.selectedCardIds.clear();
    renderCardsView();
  });
  $('btn-ai-outline').addEventListener('click', () => {
    const selectedCards = state.cards.filter((c) => state.selectedCardIds.has(c.cardId));
    openAiOutlineModal(selectedCards, `已選 ${selectedCards.length} 張卡片`);
  });

  $('card-tag-filters').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-tag-filter]');
    if (!chip) return;
    state.cardTagFilter = chip.dataset.tagFilter;
    renderCardsView();
  });

  $('cards-list').addEventListener('click', (e) => {
    const cardEl = e.target.closest('[data-card-id]');
    if (!cardEl) return;
    const cardId = cardEl.dataset.cardId;

    if (state.multiselectMode) {
      if (state.selectedCardIds.has(cardId)) {
        state.selectedCardIds.delete(cardId);
      } else {
        state.selectedCardIds.add(cardId);
      }
      renderCardsView();
      return;
    }

    openCardModal(cardId);
  });

  // 分頁三：圖譜控制
  $('btn-graph-color-tags').addEventListener('click', () => {
    state.graphColorByTag = !state.graphColorByTag;
    renderGraphView();
  });
  $('btn-graph-orphans').addEventListener('click', () => {
    state.graphHighlightOrphans = !state.graphHighlightOrphans;
    renderGraphView();
  });
  $('btn-graph-toggle-reasons').addEventListener('click', () => {
    state.graphShowReasons = !state.graphShowReasons;
    renderGraphView();
  });
  $('btn-graph-fit').addEventListener('click', () => {
    runGraphLayout();
  });
  $('btn-close-node-popup').addEventListener('click', hideGraphNodePopup);
  $('btn-popup-open-card').addEventListener('click', () => {
    if (state.selectedGraphCardId) {
      const id = state.selectedGraphCardId;
      hideGraphNodePopup();
      openCardModal(id);
    }
  });

  // 分頁四：設定頁
  $('btn-toggle-key-vis').addEventListener('click', () => {
    const input = $('setting-gemini-key');
    input.type = input.type === 'password' ? 'text' : 'password';
  });

  const updateActiveModelPreview = () => {
    const custom = $('setting-custom-model').value.trim();
    const sel = $('setting-gemini-model').value;
    $('active-model-badge').textContent = custom || sel;
  };
  $('setting-gemini-model').addEventListener('change', updateActiveModelPreview);
  $('setting-custom-model').addEventListener('input', updateActiveModelPreview);

  $('btn-save-settings').addEventListener('click', saveSettingsFromForm);

  $('btn-test-sync').addEventListener('click', async () => {
    saveSettingsFromForm();
    const resultEl = $('sync-test-result');
    resultEl.classList.remove('hidden', 'success', 'error');

    if (!hasGasUrl()) {
      resultEl.classList.add('error');
      resultEl.textContent = '請先填入有效的 GAS Web App URL（需以 /exec 結尾）。';
      return;
    }

    resultEl.textContent = '正在連線至 Google Apps Script…';
    const ok = await syncAllData({ silent: true });
    if (ok) {
      resultEl.classList.add('success');
      resultEl.textContent = `連線成功！已同步 ${state.fleetingNotes.length} 則閃念、${state.cards.length} 張卡片、${state.edges.length} 條關聯（${state.syncedAt}）。`;
    } else {
      resultEl.classList.add('error');
      resultEl.textContent = '連線失敗，請確認 Web App 部署權限是否為「所有人」，且網址以 /exec 結尾。';
    }
  });

  document.querySelectorAll('.theme-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      applyTheme(btn.dataset.themeChoice);
      saveSettingsToStorage();
      if (state.activeTab === 'graph') {
        renderGraphView();
      }
    });
  });

  $('btn-export-json').addEventListener('click', exportJsonBackup);
  $('btn-import-json').addEventListener('click', () => $('import-file-input').click());
  $('import-file-input').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    handleImportJsonFile(file);
    e.target.value = '';
  });

  $('btn-clear-cache').addEventListener('click', () => {
    if (!window.confirm('確定要清除本機快取的筆記資料嗎？（已儲存在 Google 試算表的資料與 API 設定不會被刪除）')) {
      return;
    }
    localStorage.removeItem(STORAGE_KEYS.CACHE);
    state.fleetingNotes = [];
    state.cards = [];
    state.edges = [];
    state.syncedAt = '';
    renderAllViews();
    refreshBannerAndSyncUi();
    showToast('已清除本機快取', 'info');
  });

  // 共用彈窗點關閉鈕、背景或按 ESC 關閉
  $('btn-modal-close').addEventListener('click', closeModal);
  $('modal-backdrop').addEventListener('click', (e) => {
    if (e.target === $('modal-backdrop')) {
      closeModal();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('modal-backdrop').classList.contains('hidden')) {
      closeModal();
    }
  });
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
    return;
  }
  navigator.serviceWorker.register('./sw.js').catch(() => {
    // 靜默忽略 SW 註冊錯誤（例如部分沙盒環境）
  });
}

/* ============================================================================
 * 11. 應用程式啟動進入點
 * ============================================================================ */

function bootstrap() {
  loadSettings();
  applyTheme(state.settings.theme);
  loadCacheFromStorage();

  initVoiceRecognition();
  bindEvents();

  // Stale-While-Revalidate：優先以本地快取瞬間渲染
  renderAllViews();
  refreshBannerAndSyncUi();
  registerServiceWorker();

  // 背景向 GAS 同步最新資料
  if (hasGasUrl()) {
    syncAllData({ silent: true });
  }
}

document.addEventListener('DOMContentLoaded', bootstrap);
