(function () {
  'use strict';

  const $ = (selector, root) => (root || document).querySelector(selector);
  const $$ = (selector, root) => Array.from((root || document).querySelectorAll(selector));
  const icon = (name, size) => window.Icons.icon(name, size || 16);

  const ACTIONABLE = new Set(['ready', 'failed', 'kept', 'locked']);
  const DONE = new Set(['deleted', 'pending', 'refused', 'cancelled']);

  const state = {
    view: 'delete',
    queue: [],
    processing: false,
    cancelling: false,
    activePath: '',
    progressText: '',
    settings: { theme: 'system', confirmBeforeDelete: true, autoPending: true, allowSystem: false, adminPromptDismissed: false },
    admin: { processAdmin: false, serverActive: false, canAdmin: false },
    info: null,
    systemDark: false,
    pending: [],
    pendingBusy: false,
    logs: [],
    liveLogs: [],
    logPanelOpen: false,
    lockedItems: [],
    lockersResolved: false,
    historyFilter: '',
  };

  let logRenderScheduled = false;

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  }

  function fileKind(item) {
    if (item.isDir) return 'folder';
    if (/\.(exe|dll|msi|bat|cmd|ps1|com|scr|sys)$/i.test(item.name || '')) return 'exe';
    return 'file';
  }

  function itemIconName(item) {
    const kind = fileKind(item);
    if (kind === 'folder') return 'folder';
    if (kind === 'exe') return 'terminal';
    return 'file';
  }

  function formatItemMeta(item) {
    if (item.isDir) {
      const count = item.fileCount || 0;
      return `${count} 个文件 · ${formatBytes(item.size)}${item.truncated ? '+' : ''}`;
    }
    return formatBytes(item.size);
  }

  function statusMeta(item) {
    switch (item.status) {
      case 'processing':
        return { label: '处理中', cls: 'processing', spinner: true };
      case 'deleted':
        return { label: '已删除', cls: 'deleted', icon: 'check' };
      case 'pending':
        return { label: '重启后删除', cls: 'pending', icon: 'clock' };
      case 'locked':
        return { label: '被占用', cls: 'locked', icon: 'unlock' };
      case 'refused':
        return { label: '已拒绝', cls: 'refused', icon: 'shield' };
      case 'failed':
        return { label: '失败', cls: 'failed', icon: 'alert-circle' };
      case 'kept':
        return { label: '已保留', cls: 'kept', icon: 'lock' };
      case 'cancelled':
        return { label: '已取消', cls: 'cancelled', icon: 'ban' };
      default:
        return { label: '待处理', cls: 'ready', icon: 'clock' };
    }
  }

  function messageClass(item) {
    if (item.status === 'deleted') return 'ok';
    if (['pending', 'locked', 'kept'].includes(item.status)) return 'warn';
    if (['refused', 'failed'].includes(item.status)) return 'error';
    return '';
  }

  function getActionable() {
    return state.queue.filter((item) => ACTIONABLE.has(item.status));
  }

  function toast(message, type, duration) {
    const root = $('#toastRoot');
    const el = document.createElement('div');
    el.className = `toast ${type || 'info'}`;
    const iconName = type === 'success' ? 'check-circle' : type === 'error' ? 'alert-circle' : type === 'warn' ? 'alert-triangle' : 'info';
    el.innerHTML = `<span class="toast-icon">${icon(iconName, 16)}</span><span>${escapeHtml(message)}</span>`;
    root.appendChild(el);
    const timer = setTimeout(() => {
      el.classList.add('leaving');
      setTimeout(() => el.remove(), 180);
    }, duration || 3600);
    el.addEventListener('click', () => {
      clearTimeout(timer);
      el.remove();
    });
  }

  /* ---------- Queue rendering ---------- */

  function renderQueueRow(item) {
    const kind = fileKind(item);
    const meta = statusMeta(item);
    const showMessage = item.message && ['failed', 'kept', 'pending', 'refused', 'cancelled', 'locked'].includes(item.status);
    const chip =
      item.status === 'locked'
        ? `<button class="chip locked" type="button" data-action="resolve" data-key="${escapeHtml(item.key)}" title="查看占用进程">${icon('unlock', 12)}被占用 · 处理</button>`
        : `<span class="chip ${meta.cls}">${meta.spinner ? '<span class="spinner"></span>' : icon(meta.icon, 12)}${meta.label}</span>`;
    const sysBadge = item.system
      ? `<span class="sys-badge" title="${escapeHtml(item.systemReason || '系统文件')}">系统文件</span>`
      : '';
    return `
      <div class="queue-row" data-key="${escapeHtml(item.key)}">
        <div class="item-icon ${kind}${item.status === 'refused' ? ' refused' : ''}">${icon(itemIconName(item), 18)}</div>
        <div class="item-main">
          <div class="item-name-line">
            <span class="item-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</span>
            ${sysBadge}
          </div>
          <div class="item-path" title="${escapeHtml(item.path)}">${escapeHtml(item.path)}</div>
          ${showMessage ? `<div class="item-message ${messageClass(item)}" title="${escapeHtml(item.message)}">${escapeHtml(item.message)}</div>` : ''}
        </div>
        <div class="item-meta">${escapeHtml(formatItemMeta(item))}</div>
        <div class="item-side">
          ${chip}
          <button class="row-remove" type="button" data-action="remove" data-key="${escapeHtml(item.key)}" title="从列表移除" ${state.processing ? 'disabled' : ''}>${icon('x', 15)}</button>
        </div>
      </div>`;
  }

  function renderQueue() {
    const list = $('#queueList');
    const empty = $('#queueEmpty');
    empty.hidden = state.queue.length > 0;
    list.innerHTML = state.queue.map(renderQueueRow).join('');
    renderSummary();
  }

  function updateRow(item) {
    const row = $(`.queue-row[data-key="${CSS.escape(item.key)}"]`);
    if (!row) return;
    const holder = document.createElement('div');
    holder.innerHTML = renderQueueRow(item);
    row.replaceWith(holder.firstElementChild);
  }

  function renderSummary() {
    const totalSize = state.queue.reduce((sum, item) => sum + (item.size || 0), 0);
    $('#queueCount').textContent = String(state.queue.length);
    $('#queueSummary').textContent = state.queue.length > 0 ? `共 ${state.queue.length} 项 · 总大小 ${formatBytes(totalSize)}` : '';
    const hasDone = state.queue.some((item) => DONE.has(item.status));
    $('#clearDoneBtn').hidden = !hasDone || state.processing;
    $('#clearAllBtn').hidden = state.queue.length === 0 || state.processing;
    const badge = $('#queueBadge');
    badge.hidden = state.queue.length === 0;
    badge.textContent = String(state.queue.length);
  }

  function updateActionState() {
    const actionable = getActionable();
    const btn = $('#deleteBtn');
    const label = $('#deleteBtnLabel');
    const cancelBtn = $('#cancelBtn');
    const options = $('#actionOptions');
    const progress = $('#actionProgress');

    if (state.processing) {
      btn.disabled = true;
      label.textContent = '正在处理…';
      cancelBtn.hidden = false;
      cancelBtn.disabled = state.cancelling;
      cancelBtn.textContent = state.cancelling ? '正在取消…' : '取消';
      options.hidden = true;
      progress.hidden = false;
      const active = state.queue.find((item) => item.key === state.activePath.toLowerCase());
      const name = active ? active.name : '';
      const detail = state.progressText || (name ? `正在处理：${name}` : '正在准备…');
      $('#actionProgressText').textContent = name && state.progressText ? `${name} · ${state.progressText}` : detail;
    } else {
      btn.disabled = actionable.length === 0;
      label.textContent = actionable.length > 0 ? `强制删除 (${actionable.length})` : '强制删除';
      cancelBtn.hidden = true;
      cancelBtn.disabled = false;
      cancelBtn.textContent = '取消';
      options.hidden = false;
      progress.hidden = true;
    }
    renderSummary();
  }

  /* ---------- Adding targets ---------- */

  async function addPaths(rawPaths) {
    const paths = (rawPaths || []).map((p) => String(p == null ? '' : p).trim()).filter(Boolean);
    if (paths.length === 0) return;
    if (state.processing) {
      toast('正在处理中，请稍后再添加', 'warn');
      return;
    }

    let infos;
    try {
      infos = await window.api.inspect(paths);
    } catch (err) {
      toast(`读取目标信息失败：${err.message}`, 'error');
      return;
    }

    let added = 0;
    const skipped = [];
    for (const info of infos) {
      if (info.refused) {
        const hint = /系统/.test(info.refused.reason) && !state.settings.allowSystem ? '（可在设置中开启「允许删除系统文件」）' : '';
        skipped.push(`${info.name}：${info.refused.reason}${hint}`);
        continue;
      }
      const key = info.path.toLowerCase();
      if (state.queue.some((item) => item.key === key)) continue;
      state.queue.push({
        key,
        path: info.path,
        name: info.name,
        isDir: info.isDir,
        size: info.size,
        fileCount: info.fileCount,
        truncated: info.truncated,
        system: !!info.system,
        systemReason: info.systemReason || '',
        status: 'ready',
        message: '',
        lockers: null,
        lockedPaths: null,
      });
      added++;
    }

    if (added > 0) {
      switchView('delete');
      renderQueue();
      updateActionState();
      toast(`已添加 ${added} 项`, 'success', 2200);
    }
    if (skipped.length > 0) {
      const text = skipped.length === 1 ? `已跳过 ${skipped[0]}` : `已跳过 ${skipped.length} 项：${skipped[0]} 等`;
      toast(text, 'warn', 5200);
    } else if (added === 0) {
      toast('没有可添加的新项目', 'info', 2400);
    }
  }

  async function pickFiles() {
    const paths = await window.api.pickFiles();
    if (paths && paths.length) await addPaths(paths);
  }

  async function pickFolder() {
    const paths = await window.api.pickFolder();
    if (paths && paths.length) await addPaths(paths);
  }

  async function pastePaths() {
    try {
      const text = await window.api.readClipboard();
      const paths = await window.api.parsePaths(text || '');
      if (!paths || paths.length === 0) {
        toast('剪贴板中没有可识别的路径', 'info', 2600);
        return;
      }
      await addPaths(paths);
    } catch (err) {
      toast(`粘贴失败：${err.message}`, 'error');
    }
  }

  /* ---------- Delete flow ---------- */

  function showConfirmDialog(items) {
    return new Promise((resolve) => {
      const dlg = $('#confirmDialog');
      const total = items.reduce((sum, item) => sum + (item.size || 0), 0);
      const hasSystem = items.some((item) => item.system);
      $('#confirmSystemWarning').hidden = !hasSystem;
      $('#confirmSummary').textContent = `将永久删除 ${items.length} 个项目，共 ${formatBytes(total)}。`;
      $('#confirmList').innerHTML = items
        .map(
          (item) => `
          <div class="confirm-item">
            <span class="confirm-item-icon">${icon(itemIconName(item), 15)}</span>
            <span class="confirm-item-name" title="${escapeHtml(item.path)}">${escapeHtml(item.name)}</span>
            <span class="confirm-item-size">${escapeHtml(formatItemMeta(item))}</span>
          </div>`
        )
        .join('');
      const onClose = () => {
        dlg.removeEventListener('close', onClose);
        resolve(dlg.returnValue === 'confirm');
      };
      dlg.addEventListener('close', onClose);
      dlg.returnValue = '';
      dlg.showModal();
    });
  }

  async function startDeleteFlow() {
    if (state.processing) return;
    const items = getActionable();
    if (items.length === 0) return;
    if (state.settings.confirmBeforeDelete) {
      const ok = await showConfirmDialog(items);
      if (!ok) return;
    }
    await runBatch(items);
  }

  function applyResults(results) {
    for (const result of results || []) {
      const item = state.queue.find((entry) => entry.key === String(result.path || '').toLowerCase());
      if (!item) continue;
      item.status = result.status;
      item.message = result.message || '';
      if (result.lockers) item.lockers = result.lockers;
      if (result.lockedPaths) item.lockedPaths = result.lockedPaths;
      if (result.verified !== undefined) item.verified = result.verified;
    }
  }

  async function runBatch(items) {
    state.processing = true;
    state.cancelling = false;
    state.activePath = '';
    state.progressText = '';
    for (const item of items) {
      item.status = 'processing';
      item.message = '';
      item.lockers = null;
      item.lockedPaths = null;
      updateRow(item);
    }
    updateActionState();
    openLogPanel(true);

    let res;
    try {
      res = await window.api.startDelete(
        items.map((item) => item.path),
        { autoPending: state.settings.autoPending }
      );
    } catch (err) {
      res = {
        results: items.map((item) => ({ path: item.path, status: 'failed', message: err.message })),
        locked: [],
      };
    }

    state.processing = false;
    state.cancelling = false;
    state.activePath = '';
    state.progressText = '';
    applyResults(res.results);
    renderQueue();
    updateActionState();
    refreshPending();
    refreshLogs();

    if (res.locked && res.locked.length > 0) {
      openLockersDialog(res.locked);
    } else {
      summarizeResults(res.results);
    }
  }

  function summarizeResults(results) {
    const counts = {};
    for (const result of results || []) {
      counts[result.status] = (counts[result.status] || 0) + 1;
    }
    const parts = [];
    if (counts.deleted) parts.push(`已删除 ${counts.deleted} 项`);
    if (counts.pending) parts.push(`${counts.pending} 项已登记重启删除`);
    if (counts.failed) parts.push(`${counts.failed} 项失败`);
    if (counts.kept) parts.push(`${counts.kept} 项已保留`);
    if (counts.refused) parts.push(`${counts.refused} 项被拒绝`);
    if (counts.cancelled) parts.push(`${counts.cancelled} 项已取消`);
    if (parts.length === 0) return;
    let type = 'info';
    if (counts.deleted && !counts.failed && !counts.kept) type = 'success';
    else if (counts.failed || counts.refused) type = counts.deleted || counts.pending ? 'warn' : 'error';
    else if (counts.pending || counts.kept) type = 'warn';
    toast(parts.join('，'), type, 4600);
  }

  async function cancelDelete() {
    if (!state.processing || state.cancelling) return;
    state.cancelling = true;
    updateActionState();
    try {
      await window.api.cancelDelete();
    } catch {
      // 忽略取消失败
    }
  }

  /* ---------- Lockers dialog ---------- */

  function openLockersDialog(lockedItems) {
    const items = lockedItems.map((entry) => {
      const queued = state.queue.find((item) => item.key === String(entry.path || '').toLowerCase());
      return {
        path: entry.path,
        name: queued ? queued.name : entry.name || entry.path,
        isDir: entry.isDir !== undefined ? entry.isDir : queued ? queued.isDir : false,
        lockers: entry.lockers || [],
        lockedPaths: entry.lockedPaths || [],
      };
    });
    state.lockedItems = items;
    state.lockersResolved = false;

    const dlg = $('#lockersDialog');
    const totalLockers = items.reduce((sum, item) => sum + item.lockers.length, 0);
    $('#lockersSummary').textContent =
      items.length === 1
        ? `“${items[0].name}” 正被 ${totalLockers} 个进程占用。可直接结束进程、解除占用或停止服务后删除。`
        : `有 ${items.length} 个目标被 ${totalLockers} 个进程占用。可直接结束进程、解除占用或停止服务后删除。`;

    const body = $('#lockersBody');
    body.innerHTML = items
      .map((item, idx) => {
        const pathsHtml =
          item.lockedPaths && item.lockedPaths.length > 0 && (item.isDir || item.lockedPaths.length > 1)
            ? `<div class="locker-paths"><span class="locker-paths-label">占用文件：</span>${item.lockedPaths
                .slice(0, 4)
                .map((p) => escapeHtml(p))
                .join('<br>')}${item.lockedPaths.length > 4 ? `<br>… 等 ${item.lockedPaths.length} 个文件` : ''}</div>`
            : '';
        const rows = item.lockers
          .map((locker) => {
            const selectable = !!(locker.canKill || locker.canStopService || locker.special === 'explorer');
            const isExplorer = locker.special === 'explorer';
            const isService = !isExplorer && !!locker.canStopService && !!locker.service;
            let badge = '';
            if (isExplorer) {
              badge = `<span class="locker-badge info" title="${escapeHtml(locker.reason || '结束后会自动重启资源管理器')}">资源管理器</span>`;
            } else if (isService) {
              badge = `<span class="locker-badge warn" title="将尝试停止该服务">服务 · ${escapeHtml(locker.service)}</span>`;
            } else if (locker.protected) {
              badge = `<span class="locker-badge" title="${escapeHtml(locker.reason || '受保护进程')}">受保护</span>`;
            }
            const iconName = isExplorer ? 'folder-open' : isService ? 'settings' : locker.protected ? 'shield' : 'cpu';
            return `
            <div class="locker-row ${locker.protected && !isService ? 'protected' : ''}">
              <label class="locker-check">
                <input type="checkbox" data-locker="1" data-target="${idx}" data-pid="${locker.pid}" data-start="${locker.startTime}" ${selectable ? 'checked' : 'disabled'} />
              </label>
              <div class="locker-icon">${icon(iconName, 16)}</div>
              <div class="locker-main">
                <div class="locker-name-line">
                  <span class="locker-name" title="${escapeHtml(locker.name)}">${escapeHtml(locker.name)}</span>
                  <span class="locker-pid">PID ${locker.pid}</span>
                </div>
                <div class="locker-path" title="${escapeHtml(locker.path || '')}">${escapeHtml(locker.path || '无法读取程序路径')}</div>
              </div>
              ${badge}
            </div>`;
          })
          .join('');
        return `
          <div class="locker-group" data-group="${idx}">
            <div class="locker-group-head">
              <div class="locker-group-icon">${icon(item.isDir ? 'folder' : 'file', 15)}</div>
              <div class="locker-group-text">
                <div class="locker-group-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</div>
                <div class="locker-group-path" title="${escapeHtml(item.path)}">${escapeHtml(item.path)}</div>
              </div>
              <span class="locker-group-count">${item.lockers.length} 个进程</span>
            </div>
            ${pathsHtml}
            ${rows || '<div class="locker-row"><div class="locker-main"><div class="locker-name">未识别到占用进程</div></div></div>'}
          </div>`;
      })
      .join('');

    syncLockersToolbar();
    dlg.showModal();
  }

  function syncLockersToolbar() {
    const body = $('#lockersBody');
    const boxes = $$('input[data-locker="1"]:not(:disabled)', body);
    const selectAll = $('#lockersSelectAll');
    selectAll.disabled = boxes.length === 0;
    selectAll.checked = boxes.length > 0 && boxes.every((box) => box.checked);
    $('#lockersKillBtn').disabled = boxes.length === 0;
    const hasLockers = state.lockedItems.some((item) => item.lockers.length > 0);
    $('#lockersUnlockBtn').disabled = !hasLockers;

    let missingSelection = false;
    state.lockedItems.forEach((item, idx) => {
      const groupBoxes = $$(`input[data-locker="1"][data-target="${idx}"]:not(:disabled)`, body);
      if (groupBoxes.length === 0 || !groupBoxes.some((box) => box.checked)) missingSelection = true;
    });
    $('#lockersHint').textContent = missingSelection
      ? '未选择进程的目标将登记为重启后删除'
      : '结束进程可能导致未保存的数据丢失';
  }

  function collectLockerDecisions() {
    const decisions = {};
    const body = $('#lockersBody');
    state.lockedItems.forEach((item, idx) => {
      const boxes = $$(`input[data-locker="1"][data-target="${idx}"]:not(:disabled)`, body);
      const pids = boxes.filter((box) => box.checked).map((box) => Number(box.dataset.pid));
      decisions[item.path] = pids.length > 0 ? { action: 'kill', pids } : { action: 'pending' };
    });
    return decisions;
  }

  async function resumeLockedFlow(lockedItems, decisions) {
    state.processing = true;
    state.cancelling = false;
    state.activePath = '';
    state.progressText = '';
    for (const entry of lockedItems) {
      const item = state.queue.find((q) => q.key === String(entry.path).toLowerCase());
      if (item) {
        item.status = 'processing';
        item.message = '';
        updateRow(item);
      }
    }
    updateActionState();
    openLogPanel(true);

    let res;
    try {
      res = await window.api.resumeLocked(lockedItems, decisions);
    } catch (err) {
      res = {
        results: lockedItems.map((entry) => ({ path: entry.path, status: 'failed', message: err.message })),
      };
    }

    state.processing = false;
    state.cancelling = false;
    state.activePath = '';
    state.progressText = '';
    applyResults(res.results);
    renderQueue();
    updateActionState();
    refreshPending();
    refreshLogs();
    summarizeResults(res.results);
  }

  function handleLockersKill() {
    const decisions = collectLockerDecisions();
    const items = state.lockedItems.slice();
    state.lockersResolved = true;
    $('#lockersDialog').close();
    resumeLockedFlow(items, decisions);
  }

  function handleLockersPending() {
    const decisions = {};
    for (const item of state.lockedItems) decisions[item.path] = { action: 'pending' };
    const items = state.lockedItems.slice();
    state.lockersResolved = true;
    $('#lockersDialog').close();
    resumeLockedFlow(items, decisions);
  }

  function handleLockersUnlock() {
    const decisions = {};
    for (const item of state.lockedItems) decisions[item.path] = { action: 'unlock' };
    const items = state.lockedItems.slice();
    state.lockersResolved = true;
    $('#lockersDialog').close();
    resumeLockedFlow(items, decisions);
  }

  function handleLockersSkip() {
    state.lockersResolved = true;
    $('#lockersDialog').close();
    renderQueue();
    updateActionState();
    toast('已保留目标，可稍后点击「被占用 · 处理」继续', 'info', 3200);
  }

  /* ---------- Engine events ---------- */

  function handleEngineEvent(event) {
    if (!event || !event.type) return;
    if (event.type === 'admin-notice') {
      toast(event.message || '管理员权限状态已更新', event.level === 'ok' ? 'success' : event.level === 'error' ? 'error' : 'warn', 4200);
      return;
    }
    if (event.type === 'log') {
      const match = /^\[([^\]]+)\]\s*(.*)$/.exec(event.line || '');
      state.liveLogs.push({
        time: match ? match[1].slice(11) : '',
        message: match ? match[2] : event.message || event.line || '',
        level: event.level || 'info',
      });
      if (state.liveLogs.length > 600) state.liveLogs.splice(0, state.liveLogs.length - 600);
      scheduleLogRender();
    } else if (event.type === 'item-start') {
      state.activePath = event.path || '';
      state.progressText = '';
      const item = state.queue.find((entry) => entry.key === String(event.path || '').toLowerCase());
      if (item && item.status !== 'processing') {
        item.status = 'processing';
        item.message = '';
        updateRow(item);
      }
      updateActionState();
    } else if (event.type === 'item-progress') {
      state.progressText = event.message || '';
      updateActionState();
    } else if (event.type === 'item-done') {
      const item = state.queue.find((entry) => entry.key === String(event.path || '').toLowerCase());
      if (item && event.result) {
        item.status = event.result.status;
        item.message = event.result.message || '';
        if (event.result.lockers) item.lockers = event.result.lockers;
        if (event.result.lockedPaths) item.lockedPaths = event.result.lockedPaths;
        updateRow(item);
      }
      state.progressText = '';
      updateActionState();
    }
  }

  /* ---------- Log panel ---------- */

  function scheduleLogRender() {
    if (logRenderScheduled) return;
    logRenderScheduled = true;
    requestAnimationFrame(() => {
      logRenderScheduled = false;
      renderLogLines();
    });
  }

  function renderLogLines() {
    const container = $('#logLines');
    const lines = state.liveLogs.slice(-200);
    $('#logCount').textContent = `${state.liveLogs.length} 行`;
    if (lines.length === 0) {
      container.innerHTML = '<div class="log-empty">暂无日志。开始删除后，处理过程会实时显示在这里。</div>';
      return;
    }
    container.innerHTML = lines
      .map(
        (line) => `
        <div class="log-line">
          <span class="log-time">${escapeHtml(line.time)}</span>
          <span class="log-msg ${escapeHtml(line.level)}">${escapeHtml(line.message)}</span>
        </div>`
      )
      .join('');
    const body = $('#logBody');
    body.scrollTop = body.scrollHeight;
  }

  function openLogPanel(open) {
    state.logPanelOpen = !!open;
    $('#logPanel').classList.toggle('open', state.logPanelOpen);
    $('#logToggle').setAttribute('aria-expanded', String(state.logPanelOpen));
    if (state.logPanelOpen) {
      renderLogLines();
      const body = $('#logBody');
      body.scrollTop = body.scrollHeight;
    }
  }

  async function copyLogs() {
    if (state.liveLogs.length === 0) {
      toast('暂无日志可复制', 'info', 2200);
      return;
    }
    const text = state.liveLogs.map((line) => `[${line.time}] ${line.message}`).join('\n');
    try {
      await window.api.writeClipboard(text);
      toast('已复制处理日志', 'success', 2200);
    } catch (err) {
      toast(`复制失败：${err.message}`, 'error');
    }
  }

  /* ---------- Pending view ---------- */

  async function refreshPending() {
    let res;
    try {
      res = await window.api.pendingList();
    } catch (err) {
      res = { ok: false, error: err.message, entries: [] };
    }
    if (res.ok) {
      state.pending = res.entries || [];
    } else {
      toast(`读取重启队列失败：${res.error}`, 'error');
    }
    renderPending();
    updatePendingBadge();
  }

  function updatePendingBadge() {
    const badge = $('#pendingBadge');
    badge.hidden = state.pending.length === 0;
    badge.textContent = String(state.pending.length);
  }

  function renderPending() {
    const entries = state.pending;
    $('#pendingCount').textContent = `${entries.length} 项`;
    $('#pendingEmpty').hidden = entries.length > 0;
    $('#pendingCancelAllBtn').disabled = entries.length === 0 || state.pendingBusy;
    $('#pendingList').innerHTML = entries
      .map(
        (entry) => `
        <div class="pending-row">
          <div class="pending-index">${entry.index}</div>
          <div class="pending-path" title="${escapeHtml(entry.display)}">${escapeHtml(entry.display)}</div>
          <button class="btn ghost sm" type="button" data-pending-cancel="${entry.index}" ${state.pendingBusy ? 'disabled' : ''}>
            ${icon('x', 14)}取消登记
          </button>
        </div>`
      )
      .join('');
  }

  async function cancelPending(index) {
    if (state.pendingBusy) return;
    const isAll = index === 'all';
    const ok = await askConfirm({
      title: isAll ? '取消全部重启删除登记？' : '取消这条重启删除登记？',
      desc: isAll
        ? '所有条目将从重启删除队列中移除，对应文件在重启后保留。此操作需要管理员授权。'
        : '该条目将从重启删除队列中移除，对应文件在重启后保留。此操作需要管理员授权。',
      okLabel: isAll ? '全部取消' : '取消登记',
    });
    if (!ok) return;

    state.pendingBusy = true;
    renderPending();
    let res;
    try {
      res = await window.api.pendingCancel(isAll ? 'all' : index);
    } catch (err) {
      res = { ok: false, error: 'exception', message: err.message };
    }
    state.pendingBusy = false;
    if (res && res.ok) {
      toast(res.removed > 0 ? `已取消 ${res.removed} 条重启删除登记` : '队列中没有需要取消的条目', res.removed > 0 ? 'success' : 'info', 3200);
    } else {
      const message = res && (res.error === 'cancelled' || res.error === 'need_admin')
        ? '需要管理员授权才能取消登记（已取消授权）'
        : (res && res.message) || '取消登记失败';
      toast(message, 'error', 4600);
    }
    refreshPending();
    refreshLogs();
  }

  /* ---------- History view ---------- */

  function parseLogLine(line) {
    const match = /^\[([^\]]+)\]\s*(.*)$/.exec(line);
    return match ? { time: match[1], message: match[2] } : { time: '', message: line };
  }

  function classifyLog(message) {
    if (/已删除|已结束占用进程|取消重启删除登记/.test(message)) return 'ok';
    if (/拒绝|失败|无法|保留/.test(message)) return 'error';
    if (/登记|已关闭|开始处理/.test(message)) return 'warn';
    return '';
  }

  async function refreshLogs() {
    try {
      state.logs = await window.api.readLogs(800);
    } catch {
      state.logs = [];
    }
    renderHistory();
  }

  function renderHistory() {
    const filter = state.historyFilter.trim().toLowerCase();
    const rows = state.logs
      .map(parseLogLine)
      .filter((row) => !filter || row.message.toLowerCase().includes(filter) || row.time.toLowerCase().includes(filter));
    $('#historyEmpty').hidden = rows.length > 0;
    if (rows.length === 0) {
      $('#historyEmpty').querySelector('.empty-title').textContent = filter ? '没有匹配的记录' : '暂无记录';
      $('#historyEmpty').querySelector('.empty-sub').textContent = filter ? '换个关键词试试' : '执行删除操作后，记录会显示在这里';
    }
    $('#historyList').innerHTML = rows
      .map((row) => {
        const level = classifyLog(row.message);
        return `
          <div class="history-row">
            <span class="history-dot ${level}"></span>
            <span class="history-time">${escapeHtml(row.time)}</span>
            <span class="history-msg ${level}">${escapeHtml(row.message)}</span>
          </div>`;
      })
      .join('');
  }

  /* ---------- Dialogs ---------- */

  function askConfirm(options) {
    return new Promise((resolve) => {
      const dlg = $('#askDialog');
      $('#askTitle').textContent = options.title || '确认操作';
      $('#askDesc').textContent = options.desc || '';
      const okBtn = $('#askOkBtn');
      okBtn.textContent = options.okLabel || '确认';
      okBtn.className = options.danger === false ? 'btn secondary' : 'btn danger';
      const onClose = () => {
        dlg.removeEventListener('close', onClose);
        resolve(dlg.returnValue === 'confirm');
      };
      dlg.addEventListener('close', onClose);
      dlg.returnValue = '';
      dlg.showModal();
    });
  }

  /* ---------- Settings / theme ---------- */

  function applyTheme() {
    const effective = state.settings.theme === 'system' ? (state.systemDark ? 'dark' : 'light') : state.settings.theme;
    document.documentElement.dataset.theme = effective;
    window.api.setOverlayTheme(effective === 'dark');
  }

  function syncSettingsUi() {
    $('#optConfirm').checked = !!state.settings.confirmBeforeDelete;
    $('#optAutoPending').checked = !!state.settings.autoPending;
    $('#setConfirm').checked = !!state.settings.confirmBeforeDelete;
    $('#setAutoPending').checked = !!state.settings.autoPending;
    $('#setAllowSystem').checked = !!state.settings.allowSystem;
    $('#allowSystemNotice').hidden = !state.settings.allowSystem;
    $('#sysWarning').hidden = !state.settings.allowSystem;
    $$('#themeSegmented button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.themeChoice === state.settings.theme);
    });
    const labels = { system: '跟随系统', light: '浅色', dark: '深色' };
    const icons = { system: 'monitor', light: 'sun', dark: 'moon' };
    const theme = labels[state.settings.theme] ? state.settings.theme : 'system';
    $('#themeBtn').innerHTML = `${icon(icons[theme], 15)}<span id="themeLabel">${labels[theme]}</span>`;
    renderAdminUi();
  }

  async function saveSettings(patch) {
    try {
      state.settings = await window.api.setSettings(patch);
    } catch (err) {
      toast(`保存设置失败：${err.message}`, 'error');
    }
    syncSettingsUi();
    applyTheme();
  }

  function cycleTheme() {
    const order = ['system', 'light', 'dark'];
    const next = order[(order.indexOf(state.settings.theme) + 1) % order.length];
    saveSettings({ theme: next });
  }

  function renderAdminUi() {
    const admin = state.admin || { processAdmin: false, serverActive: false, canAdmin: false };
    const card = $('#adminCard');
    card.classList.toggle('admin', admin.canAdmin);
    if (admin.processAdmin) {
      $('#adminTitle').textContent = '管理员权限';
      $('#adminSub').textContent = '当前进程已提权';
      $('#adminAction').textContent = '已授权';
      card.title = '当前以管理员身份运行，所有操作直接执行。';
    } else if (admin.serverActive) {
      $('#adminTitle').textContent = '管理员权限';
      $('#adminSub').textContent = '已授权，操作不再询问';
      $('#adminAction').textContent = '已授权';
      card.title = '已获得管理员权限，需要管理员的操作将直接执行，不再询问。';
    } else {
      $('#adminTitle').textContent = '标准权限';
      $('#adminSub').textContent = '点击授权管理员权限';
      $('#adminAction').textContent = '授权';
      card.title = '点击授权管理员权限；授权后需要管理员权限的操作将直接执行，不再询问。';
    }

    $('#adminSettingTitle').textContent = admin.canAdmin
      ? admin.processAdmin
        ? '管理员权限（当前进程已提权）'
        : '管理员权限（已授权）'
      : '标准权限';
    $('#adminSettingDesc').textContent = admin.canAdmin
      ? '需要管理员权限的操作将直接执行，不再询问'
      : '授权后，需要管理员权限的操作将直接执行，不再询问';
    const btn = $('#adminSettingBtn');
    if (admin.processAdmin) {
      btn.hidden = true;
    } else if (admin.serverActive) {
      btn.hidden = false;
      btn.textContent = '取消管理员授权';
      btn.dataset.action = 'revoke';
    } else {
      btn.hidden = false;
      btn.textContent = '授权管理员权限';
      btn.dataset.action = 'authorize';
    }
  }

  async function authorizeAdminFlow() {
    if (state.admin && state.admin.canAdmin) {
      toast('已获得管理员权限', 'info', 2200);
      return;
    }
    toast('正在请求管理员授权…', 'info', 2600);
    let res;
    try {
      res = await window.api.authorizeAdmin();
    } catch (err) {
      res = { ok: false, error: 'exception', message: err.message };
    }
    if (res.ok) {
      state.admin = { processAdmin: !!res.processAdmin, serverActive: !!res.serverActive, canAdmin: !!res.canAdmin };
      renderAdminUi();
      toast('已获得管理员权限，后续操作不再询问', 'success', 3600);
    } else if (res.error === 'cancelled') {
      toast('已取消管理员授权，继续以标准权限运行', 'warn', 3600);
    } else {
      toast(`管理员授权失败：${res.message || res.error}`, 'error', 4600);
    }
  }

  async function revokeAdminFlow() {
    let res;
    try {
      res = await window.api.revokeAdmin();
    } catch (err) {
      res = { ok: false, message: err.message };
    }
    if (res && res.ok) {
      state.admin = { processAdmin: !!res.processAdmin, serverActive: !!res.serverActive, canAdmin: !!res.canAdmin };
      renderAdminUi();
      toast('已取消管理员授权，恢复为标准权限', 'info', 3200);
    } else {
      toast('取消管理员授权失败', 'error', 3200);
    }
  }

  /* ---------- View switching ---------- */

  function switchView(view) {
    state.view = view;
    $$('.nav-item').forEach((btn) => btn.classList.toggle('active', btn.dataset.view === view));
    $$('.view').forEach((section) => section.classList.toggle('active', section.id === `view-${view}`));
    const titles = { delete: '删除', pending: '重启队列', history: '操作记录' };
    $('#topbarTitle').textContent = titles[view] || '';
    $('#actionBar').hidden = view !== 'delete';
    $('#content').scrollTop = 0;
    if (view === 'pending') refreshPending();
    if (view === 'history') refreshLogs();
  }

  /* ---------- Events ---------- */

  function bindEvents() {
    $$('.nav-item').forEach((btn) => btn.addEventListener('click', () => switchView(btn.dataset.view)));

    $('#pickFilesBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      pickFiles();
    });
    $('#pickFolderBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      pickFolder();
    });
    $('#pasteBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      pastePaths();
    });
    $('#dropzone').addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      pickFiles();
    });
    $('#dropzone').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        pickFiles();
      }
    });

    $('#queueList').addEventListener('click', (e) => {
      const actionEl = e.target.closest('[data-action]');
      if (!actionEl) return;
      const key = actionEl.dataset.key;
      const item = state.queue.find((entry) => entry.key === key);
      if (!item) return;
      if (actionEl.dataset.action === 'remove') {
        if (state.processing) return;
        state.queue = state.queue.filter((entry) => entry.key !== key);
        renderQueue();
        updateActionState();
      } else if (actionEl.dataset.action === 'resolve') {
        openLockersDialog([
          {
            path: item.path,
            name: item.name,
            isDir: item.isDir,
            lockers: item.lockers || [],
            lockedPaths: item.lockedPaths || [],
          },
        ]);
      }
    });
    $('#queueList').addEventListener('dblclick', (e) => {
      const row = e.target.closest('.queue-row');
      if (!row) return;
      const item = state.queue.find((entry) => entry.key === row.dataset.key);
      if (item && item.status !== 'refused') window.api.showInFolder(item.path);
    });

    $('#clearDoneBtn').addEventListener('click', () => {
      if (state.processing) return;
      state.queue = state.queue.filter((item) => !DONE.has(item.status));
      renderQueue();
      updateActionState();
    });
    $('#clearAllBtn').addEventListener('click', async () => {
      if (state.processing) return;
      if (getActionable().length > 0) {
        const ok = await askConfirm({
          title: '清空待删除列表？',
          desc: '列表中的项目将被移除，不会执行任何删除操作。',
          okLabel: '清空列表',
        });
        if (!ok) return;
      }
      state.queue = [];
      renderQueue();
      updateActionState();
    });

    $('#deleteBtn').addEventListener('click', startDeleteFlow);
    $('#cancelBtn').addEventListener('click', cancelDelete);

    $('#logToggle').addEventListener('click', () => openLogPanel(!state.logPanelOpen));
    $('#logToggle').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openLogPanel(!state.logPanelOpen);
      }
    });
    $('#logCopy').addEventListener('click', (e) => {
      e.stopPropagation();
      copyLogs();
    });

    $('#lockersSelectAll').addEventListener('change', (e) => {
      const checked = e.target.checked;
      $$('input[data-locker="1"]:not(:disabled)', $('#lockersBody')).forEach((box) => {
        box.checked = checked;
      });
      syncLockersToolbar();
    });
    $('#lockersBody').addEventListener('change', (e) => {
      if (e.target.matches('input[data-locker="1"]')) syncLockersToolbar();
    });
    $('#lockersKillBtn').addEventListener('click', handleLockersKill);
    $('#lockersUnlockBtn').addEventListener('click', handleLockersUnlock);
    $('#lockersPendingBtn').addEventListener('click', handleLockersPending);
    $('#lockersSkipBtn').addEventListener('click', handleLockersSkip);
    $('#lockersClose').addEventListener('click', handleLockersSkip);
    $('#lockersDialog').addEventListener('close', () => {
      if (!state.lockersResolved) handleLockersSkip();
    });

    $('#pendingRefreshBtn').addEventListener('click', refreshPending);
    $('#pendingCancelAllBtn').addEventListener('click', () => cancelPending('all'));
    $('#pendingList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pending-cancel]');
      if (!btn) return;
      cancelPending(Number(btn.dataset.pendingCancel));
    });

    $('#historySearch').addEventListener('input', (e) => {
      state.historyFilter = e.target.value || '';
      renderHistory();
    });
    $('#historyRefreshBtn').addEventListener('click', refreshLogs);
    $('#historyOpenBtn').addEventListener('click', () => window.api.openLog());
    $('#historyClearBtn').addEventListener('click', async () => {
      const ok = await askConfirm({
        title: '清空操作记录？',
        desc: '日志文件中的全部记录将被清空，此操作不可撤销。',
        okLabel: '清空记录',
      });
      if (!ok) return;
      await window.api.clearLogs();
      await refreshLogs();
      toast('已清空操作记录', 'success', 2400);
    });

    $('#adminCard').addEventListener('click', () => {
      if (state.admin && state.admin.canAdmin) {
        toast('已获得管理员权限，后续需要管理员权限的操作不再询问', 'info', 2800);
        return;
      }
      authorizeAdminFlow();
    });
    $('#adminSettingBtn').addEventListener('click', () => {
      if ($('#adminSettingBtn').dataset.action === 'revoke') revokeAdminFlow();
      else authorizeAdminFlow();
    });

    $('#themeBtn').addEventListener('click', cycleTheme);
    $('#settingsBtn').addEventListener('click', () => {
      syncSettingsUi();
      $('#settingsDialog').showModal();
    });
    $('#settingsClose').addEventListener('click', () => $('#settingsDialog').close());
    $('#themeSegmented').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-theme-choice]');
      if (!btn) return;
      saveSettings({ theme: btn.dataset.themeChoice });
    });
    $('#setConfirm').addEventListener('change', (e) => saveSettings({ confirmBeforeDelete: e.target.checked }));
    $('#setAutoPending').addEventListener('change', (e) => saveSettings({ autoPending: e.target.checked }));
    $('#setAllowSystem').addEventListener('change', async (e) => {
      const box = e.target;
      if (!box.checked) {
        await saveSettings({ allowSystem: false });
        toast('已关闭「允许删除系统文件」', 'info', 2600);
        return;
      }
      const ok = await askConfirm({
        title: '允许删除系统文件？',
        desc: '开启后，Windows 目录内的文件与带系统属性的文件也可以被删除。删除系统文件可能导致系统或程序无法正常运行，请仅在明确了解后果时使用。磁盘根目录、Windows 目录本身、系统保留目录与启动/分页文件仍会被拒绝。',
        okLabel: '我了解风险，开启',
      });
      if (!ok) {
        box.checked = false;
        return;
      }
      await saveSettings({ allowSystem: true });
      toast('已开启「允许删除系统文件」，请谨慎操作', 'warn', 3600);
    });
    $('#optConfirm').addEventListener('change', (e) => saveSettings({ confirmBeforeDelete: e.target.checked }));
    $('#optAutoPending').addEventListener('change', (e) => saveSettings({ autoPending: e.target.checked }));
    $('#openLogBtn').addEventListener('click', () => window.api.openLog());
    $('#clearLogBtn').addEventListener('click', async () => {
      const ok = await askConfirm({
        title: '清空操作记录？',
        desc: '日志文件中的全部记录将被清空，此操作不可撤销。',
        okLabel: '清空记录',
      });
      if (!ok) return;
      await window.api.clearLogs();
      await refreshLogs();
      toast('已清空操作记录', 'success', 2400);
    });

    let dragDepth = 0;
    const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
    const hideOverlay = () => {
      dragDepth = 0;
      $('#dropOverlay').classList.remove('active');
      $('#dropzone').classList.remove('dragging');
    };
    window.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth++;
      $('#dropOverlay').classList.add('active');
      $('#dropzone').classList.add('dragging');
    });
    window.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) hideOverlay();
    });
    window.addEventListener('drop', async (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      hideOverlay();
      const files = Array.from(e.dataTransfer.files || []);
      const paths = files
        .map((file) => {
          try {
            return window.api.getPathForFile(file);
          } catch {
            return '';
          }
        })
        .filter(Boolean);
      if (paths.length > 0) await addPaths(paths);
    });

    window.addEventListener('keydown', (e) => {
      const tag = document.activeElement && document.activeElement.tagName;
      const typing = tag === 'INPUT' || tag === 'TEXTAREA';
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        if (e.shiftKey) pickFolder();
        else pickFiles();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' && !typing) {
        e.preventDefault();
        pastePaths();
      } else if (e.key === 'F5') {
        e.preventDefault();
        if (state.view === 'pending') refreshPending();
        else if (state.view === 'history') refreshLogs();
      }
    });
  }

  /* ---------- Init ---------- */

  async function init() {
    window.Icons.hydrate();
    bindEvents();

    try {
      state.info = await window.api.getInfo();
    } catch {
      state.info = { version: '1.0.0', isAdmin: false, logFile: '', processAdmin: false, serverActive: false, canAdmin: false };
    }
    state.admin = {
      processAdmin: !!(state.info && state.info.processAdmin),
      serverActive: !!(state.info && state.info.serverActive),
      canAdmin: !!(state.info && state.info.canAdmin),
    };
    try {
      state.settings = await window.api.getSettings();
    } catch {
      // 使用默认设置
    }
    state.systemDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    window.api.onSystemTheme((dark) => {
      state.systemDark = !!dark;
      applyTheme();
    });
    window.api.onAdminChanged((status) => {
      if (!status) return;
      state.admin = {
        processAdmin: !!status.processAdmin,
        serverActive: !!status.serverActive,
        canAdmin: !!status.canAdmin,
      };
      renderAdminUi();
    });

    syncSettingsUi();
    applyTheme();
    renderAdminUi();
    $('#logPath').textContent = state.info.logFile || '';
    $('#aboutVersion').textContent = `v${state.info.version}`;

    renderQueue();
    updateActionState();
    renderLogLines();
    refreshPending();
    refreshLogs();

    window.api.onEngineEvent(handleEngineEvent);
    window.api.onInitialPaths((paths) => addPaths(paths));
  }

  init();
})();
