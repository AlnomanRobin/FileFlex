(() => {
  /* ─────────────────────────── CONSTANTS ─────────────────────────── */
  const UNIT_MULTIPLIERS = {
    KB: 1024,
    MB: 1024 * 1024,
    GB: 1024 * 1024 * 1024,
    TB: 1024 * 1024 * 1024 * 1024,
  };
  const MIN_SIZE = 1;
  const MAX_SIZE = 1024;
  // Safe single-blob allocation cap for re-encoding (~256 MB)
  const SAFE_IN_MEMORY_BYTES = 256 * 1024 * 1024;
  // Zero-copy Blob composition limit (~2 GB using a single reusable 4 MB chunk)
  const MAX_BLOB_BYTES = 2 * 1024 * 1024 * 1024;
  const STREAM_CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB reusable buffer

  const FORMAT_META = {
    jpeg: { mime: 'image/jpeg', ext: '.jpg',  alpha: false, label: 'JPG'  },
    png:  { mime: 'image/png',  ext: '.png',  alpha: true,  label: 'PNG'  },
    webp: { mime: 'image/webp', ext: '.webp', alpha: true,  label: 'WebP' },
    avif: { mime: 'image/avif', ext: '.avif', alpha: true,  label: 'AVIF' },
    gif:  { mime: 'image/gif',  ext: '.gif',  alpha: true,  label: 'GIF'  },
    bmp:  { mime: 'image/bmp',  ext: '.bmp',  alpha: true,  label: 'BMP'  },
    tiff: { mime: 'image/tiff', ext: '.tiff', alpha: true,  label: 'TIFF' },
    heic: { mime: 'image/heic', ext: '.heic', alpha: true,  label: 'HEIC' },
  };

  /* Configure PDF.js worker if loaded */
  const initPdfWorker = () => {
    if (window.pdfjsLib && window.pdfjsLib.GlobalWorkerOptions) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
    }
  };

  /* ─────────────────────────── STATE ─────────────────────────── */
  const state = {
    files: [], // { id, file, processed, rowEl, cancelled }
    mode: 'shrink',
    unit: 'KB',
    targetValue: 500,
    sizeValid: true,
    outputFormat: 'auto',
    pdfAction: 'optimize',
  };

  /* ─────────────────────────── DOM REFS ─────────────────────────── */
  const qs = (sel) => document.querySelector(sel);
  const fileListEl       = qs('#fileList');
  const dropZone         = qs('#dropZone');
  const fileInput        = qs('#fileInput');
  const sizeSlider       = qs('#sizeSlider');
  const sizeNumber       = qs('#sizeNumber');
  const sizeFieldWrap    = qs('#sizeFieldWrap');
  const sizeUnitBadge    = qs('#sizeUnitBadge');
  const targetSummary    = qs('#targetSummary');
  const sizeError        = qs('#sizeError');
  const sizeWarning      = qs('#sizeWarning');
  const unitSelector     = qs('#unitSelector');
  const outputFormatSel  = qs('#outputFormat');
  const pdfActionSel     = qs('#pdfAction');
  const modeShrinkBtn    = qs('#modeShrink');
  const modeBoostBtn     = qs('#modeBoost');
  const modeSizeOnlyBtn  = qs('#modeSizeOnly');
  const processBtn       = qs('#processBtn');
  const downloadBtn      = qs('#downloadBtn');
  const resetBtn         = qs('#resetBtn');
  const progressBar      = qs('#progressBar');
  const progressText     = qs('#progressText');
  const statsCard        = qs('#statsCard');
  const originalTotalEl  = qs('#originalTotal');
  const processedTotalEl = qs('#processedTotal');
  const changeValueEl    = qs('#changeValue');
  const originalPreview  = qs('#originalPreview');
  const processedPreview = qs('#processedPreview');
  const originalMeta     = qs('#originalMeta');
  const processedMeta    = qs('#processedMeta');
  const badge            = qs('#fileBadge');
  const themeToggle      = qs('#themeToggle');
  const toastContainer   = qs('#toastContainer');
  const fileRowTemplate  = qs('#fileRowTemplate');
  const emptyState       = qs('#emptyState');

  let attentionTimeout = null;
  let isProcessing     = false;

  /* ─────────────────────────── HELPERS ─────────────────────────── */
  const clamp = (val, min, max) => Math.min(Math.max(val, min), max);

  const formatBytes = (bytes) => {
    if (!bytes || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    const size = bytes / Math.pow(1024, exp);
    return `${size.toFixed(size >= 10 || exp === 0 ? 0 : 1)} ${units[exp]}`;
  };

  const getTargetBytes = () => Math.round(state.targetValue * UNIT_MULTIPLIERS[state.unit]);

  const getFileExt = (file) => (file.name.split('.').pop() || '').toLowerCase();

  const detectImageFormat = (file) => {
    const mime = (file.type || '').toLowerCase();
    const ext  = getFileExt(file);

    if (mime === 'image/jpeg' || mime === 'image/jpg' || ext === 'jpg' || ext === 'jpeg') return 'jpeg';
    if (mime === 'image/png'  || ext === 'png')  return 'png';
    if (mime === 'image/webp' || ext === 'webp') return 'webp';
    if (mime === 'image/gif'  || ext === 'gif')  return 'gif';
    if (mime === 'image/bmp'  || mime === 'image/x-ms-bmp' || ext === 'bmp') return 'bmp';
    if (mime === 'image/tiff' || mime === 'image/x-tiff'   || ext === 'tif' || ext === 'tiff') return 'tiff';
    if (mime === 'image/avif' || ext === 'avif') return 'avif';
    if (mime === 'image/heic' || mime === 'image/heif' || ext === 'heic' || ext === 'heif') return 'heic';
    if (mime.startsWith('image/')) return 'png';
    return null;
  };

  const isPdfFile  = (file) => (file.type || '').toLowerCase() === 'application/pdf' || getFileExt(file) === 'pdf';
  const isDocxFile = (file) => getFileExt(file) === 'docx' || (file.type || '').includes('wordprocessingml');
  const isPptxFile = (file) => getFileExt(file) === 'pptx' || (file.type || '').includes('presentationml');
  const isMediaFile = (file) => {
    const mime = (file.type || '').toLowerCase();
    const ext  = getFileExt(file);
    return mime.startsWith('audio/') || mime.startsWith('video/') ||
      ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'mp4', 'webm', 'mov', 'avi', 'mkv', 'm4v'].includes(ext);
  };

  const isSupportedType = (file) => {
    return Boolean(detectImageFormat(file) || isPdfFile(file) || isDocxFile(file) || isPptxFile(file) || isMediaFile(file));
  };

  /* ─────────────────────────── TOAST ─────────────────────────── */
  const toast = (message, type = 'info', duration = 4200) => {
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    const icons = { success: '✓', error: '✕', info: 'ℹ', warning: '⚠' };
    el.innerHTML = `<span class="toast-icon">${icons[type] || 'ℹ'}</span><span class="toast-msg"></span>`;
    el.querySelector('.toast-msg').textContent = message;
    toastContainer.appendChild(el);
    requestAnimationFrame(() => el.classList.add('toast-show'));
    setTimeout(() => {
      el.classList.remove('toast-show');
      el.addEventListener('transitionend', () => el.remove(), { once: true });
    }, duration);
  };

  /* ─────────────────────────── ATTENTION PULSE ─────────────────────────── */
  const startProcessAttention = (durationMs = 8000) => {
    if (attentionTimeout) clearTimeout(attentionTimeout);
    if (!isProcessing) processBtn.classList.add('attention');
    attentionTimeout = setTimeout(() => {
      processBtn.classList.remove('attention');
      attentionTimeout = null;
    }, durationMs);
  };

  const stopProcessAttention = () => {
    if (attentionTimeout) { clearTimeout(attentionTimeout); attentionTimeout = null; }
    processBtn.classList.remove('attention');
  };

  /* ─────────────────────────── THEME ─────────────────────────── */
  const applyTheme = (dark) => {
    document.body.classList.toggle('theme-dark', dark);
    document.body.classList.toggle('theme-light', !dark);
    themeToggle.querySelector('.icon').textContent = dark ? '🌙' : '🌗';
    themeToggle.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
    try { localStorage.setItem('fileflex-theme', dark ? 'dark' : 'light'); } catch (_) {}
  };

  const handleThemeToggle = () => applyTheme(!document.body.classList.contains('theme-dark'));

  (() => {
    try {
      if (localStorage.getItem('fileflex-theme') === 'dark') applyTheme(true);
    } catch (_) {}
  })();

  /* ─────────────────────────── UNIT & SIZE CONTROLS ─────────────────────────── */
  const refreshSizeFeedback = () => {
    const bytes = getTargetBytes();
    const displayVal = Number.isInteger(state.targetValue)
      ? state.targetValue
      : Number(state.targetValue.toFixed(2));
    targetSummary.textContent = `Target: ${displayVal} ${state.unit} (${bytes.toLocaleString()} bytes)`;
    sizeUnitBadge.textContent = state.unit;

    if (state.mode === 'size-only') {
      sizeWarning.hidden = false;
      sizeWarning.textContent = bytes > MAX_BLOB_BYTES
        ? `Lossless GB/TB streaming: 0% quality change. Click Download after processing to stream directly to disk (~4 MB RAM used).`
        : `Lossless size boost: 0% quality change. Original bytes are preserved 100% bit-for-bit.`;
    } else if (state.mode === 'boost' && bytes > SAFE_IN_MEMORY_BYTES) {
      sizeWarning.hidden = false;
      sizeWarning.textContent = `Boost quality mode caps re-encoding at ~256 MB. For 1 GB–1 TB with 0% quality change, switch to "Boost size only".`;
    } else if (state.unit === 'GB' || state.unit === 'TB') {
      sizeWarning.hidden = false;
      sizeWarning.textContent = `Large ceiling selected (${displayVal} ${state.unit}). Files already under this size will be optimized cleanly without unnecessary inflation.`;
    } else {
      sizeWarning.hidden = true;
    }
  };

  const setSizeError = (msg) => {
    if (msg) {
      state.sizeValid = false;
      sizeError.textContent = msg;
      sizeError.hidden = false;
      sizeFieldWrap.classList.add('invalid');
    } else {
      state.sizeValid = true;
      sizeError.textContent = '';
      sizeError.hidden = true;
      sizeFieldWrap.classList.remove('invalid');
    }
  };

  const setUnit = (unit) => {
    if (!UNIT_MULTIPLIERS[unit]) return;
    state.unit = unit;
    unitSelector.querySelectorAll('[data-unit]').forEach((btn) => {
      const active = btn.dataset.unit === unit;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    setSizeError('');
    refreshSizeFeedback();
  };

  const handleSliderInput = (raw) => {
    const val = clamp(Math.round(Number(raw) || MIN_SIZE), MIN_SIZE, MAX_SIZE);
    state.targetValue = val;
    sizeNumber.value  = val;
    setSizeError('');
    refreshSizeFeedback();
  };

  const handleNumberInput = (rawStr) => {
    const trimmed = String(rawStr).trim();
    if (!trimmed) {
      setSizeError(`Enter a value between ${MIN_SIZE} and ${MAX_SIZE}.`);
      return;
    }
    const num = Number(trimmed);
    if (!Number.isFinite(num)) {
      setSizeError('Invalid number.');
      return;
    }
    if (num < MIN_SIZE || num > MAX_SIZE) {
      setSizeError(`Must be between ${MIN_SIZE} and ${MAX_SIZE} ${state.unit}.`);
      return;
    }
    state.targetValue = num;
    sizeSlider.value  = clamp(Math.round(num), MIN_SIZE, MAX_SIZE);
    setSizeError('');
    refreshSizeFeedback();
  };

  const handleNumberBlur = () => {
    const trimmed = String(sizeNumber.value).trim();
    let num = Number(trimmed);
    if (!trimmed || !Number.isFinite(num)) num = state.targetValue || MIN_SIZE;
    num = clamp(num, MIN_SIZE, MAX_SIZE);
    state.targetValue = num;
    sizeNumber.value  = num;
    sizeSlider.value  = clamp(Math.round(num), MIN_SIZE, MAX_SIZE);
    setSizeError('');
    refreshSizeFeedback();
  };

  /* ─────────────────────────── MODE & OPTIONS ─────────────────────────── */
  const updateMode = (mode) => {
    state.mode = mode;
    modeShrinkBtn.classList.toggle('active', mode === 'shrink');
    modeBoostBtn.classList.toggle('active', mode === 'boost');
    modeSizeOnlyBtn.classList.toggle('active', mode === 'size-only');
    modeShrinkBtn.setAttribute('aria-pressed', String(mode === 'shrink'));
    modeBoostBtn.setAttribute('aria-pressed', String(mode === 'boost'));
    modeSizeOnlyBtn.setAttribute('aria-pressed', String(mode === 'size-only'));
    refreshSizeFeedback();
  };

  const refreshEmptyState = () => {
    if (emptyState) emptyState.hidden = state.files.length > 0;
  };

  /* ─────────────────────────── PREVIEWS ─────────────────────────── */
  let _currentOriginalUrl = null;

  const resetPreviews = () => {
    if (_currentOriginalUrl) { URL.revokeObjectURL(_currentOriginalUrl); _currentOriginalUrl = null; }
    originalPreview.innerHTML  = '<div class="placeholder"><span>No file yet</span></div>';
    processedPreview.innerHTML = '<div class="placeholder"><span>Process to view</span></div>';
    originalMeta.textContent   = '—';
    processedMeta.textContent  = '—';
    badge.textContent          = 'No file selected';
    badge.title                = '';
  };

  const makeCanvasPreviewUrl = (canvas) => new Promise((resolve) => {
    canvas.toBlob((b) => resolve(b ? URL.createObjectURL(b) : null), 'image/png');
  });

  const renderOriginalPreview = async (entry) => {
    const { file } = entry;
    if (_currentOriginalUrl) { URL.revokeObjectURL(_currentOriginalUrl); _currentOriginalUrl = null; }
    badge.textContent = file.name;
    badge.title       = file.name;
    originalPreview.innerHTML = '';

    const fmt  = detectImageFormat(file);
    const type = file.type || (fmt ? FORMAT_META[fmt]?.mime : '') || '';
    let node;

    if (fmt === 'tiff' || fmt === 'heic') {
      node = document.createElement('div');
      node.className = 'placeholder';
      node.innerHTML = `<span class="placeholder-icon">⏳</span><span>Decoding ${fmt.toUpperCase()} preview…</span>`;
      originalPreview.appendChild(node);
      originalMeta.textContent = `${type || fmt.toUpperCase()} · ${formatBytes(file.size)}`;
      try {
        const decoded = await decodeImageToFrames(file, fmt);
        if (decoded?.frames?.[0]?.canvas) {
          const pUrl = await makeCanvasPreviewUrl(decoded.frames[0].canvas);
          if (pUrl && badge.textContent === file.name) {
            _currentOriginalUrl = pUrl;
            originalPreview.innerHTML = '';
            const img = document.createElement('img');
            img.src = pUrl;
            img.alt = `Original ${fmt.toUpperCase()} preview`;
            originalPreview.appendChild(img);
            originalMeta.textContent = `${fmt.toUpperCase()} · ${decoded.width}×${decoded.height} · ${formatBytes(file.size)}`;
          }
        }
      } catch (_) {
        originalPreview.innerHTML = `<div class="placeholder"><span class="placeholder-icon">📄</span><span>${file.name}</span></div>`;
      }
      return;
    }

    const url = URL.createObjectURL(file);
    _currentOriginalUrl = url;

    if (fmt || type.startsWith('image/')) {
      node     = document.createElement('img');
      node.src = url;
      node.alt = 'Original image preview';
    } else if (type.startsWith('video/')) {
      node          = document.createElement('video');
      node.src      = url;
      node.controls = true;
    } else if (type.startsWith('audio/')) {
      node          = document.createElement('audio');
      node.src      = url;
      node.controls = true;
    } else if (isPdfFile(file)) {
      node       = document.createElement('iframe');
      node.src   = url;
      node.title = 'PDF preview';
    } else {
      node           = document.createElement('div');
      node.className = 'placeholder';
      node.innerHTML = `<span class="placeholder-icon">📄</span><span>${file.name}</span>`;
    }

    originalPreview.appendChild(node);
    originalMeta.textContent = `${type || getFileExt(file).toUpperCase() || 'unknown'} · ${formatBytes(file.size)}`;
  };

  const renderProcessedPreview = (entry) => {
    processedPreview.innerHTML = '';
    if (!entry.processed) {
      processedPreview.innerHTML = '<div class="placeholder"><span>Process to view</span></div>';
      processedMeta.textContent  = '—';
      return;
    }
    const { blob, previewUrl, detail, outExt } = entry.processed;
    const type = blob.type || entry.file.type || '';
    let node;

    if (type.startsWith('image/') && previewUrl) {
      node     = document.createElement('img');
      node.src = previewUrl;
      node.alt = 'Processed image preview';
    } else if (type.startsWith('video/')) {
      node          = document.createElement('video');
      node.src      = previewUrl;
      node.controls = true;
    } else if (type.startsWith('audio/')) {
      node          = document.createElement('audio');
      node.src      = previewUrl;
      node.controls = true;
    } else if (type === 'application/pdf') {
      node       = document.createElement('iframe');
      node.src   = previewUrl;
      node.title = 'Processed PDF preview';
    } else if (outExt === '.docx') {
      node           = document.createElement('div');
      node.className = 'placeholder';
      node.innerHTML = `<span class="placeholder-icon">📝</span><span>Editable Word (.docx) ready<br><small>${detail || ''}</small></span>`;
    } else {
      node           = document.createElement('div');
      node.className = 'placeholder';
      node.innerHTML = `<span class="placeholder-icon">📦</span><span>Processed (${formatBytes(blob.size)})</span>`;
    }

    processedPreview.appendChild(node);
    processedMeta.textContent = `${type || 'unknown'} · ${formatBytes(blob.size)}${detail ? ` · ${detail}` : ''}`;
  };

  /* ─────────────────────────── STATS ─────────────────────────── */
  const updateStats = () => {
    const processed = state.files.filter((f) => f.processed);
    if (!processed.length) { statsCard.hidden = true; return; }

    const originalSum  = processed.reduce((acc, f) => acc + f.file.size, 0);
    const processedSum = processed.reduce((acc, f) => acc + f.processed.blob.size, 0);

    statsCard.hidden = false;
    originalTotalEl.textContent  = formatBytes(originalSum);
    processedTotalEl.textContent = formatBytes(processedSum);

    const delta   = processedSum - originalSum;
    const percent = originalSum > 0 ? (delta / originalSum) * 100 : 0;
    const sign    = percent >= 0 ? '+' : '';
    changeValueEl.textContent = `${sign}${percent.toFixed(1)}%`;
    changeValueEl.style.color = percent < 0
      ? 'var(--accent)'
      : percent > 0 ? 'var(--danger)' : 'var(--text)';
  };

  /* ─────────────────────────── FILE ROWS ─────────────────────────── */
  const renderFileRow = (entry) => {
    const clone = fileRowTemplate.content.firstElementChild.cloneNode(true);
    clone.dataset.id = entry.id;

    const fmt  = detectImageFormat(entry.file);
    const ext  = getFileExt(entry.file).toUpperCase() || 'FILE';
    const type = entry.file.type || '';
    let typeIcon = ext.slice(0, 4);
    if (fmt || type.startsWith('image/')) typeIcon = '🖼';
    else if (type.startsWith('video/'))   typeIcon = '🎬';
    else if (type.startsWith('audio/'))   typeIcon = '🎵';
    else if (isPdfFile(entry.file))       typeIcon = 'PDF';
    else if (isDocxFile(entry.file))      typeIcon = 'DOCX';
    else if (isPptxFile(entry.file))      typeIcon = 'PPTX';

    clone.querySelector('[data-type]').textContent   = typeIcon;
    clone.querySelector('[data-name]').textContent   = entry.file.name;
    clone.querySelector('[data-meta]').textContent   = `${formatBytes(entry.file.size)} · ${type || fmt?.toUpperCase() || ext}`;
    clone.querySelector('[data-status]').textContent = 'Waiting';

    clone.querySelector('[data-download]').addEventListener('click', () => triggerDownload(entry));
    clone.querySelector('[data-cancel]').addEventListener('click', () => cancelEntry(entry.id));
    clone.addEventListener('click', (e) => {
      if (!e.target.closest('button')) selectEntry(entry);
    });

    entry.rowEl = clone;
    fileListEl.appendChild(clone);
    refreshEmptyState();
  };

  const selectEntry = (entry) => {
    document.querySelectorAll('.file-row').forEach((r) => r.classList.remove('selected'));
    entry.rowEl?.classList.add('selected');
    renderOriginalPreview(entry);
    if (entry.processed) renderProcessedPreview(entry);
    else {
      processedPreview.innerHTML = '<div class="placeholder"><span>Process to view</span></div>';
      processedMeta.textContent  = '—';
    }
  };

  const setRowStatus = (entry, text, type = '') => {
    const statusEl = entry.rowEl?.querySelector('[data-status]');
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.className   = `file-status${type ? ` status-${type}` : ''}`;
  };

  const setRowDownloadable = (entry, enabled) => {
    const btn = entry.rowEl?.querySelector('[data-download]');
    if (btn) btn.disabled = !enabled;
  };

  const cancelEntry = (id) => {
    const idx = state.files.findIndex((f) => f.id === id);
    if (idx === -1) return;
    const entry = state.files[idx];
    entry.cancelled = true;
    if (entry.processed?.previewUrl) URL.revokeObjectURL(entry.processed.previewUrl);
    entry.rowEl?.remove();
    state.files.splice(idx, 1);

    if (!state.files.length) {
      stopProcessAttention();
      resetPreviews();
      statsCard.hidden     = true;
      downloadBtn.disabled = true;
      progressText.textContent = 'Waiting to start…';
      progressBar.style.width  = '0%';
      progressBar.setAttribute('aria-valuenow', '0');
    } else {
      selectEntry(state.files[0]);
    }
    refreshEmptyState();
    updateStats();
  };

  /* ─────────────────────────── FILE INGESTION ─────────────────────────── */
  const handleFiles = (fileList) => {
    const files = Array.from(fileList || []);
    if (!files.length) return;

    const unsupported = files.filter((f) => !isSupportedType(f));
    const supported   = files.filter((f) => isSupportedType(f));

    if (unsupported.length) {
      toast(`${unsupported.length} unsupported file(s) skipped: ${unsupported.map((f) => f.name).join(', ')}`, 'warning');
    }
    if (!supported.length) return;

    const wasEmpty = state.files.length === 0;
    supported.forEach((file) => {
      const entry = { id: crypto.randomUUID(), file, processed: null, cancelled: false };
      state.files.push(entry);
      renderFileRow(entry);
    });

    if (wasEmpty) selectEntry(state.files[0]);
    startProcessAttention();
    fileInput.value = '';
  };

  /* ═══════════════════════════════════════════════════════════════
     FORMAT-SAFE CONTAINER PADDING (for Boost target size accuracy)
  ═══════════════════════════════════════════════════════════════ */
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  const crc32 = (bytes) => {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  /** Insert a valid PNG tEXt chunk right before IEND so PNG remains 100% valid */
  const padPngToTarget = async (blob, targetBytes) => {
    const padNeeded = targetBytes - blob.size;
    if (padNeeded <= 20) return blob;
    const src = new Uint8Array(await blob.arrayBuffer());
    // Standard PNG ends with 12-byte IEND chunk: 00 00 00 00 49 45 4E 44 AE 42 60 82
    const iendOffset = src.length - 12;
    if (iendOffset < 8 || src[iendOffset + 4] !== 0x49 || src[iendOffset + 5] !== 0x45) {
      return blob;
    }
    // Chunk layout: 4 (len) + 4 ('tEXt') + data + 4 (crc) = dataLen + 12
    const dataLen = padNeeded - 12;
    const key     = new TextEncoder().encode('Comment\0');
    const chunk   = new Uint8Array(12 + dataLen);
    const dv      = new DataView(chunk.buffer);
    dv.setUint32(0, dataLen, false);
    chunk[4] = 0x74; chunk[5] = 0x45; chunk[6] = 0x58; chunk[7] = 0x74; // 'tEXt'
    chunk.set(key.subarray(0, Math.min(key.length, dataLen)), 8);
    // Fill rest with ASCII spaces (0x20)
    chunk.fill(0x20, 8 + Math.min(key.length, dataLen), 8 + dataLen);
    dv.setUint32(8 + dataLen, crc32(chunk.subarray(4, 8 + dataLen)), false);

    const out = new Uint8Array(src.length + chunk.length);
    out.set(src.subarray(0, iendOffset), 0);
    out.set(chunk, iendOffset);
    out.set(src.subarray(iendOffset), iendOffset + chunk.length);
    return new Blob([out], { type: 'image/png' });
  };

  /** Append a valid RIFF JUNK chunk to WebP and update RIFF header length */
  const padWebpToTarget = async (blob, targetBytes) => {
    const padNeeded = targetBytes - blob.size;
    if (padNeeded <= 10) return blob;
    const src = new Uint8Array(await blob.arrayBuffer());
    if (src.length < 12 || src[0] !== 0x52 || src[1] !== 0x49) return blob;
    // JUNK chunk = 8-byte header + payload (even length)
    const evenPad = (padNeeded - 8) & ~1;
    if (evenPad <= 0) return blob;
    const out = new Uint8Array(src.length + 8 + evenPad);
    out.set(src, 0);
    const dv = new DataView(out.buffer);
    dv.setUint32(4, out.length - 8, true); // updated RIFF size
    out[src.length]     = 0x4A; // 'J'
    out[src.length + 1] = 0x55; // 'U'
    out[src.length + 2] = 0x4E; // 'N'
    out[src.length + 3] = 0x4B; // 'K'
    dv.setUint32(src.length + 4, evenPad, true);
    return new Blob([out], { type: 'image/webp' });
  };

  /** Insert valid GIF Comment Extension blocks before the 0x3B trailer */
  const padGifToTarget = async (blob, targetBytes) => {
    const padNeeded = targetBytes - blob.size;
    if (padNeeded <= 6) return blob;
    const src = new Uint8Array(await blob.arrayBuffer());
    if (src.length < 14 || src[src.length - 1] !== 0x3B) return blob;

    // Comment Extension: 0x21 0xFE [len(<=255) bytes...] 0x00
    const parts = [src.subarray(0, src.length - 1)];
    let remaining = padNeeded;
    while (remaining > 4) {
      const payloadTotal = Math.min(remaining - 3, 255 * 64);
      const subChunks = [new Uint8Array([0x21, 0xFE])];
      let left = payloadTotal;
      while (left > 0) {
        const take = Math.min(left, 255);
        const sub = new Uint8Array(1 + take);
        sub[0] = take;
        sub.fill(0x20, 1);
        subChunks.push(sub);
        left -= take;
        remaining -= (1 + take);
      }
      subChunks.push(new Uint8Array([0x00]));
      remaining -= 3;
      subChunks.forEach((c) => parts.push(c));
    }
    parts.push(new Uint8Array([0x3B]));
    return new Blob(parts, { type: 'image/gif' });
  };

  /** Append ISOBMFF 'free' box to AVIF/MP4/M4A/MOV */
  const padIsobmffToTarget = async (blob, targetBytes, mime) => {
    const padNeeded = targetBytes - blob.size;
    if (padNeeded <= 8) return blob;
    const box = new Uint8Array(padNeeded);
    new DataView(box.buffer).setUint32(0, padNeeded, false);
    box[4] = 0x66; box[5] = 0x72; box[6] = 0x65; box[7] = 0x65; // 'free'
    return new Blob([blob, box], { type: mime });
  };

  /** Update BMP bfSize header when appending trailing bytes */
  const padBmpToTarget = async (blob, targetBytes) => {
    const padNeeded = targetBytes - blob.size;
    if (padNeeded <= 0) return blob;
    const src = new Uint8Array(await blob.arrayBuffer());
    const out = new Uint8Array(src.length + padNeeded);
    out.set(src, 0);
    new DataView(out.buffer).setUint32(2, out.length, true);
    return new Blob([out], { type: 'image/bmp' });
  };

  const padImageToTarget = async (blob, targetBytes, fmt) => {
    if (targetBytes <= blob.size || targetBytes > SAFE_IN_MEMORY_BYTES) return blob;
    if (fmt === 'png')  return padPngToTarget(blob, targetBytes);
    if (fmt === 'webp') return padWebpToTarget(blob, targetBytes);
    if (fmt === 'gif')  return padGifToTarget(blob, targetBytes);
    if (fmt === 'avif') return padIsobmffToTarget(blob, targetBytes, 'image/avif');
    if (fmt === 'bmp')  return padBmpToTarget(blob, targetBytes);
    // JPEG and TIFF decoders ignore trailing padding bytes after EOI / IFD
    const pad = new Uint8Array(targetBytes - blob.size).fill(0);
    return new Blob([blob, pad], { type: blob.type });
  };

  /* ═══════════════════════════════════════════════════════════════
     IMAGE CODECS & PROCESSING ENGINE
  ═══════════════════════════════════════════════════════════════ */
  const makeCanvas = (w, h) => {
    const c = document.createElement('canvas');
    c.width  = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  };

  const canvasToBlob = (canvas, mime, quality) => new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error(`Failed to encode ${mime}`))),
      mime,
      quality
    );
  });

  const loadBitmapFallback = (blob) => new Promise((resolve, reject) => {
    if (typeof createImageBitmap === 'function') {
      createImageBitmap(blob).then(resolve).catch(() => {
        const url = URL.createObjectURL(blob);
        const img = new Image();
        img.onload  = () => { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Browser could not decode image')); };
        img.src = url;
      });
    } else {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload  = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Browser could not decode image')); };
      img.src = url;
    }
  });

  const decodeImageToFrames = async (file, fmt) => {
    if (fmt === 'gif' && typeof window.GifReader === 'function') {
      const buf    = new Uint8Array(await file.arrayBuffer());
      const reader = new window.GifReader(buf);
      const w = reader.width;
      const h = reader.height;
      const numFrames = reader.numFrames();
      const compCanvas = makeCanvas(w, h);
      const compCtx    = compCanvas.getContext('2d');
      const frames     = [];

      for (let i = 0; i < numFrames; i++) {
        const info = reader.frameInfo(i);
        const prevBackup = info.disposal === 3 ? compCtx.getImageData(0, 0, w, h) : null;

        const frameRgba = new Uint8ClampedArray(w * h * 4);
        reader.decodeAndBlitFrameRGBA(i, frameRgba);

        const tmpCanvas = makeCanvas(w, h);
        tmpCanvas.getContext('2d').putImageData(new ImageData(frameRgba, w, h), 0, 0);
        compCtx.drawImage(tmpCanvas, 0, 0);

        const snap = makeCanvas(w, h);
        snap.getContext('2d').drawImage(compCanvas, 0, 0);
        frames.push({ canvas: snap, delayCs: Math.max(2, info.delay || 10) });

        if (info.disposal === 2) compCtx.clearRect(info.x, info.y, info.width, info.height);
        else if (info.disposal === 3 && prevBackup) compCtx.putImageData(prevBackup, 0, 0);
      }
      return { width: w, height: h, frames };
    }

    if (fmt === 'tiff') {
      if (typeof window.UTIF === 'undefined') throw new Error('TIFF codec not loaded');
      const buf  = await file.arrayBuffer();
      const ifds = window.UTIF.decode(buf);
      if (!ifds || !ifds.length) throw new Error('Invalid or empty TIFF file');
      window.UTIF.decodeImage(buf, ifds[0]);
      const rgba = window.UTIF.toRGBA8(ifds[0]);
      const w    = ifds[0].width;
      const h    = ifds[0].height;
      if (!w || !h) throw new Error('TIFF has invalid dimensions');
      const canvas = makeCanvas(w, h);
      canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
      return { width: w, height: h, frames: [{ canvas, delayCs: 0 }] };
    }

    if (fmt === 'heic') {
      if (typeof window.heic2any !== 'function') throw new Error('HEIC decoder not loaded');
      const converted = await window.heic2any({ blob: file, toType: 'image/png', quality: 1 });
      const pngBlob   = Array.isArray(converted) ? converted[0] : converted;
      const bmp       = await loadBitmapFallback(pngBlob);
      const canvas    = makeCanvas(bmp.width, bmp.height);
      canvas.getContext('2d').drawImage(bmp, 0, 0);
      bmp.close?.();
      return { width: canvas.width, height: canvas.height, frames: [{ canvas, delayCs: 0 }] };
    }

    const bmp    = await loadBitmapFallback(file);
    const canvas = makeCanvas(bmp.width, bmp.height);
    canvas.getContext('2d').drawImage(bmp, 0, 0);
    bmp.close?.();
    return { width: canvas.width, height: canvas.height, frames: [{ canvas, delayCs: 0 }] };
  };

  const renderScaledCanvas = (srcCanvas, targetW, targetH, flattenWhite = false) => {
    const out = makeCanvas(targetW, targetH);
    const ctx = out.getContext('2d');
    if (flattenWhite) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetW, targetH);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(srcCanvas, 0, 0, targetW, targetH);
    return out;
  };

  const quantizeCanvas = (srcCanvas, levelsPerChannel) => {
    const w = srcCanvas.width;
    const h = srcCanvas.height;
    const out = makeCanvas(w, h);
    const ctx = out.getContext('2d');
    ctx.drawImage(srcCanvas, 0, 0);
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    const step = 255 / (levelsPerChannel - 1);
    for (let i = 0; i < d.length; i += 4) {
      d[i]     = Math.round(Math.round(d[i]     / step) * step);
      d[i + 1] = Math.round(Math.round(d[i + 1] / step) * step);
      d[i + 2] = Math.round(Math.round(d[i + 2] / step) * step);
    }
    ctx.putImageData(imgData, 0, 0);
    return out;
  };

  const encodeBMP = (canvas) => {
    const w = canvas.width;
    const h = canvas.height;
    const rgba = canvas.getContext('2d').getImageData(0, 0, w, h).data;
    const pixelBytes = w * h * 4;
    const fileSize   = 54 + pixelBytes;
    const buf  = new ArrayBuffer(fileSize);
    const view = new DataView(buf);

    view.setUint8(0, 0x42); view.setUint8(1, 0x4D);
    view.setUint32(2, fileSize, true);
    view.setUint32(10, 54, true);

    view.setUint32(14, 40, true);
    view.setInt32(18, w, true);
    view.setInt32(22, h, true);
    view.setUint16(26, 1, true);
    view.setUint16(28, 32, true);
    view.setUint32(30, 0, true);
    view.setUint32(34, pixelBytes, true);

    const out = new Uint8Array(buf, 54);
    for (let y = 0; y < h; y++) {
      const srcRow = (h - 1 - y) * w * 4;
      const dstRow = y * w * 4;
      for (let x = 0; x < w; x++) {
        const s = srcRow + x * 4;
        const d = dstRow + x * 4;
        out[d] = rgba[s + 2]; out[d + 1] = rgba[s + 1]; out[d + 2] = rgba[s]; out[d + 3] = rgba[s + 3];
      }
    }
    return new Blob([buf], { type: 'image/bmp' });
  };

  const encodeGIF = (frames, width, height, colorBits = 8) => {
    if (typeof window.GifWriter !== 'function') throw new Error('GIF encoder not loaded');
    const maxColors = 1 << colorBits;
    const levels = maxColors >= 256 ? 6 : maxColors >= 128 ? 5 : maxColors >= 64 ? 4 : 3;
    const palette = new Array(maxColors).fill(0);
    let idx = 1;
    const step = 255 / (levels - 1);
    for (let r = 0; r < levels; r++) {
      for (let g = 0; g < levels; g++) {
        for (let b = 0; b < levels; b++) {
          if (idx < maxColors) {
            palette[idx++] = (Math.round(r * step) << 16) | (Math.round(g * step) << 8) | Math.round(b * step);
          }
        }
      }
    }

    const estSize = Math.max(65536, width * height * frames.length * 2 + 4096);
    const outBuf  = new Uint8Array(estSize);
    const gw      = new window.GifWriter(outBuf, width, height, { loop: frames.length > 1 ? 0 : undefined });

    for (const f of frames) {
      const scaled = renderScaledCanvas(f.canvas, width, height, false);
      const rgba   = scaled.getContext('2d').getImageData(0, 0, width, height).data;
      const indexed = new Uint8Array(width * height);
      for (let p = 0, q = 0; p < rgba.length; p += 4, q++) {
        if (rgba[p + 3] < 128) indexed[q] = 0;
        else {
          const ri = Math.round((rgba[p]     / 255) * (levels - 1));
          const gi = Math.round((rgba[p + 1] / 255) * (levels - 1));
          const bi = Math.round((rgba[p + 2] / 255) * (levels - 1));
          indexed[q] = 1 + ri * levels * levels + gi * levels + bi;
        }
      }
      gw.addFrame(0, 0, width, height, indexed, { palette, transparent: 0, delay: f.delayCs || 10 });
    }
    return new Blob([outBuf.subarray(0, gw.end())], { type: 'image/gif' });
  };

  const resolveTargetFormat = (srcFmt) => {
    if (state.outputFormat !== 'auto') return state.outputFormat;
    if (srcFmt === 'heic') return 'jpeg';
    return srcFmt;
  };

  const optimizeImage = async (file, targetBytes, mode) => {
    const srcFmt    = detectImageFormat(file);
    const targetFmt = resolveTargetFormat(srcFmt);

    const decoded = await decodeImageToFrames(file, srcFmt);
    const origW   = decoded.width;
    const origH   = decoded.height;
    const MAX_DIM = 4096;
    const minScale = Math.max(8 / Math.max(origW, origH), 0.05);

    const isAnimatedGif = targetFmt === 'gif' && decoded.frames.length > 1;
    const srcCanvas     = decoded.frames[0].canvas;

    let scale = 1;
    if (mode === 'shrink' && targetBytes < file.size) {
      scale = clamp(Math.sqrt(targetBytes / file.size) * 1.05, minScale, 1);
    } else if (mode === 'boost' && targetBytes > file.size) {
      scale = clamp(Math.sqrt(targetBytes / file.size), 1.0, 2.0);
    }

    let finalBlob    = null;
    let finalDetail  = '';
    let previewUrl   = null;
    let actualOutFmt = targetFmt;
    let tiffPreviewCanvas = null;

    if (targetFmt === 'gif') {
      const colorBitsList = mode === 'shrink' ? [8, 7, 6, 5, 4] : [8];
      let bestBlob = null;
      for (let attempt = 0; attempt < 6; attempt++) {
        const w = clamp(Math.round(origW * scale), 8, MAX_DIM);
        const h = clamp(Math.round(origH * scale), 8, MAX_DIM);
        for (const bits of colorBitsList) {
          const cand = encodeGIF(decoded.frames, w, h, bits);
          bestBlob = cand;
          if (mode === 'shrink' && cand.size <= targetBytes) break;
        }
        if (mode === 'shrink' && bestBlob.size <= targetBytes) break;
        if (mode === 'boost' && bestBlob.size >= targetBytes) break;
        if (mode === 'shrink' && scale > minScale) scale = Math.max(minScale, scale * 0.72);
        else if (mode === 'boost' && scale < 2.0) scale = Math.min(2.0, scale * 1.25);
        else break;
      }
      finalBlob   = bestBlob;
      finalDetail = `${isAnimatedGif ? `${decoded.frames.length} frames · ` : ''}${(scale * 100).toFixed(0)}%`;
    } else if (targetFmt === 'tiff') {
      if (typeof window.UTIF === 'undefined') throw new Error('TIFF encoder not loaded');
      let bestBlob = null;
      for (let attempt = 0; attempt < 6; attempt++) {
        const w = clamp(Math.round(origW * scale), 8, MAX_DIM);
        const h = clamp(Math.round(origH * scale), 8, MAX_DIM);
        tiffPreviewCanvas = renderScaledCanvas(srcCanvas, w, h, false);
        const rgba = tiffPreviewCanvas.getContext('2d').getImageData(0, 0, w, h).data;
        bestBlob = new Blob([window.UTIF.encodeImage(rgba, w, h)], { type: 'image/tiff' });
        if (mode === 'shrink' && bestBlob.size <= targetBytes) break;
        if (mode === 'boost' && bestBlob.size >= targetBytes) break;
        if (mode === 'shrink' && scale > minScale) scale = Math.max(minScale, scale * 0.72);
        else if (mode === 'boost' && scale < 2.0) scale = Math.min(2.0, scale * 1.25);
        else break;
      }
      finalBlob   = bestBlob;
      finalDetail = `TIFF · ${(scale * 100).toFixed(0)}%`;
    } else if (targetFmt === 'bmp') {
      let bestBlob = null;
      for (let attempt = 0; attempt < 6; attempt++) {
        const w = clamp(Math.round(origW * scale), 8, MAX_DIM);
        const h = clamp(Math.round(origH * scale), 8, MAX_DIM);
        bestBlob = encodeBMP(renderScaledCanvas(srcCanvas, w, h, false));
        if (mode === 'shrink' && bestBlob.size <= targetBytes) break;
        if (mode === 'boost' && bestBlob.size >= targetBytes) break;
        if (mode === 'shrink' && scale > minScale) scale = Math.max(minScale, scale * 0.72);
        else if (mode === 'boost' && scale < 2.0) scale = Math.min(2.0, scale * 1.25);
        else break;
      }
      finalBlob   = bestBlob;
      finalDetail = `BMP 32-bit · ${(scale * 100).toFixed(0)}%`;
    } else if (targetFmt === 'png') {
      const quantLevels = mode === 'shrink' ? [256, 64, 32, 16, 8] : [256];
      let bestBlob = null;
      for (let attempt = 0; attempt < 7; attempt++) {
        const w = clamp(Math.round(origW * scale), 8, MAX_DIM);
        const h = clamp(Math.round(origH * scale), 8, MAX_DIM);
        const scaled = renderScaledCanvas(srcCanvas, w, h, false);
        for (const lvl of quantLevels) {
          const qCanvas = lvl < 256 ? quantizeCanvas(scaled, lvl) : scaled;
          const cand    = await canvasToBlob(qCanvas, 'image/png');
          bestBlob = cand;
          if (mode === 'shrink' && cand.size <= targetBytes) break;
        }
        if (mode === 'shrink' && bestBlob.size <= targetBytes) break;
        if (mode === 'boost' && bestBlob.size >= targetBytes) break;
        if (mode === 'shrink' && scale > minScale) scale = Math.max(minScale, scale * 0.72);
        else if (mode === 'boost' && scale < 2.0) scale = Math.min(2.0, scale * 1.25);
        else break;
      }
      finalBlob   = bestBlob;
      finalDetail = `PNG · ${(scale * 100).toFixed(0)}%`;
    } else {
      let mime = FORMAT_META[targetFmt]?.mime || 'image/webp';
      const flattenWhite = !FORMAT_META[targetFmt]?.alpha;
      let lastBlob = null;
      let lastQ    = 0.9;

      for (let attempt = 0; attempt < 7; attempt++) {
        const w = clamp(Math.round(origW * scale), 8, MAX_DIM);
        const h = clamp(Math.round(origH * scale), 8, MAX_DIM);
        const canvas = renderScaledCanvas(srcCanvas, w, h, flattenWhite);

        let lo = 0.08, hi = 0.95, blob = null, qUsed = hi;
        for (let i = 0; i < 8; i++) {
          const mid = (lo + hi) / 2;
          let cand  = await canvasToBlob(canvas, mime, mid);
          if (mime === 'image/avif' && cand.type !== 'image/avif') {
            mime         = 'image/webp';
            actualOutFmt = 'webp';
            cand         = await canvasToBlob(canvas, mime, mid);
          }
          blob  = cand;
          qUsed = mid;
          if (cand.size > targetBytes * 1.04) hi = mid;
          else lo = mid;
        }

        lastBlob = blob;
        lastQ    = qUsed;

        if (Math.abs(blob.size - targetBytes) / targetBytes < 0.08) break;
        if (blob.size > targetBytes && scale > minScale) scale = Math.max(minScale, scale * 0.75);
        else if (blob.size < targetBytes && mode === 'boost' && scale < 2.0) scale = Math.min(2.0, scale * 1.25);
        else break;
      }

      finalBlob = lastBlob;
      const fmtNote = srcFmt === 'heic' ? 'HEIC → ' : '';
      finalDetail = `${fmtNote}${FORMAT_META[actualOutFmt].label} · ${(scale * 100).toFixed(0)}% · q${lastQ.toFixed(2)}`;
    }

    // Format-safe container padding when boosting so EVERY image format hits targetBytes cleanly
    if (mode === 'boost' && targetBytes > finalBlob.size && targetBytes <= SAFE_IN_MEMORY_BYTES) {
      finalBlob = await padImageToTarget(finalBlob, targetBytes, actualOutFmt);
    }

    previewUrl = tiffPreviewCanvas
      ? await makeCanvasPreviewUrl(tiffPreviewCanvas)
      : URL.createObjectURL(finalBlob);

    return {
      blob: finalBlob,
      outExt: FORMAT_META[actualOutFmt]?.ext || '.webp',
      detail: finalDetail,
      previewUrl,
    };
  };

  /* ═══════════════════════════════════════════════════════════════
     PDF OPTIMIZER (Shrink & Boost keeping valid .pdf)
  ═══════════════════════════════════════════════════════════════ */
  const optimizePdf = async (file, targetBytes, mode) => {
    const buf = await file.arrayBuffer();

    if (mode === 'boost') {
      if (targetBytes > file.size && targetBytes <= SAFE_IN_MEMORY_BYTES) {
        const padNeeded = targetBytes - file.size;
        // Valid PDF comment lines appended cleanly so PDF stays 100% openable
        const commentHeader = '\n% FileFlex padding\n';
        const line = '% ' + '0'.repeat(96) + '\n';
        const chunks = [new Uint8Array(buf)];
        let left = padNeeded;
        const hdrBytes = new TextEncoder().encode(commentHeader);
        if (left > hdrBytes.length) {
          chunks.push(hdrBytes);
          left -= hdrBytes.length;
        }
        const lineBytes = new TextEncoder().encode(line);
        const fullLines = Math.floor(left / lineBytes.length);
        for (let i = 0; i < fullLines; i++) chunks.push(lineBytes);
        const rem = left % lineBytes.length;
        if (rem > 0) {
          const tail = new Uint8Array(rem).fill(0x20);
          if (rem >= 2) { tail[0] = 0x25; tail[rem - 1] = 0x0A; }
          chunks.push(tail);
        }
        const padded = new Blob(chunks, { type: 'application/pdf' });
        return { blob: padded, outExt: '.pdf', detail: 'PDF boosted', previewUrl: URL.createObjectURL(padded) };
      }
      return { blob: file, outExt: '.pdf', detail: 'Original retained', previewUrl: URL.createObjectURL(file) };
    }

    // Shrink PDF
    if (typeof window.PDFLib === 'undefined') throw new Error('PDF library not loaded');
    const srcDoc  = await window.PDFLib.PDFDocument.load(buf, { ignoreEncryption: true });
    const saved   = await srcDoc.save({ useObjectStreams: true, addDefaultPage: false });
    let bestBlob  = new Blob([saved], { type: 'application/pdf' });

    // If still larger than targetBytes and PDF.js is available, rasterize-compress pages to JPEG inside PDF
    if (bestBlob.size > targetBytes && window.pdfjsLib) {
      initPdfWorker();
      const pdf = await window.pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
      const numPages = pdf.numPages;
      const perPageBudget = Math.max(8192, Math.floor((targetBytes * 0.9) / numPages));
      const newDoc = await window.PDFLib.PDFDocument.create();

      for (let p = 1; p <= numPages; p++) {
        const page = await pdf.getPage(p);
        const baseVp = page.getViewport({ scale: 1 });
        let renderScale = clamp(Math.sqrt(perPageBudget / 120000), 0.5, 1.5);
        const vp = page.getViewport({ scale: renderScale });
        const canvas = makeCanvas(vp.width, vp.height);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;

        let q = 0.72;
        let jpgBlob = await canvasToBlob(canvas, 'image/jpeg', q);
        while (jpgBlob.size > perPageBudget && q > 0.25) {
          q -= 0.15;
          jpgBlob = await canvasToBlob(canvas, 'image/jpeg', q);
        }
        const jpgImg = await newDoc.embedJpg(await jpgBlob.arrayBuffer());
        const outPage = newDoc.addPage([baseVp.width, baseVp.height]);
        outPage.drawImage(jpgImg, { x: 0, y: 0, width: baseVp.width, height: baseVp.height });
      }
      const compressedBytes = await newDoc.save({ useObjectStreams: true });
      const candBlob = new Blob([compressedBytes], { type: 'application/pdf' });
      if (candBlob.size < bestBlob.size) bestBlob = candBlob;
    }

    return {
      blob: bestBlob,
      outExt: '.pdf',
      detail: 'PDF optimized',
      previewUrl: URL.createObjectURL(bestBlob),
    };
  };

  /* ═══════════════════════════════════════════════════════════════
     PDF → EDITABLE WORD (.docx) CONVERTER
     Extracts real editable text (paragraphs, headings, bold/italic)
     AND real embedded images into standard OOXML .docx!
  ═══════════════════════════════════════════════════════════════ */
  const escapeXml = (str) => String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

  const extractImageBlobFromPdfObj = async (imgObj) => {
    if (!imgObj) return null;
    if (imgObj.bitmap) {
      const c = makeCanvas(imgObj.bitmap.width, imgObj.bitmap.height);
      c.getContext('2d').drawImage(imgObj.bitmap, 0, 0);
      const blob = await canvasToBlob(c, 'image/png');
      return { blob, width: c.width, height: c.height };
    }
    if (imgObj.data && imgObj.width && imgObj.height) {
      const w = imgObj.width;
      const h = imgObj.height;
      const rgba = new Uint8ClampedArray(w * h * 4);
      const src = imgObj.data;
      if (src.length === w * h * 4) {
        rgba.set(src);
      } else if (src.length === w * h * 3) {
        for (let s = 0, d = 0; s < src.length; s += 3, d += 4) {
          rgba[d] = src[s]; rgba[d + 1] = src[s + 1]; rgba[d + 2] = src[s + 2]; rgba[d + 3] = 255;
        }
      } else if (src.length === w * h) {
        for (let s = 0, d = 0; s < src.length; s++, d += 4) {
          rgba[d] = rgba[d + 1] = rgba[d + 2] = src[s]; rgba[d + 3] = 255;
        }
      } else {
        return null;
      }
      const c = makeCanvas(w, h);
      c.getContext('2d').putImageData(new ImageData(rgba, w, h), 0, 0);
      const blob = await canvasToBlob(c, 'image/png');
      return { blob, width: w, height: h };
    }
    return null;
  };

  const convertPdfToDocx = async (file) => {
    if (!window.pdfjsLib || typeof window.JSZip === 'undefined') {
      throw new Error('PDF.js or JSZip not loaded');
    }
    initPdfWorker();
    const buf = new Uint8Array(await file.arrayBuffer());
    const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
    const zip = new window.JSZip();

    const bodyParts = [];
    const relsEntries = [];
    let imageCounter = 0;
    let totalParagraphs = 0;

    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);

      // 1. Extract editable text grouped into lines and paragraphs
      const textContent = await page.getTextContent();
      const styles      = textContent.styles || {};
      const items = (textContent.items || [])
        .filter((it) => it.str && it.str.length > 0)
        .map((it) => {
          const tx = it.transform || [1, 0, 0, 1, 0, 0];
          const fontSize = Math.max(8, Math.round(Math.hypot(tx[0], tx[1]) || it.height || 11));
          const styleInfo = styles[it.fontName] || {};
          const fontFamily = (styleInfo.fontFamily || it.fontName || '').toLowerCase();
          return {
            str: it.str,
            x: tx[4],
            y: tx[5],
            w: it.width || 0,
            fontSize,
            bold: fontFamily.includes('bold') || fontFamily.includes('black') || fontFamily.includes('heavy'),
            italic: fontFamily.includes('italic') || fontFamily.includes('oblique'),
          };
        });

      // Compute median body font size for heading detection
      const sizes = items.map((i) => i.fontSize).sort((a, b) => a - b);
      const bodySize = sizes.length ? sizes[Math.floor(sizes.length / 2)] : 11;

      // Sort top-to-bottom (higher y first in PDF coords), then left-to-right
      items.sort((a, b) => (Math.abs(b.y - a.y) > 4 ? b.y - a.y : a.x - b.x));

      const lines = [];
      for (const item of items) {
        const lastLine = lines[lines.length - 1];
        if (lastLine && Math.abs(lastLine.y - item.y) <= Math.max(4, item.fontSize * 0.45)) {
          lastLine.items.push(item);
        } else {
          lines.push({ y: item.y, fontSize: item.fontSize, items: [item] });
        }
      }

      // Group lines into paragraphs based on vertical spacing or heading changes
      let currentParaRuns = [];
      let prevLineY = null;
      let prevFontSize = bodySize;

      const flushParagraph = (fontSize) => {
        if (!currentParaRuns.length) return;
        const fullText = currentParaRuns.map((r) => r.str).join('').trim();
        if (!fullText) { currentParaRuns = []; return; }

        let pStyle = '';
        if (fontSize >= bodySize * 1.45) pStyle = '<w:pStyle w:val="Heading1"/>';
        else if (fontSize >= bodySize * 1.2) pStyle = '<w:pStyle w:val="Heading2"/>';

        const runsXml = currentParaRuns.map((r) => {
          const halfPts = Math.max(16, Math.min(96, Math.round(r.fontSize * 2)));
          const rPr = [
            r.bold ? '<w:b/>' : '',
            r.italic ? '<w:i/>' : '',
            `<w:sz w:val="${halfPts}"/><w:szCs w:val="${halfPts}"/>`,
          ].join('');
          return `<w:r><w:rPr>${rPr}</w:rPr><w:t xml:space="preserve">${escapeXml(r.str)}</w:t></w:r>`;
        }).join('');

        bodyParts.push(`<w:p>${pStyle ? `<w:pPr>${pStyle}</w:pPr>` : ''}${runsXml}</w:p>`);
        totalParagraphs++;
        currentParaRuns = [];
      };

      for (const line of lines) {
        line.items.sort((a, b) => a.x - b.x);
        const lineGap = prevLineY !== null ? prevLineY - line.y : 0;
        const isBigGap = prevLineY !== null && lineGap > line.fontSize * 1.65;
        const isHeadingSwitch = (line.fontSize >= bodySize * 1.2) !== (prevFontSize >= bodySize * 1.2);

        if (isBigGap || isHeadingSwitch) {
          flushParagraph(prevFontSize);
        } else if (currentParaRuns.length) {
          currentParaRuns.push({ str: ' ', fontSize: line.fontSize, bold: false, italic: false });
        }

        let prevEndX = null;
        for (const it of line.items) {
          if (prevEndX !== null && (it.x - prevEndX) > it.fontSize * 0.25 && !it.str.startsWith(' ')) {
            currentParaRuns.push({ str: ' ', fontSize: it.fontSize, bold: it.bold, italic: it.italic });
          }
          currentParaRuns.push(it);
          prevEndX = it.x + it.w;
        }
        prevLineY = line.y;
        prevFontSize = line.fontSize;
      }
      flushParagraph(prevFontSize);

      // 2. Extract embedded raster images from this page so they are individually editable in Word
      try {
        // Trigger render on a tiny offscreen canvas so PDF.js resolves all page.objs cleanly
        const vp = page.getViewport({ scale: 0.5 });
        const dummyCanvas = makeCanvas(vp.width, vp.height);
        await page.render({ canvasContext: dummyCanvas.getContext('2d'), viewport: vp }).promise;

        const opList = await page.getOperatorList();
        const OPS = window.pdfjsLib.OPS;
        const seenNames = new Set();

        for (let k = 0; k < opList.fnArray.length; k++) {
          const fn = opList.fnArray[k];
          let imgObj = null;
          if (fn === OPS.paintImageXObject || fn === OPS.paintJpegXObject) {
            const objName = opList.argsArray[k]?.[0];
            if (!objName || seenNames.has(objName)) continue;
            seenNames.add(objName);
            try { imgObj = page.objs.get(objName); } catch (_) {}
          } else if (fn === OPS.paintInlineImageXObject) {
            imgObj = opList.argsArray[k]?.[0];
          }

          if (imgObj) {
            const extracted = await extractImageBlobFromPdfObj(imgObj);
            if (extracted && extracted.width >= 8 && extracted.height >= 8) {
              imageCounter++;
              const imgFile = `image${imageCounter}.png`;
              const rId = `rIdImg${imageCounter}`;
              zip.file(`word/media/${imgFile}`, await extracted.blob.arrayBuffer());
              relsEntries.push(
                `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${imgFile}"/>`
              );

              // Fit within 6.0 inches (5486400 EMUs) width while preserving aspect ratio
              const maxW = 5486400;
              const naturalW = extracted.width * 9525;
              const naturalH = extracted.height * 9525;
              const scale = naturalW > maxW ? maxW / naturalW : 1;
              const cx = Math.round(naturalW * scale);
              const cy = Math.round(naturalH * scale);

              bodyParts.push(`
                <w:p><w:r><w:drawing>
                  <wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
                    <wp:extent cx="${cx}" cy="${cy}"/>
                    <wp:docPr id="${imageCounter}" name="Picture ${imageCounter}"/>
                    <a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
                      <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
                        <pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
                          <pic:nvPicPr><pic:cNvPr id="${imageCounter}" name="${imgFile}"/><pic:cNvPicPr/></pic:nvPicPr>
                          <pic:blipFill><a:blip r:embed="${rId}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
                          <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
                        </pic:pic>
                      </a:graphicData>
                    </a:graphic>
                  </wp:inline>
                </w:drawing></w:r></w:p>`);
            }
          }
        }
      } catch (imgErr) {
        console.warn('[FileFlex] PDF image extraction note:', imgErr);
      }

      if (p < pdf.numPages) {
        bodyParts.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
      }
    }

    if (!bodyParts.length) {
      bodyParts.push('<w:p><w:r><w:t>(No extractable text or images found in PDF)</w:t></w:r></w:p>');
    }

    // Build standard OOXML package
    zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`);

    zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`);

    zip.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  ${relsEntries.join('\n  ')}
