// Extension options page.
// Local preferences only: popularity threshold + batch-download layout. Both
// save immediately; no server connections, no permission prompts.
import {
  ready,
  readStoredThreshold,
  writeStoredThreshold,
  readStoredBatchLayout,
  writeStoredBatchLayout
} from '../lib/settings.js';
import { parseThreshold } from '../lib/pure.js';
import { normalizeSpace } from '../lib/text.js';

const els = {
  threshold: document.getElementById('popular-threshold'),
  thresholdStatus: document.getElementById('threshold-status'),
  layoutStatus: document.getElementById('layout-status'),
  layoutNotes: document.getElementById('batch-layout-notes'),
  layoutFlat: document.getElementById('batch-layout-flat')
};

function setPrefStatus(node, message, isError) {
  if (!node) return;
  node.textContent = message || '';
  if (isError) node.setAttribute('data-error', 'true');
  else node.removeAttribute('data-error');
}

function onThresholdChange() {
  const raw = normalizeSpace(els.threshold ? els.threshold.value : '');
  const parsed = parseThreshold(raw);
  if (!parsed.ok) {
    setPrefStatus(els.thresholdStatus, '热门阈值需为非负整数（例如 100），未保存', true);
    return;
  }
  const persisted = writeStoredThreshold(parsed.value).persisted;
  setPrefStatus(els.thresholdStatus, persisted ? '已保存，所有页面即时生效' : '已应用，但未能持久化（存储不可用）', !persisted);
}

function onLayoutChange() {
  const layout = els.layoutFlat && els.layoutFlat.checked ? 'flat' : 'notes';
  const result = writeStoredBatchLayout(layout);
  setPrefStatus(
    els.layoutStatus,
    result.persisted
      ? (result.value === 'flat' ? '已保存：平铺到同一个文件夹，所有页面即时生效' : '已保存：按笔记建文件夹，所有页面即时生效')
      : '已应用，但未能持久化（存储不可用）',
    !result.persisted
  );
}

function fillForm() {
  if (els.threshold) els.threshold.value = String(readStoredThreshold());
  const layout = readStoredBatchLayout();
  if (els.layoutNotes && els.layoutFlat) {
    els.layoutNotes.checked = layout !== 'flat';
    els.layoutFlat.checked = layout === 'flat';
  }
}

ready.then(() => { fillForm(); });

if (els.threshold) els.threshold.addEventListener('change', onThresholdChange);
if (els.layoutNotes) els.layoutNotes.addEventListener('change', onLayoutChange);
if (els.layoutFlat) els.layoutFlat.addEventListener('change', onLayoutChange);
