/**
 * HTMLE - Browser-based HTML editor
 * Add <script src="htmle.js"></script> to any HTML page and edit it visually.
 *
 * Flowing-document mode: the document opens in clean READ mode by default; the
 * editor surfaces (selection bubble, slash menu, block handle) only materialize
 * once the user explicitly enters edit mode.
 */
(function () {
  'use strict';

  const CONFIG = {
    // Elements that become directly editable in a flowing document.
    editableSelector:
      'p, h1, h2, h3, h4, h5, h6, li, blockquote, td, th, figcaption, [data-editable]',
    // Block-level elements that get a hover handle (insert / turn-into / delete).
    blockSelector: 'p, h1, h2, h3, h4, h5, h6, blockquote, pre, li',
    autoSaveDelay: 1000,
    dbName: 'htmle-db',
    storeName: 'files',
    handleKey: 'current-file-handle',
    backupKey: 'htmle-backup-' + location.pathname,
  };

  const state = {
    fileHandle: null,
    fileLastModified: 0,
    isEditing: false, // start in read mode; recipients just read.
    handleRestored: false,
    backupChecked: false,
    isTyping: false,
    pointerDown: false,
    saveTimer: null,
    watchTimer: null,
    syncPending: false,
    appBar: null,
    statusEl: null,
    editToggle: null,
    bubble: null,
    bubbleVisible: false,
    slashMenu: null,
    slashTarget: null,
    slashQuery: '',
    slashIndex: 0,
    blockHandle: null,
    blockHandleTarget: null,
    blockMenu: null,
    blockMenuTarget: null,
    hideHandleTimer: null,
  };

  const slashCommands = [
    { id: 'paragraph', label: 'Paragraph', icon: '¶' },
    { id: 'h1', label: 'Heading 1', icon: 'H1' },
    { id: 'h2', label: 'Heading 2', icon: 'H2' },
    { id: 'h3', label: 'Heading 3', icon: 'H3' },
    { id: 'ul', label: 'Bullet list', icon: '•' },
    { id: 'ol', label: 'Numbered list', icon: '1.' },
    { id: 'blockquote', label: 'Quote', icon: '"' },
    { id: 'code', label: 'Code block', icon: '</>' },
    { id: 'hr', label: 'Divider', icon: '—' },
    { id: 'image', label: 'Image', icon: '🖼' },
  ];

  // Block-level operations offered by the grip context menu.
  const blockTurnInto = [
    { id: 'paragraph', label: '텍스트', icon: '¶' },
    { id: 'h1', label: '제목 1', icon: 'H1' },
    { id: 'h2', label: '제목 2', icon: 'H2' },
    { id: 'h3', label: '제목 3', icon: 'H3' },
    { id: 'ul', label: '글머리 목록', icon: '•' },
    { id: 'ol', label: '번호 목록', icon: '1.' },
    { id: 'blockquote', label: '인용', icon: '"' },
    { id: 'code', label: '코드', icon: '</>' },
  ];

  // The <script> element that loaded this engine, captured during synchronous
  // execution. Used to inline the engine into saved files (self-bundling) so a
  // saved .html keeps working when moved away from htmle.js.
  const selfScript = document.currentScript;
  let engineSource = null;

  /* ---------- Utilities ---------- */

  function debounce(fn, ms) {
    let t;
    return function (...args) {
      clearTimeout(t);
      t = setTimeout(() => fn.apply(this, args), ms);
    };
  }

  function throttle(fn, ms) {
    let last = 0;
    return function (...args) {
      const now = Date.now();
      if (now - last >= ms) {
        last = now;
        fn.apply(this, args);
      }
    };
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function isUi(el) {
    return el && el.nodeType === Node.ELEMENT_NODE && el.closest('.htmle-ui');
  }

  function isEditable(el) {
    return el && el.isContentEditable && !isUi(el);
  }

  function getActiveEditable() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    let node = sel.getRangeAt(0).commonAncestorContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
    if (!node || isUi(node)) return null;
    return node.closest(CONFIG.editableSelector);
  }

  function setCaret(el, offset) {
    const range = document.createRange();
    const sel = window.getSelection();
    if (el.childNodes.length === 0) {
      range.setStart(el, 0);
    } else {
      const node = el.childNodes[0];
      range.setStart(node, Math.min(offset, (node.textContent || '').length));
    }
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  // Bounding rect of the current selection/caret, or null if not resolvable.
  function selectionRect() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const r = sel.getRangeAt(0).getBoundingClientRect();
    if (r.width || r.height || r.top || r.left) return r;
    return null;
  }

  /* ---------- IndexedDB helpers ---------- */

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(CONFIG.dbName, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(CONFIG.storeName);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function storeFileHandle(handle) {
    try {
      const db = await openDb();
      const tx = db.transaction(CONFIG.storeName, 'readwrite');
      tx.objectStore(CONFIG.storeName).put(handle, CONFIG.handleKey);
      state.fileHandle = handle;
      const file = await handle.getFile();
      state.fileLastModified = file.lastModified;
      updateStatus('ready', '파일 연결됨: ' + handle.name);
      startFileWatcher();
    } catch (e) {
      console.warn('HTMLE: could not store file handle', e);
    }
  }

  // Restore a previously connected handle. Called from a user gesture
  // (enterEdit), so requestPermission is allowed to prompt.
  async function restoreFileHandle() {
    if (state.handleRestored) return;
    state.handleRestored = true;
    if (!('showOpenFilePicker' in window)) return;
    try {
      const db = await openDb();
      const tx = db.transaction(CONFIG.storeName, 'readonly');
      const handle = await new Promise((resolve, reject) => {
        const r = tx.objectStore(CONFIG.storeName).get(CONFIG.handleKey);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      if (!handle) return;
      let perm = await handle.queryPermission({ mode: 'readwrite' });
      if (perm === 'prompt') {
        perm = await handle.requestPermission({ mode: 'readwrite' });
      }
      if (perm === 'granted') {
        state.fileHandle = handle;
        const file = await handle.getFile();
        state.fileLastModified = file.lastModified;
        updateStatus('ready', '파일 연결됨: ' + handle.name);
        startFileWatcher();
      }
    } catch (e) {
      console.warn('HTMLE: could not restore file handle', e);
    }
  }

  /* ---------- Serialization ---------- */

  // Produce a clean copy of the document: editor UI, injected styles,
  // contenteditable attributes and edit-mode padding are all removed so the
  // saved .html opens as a pristine read-only document. The inline editor
  // <script> reference is intentionally left intact so the file stays editable.
  //
  // Works on a *clone* of <html> and never mutates the live DOM, so it is safe
  // to call mid-typing (stripping contenteditable on the live focused element
  // would otherwise drop the caret and break further input).
  function buildCleanClone() {
    const clone = document.documentElement.cloneNode(true);
    clone.querySelectorAll('.htmle-ui').forEach((el) => el.remove());
    const styleEl = clone.querySelector('#htmle-styles');
    if (styleEl) styleEl.remove();
    clone.querySelectorAll('[contenteditable]').forEach((el) =>
      el.removeAttribute('contenteditable')
    );
    const body = clone.querySelector('body');
    if (body) body.classList.remove('htmle-body-pad');
    return clone;
  }

  // Sync, keeps the external <script src="htmle.js"> reference. Used for the
  // localStorage backup (cheap; no network).
  function serializeDocument() {
    return '<!DOCTYPE html>\n' + buildCleanClone().outerHTML;
  }

  // Fetch (once) and cache the engine's own source so it can be inlined.
  async function getEngineSource() {
    if (engineSource !== null) return engineSource;
    try {
      if (selfScript && selfScript.src) {
        const res = await fetch(selfScript.src);
        engineSource = await res.text();
      } else if (selfScript && selfScript.textContent) {
        engineSource = selfScript.textContent; // already inlined.
      }
    } catch (e) {
      console.warn('HTMLE: could not load engine source for self-bundling', e);
    }
    return engineSource;
  }

  // Prevent a literal </script> inside the source from terminating the inlined
  // script tag. (Harmless no-op for the current engine, which has none.)
  function escapeScript(src) {
    return src.replace(/<\/(script)/gi, '<\\/$1');
  }

  // Async, produces a SELF-CONTAINED .html: the external engine <script src> is
  // replaced with an inline copy so the saved file stays editable anywhere.
  // Falls back to the external-reference version if the source can't be fetched
  // (e.g. file:// where fetch is blocked).
  async function serializeSelfContained() {
    const clone = buildCleanClone();
    const source = await getEngineSource();
    if (source && selfScript && selfScript.src) {
      const scripts = [...clone.querySelectorAll('script[src]')];
      const target =
        scripts.find((s) => s.src === selfScript.src) ||
        scripts.find((s) => /htmle\.js(\?|#|$)/.test(s.getAttribute('src') || ''));
      const inline = document.createElement('script');
      inline.textContent = escapeScript(source);
      if (target) target.replaceWith(inline);
      else (clone.querySelector('body') || clone).appendChild(inline);
    }
    return '<!DOCTYPE html>\n' + clone.outerHTML;
  }

  /* ---------- File sync watcher ---------- */

  function startFileWatcher() {
    if (state.watchTimer) clearInterval(state.watchTimer);
    state.watchTimer = setInterval(checkFileChange, 3000);
  }

  async function checkFileChange() {
    if (!state.fileHandle) return;
    if (state.isTyping) {
      state.syncPending = true;
      return;
    }
    try {
      const file = await state.fileHandle.getFile();
      if (file.lastModified !== state.fileLastModified) {
        state.fileLastModified = file.lastModified;
        syncFromFile(file);
      }
    } catch (e) {
      console.warn('HTMLE: file watch failed', e);
    }
  }

  function syncFromFile() {
    try {
      sessionStorage.setItem('htmle-synced-at', Date.now().toString());
    } catch (e) {}
    location.reload();
  }

  /* ---------- Saving ---------- */

  async function requestFileHandle() {
    if (!('showOpenFilePicker' in window)) {
      updateStatus('warning', '이 브라우저는 직접 저장을 지원하지 않아 수정본을 다운로드합니다.');
      await downloadFallback();
      return;
    }
    try {
      const [handle] = await window.showOpenFilePicker({
        types: [
          {
            description: 'HTML Files',
            accept: { 'text/html': ['.html', '.htm'] },
          },
        ],
      });
      await storeFileHandle(handle);
      await writeToHandle();
    } catch (e) {
      if (e.name !== 'AbortError') {
        console.error('HTMLE: file picker error', e);
        updateStatus('error', '파일 연결 실패');
      }
    }
  }

  // Overwrite the connected original file with a self-contained copy.
  // Requires state.fileHandle. After writing, fileLastModified is refreshed so
  // the external-change watcher does NOT treat our own write as a remote edit
  // and reload the page (which would interrupt editing).
  async function writeToHandle() {
    const html = await serializeSelfContained();
    const writable = await state.fileHandle.createWritable();
    await writable.write(html);
    await writable.close();
    try {
      const file = await state.fileHandle.getFile();
      state.fileLastModified = file.lastModified;
    } catch (e) {}
    updateStatus('saved', '저장됨 ' + new Date().toLocaleTimeString());
    clearBackup();
  }

  // Explicit save (button / Cmd+S). Connects to the original on first use so it
  // can overwrite it; downloads a self-contained copy on browsers without the
  // File System Access API.
  async function saveNow() {
    if (state.fileHandle) {
      try {
        await writeToHandle();
      } catch (e) {
        console.error('HTMLE: save failed', e);
        backupToLocalStorage();
        updateStatus('error', '저장 실패. localStorage에 백업됨.');
      }
      return;
    }
    if ('showOpenFilePicker' in window) {
      await requestFileHandle(); // pick the original, then write to it.
    } else {
      await downloadFallback();
    }
  }

  // Auto-save: silent and debounced. Only writes when a file is already
  // connected; never opens a picker (that would interrupt typing).
  const scheduleAutoSave = debounce(() => {
    if (state.fileHandle) {
      writeToHandle().catch((e) => {
        console.error('HTMLE: autosave failed', e);
        backupToLocalStorage();
        updateStatus('error', '저장 실패. localStorage에 백업됨.');
      });
    } else {
      backupToLocalStorage();
      updateStatus('warning', '미연결 — 편집 내용은 임시 백업 중. 저장하려면 💾');
    }
  }, CONFIG.autoSaveDelay);

  // Debounced localStorage backup so we do not serialize on every keystroke.
  const scheduleBackup = debounce(() => {
    backupToLocalStorage();
  }, 1500);

  async function downloadFallback() {
    const html = await serializeSelfContained();
    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = (document.title || 'edited') + '.html';
    a.click();
    URL.revokeObjectURL(url);
    updateStatus('saved', '수정본을 다운로드했습니다.');
  }

  function backupToLocalStorage() {
    try {
      localStorage.setItem(CONFIG.backupKey, serializeDocument());
    } catch (e) {
      console.warn('HTMLE: localStorage backup failed', e);
    }
  }

  function clearBackup() {
    try {
      localStorage.removeItem(CONFIG.backupKey);
    } catch (e) {}
  }

  /* ---------- Status ---------- */

  function updateStatus(type, message) {
    if (!state.statusEl) return;
    state.statusEl.textContent = message;
    state.statusEl.className = 'htmle-status htmle-status-' + type;
  }

  /* ---------- Styles ---------- */

  function injectStyles() {
    if (document.getElementById('htmle-styles')) return;
    const style = document.createElement('style');
    style.id = 'htmle-styles';
    style.textContent = `
      .htmle-ui {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        box-sizing: border-box;
      }
      .htmle-ui button { font-family: inherit; }

      /* Slim app bar (edit mode only) */
      .htmle-appbar {
        position: fixed; top: 0; left: 0; right: 0;
        z-index: 2147483600;
        display: none; align-items: center; gap: 8px;
        padding: 7px 12px;
        background: #ffffff;
        border-bottom: 1px solid #e5e7eb;
        box-shadow: 0 1px 6px rgba(0,0,0,0.05);
        font-size: 13px;
      }
      .htmle-appbar.visible { display: flex; }
      .htmle-appbar .htmle-brand { font-weight: 700; color: #111827; letter-spacing: .02em; }
      .htmle-appbar .htmle-spacer { flex: 1; }
      .htmle-appbar button {
        background: #f3f4f6; border: 1px solid #d1d5db; border-radius: 6px;
        padding: 5px 10px; cursor: pointer; line-height: 1; color: #374151;
      }
      .htmle-appbar button:hover { background: #e5e7eb; }
      .htmle-body-pad { padding-top: 48px !important; }

      .htmle-status { font-size: 12px; padding: 4px 8px; border-radius: 4px; white-space: nowrap; }
      .htmle-status-ready { background: #d1fae5; color: #065f46; }
      .htmle-status-saved { background: #dbeafe; color: #1e40af; }
      .htmle-status-warning { background: #fef3c7; color: #92400e; }
      .htmle-status-error { background: #fee2e2; color: #991b1b; }

      /* Floating edit toggle (read mode) */
      .htmle-edit-toggle {
        position: fixed; right: 18px; bottom: 18px;
        z-index: 2147483600;
        display: inline-flex; align-items: center; gap: 6px;
        padding: 9px 14px;
        background: #111827; color: #fff;
        border: none; border-radius: 999px;
        box-shadow: 0 4px 14px rgba(0,0,0,0.22);
        cursor: pointer; font-size: 13px; font-weight: 600;
      }
      .htmle-edit-toggle:hover { background: #1f2937; }

      /* Editable affordances */
      [contenteditable="true"]:hover { outline: 1px dashed #93c5fd; outline-offset: 2px; }
      [contenteditable="true"]:focus { outline: 2px solid #3b82f6; outline-offset: 2px; }

      /* Selection bubble */
      .htmle-bubble {
        position: absolute; z-index: 2147483640;
        display: none; align-items: center; gap: 2px;
        padding: 4px; background: #1f2937; border-radius: 8px;
        box-shadow: 0 6px 20px rgba(0,0,0,0.25);
      }
      .htmle-bubble button {
        background: transparent; border: none; color: #e5e7eb;
        min-width: 30px; height: 30px; padding: 0 7px;
        border-radius: 5px; cursor: pointer; font-size: 13px; line-height: 1;
      }
      .htmle-bubble button:hover { background: #374151; }
      .htmle-bubble button.active { background: #3b82f6; color: #fff; }
      .htmle-bubble .htmle-sep { width: 1px; height: 18px; background: #4b5563; margin: 0 3px; }

      /* Slash menu */
      .htmle-slash-menu {
        position: absolute; z-index: 2147483630;
        background: #fff; border: 1px solid #e5e7eb; border-radius: 8px;
        box-shadow: 0 10px 25px rgba(0,0,0,0.12);
        padding: 6px 0; min-width: 200px; max-height: 320px; overflow-y: auto;
        display: none;
      }
      .htmle-slash-item, .htmle-block-item {
        display: flex; align-items: center; gap: 10px;
        padding: 8px 14px; cursor: pointer; font-size: 14px; color: #374151;
      }
      .htmle-slash-item:hover, .htmle-slash-item.active,
      .htmle-block-item:hover, .htmle-block-item.active { background: #eff6ff; }
      .htmle-slash-icon, .htmle-block-icon {
        width: 24px; text-align: center; font-weight: 700; color: #6b7280; font-size: 12px;
      }

      /* Block hover handle (left gutter) */
      .htmle-block-handle {
        position: absolute; z-index: 2147483620;
        display: none; gap: 1px;
      }
      .htmle-block-handle button {
        background: transparent; border: none; color: #9ca3af;
        width: 22px; height: 24px; padding: 0; border-radius: 4px;
        cursor: pointer; font-size: 15px; line-height: 1;
      }
      .htmle-block-handle button:hover { background: #f3f4f6; color: #374151; }
      .htmle-block-grip { cursor: grab; font-size: 13px; letter-spacing: -2px; }

      /* Block context menu */
      .htmle-block-menu {
        position: absolute; z-index: 2147483645;
        background: #fff; border: 1px solid #e5e7eb; border-radius: 8px;
        box-shadow: 0 10px 25px rgba(0,0,0,0.14);
        padding: 6px 0; min-width: 170px; display: none;
      }
      .htmle-block-menu .htmle-menu-label {
        padding: 6px 14px 2px; font-size: 11px; color: #9ca3af; text-transform: uppercase; letter-spacing: .04em;
      }
      .htmle-block-menu .htmle-menu-sep { height: 1px; background: #f0f0f0; margin: 5px 0; }
      .htmle-block-item.danger { color: #b91c1c; }
      .htmle-block-item.danger:hover { background: #fef2f2; }
    `;
    document.head.appendChild(style);
  }

  /* ---------- App bar + edit toggle ---------- */

  function createAppBar() {
    const bar = document.createElement('div');
    bar.id = 'htmle-appbar';
    bar.className = 'htmle-ui htmle-appbar';
    bar.innerHTML = `
      <span class="htmle-brand">HTMLE</span>
      <span class="htmle-spacer"></span>
      <button id="htmle-connect" title="원본 파일 연결">🔗 파일 연결</button>
      <button id="htmle-save" title="지금 저장">💾 저장</button>
      <span id="htmle-status" class="htmle-status htmle-status-warning">파일 미연결</span>
      <button id="htmle-preview" title="읽기 모드로 전환">👁 미리보기</button>
    `;
    document.body.appendChild(bar);
    state.appBar = bar;
    state.statusEl = bar.querySelector('#htmle-status');
    bar.querySelector('#htmle-connect').addEventListener('click', requestFileHandle);
    bar.querySelector('#htmle-save').addEventListener('click', saveNow);
    bar.querySelector('#htmle-preview').addEventListener('click', exitEdit);
  }

  function createEditToggle() {
    const btn = document.createElement('button');
    btn.id = 'htmle-edit-toggle';
    btn.className = 'htmle-ui htmle-edit-toggle';
    btn.textContent = '✏️ 편집';
    btn.addEventListener('click', enterEdit);
    document.body.appendChild(btn);
    state.editToggle = btn;
  }

  /* ---------- Selection bubble ---------- */

  function createBubbleToolbar() {
    const b = document.createElement('div');
    b.id = 'htmle-bubble';
    b.className = 'htmle-ui htmle-bubble';
    b.innerHTML = `
      <button data-cmd="bold" title="굵게"><b>B</b></button>
      <button data-cmd="italic" title="기울임"><i>I</i></button>
      <button data-cmd="underline" title="밑줄"><u>U</u></button>
      <button data-cmd="strikeThrough" title="취소선"><s>S</s></button>
      <span class="htmle-sep"></span>
      <button data-block="H1" title="제목 1">H1</button>
      <button data-block="H2" title="제목 2">H2</button>
      <button data-block="H3" title="제목 3">H3</button>
      <button data-block="P" title="본문">¶</button>
      <span class="htmle-sep"></span>
      <button data-cmd="insertUnorderedList" title="글머리 목록">•</button>
      <button data-cmd="insertOrderedList" title="번호 목록">1.</button>
      <span class="htmle-sep"></span>
      <button id="htmle-bubble-link" title="링크">🔗</button>
      <button data-cmd="removeFormat" title="서식 지우기">⌫</button>
    `;
    // Keep the selection alive when a button is pressed.
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.querySelectorAll('button[data-cmd]').forEach((btn) => {
      btn.addEventListener('click', () => {
        exec(btn.dataset.cmd);
        updateFormatState();
        positionBubble();
      });
    });
    b.querySelectorAll('button[data-block]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setBlock(btn.dataset.block);
        updateFormatState();
        positionBubble();
      });
    });
    b.querySelector('#htmle-bubble-link').addEventListener('click', insertLink);
    document.body.appendChild(b);
    state.bubble = b;
  }

  function evaluateBubble() {
    if (!state.isEditing || state.pointerDown) {
      hideBubble();
      return;
    }
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed || !sel.toString().trim()) {
      hideBubble();
      return;
    }
    if (!getActiveEditable()) {
      hideBubble();
      return;
    }
    showBubble();
  }

  function showBubble() {
    state.bubble.style.display = 'flex';
    state.bubbleVisible = true;
    updateFormatState();
    positionBubble();
  }

  function hideBubble() {
    if (!state.bubbleVisible) return;
    state.bubble.style.display = 'none';
    state.bubbleVisible = false;
  }

  function positionBubble() {
    if (!state.bubbleVisible) return;
    const rect = selectionRect();
    if (!rect) {
      hideBubble();
      return;
    }
    const b = state.bubble;
    const bw = b.offsetWidth;
    const bh = b.offsetHeight;
    const vw = document.documentElement.clientWidth;
    let left = rect.left + rect.width / 2 - bw / 2;
    left = Math.max(8, Math.min(left, vw - bw - 8));
    let top = rect.top - bh - 8;
    if (top < 4) top = rect.bottom + 8; // flip below when near the top.
    b.style.left = left + window.scrollX + 'px';
    b.style.top = top + window.scrollY + 'px';
  }

  /* ---------- Slash menu ---------- */

  function createSlashMenu() {
    const menu = document.createElement('div');
    menu.id = 'htmle-slash-menu';
    menu.className = 'htmle-ui htmle-slash-menu';
    document.body.appendChild(menu);
    state.slashMenu = menu;
  }

  function showSlashMenu(target, query) {
    state.slashTarget = target;
    state.slashQuery = (query || '').toLowerCase();
    state.slashIndex = 0;
    const items = slashCommands.filter((c) =>
      c.label.toLowerCase().includes(state.slashQuery)
    );
    if (!items.length) {
      hideSlashMenu();
      return;
    }
    state.slashMenu.innerHTML = items
      .map(
        (c, i) =>
          `<div class="htmle-slash-item ${i === 0 ? 'active' : ''}" data-id="${c.id}">
            <span class="htmle-slash-icon">${escapeHtml(c.icon)}</span>
            <span>${escapeHtml(c.label)}</span>
          </div>`
      )
      .join('');
    state.slashMenu.style.display = 'block';
    const rect = selectionRect() || target.getBoundingClientRect();
    state.slashMenu.style.left = rect.left + window.scrollX + 'px';
    state.slashMenu.style.top = rect.bottom + window.scrollY + 4 + 'px';
    state.slashMenu.querySelectorAll('.htmle-slash-item').forEach((item) => {
      item.addEventListener('click', () => applySlashCommand(item.dataset.id));
    });
  }

  function hideSlashMenu() {
    if (!state.slashMenu) return;
    state.slashMenu.style.display = 'none';
    state.slashTarget = null;
    state.slashQuery = '';
    state.slashIndex = 0;
  }

  function slashMenuOpen() {
    return state.slashMenu && state.slashMenu.style.display === 'block';
  }

  function moveSlashSelection(dir) {
    const items = state.slashMenu.querySelectorAll('.htmle-slash-item');
    if (!items.length) return;
    items[state.slashIndex].classList.remove('active');
    state.slashIndex = (state.slashIndex + dir + items.length) % items.length;
    items[state.slashIndex].classList.add('active');
    items[state.slashIndex].scrollIntoView({ block: 'nearest' });
  }

  function applySlashCommand(id) {
    const el = state.slashTarget;
    if (!el) return;
    if (id === 'image') {
      pickImage(() => hideSlashMenu());
      return;
    }
    if (id === 'hr') {
      const hr = document.createElement('hr');
      el.parentNode.replaceChild(hr, el);
      const p = document.createElement('p');
      p.innerHTML = '<br>';
      hr.parentNode.insertBefore(p, hr.nextSibling);
      makeEditable();
      setCaret(p, 0);
    } else {
      turnInto(el, id);
    }
    hideSlashMenu();
    scheduleAutoSave();
    backupToLocalStorage();
  }

  /* ---------- Block hover handle ---------- */

  function createBlockHandle() {
    const h = document.createElement('div');
    h.id = 'htmle-block-handle';
    h.className = 'htmle-ui htmle-block-handle';
    h.innerHTML = `
      <button class="htmle-block-add" title="아래에 블록 추가">+</button>
      <button class="htmle-block-grip" title="블록 메뉴">⠿</button>
    `;
    h.addEventListener('mousedown', (e) => e.preventDefault());
    h.querySelector('.htmle-block-add').addEventListener('click', onBlockAdd);
    h.querySelector('.htmle-block-grip').addEventListener('click', onBlockGrip);
    h.addEventListener('mouseenter', () => clearTimeout(state.hideHandleTimer));
    h.addEventListener('mouseleave', scheduleHideHandle);
    document.body.appendChild(h);
    state.blockHandle = h;
  }

  function handleableBlock(node) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return null;
    if (isUi(node)) return null;
    const block = node.closest(CONFIG.blockSelector);
    if (!block || isUi(block) || !isEditable(block)) return null;
    return block;
  }

  const onPointerMove = throttle((e) => {
    if (!state.isEditing) return;
    const block = handleableBlock(e.target);
    if (!block) return;
    showBlockHandle(block);
  }, 80);

  function showBlockHandle(block) {
    clearTimeout(state.hideHandleTimer);
    state.blockHandleTarget = block;
    const rect = block.getBoundingClientRect();
    const h = state.blockHandle;
    h.style.display = 'flex';
    h.style.top = rect.top + window.scrollY + 'px';
    h.style.left = rect.left + window.scrollX - 50 + 'px';
  }

  function scheduleHideHandle() {
    clearTimeout(state.hideHandleTimer);
    state.hideHandleTimer = setTimeout(() => {
      state.blockHandle.style.display = 'none';
    }, 250);
  }

  function onBlockAdd() {
    const block = state.blockHandleTarget;
    if (!block) return;
    const p = document.createElement('p');
    p.innerHTML = '<br>';
    block.parentNode.insertBefore(p, block.nextSibling);
    makeEditable();
    p.focus();
    setCaret(p, 0);
    showSlashMenu(p, '');
  }

  /* ---------- Block context menu ---------- */

  function createBlockMenu() {
    const m = document.createElement('div');
    m.id = 'htmle-block-menu';
    m.className = 'htmle-ui htmle-block-menu';
    const turn = blockTurnInto
      .map(
        (c) =>
          `<div class="htmle-block-item" data-action="turn:${c.id}">
            <span class="htmle-block-icon">${escapeHtml(c.icon)}</span>
            <span>${escapeHtml(c.label)}</span>
          </div>`
      )
      .join('');
    m.innerHTML = `
      <div class="htmle-menu-label">전환</div>
      ${turn}
      <div class="htmle-menu-sep"></div>
      <div class="htmle-block-item" data-action="duplicate">
        <span class="htmle-block-icon">⧉</span><span>복제</span>
      </div>
      <div class="htmle-block-item danger" data-action="delete">
        <span class="htmle-block-icon">🗑</span><span>삭제</span>
      </div>
    `;
    m.addEventListener('mousedown', (e) => e.preventDefault());
    m.querySelectorAll('.htmle-block-item').forEach((item) => {
      item.addEventListener('click', () => runBlockAction(item.dataset.action));
    });
    document.body.appendChild(m);
    state.blockMenu = m;
  }

  function onBlockGrip() {
    const block = state.blockHandleTarget;
    if (!block) return;
    state.blockMenuTarget = block;
    const m = state.blockMenu;
    m.style.display = 'block';
    const rect = state.blockHandle.getBoundingClientRect();
    m.style.left = rect.left + window.scrollX + 'px';
    m.style.top = rect.bottom + window.scrollY + 4 + 'px';
  }

  function hideBlockMenu() {
    if (state.blockMenu) state.blockMenu.style.display = 'none';
    state.blockMenuTarget = null;
  }

  function blockMenuOpen() {
    return state.blockMenu && state.blockMenu.style.display === 'block';
  }

  function runBlockAction(action) {
    const block = state.blockMenuTarget;
    if (!block) return;
    if (action.startsWith('turn:')) {
      turnInto(block, action.slice(5));
    } else if (action === 'duplicate') {
      const clone = block.cloneNode(true);
      block.parentNode.insertBefore(clone, block.nextSibling);
      makeEditable();
    } else if (action === 'delete') {
      block.remove();
    }
    hideBlockMenu();
    scheduleAutoSave();
    backupToLocalStorage();
  }

  /* ---------- Editing core ---------- */

  function makeEditable() {
    document.querySelectorAll(CONFIG.editableSelector).forEach((el) => {
      if (isUi(el)) return;
      el.contentEditable = state.isEditing ? 'true' : 'false';
    });
  }

  function enterEdit() {
    state.isEditing = true;
    // Backups are written silently as a crash safety net. We intentionally do
    // NOT auto-restore here: the old confirm()+document.write flow was blocking
    // and could revive stale/garbled intermediate state. A non-blocking
    // recovery affordance can be added later.
    makeEditable();
    startUndoTracking();
    state.appBar.classList.add('visible');
    state.editToggle.style.display = 'none';
    document.body.classList.add('htmle-body-pad');
    restoreFileHandle(); // user-gesture context: safe to prompt for permission.
    const synced = (function () {
      try {
        return sessionStorage.getItem('htmle-synced-at');
      } catch (e) {
        return null;
      }
    })();
    if (!state.fileHandle && !synced) {
      updateStatus('warning', '파일 미연결');
    }
  }

  function exitEdit() {
    state.isEditing = false;
    stopUndoTracking();
    makeEditable();
    hideBubble();
    hideSlashMenu();
    hideBlockMenu();
    state.blockHandle.style.display = 'none';
    state.appBar.classList.remove('visible');
    state.editToggle.style.display = '';
    document.body.classList.remove('htmle-body-pad');
  }

  function toggleEditing() {
    if (state.isEditing) exitEdit();
    else enterEdit();
  }

  /* ---------- Formatting ---------- */

  function exec(cmd, value = null) {
    document.execCommand(cmd, false, value);
    scheduleAutoSave();
  }

  function setBlock(tagName) {
    document.execCommand('formatBlock', false, tagName);
    scheduleAutoSave();
  }

  // Convert a block element into another block type, preserving its content.
  function turnInto(block, type) {
    let newEl;
    const inner = block.innerHTML || '<br>';
    if (type === 'ul' || type === 'ol') {
      const list = document.createElement(type.toUpperCase());
      const li = document.createElement('li');
      li.innerHTML = inner;
      list.appendChild(li);
      newEl = list;
    } else if (type === 'code') {
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      code.innerHTML = inner;
      pre.appendChild(code);
      newEl = pre;
    } else {
      const tag = type === 'paragraph' ? 'P' : type.toUpperCase();
      newEl = document.createElement(tag);
      newEl.innerHTML = inner;
    }
    block.parentNode.replaceChild(newEl, block);
    makeEditable();
    const focusTarget = newEl.querySelector('[contenteditable]') || newEl;
    setCaret(focusTarget, (focusTarget.textContent || '').length);
  }

  function insertLink() {
    const url = prompt('링크 URL을 입력하세요:', 'https://');
    if (url) exec('createLink', url);
  }

  function pickImage(done) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = (e) => {
      handleFileSelect(e.target.files);
      if (done) done();
    };
    input.click();
  }

  function insertImageAtCursor(src) {
    const img = document.createElement('img');
    img.src = src;
    img.style.maxWidth = '100%';
    img.style.height = 'auto';
    img.style.display = 'block';
    img.style.margin = '12px 0';
    const sel = window.getSelection();
    if (sel.rangeCount) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      range.insertNode(img);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    } else {
      const target = getActiveEditable() || document.body;
      target.appendChild(img);
    }
    scheduleAutoSave();
  }

  /* ---------- Images ---------- */

  function handleDrop(e) {
    if (!state.isEditing) return;
    e.preventDefault();
    e.stopPropagation();
    const files = e.dataTransfer.files;
    if (files.length) handleFileSelect(files);
  }

  function handleFileSelect(files) {
    Array.from(files).forEach((file) => {
      if (!file.type.startsWith('image/')) return;
      const reader = new FileReader();
      reader.onload = (ev) => insertImageAtCursor(ev.target.result);
      reader.readAsDataURL(file);
    });
  }

  /* ---------- Markdown shortcuts ---------- */

  function handleInput(e) {
    if (!isEditable(e.target)) return;
    const el = e.target;
    const text = el.textContent;

    const headingMatch = text.match(/^(#{1,6})\s.*$/);
    if (headingMatch && el.tagName !== 'LI') {
      const level = headingMatch[1].length;
      const clean = text.replace(/^#{1,6}\s/, '');
      const h = document.createElement('h' + level);
      h.textContent = clean;
      h.contentEditable = 'true';
      el.parentNode.replaceChild(h, el);
      setCaret(h, clean.length);
      scheduleAutoSave();
      backupToLocalStorage();
      return;
    }

    if (text === '- ' || text === '* ') {
      convertToList(el, 'UL');
      return;
    }
    if (/^1\.\s$/.test(text)) {
      convertToList(el, 'OL');
      return;
    }

    if (text === '> ') {
      const bq = document.createElement('blockquote');
      bq.innerHTML = '<p><br></p>';
      el.parentNode.replaceChild(bq, el);
      makeEditable();
      setCaret(bq.querySelector('p'), 0);
      scheduleAutoSave();
      backupToLocalStorage();
      return;
    }

    if (text === '```') {
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      code.innerHTML = '<br>';
      pre.appendChild(code);
      el.parentNode.replaceChild(pre, el);
      makeEditable();
      setCaret(code, 0);
      scheduleAutoSave();
      backupToLocalStorage();
      return;
    }

    if (text === '---' || text === '***' || text === '___') {
      const hr = document.createElement('hr');
      el.parentNode.replaceChild(hr, el);
      const p = document.createElement('p');
      p.innerHTML = '<br>';
      hr.parentNode.insertBefore(p, hr.nextSibling);
      makeEditable();
      setCaret(p, 0);
      scheduleAutoSave();
      backupToLocalStorage();
      return;
    }

    if (text.startsWith('/') && text.length <= 20) {
      showSlashMenu(el, text.slice(1));
    } else {
      hideSlashMenu();
    }

    scheduleAutoSave();
    scheduleBackup();
  }

  function convertToList(el, tag) {
    const list = document.createElement(tag);
    const li = document.createElement('li');
    li.innerHTML = '<br>';
    list.appendChild(li);
    el.parentNode.replaceChild(list, el);
    makeEditable();
    setCaret(li, 0);
    scheduleAutoSave();
    backupToLocalStorage();
  }

  function handleSlashKeydown(e) {
    if (!slashMenuOpen()) return false;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveSlashSelection(1);
      return true;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveSlashSelection(-1);
      return true;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const items = state.slashMenu.querySelectorAll('.htmle-slash-item');
      if (items[state.slashIndex]) applySlashCommand(items[state.slashIndex].dataset.id);
      return true;
    }
    if (e.key === 'Escape') {
      hideSlashMenu();
      return true;
    }
    return false;
  }

  /* ---------- Events ---------- */

  function bindEvents() {
    document.addEventListener('selectionchange', () => {
      updateFormatState();
      evaluateBubble();
    });

    document.addEventListener('input', handleInput, true);

    document.addEventListener('keydown', (e) => {
      if (handleSlashKeydown(e)) return;
      if (e.key === 'Escape') {
        if (blockMenuOpen()) {
          hideBlockMenu();
        } else if (state.bubbleVisible) {
          hideBubble();
        } else if (state.isEditing) {
          exitEdit();
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'z' && !e.shiftKey) {
          e.preventDefault();
          undo();
          return;
        }
        if ((k === 'z' && e.shiftKey) || k === 'y') {
          e.preventDefault();
          redo();
          return;
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (state.isEditing) saveNow();
      }
    });

    document.addEventListener('mousedown', (e) => {
      if (isUi(e.target)) return;
      state.pointerDown = true;
      if (state.bubble) state.bubble.style.pointerEvents = 'none';
    });
    document.addEventListener('mouseup', () => {
      state.pointerDown = false;
      if (state.bubble) state.bubble.style.pointerEvents = '';
      evaluateBubble();
    });

    document.addEventListener('pointermove', onPointerMove, true);

    document.addEventListener('dragover', (e) => {
      if (state.isEditing) e.preventDefault();
    });
    document.addEventListener('drop', handleDrop);

    document.addEventListener('click', (e) => {
      if (isUi(e.target)) return;
      if (slashMenuOpen() && !isEditable(e.target)) hideSlashMenu();
      if (blockMenuOpen()) hideBlockMenu();
    });

    document.addEventListener('focusin', (e) => {
      if (isEditable(e.target)) state.isTyping = true;
    });
    document.addEventListener('focusout', (e) => {
      if (isEditable(e.target)) {
        state.isTyping = false;
        if (state.syncPending) {
          state.syncPending = false;
          checkFileChange();
        }
      }
    });

    window.addEventListener('scroll', () => positionBubble(), true);
    window.addEventListener('resize', () => positionBubble());

    window.addEventListener('beforeunload', () => {
      if (state.isEditing) backupToLocalStorage();
    });
  }

  function updateFormatState() {
    if (!state.bubble) return;
    state.bubble.querySelectorAll('button[data-cmd]').forEach((btn) => {
      try {
        btn.classList.toggle('active', document.queryCommandState(btn.dataset.cmd));
      } catch (e) {}
    });
    let block = 'p';
    try {
      block = document.queryCommandValue('formatBlock') || 'p';
    } catch (e) {}
    state.bubble.querySelectorAll('button[data-block]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.block.toLowerCase() === block.toLowerCase());
    });
  }

  /* ---------- Undo / redo (snapshot-based) ---------- */

  // Native undo breaks here because markdown shortcuts and block ops mutate the
  // DOM manually (replaceChild/remove), bypassing the browser's undo stack and
  // corrupting execCommand history. So we take over Ctrl+Z entirely: a
  // MutationObserver records every CONTENT change into a snapshot stack, and
  // undo/redo restore whole-content snapshots (+ caret). Editor UI mutations and
  // contenteditable attribute toggles are filtered out so they never pollute it.

  const undoState = {
    stack: [],
    index: -1,
    commitTimer: null,
    applying: false,
    observer: null,
  };

  const OBSERVE_OPTS = {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
  };

  function isUiNode(n) {
    if (!n) return false;
    if (n.nodeType === Node.ELEMENT_NODE) {
      return (
        (n.classList && n.classList.contains('htmle-ui')) ||
        (n.closest && !!n.closest('.htmle-ui'))
      );
    }
    if (n.nodeType === Node.TEXT_NODE) {
      return n.parentElement ? !!n.parentElement.closest('.htmle-ui') : false;
    }
    return false;
  }

  // Content HTML minus editor UI and contenteditable attrs, so toggling
  // editability never registers as a content change.
  function contentSnapshotHtml() {
    const clone = document.body.cloneNode(true);
    clone.querySelectorAll('.htmle-ui').forEach((el) => el.remove());
    clone
      .querySelectorAll('[contenteditable]')
      .forEach((el) => el.removeAttribute('contenteditable'));
    return clone.innerHTML;
  }

  function contentTextWalker() {
    return document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        return n.parentElement && n.parentElement.closest('.htmle-ui')
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT;
      },
    });
  }

  // Caret as a character offset within the content (UI text excluded).
  function captureCaret() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    const container = range.startContainer;
    const el =
      container.nodeType === Node.TEXT_NODE ? container.parentElement : container;
    if (!el || el.closest('.htmle-ui')) return null;
    let offset = 0;
    const walker = contentTextWalker();
    let cur;
    while ((cur = walker.nextNode())) {
      if (cur === container) return offset + range.startOffset;
      offset += cur.textContent.length;
    }
    return offset;
  }

  function placeCaret(textNode, offset) {
    try {
      const range = document.createRange();
      range.setStart(textNode, Math.min(offset, textNode.textContent.length));
      range.collapse(true);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      const host =
        textNode.parentElement &&
        textNode.parentElement.closest(CONFIG.editableSelector);
      if (host && host.focus) host.focus();
    } catch (e) {}
  }

  function restoreCaret(offset) {
    if (offset == null) return;
    const walker = contentTextWalker();
    let cur;
    let last = null;
    let remaining = offset;
    while ((cur = walker.nextNode())) {
      last = cur;
      if (cur.textContent.length >= remaining) {
        placeCaret(cur, remaining);
        return;
      }
      remaining -= cur.textContent.length;
    }
    if (last) placeCaret(last, last.textContent.length);
  }

  function recordSnapshot() {
    if (undoState.applying) return;
    const html = contentSnapshotHtml();
    const current = undoState.stack[undoState.index];
    if (current && current.html === html) {
      current.caret = captureCaret(); // content unchanged; keep caret fresh
      return;
    }
    undoState.stack = undoState.stack.slice(0, undoState.index + 1); // drop redo
    undoState.stack.push({ html, caret: captureCaret() });
    undoState.index = undoState.stack.length - 1;
    const MAX = 200;
    while (undoState.stack.length > MAX) {
      undoState.stack.shift();
      undoState.index--;
    }
  }

  function scheduleCommit() {
    if (undoState.applying) return;
    clearTimeout(undoState.commitTimer);
    undoState.commitTimer = setTimeout(recordSnapshot, 350); // coalesce bursts
  }

  function commitPending() {
    clearTimeout(undoState.commitTimer);
    undoState.commitTimer = null;
    recordSnapshot();
  }

  function relevantMutations(records) {
    for (const r of records) {
      if (r.type === 'attributes') {
        if (r.attributeName === 'contenteditable') continue;
        if (!isUiNode(r.target)) return true;
      } else if (r.type === 'characterData') {
        if (!isUiNode(r.target)) return true;
      } else if (r.type === 'childList') {
        const nodes = [...r.addedNodes, ...r.removedNodes];
        if (nodes.some((n) => !isUiNode(n))) return true;
      }
    }
    return false;
  }

  function startUndoTracking() {
    if (!undoState.observer) {
      undoState.observer = new MutationObserver((records) => {
        if (undoState.applying) return;
        if (relevantMutations(records)) scheduleCommit();
      });
    }
    undoState.observer.observe(document.body, OBSERVE_OPTS);
    if (!undoState.stack.length) recordSnapshot(); // seed initial state
  }

  function stopUndoTracking() {
    commitPending();
    if (undoState.observer) undoState.observer.disconnect();
  }

  function applySnapshot(snap) {
    undoState.applying = true;
    if (undoState.observer) undoState.observer.disconnect();
    hideBubble();
    hideSlashMenu();
    hideBlockMenu();
    // Replace content while preserving editor UI nodes.
    [...document.body.childNodes].forEach((n) => {
      if (
        n.nodeType === Node.ELEMENT_NODE &&
        n.classList &&
        n.classList.contains('htmle-ui')
      ) {
        return;
      }
      n.remove();
    });
    const tmp = document.createElement('div');
    tmp.innerHTML = snap.html;
    const frag = document.createDocumentFragment();
    while (tmp.firstChild) frag.appendChild(tmp.firstChild);
    document.body.insertBefore(frag, document.body.firstChild);
    makeEditable();
    restoreCaret(snap.caret);
    if (state.isEditing && undoState.observer) {
      undoState.observer.observe(document.body, OBSERVE_OPTS);
    }
    undoState.applying = false;
    scheduleAutoSave();
    scheduleBackup();
  }

  function undo() {
    if (!state.isEditing) return;
    commitPending();
    if (undoState.index <= 0) return;
    undoState.index--;
    applySnapshot(undoState.stack[undoState.index]);
  }

  function redo() {
    if (!state.isEditing) return;
    commitPending();
    if (undoState.index >= undoState.stack.length - 1) return;
    undoState.index++;
    applySnapshot(undoState.stack[undoState.index]);
  }

  /* ---------- Init ---------- */

  function init() {
    injectStyles();
    createAppBar();
    createEditToggle();
    createBubbleToolbar();
    createSlashMenu();
    createBlockHandle();
    createBlockMenu();
    makeEditable(); // read mode: sets contenteditable=false.
    bindEvents();

    // If the page was reloaded after an external file sync, enter edit mode
    // and surface a badge (the user was already editing this file).
    let syncedAt = null;
    try {
      syncedAt = sessionStorage.getItem('htmle-synced-at');
    } catch (e) {}
    if (syncedAt) {
      try {
        sessionStorage.removeItem('htmle-synced-at');
      } catch (e) {}
      enterEdit();
      updateStatus('saved', '동기화됨 ' + new Date(parseInt(syncedAt, 10)).toLocaleTimeString());
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