</Relationships>`);

    zip.file('word/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/><w:basedOn w:val="Normal"/>
    <w:rPr><w:b/><w:sz w:val="36"/><w:color w:val="1F4E79"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/><w:basedOn w:val="Normal"/>
    <w:rPr><w:b/><w:sz w:val="28"/><w:color w:val="2E75B6"/></w:rPr>
  </w:style>
</w:styles>`);

    zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    ${bodyParts.join('\n    ')}
    <w:sectPr>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>
    </w:sectPr>
  </w:body>
</w:document>`);

    const docxBlob = await zip.generateAsync({
      type: 'blob',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });

    return {
      blob: docxBlob,
      outExt: '.docx',
      detail: `${pdf.numPages} page(s) · ${totalParagraphs} paragraph(s) · ${imageCounter} image(s)`,
      previewUrl: null,
    };
  };

  /* ═══════════════════════════════════════════════════════════════
     DOCX / PPTX & AUDIO / VIDEO OPTIMIZERS
  ═══════════════════════════════════════════════════════════════ */
  const optimizeOoxml = async (file, targetBytes, mode) => {
    if (typeof window.JSZip === 'undefined') throw new Error('JSZip not loaded');
    const isDocx = isDocxFile(file);
    const mime = isDocx
      ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      : 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    const outExt = isDocx ? '.docx' : '.pptx';

    const zip = await window.JSZip.loadAsync(await file.arrayBuffer());

    if (mode === 'shrink') {
      // Re-compress embedded images inside word/media/ or ppt/media/
      const mediaPaths = Object.keys(zip.files).filter((p) =>
        /^(word|ppt)\/media\/.+\.(png|jpe?g|webp|bmp)$/i.test(p)
      );
      if (mediaPaths.length) {
        const perImgBudget = Math.max(8192, Math.floor((targetBytes * 0.7) / mediaPaths.length));
        for (const p of mediaPaths) {
          try {
            const raw = await zip.files[p].async('blob');
            const ext = p.split('.').pop().toLowerCase();
            const fmt = ext === 'png' ? 'png' : ext === 'webp' ? 'webp' : 'jpeg';
            const fakeFile = new File([raw], p, { type: FORMAT_META[fmt]?.mime || 'image/jpeg' });
            const bmp = await loadBitmapFallback(fakeFile);
            const c = renderScaledCanvas(bmp, bmp.width, bmp.height, fmt === 'jpeg');
            bmp.close?.();
            const q = raw.size > perImgBudget ? 0.55 : 0.85;
            const outImg = fmt === 'png' ? await canvasToBlob(c, 'image/png') : await canvasToBlob(c, FORMAT_META[fmt].mime, q);
            if (outImg.size < raw.size) zip.file(p, await outImg.arrayBuffer());
          } catch (_) {}
        }
      }
      const outBlob = await zip.generateAsync({
        type: 'blob',
        mimeType: mime,
        compression: 'DEFLATE',
        compressionOptions: { level: 9 },
      });
      return { blob: outBlob, outExt, detail: `${outExt.slice(1).toUpperCase()} compressed`, previewUrl: null };
    }

    // Boost mode: add valid XML comment inside docProps/app.xml (or [Content_Types].xml) stored uncompressed
    if (targetBytes > file.size && targetBytes <= SAFE_IN_MEMORY_BYTES) {
      const padNeeded = targetBytes - file.size;
      const targetPart = zip.files['docProps/app.xml'] ? 'docProps/app.xml' : '[Content_Types].xml';
      if (zip.files[targetPart]) {
        const xml = await zip.files[targetPart].async('string');
        const comment = `\n<!-- ${'0'.repeat(Math.max(16, padNeeded))} -->`;
        zip.file(targetPart, xml + comment, { compression: 'STORE' });
      }
      const outBlob = await zip.generateAsync({ type: 'blob', mimeType: mime, compression: 'STORE' });
      return { blob: outBlob, outExt, detail: `${outExt.slice(1).toUpperCase()} boosted`, previewUrl: null };
    }

    return { blob: file, outExt, detail: 'Original retained', previewUrl: null };
  };

  const optimizeMedia = async (file, targetBytes, mode) => {
    const ext = getFileExt(file);
    const mime = file.type || 'application/octet-stream';

    if (mode === 'shrink') {
      if ('CompressionStream' in window) {
        const compressed = file.stream().pipeThrough(new CompressionStream('gzip'));
        const gz = await new Response(compressed).blob();
        if (gz.size < file.size && gz.size <= targetBytes) {
          return {
            blob: new Blob([gz], { type: 'application/gzip' }),
            outExt: file.name.endsWith('.gz') ? '' : '.gz',
            detail: 'Gzip compressed',
            previewUrl: null,
          };
        }
      }
      return {
        blob: file,
        outExt: ext ? `.${ext}` : '',
        detail: 'Already compressed (original retained)',
        previewUrl: URL.createObjectURL(file),
      };
    }

    // Boost mode for audio/video
    if (targetBytes > file.size && targetBytes <= SAFE_IN_MEMORY_BYTES) {
      let boosted;
      if (['mp4', 'm4a', 'mov', 'm4v'].includes(ext) || mime.includes('mp4')) {
        boosted = await padIsobmffToTarget(file, targetBytes, mime);
      } else {
        const pad = new Uint8Array(targetBytes - file.size).fill(0);
        boosted = new Blob([file, pad], { type: mime });
      }
      return {
        blob: boosted,
        outExt: ext ? `.${ext}` : '',
        detail: 'Media boosted to target',
        previewUrl: URL.createObjectURL(boosted),
      };
    }

    return {
      blob: file,
      outExt: ext ? `.${ext}` : '',
      detail: 'Original retained',
      previewUrl: URL.createObjectURL(file),
    };
  };

  /* ═══════════════════════════════════════════════════════════════
     LOSSLESS SIZE BOOST (0% Quality Change, supports KB / MB / GB / TB)
     - <= 2 GB: Zero-copy Blob composition using a single 4 MB reusable chunk
     - > 2 GB:  Direct-to-disk streaming via File System Access API
  ═══════════════════════════════════════════════════════════════ */
  const buildZeroCopyBlob = (file, targetBytes) => {
    const padNeeded = targetBytes - file.size;
    if (padNeeded <= 0) return file;
    const ext  = getFileExt(file);
    const mime = file.type || FORMAT_META[detectImageFormat(file)]?.mime || 'application/octet-stream';
    const parts = [file];

    // If PDF, add a valid PDF comment header before trailing padding
    let left = padNeeded;
    if (ext === 'pdf' || mime === 'application/pdf') {
      const hdr = new TextEncoder().encode('\n% FileFlex lossless padding\n');
      if (left > hdr.length) { parts.push(hdr); left -= hdr.length; }
    } else if (['mp4', 'm4a', 'mov', 'm4v', 'avif'].includes(ext)) {
      // Valid ISOBMFF 'free' box header (supports up to 4 GB in 32-bit size)
      if (left > 8 && left <= 0xFFFFFFFF) {
        const boxHdr = new Uint8Array(8);
        new DataView(boxHdr.buffer).setUint32(0, left, false);
        boxHdr[4] = 0x66; boxHdr[5] = 0x72; boxHdr[6] = 0x65; boxHdr[7] = 0x65; // 'free'
        parts.push(boxHdr);
        left -= 8;
      }
    }

    const chunkSize = Math.min(STREAM_CHUNK_SIZE, left);
    const reusableChunk = new Uint8Array(chunkSize); // zero-filled once, reused N times
    const fullChunks = Math.floor(left / chunkSize);
    for (let i = 0; i < fullChunks; i++) parts.push(reusableChunk);
    const rem = left % chunkSize;
    if (rem > 0) parts.push(reusableChunk.subarray(0, rem));

    return new Blob(parts, { type: mime });
  };

  const optimizeLosslessSizeOnly = async (file, targetBytes) => {
    const ext = getFileExt(file);
    const outExt = ext ? `.${ext}` : '';
    const mime = file.type || FORMAT_META[detectImageFormat(file)]?.mime || 'application/octet-stream';

    if (targetBytes <= file.size) {
      const previewUrl = mime.startsWith('image/') ? URL.createObjectURL(file) : null;
      return {
        blob: file,
        outExt,
        detail: 'Original retained (already at or above target)',
        previewUrl,
      };
    }

    // Up to 2 GB: compose zero-copy Blob in ~4 MB RAM (works for instant download in all browsers)
    if (targetBytes <= MAX_BLOB_BYTES) {
      const paddedBlob = buildZeroCopyBlob(file, targetBytes);
      // Use original file for image preview so browser doesn't re-parse a 1 GB blob URL for thumbnail
      const previewUrl = mime.startsWith('image/') ? URL.createObjectURL(file) : null;
      return {
        blob: paddedBlob,
        outExt,
        detail: `Lossless · 0% quality change`,
        previewUrl,
      };
    }

    // > 2 GB (multi-GB / TB): prepare streamed disk-write descriptor
    const previewUrl = mime.startsWith('image/') ? URL.createObjectURL(file) : null;
    return {
      isStreamed: true,
      originalFile: file,
      targetBytes,
      blob: { size: targetBytes, type: mime },
      outExt,
      detail: `Lossless GB/TB stream ready · Click Download to write to disk`,
      previewUrl,
    };
  };

  const streamEntryToDisk = async (entry) => {
    const { originalFile, targetBytes, blob } = entry.processed;
    if (typeof window.showSaveFilePicker !== 'function') {
      toast('Direct GB/TB disk streaming requires Chrome or Edge (File System Access API). Use <= 2 GB for standard download.', 'error', 6000);
      return;
    }
    const handle = await window.showSaveFilePicker({
      suggestedName: entry.file.name,
    });
    const writable = await handle.createWritable();
    try {
      setRowStatus(entry, 'Streaming…', 'processing');
      await writable.write(originalFile);

      let written = originalFile.size;
      let left = targetBytes - written;
      const ext = getFileExt(originalFile);

      if (ext === 'pdf' || blob.type === 'application/pdf') {
        const hdr = new TextEncoder().encode('\n% FileFlex lossless padding\n');
        if (left > hdr.length) { await writable.write(hdr); left -= hdr.length; written += hdr.length; }
      } else if (['mp4', 'm4a', 'mov', 'm4v', 'avif'].includes(ext) && left > 16) {
        // 64-bit ISOBMFF largesize 'free' box
        const hdr = new Uint8Array(16);
        const dv  = new DataView(hdr.buffer);
        dv.setUint32(0, 1, false); // largesize marker
        hdr[4] = 0x66; hdr[5] = 0x72; hdr[6] = 0x65; hdr[7] = 0x65; // 'free'
        dv.setBigUint64(8, BigInt(left), false);
        await writable.write(hdr);
        left -= 16;
        written += 16;
      }

      const chunk = new Uint8Array(STREAM_CHUNK_SIZE); // 4 MB reusable zero buffer
      let lastUiUpdate = 0;
      while (left > 0) {
        if (entry.cancelled) { await writable.abort(); return; }
        const toWrite = Math.min(STREAM_CHUNK_SIZE, left);
        await writable.write(toWrite === STREAM_CHUNK_SIZE ? chunk : chunk.subarray(0, toWrite));
        left -= toWrite;
        written += toWrite;

        const now = performance.now();
        if (now - lastUiUpdate > 150) {
          lastUiUpdate = now;
          const pct = Math.min(99, Math.round((written / targetBytes) * 100));
          progressBar.style.width = `${pct}%`;
          progressBar.setAttribute('aria-valuenow', String(pct));
          progressText.textContent = `Streaming to disk: ${formatBytes(written)} / ${formatBytes(targetBytes)} (${pct}%)`;
          setRowStatus(entry, `${pct}%`, 'processing');
        }
      }
      await writable.close();
      progressBar.style.width = '100%';
      progressBar.setAttribute('aria-valuenow', '100');
      progressText.textContent = `✓ Saved ${formatBytes(targetBytes)} directly to disk`;
      setRowStatus(entry, `✓ ${formatBytes(targetBytes)}`, 'done');
      toast(`Saved "${entry.file.name}" (${formatBytes(targetBytes)}) to disk!`, 'success');
    } catch (err) {
      await writable.abort().catch(() => {});
      if (err.name === 'AbortError') {
        toast('Save cancelled.', 'info');
        setRowStatus(entry, `✓ ${formatBytes(targetBytes)}`, 'done');
      } else {
        console.error('[FileFlex] streamEntryToDisk error:', err);
        toast(`Disk write failed: ${err.message}`, 'error');
      }
    }
  };

  /* ─────────────────────────── PROCESS ─────────────────────────── */
  const processEntry = async (entry, index, total) => {
    if (entry.cancelled) return;
    setRowStatus(entry, 'Processing…', 'processing');
    const targetBytes = getTargetBytes();
    progressText.textContent = `Processing ${index + 1} of ${total}: ${entry.file.name}`;

    try {
      let result;
      if (isPdfFile(entry.file) && state.pdfAction === 'to-docx') {
        result = await convertPdfToDocx(entry.file);
      } else if (state.mode === 'size-only') {
        result = await optimizeLosslessSizeOnly(entry.file, targetBytes);
      } else if (detectImageFormat(entry.file)) {
        result = await optimizeImage(entry.file, targetBytes, state.mode);
      } else if (isPdfFile(entry.file)) {
        result = await optimizePdf(entry.file, targetBytes, state.mode);
      } else if (isDocxFile(entry.file) || isPptxFile(entry.file)) {
        result = await optimizeOoxml(entry.file, targetBytes, state.mode);
      } else {
        result = await optimizeMedia(entry.file, targetBytes, state.mode);
      }

      if (entry.cancelled) {
        if (result?.previewUrl) URL.revokeObjectURL(result.previewUrl);
        return;
      }
      if (entry.processed?.previewUrl) URL.revokeObjectURL(entry.processed.previewUrl);

      entry.processed = result;
      setRowStatus(entry, `✓ ${formatBytes(result.blob.size)}`, 'done');
      setRowDownloadable(entry, true);

      const selectedId = document.querySelector('.file-row.selected')?.dataset.id;
      if (!selectedId || selectedId === entry.id) {
        renderProcessedPreview(entry);
        entry.rowEl?.classList.add('selected');
      }
    } catch (err) {
      console.error('[FileFlex] processEntry error:', err);
      setRowStatus(entry, '✕ Failed', 'error');
      toast(`Failed to process "${entry.file.name}": ${err.message}`, 'error');
    }
  };

  const processAll = async () => {
    if (!state.sizeValid) {
      toast(`Please enter a valid target size between ${MIN_SIZE} and ${MAX_SIZE} ${state.unit}.`, 'error');
      sizeNumber.focus();
      return;
    }
    if (!state.files.length) {
      toast('Add files first.', 'info');
      return;
    }
    if (isProcessing) return;

    isProcessing = true;
    processBtn.disabled    = true;
    processBtn.textContent = 'Processing…';
    stopProcessAttention();

    downloadBtn.disabled    = true;
    progressBar.style.width = '4%';
    progressBar.setAttribute('aria-valuenow', '4');

    const entries = [...state.files];
    let doneCount = 0;

    for (let i = 0; i < entries.length; i++) {
      if (!entries[i].cancelled) {
        await processEntry(entries[i], doneCount, entries.length);
        doneCount++;
      }
      const pct = Math.round(((i + 1) / entries.length) * 100);
      progressBar.style.width = `${pct}%`;
      progressBar.setAttribute('aria-valuenow', String(pct));
    }

    const successCount = state.files.filter((f) => f.processed).length;
    progressText.textContent = successCount
      ? `✓ Done — ${successCount} file(s) processed`
      : 'Processing finished with errors.';

    if (successCount) {
      downloadBtn.disabled = false;
      toast(`${successCount} file(s) processed successfully.`, 'success');
    }
    updateStats();

    isProcessing = false;
    processBtn.disabled  = false;
    processBtn.innerHTML = '<span class="btn-icon" aria-hidden="true">⚡</span> Process files';
  };

  /* ─────────────────────────── DOWNLOAD ─────────────────────────── */
  const triggerDownload = (entry) => {
    if (!entry.processed) return;
    if (entry.processed.isStreamed) {
      streamEntryToDisk(entry);
      return;
    }
    const { blob, outExt } = entry.processed;
    let filename = entry.file.name;

    if (outExt === '.gz') {
      filename = filename.endsWith('.gz') ? filename : filename + '.gz';
    } else if (outExt) {
      filename = filename.replace(/\.[^.]+$/, '') + outExt;
    }

    const url = URL.createObjectURL(blob);
    const a   = Object.assign(document.createElement('a'), { download: filename, href: url });
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  const downloadAll = async () => {
    const processedEntries = state.files.filter((f) => f.processed);
    if (!processedEntries.length) {
      toast('Process files first.', 'info');
      return;
    }
    const streamed = processedEntries.filter((e) => e.processed.isStreamed);
    const standard = processedEntries.filter((e) => !e.processed.isStreamed);

    standard.forEach((entry, idx) => {
      setTimeout(() => triggerDownload(entry), idx * 200);
    });
    for (const entry of streamed) {
      await streamEntryToDisk(entry);
    }
    if (standard.length) toast(`Downloading ${standard.length} file(s)…`, 'success');
  };

  /* ─────────────────────────── RESET ─────────────────────────── */
  const clearState = () => {
    state.files.forEach((f) => {
      if (f.processed?.previewUrl) URL.revokeObjectURL(f.processed.previewUrl);
    });
    state.files = [];
    fileListEl.innerHTML     = '';
    progressBar.style.width  = '0%';
    progressBar.setAttribute('aria-valuenow', '0');
    progressText.textContent = 'Waiting to start…';
    downloadBtn.disabled     = true;
    statsCard.hidden         = true;
    resetPreviews();
    stopProcessAttention();
    refreshEmptyState();
    fileInput.value = '';
  };

  /* ─────────────────────────── EVENT WIRING ─────────────────────────── */
  dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('active'); });
  dropZone.addEventListener('dragleave', (e) => { if (!dropZone.contains(e.relatedTarget)) dropZone.classList.remove('active'); });
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('active');
    handleFiles(e.dataTransfer.files);
  });
  dropZone.addEventListener('click', (e) => {
    if (e.target === dropZone || dropZone.contains(e.target)) fileInput.click();
  });
  dropZone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
  });

  document.addEventListener('paste', (e) => {
    if (e.clipboardData?.files?.length) handleFiles(e.clipboardData.files);
  });

  fileInput.addEventListener('change', (e) => {
    handleFiles(e.target.files);
    fileInput.value = '';
  });

  unitSelector.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-unit]');
    if (btn) setUnit(btn.dataset.unit);
  });

  sizeSlider.addEventListener('input', (e) => handleSliderInput(e.target.value));
  sizeNumber.addEventListener('input', (e) => handleNumberInput(e.target.value));
  sizeNumber.addEventListener('blur',  ()  => handleNumberBlur());

  outputFormatSel.addEventListener('change', (e) => { state.outputFormat = e.target.value; });
  pdfActionSel.addEventListener('change',    (e) => { state.pdfAction    = e.target.value; });

  modeShrinkBtn.addEventListener('click',   () => updateMode('shrink'));
  modeBoostBtn.addEventListener('click',    () => updateMode('boost'));
  modeSizeOnlyBtn.addEventListener('click', () => updateMode('size-only'));

  processBtn.addEventListener('click',  () => processAll());
  downloadBtn.addEventListener('click', () => downloadAll());
  resetBtn.addEventListener('click',    () => clearState());
  themeToggle.addEventListener('click', () => handleThemeToggle());

  /* ─────────────────────────── INIT ─────────────────────────── */
  setUnit('KB');
  updateMode('shrink');
  handleSliderInput(500);
  refreshEmptyState();
})();
