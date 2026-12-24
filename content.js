(() => {
  'use strict';

  const EXTENSION_ID = 'hmjhi';
  const TABLE_HEADER = '有效月活及评分';
  const DETAIL_TITLE = '有效活跃及评分明细数据';
  const APP_ID_PATTERN = /^C\d{19}$/;
  const GOAL_MAU = 400;
  const historyStore = globalThis.HMJHI_HISTORY;
  const personalConfig = globalThis.HMJHI_PERSONAL_CONFIG ?? {};
  const PRIORITY_APP_IDS = Array.isArray(personalConfig.priorityAppIds)
    ? personalConfig.priorityAppIds
    : [];
  const processedTables = new WeakSet();
  let collecting = false;
  let observerTimer = 0;
  let activeProfileId = null;
  let currentPortfolio = '';

  const SEEDED_HISTORY = Array.isArray(personalConfig.seededHistory)
    ? personalConfig.seededHistory
    : [];

  const sleep = (milliseconds) => new Promise((resolve) => {
    window.setTimeout(resolve, milliseconds);
  });

  async function waitFor(getValue, timeout = 5000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const value = getValue();
      if (value) {
        return value;
      }
      await sleep(40);
    }
    throw new Error('等待详情弹窗超时');
  }

  function findDataTable() {
    return Array.from(document.querySelectorAll('table')).find((table) => {
      const header = table.querySelector('thead');
      return header?.textContent?.includes(TABLE_HEADER)
        && header.textContent.includes('AppID');
    }) ?? null;
  }

  function getDataRows(table) {
    return Array.from(table.querySelectorAll('tbody > tr')).filter((row) => {
      const cells = row.querySelectorAll(':scope > td');
      const appId = cells[1]?.textContent?.trim() ?? '';
      return cells.length >= 3 && APP_ID_PATTERN.test(appId);
    });
  }

  function getNativeStatus(row) {
    return row.querySelector(':scope > td:nth-child(3) a.link-btn')?.textContent?.trim() ?? '';
  }

  function prioritizeRows(table) {
    const tbody = table.querySelector('tbody');
    if (!tbody) {
      return;
    }
    const rows = getDataRows(table);
    const priorityRank = new Map(PRIORITY_APP_IDS.map((appId, index) => [appId, index]));
    rows
      .map((row, originalIndex) => {
        const appId = row.querySelector(':scope > td:nth-child(2)')?.textContent?.trim() ?? '';
        const status = getNativeStatus(row);
        return {
          row,
          originalIndex,
          // “满足”排在后面；未满足或未知状态视为待处理项，排在前面。
          statusRank: status === '满足' ? 1 : 0,
          priorityRank: priorityRank.get(appId) ?? Number.MAX_SAFE_INTEGER
        };
      })
      .sort((left, right) => (
        left.statusRank - right.statusRank
        || left.priorityRank - right.priorityRank
        || left.originalIndex - right.originalIndex
      ))
      .forEach(({ row }) => tbody.appendChild(row));
  }

  function getSnapshotDate() {
    const match = document.body.innerText.match(/数据统计截至\s*(\d{4}-\d{2}-\d{2})/);
    return match?.[1] ?? null;
  }

  function dispatchClick(element) {
    element.dispatchEvent(new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      view: window
    }));
  }

  function findDetailModal() {
    return Array.from(document.querySelectorAll('.common-modal:not(.hidden) .common-modal-main')).find((modal) => (
      modal.textContent?.includes(DETAIL_TITLE)
    )) ?? null;
  }

  async function closeDetailModal(modal) {
    const closeButton = modal.querySelector('.close-btn');
    if (closeButton) {
      dispatchClick(closeButton);
    }
    await waitFor(() => (
      !document.contains(modal) || modal.parentElement?.classList.contains('hidden')
    ), 2500).catch(() => true);
  }

  function parseDetailRows(modal) {
    return Array.from(modal.querySelectorAll('tbody > tr')).map((row) => {
      const cells = Array.from(row.querySelectorAll(':scope > td'));
      return {
        month: cells[0]?.textContent?.trim() ?? '',
        mau: cells[1]?.textContent?.trim() ?? '暂无',
        rating: cells[2]?.textContent?.trim() ?? '暂无',
        ratingCount: cells[3]?.textContent?.trim() ?? '暂无'
      };
    }).filter((item) => item.month);
  }

  function isQualifiedMonth(item) {
    return Number(item.mau) >= GOAL_MAU
      && Number(item.rating) > 3
      && Number(item.ratingCount) >= 10;
  }

  function escapeHtml(value) {
    return String(value)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  }

  function renderDetails(cell, details, nativeStatus, appId, currentMonthKey, showTrend) {
    const previous = cell.querySelector(`.${EXTENSION_ID}-details`);
    const previousMonth = previous?.dataset.appId === appId
      ? previous.querySelector('[aria-pressed="true"]')?.dataset.month : null;
    previous?.remove();

    const year = currentMonthKey?.slice(0, 4);
    const months = details.map((item) => ({ item, key: detailMonthKey(item.month, year) }));
    const monthKeys = months.map(({ key }) => key).filter(Boolean).sort();
    const selectedMonth = [previousMonth, currentMonthKey].find((key) => monthKeys.includes(key))
      ?? monthKeys.at(-1) ?? currentMonthKey;

    const container = document.createElement('div');
    container.className = `${EXTENSION_ID}-details`;
    container.dataset.appId = appId;
    container.setAttribute('aria-label', `${nativeStatus}，有效月活及评分明细`);

    let selectedLine = null;
    months.forEach(({ item, key }) => {
      const line = document.createElement(key ? 'button' : 'div');
      line.className = [
        `${EXTENSION_ID}-month`,
        key && key !== currentMonthKey ? 'is-historical-month' : '',
        isQualifiedMonth(item) ? 'is-qualified-month' : ''
      ].filter(Boolean).join(' ');
      if (key) {
        line.type = 'button';
        line.dataset.month = key;
        line.setAttribute('aria-pressed', String(key === selectedMonth));
        if (key === selectedMonth) selectedLine = line;
        line.addEventListener('click', () => {
          if (line === selectedLine) return;
          showTrend(key);
          selectedLine?.setAttribute('aria-pressed', 'false');
          line.setAttribute('aria-pressed', 'true');
          selectedLine = line;
        });
      }

      const month = document.createElement('span');
      month.className = `${EXTENSION_ID}-month-label`;
      month.textContent = `${item.month.replace(/月$/, '')}月`;

      const mau = document.createElement('span');
      mau.className = `${EXTENSION_ID}-mau`;
      mau.innerHTML = `月活 <strong>${escapeHtml(item.mau)}</strong>`;

      const rating = document.createElement('span');
      rating.className = `${EXTENSION_ID}-rating`;
      rating.textContent = item.rating === '暂无'
        ? '评分暂无'
        : `★ ${item.rating}（${item.ratingCount}个）`;

      line.append(month, mau, rating);
      container.appendChild(line);
    });

    const status = document.createElement('div');
    status.className = `${EXTENSION_ID}-native-status`;
    if (nativeStatus === '满足') {
      status.classList.add('is-qualified');
    }
    status.textContent = `页面判定：${nativeStatus}`;
    container.appendChild(status);
    cell.appendChild(container);
    showTrend(selectedMonth);
  }

  function renderFailure(cell, message) {
    cell.querySelector(`.${EXTENSION_ID}-details`)?.remove();
    const failure = document.createElement('div');
    failure.className = `${EXTENSION_ID}-details ${EXTENSION_ID}-error`;
    failure.textContent = message;
    cell.appendChild(failure);
  }

  function readHistoryStore() {
    if (!activeProfileId) return null;
    const store = historyStore.readStore(window.localStorage);
    return store.profiles[activeProfileId] ? store : null;
  }

  function writeHistoryStore(store) {
    try {
      historyStore.writeStore(window.localStorage, store);
    } catch {
      // 页面禁用本地存储时仍保留表格增强，不中断读取。
    }
  }

  function upsertHistoryPoint(store, point) {
    const app = store.apps[point.appId] ?? {
      appId: point.appId,
      appName: point.appName,
      months: {}
    };
    app.appName = point.appName;
    const points = Array.isArray(app.months[point.month]) ? app.months[point.month] : [];
    const existingIndex = points.findIndex((item) => item.date === point.date);
    const existing = existingIndex >= 0 ? points[existingIndex] : null;
    const source = point.source ?? 'page';
    if (existing?.source === 'manual' && source !== 'manual') {
      return;
    }
    const normalized = {
      date: point.date,
      mau: Number(point.mau),
      rating: point.rating ?? null,
      ratingCount: point.ratingCount ?? null,
      source
    };
    if (existingIndex >= 0) {
      points[existingIndex] = normalized;
    } else {
      points.push(normalized);
    }
    points.sort((left, right) => left.date.localeCompare(right.date));
    app.months[point.month] = points.slice(-62);
    store.apps[point.appId] = app;
  }

  function seedKnownHistory() {
    const store = readHistoryStore();
    if (!store || activeProfileId !== historyStore.LEGACY_PROFILE_ID) return;
    SEEDED_HISTORY.forEach((point) => upsertHistoryPoint(store.profiles[activeProfileId], point));
    writeHistoryStore(store);
  }

  function detailMonthKey(value, fallbackYear) {
    // 兼容旧版纯月份和新版带年份的月份，保留年份以免跨年误配。
    const match = String(value).trim().match(/^(?:(\d{4})\s*[年/-]\s*)?(\d{1,2})\s*月?$/);
    if (!match) return null;
    const month = Number(match[2]);
    if (month < 1 || month > 12) return null;
    const year = match[1] ?? fallbackYear;
    return year ? `${year}-${String(month).padStart(2, '0')}` : null;
  }

  function currentMonthDetail(details, date) {
    if (!date) return;
    const monthKey = date.slice(0, 7);
    return details.find((item) => detailMonthKey(item.month, date.slice(0, 4)) === monthKey
      && /^\d+$/.test(item.mau));
  }

  function cacheDailySnapshot(appName, appId, details, date = getSnapshotDate()) {
    const currentMonth = currentMonthDetail(details, date);
    if (!currentMonth) return;

    const store = readHistoryStore();
    if (!store) return;
    upsertHistoryPoint(store.profiles[activeProfileId], {
      date,
      appName,
      appId,
      month: date.slice(0, 7),
      mau: Number(currentMonth.mau),
      rating: currentMonth.rating === '暂无' ? null : currentMonth.rating,
      ratingCount: currentMonth.ratingCount === '暂无' ? null : currentMonth.ratingCount,
      source: 'page'
    });
    writeHistoryStore(store);
  }

  function getGoalPlan(monthKey, latestDate, latestMau) {
    const [year, month] = monthKey.split('-').map(Number);
    const totalDays = new Date(year, month, 0).getDate();
    const snapshotInMonth = latestDate.startsWith(`${monthKey}-`);
    const snapshotDay = snapshotInMonth ? Number(latestDate.slice(8, 10)) : totalDays;
    const remainingDays = Math.max(0, totalDays - snapshotDay);
    const remainingMau = Math.max(0, GOAL_MAU - latestMau);
    const dailyNeeded = remainingMau === 0
      ? 0
      : (remainingDays > 0 ? remainingMau / remainingDays : null);
    return { remainingDays, remainingMau, dailyNeeded };
  }

  // 只比较相邻自然日，不将上一条记录误当成前一天。
  function dailyDelta(points, point) {
    const previousDay = new Date(`${point.date}T00:00:00Z`);
    if (!Number.isFinite(previousDay.getTime())) return null;
    previousDay.setUTCDate(previousDay.getUTCDate() - 1);
    const previousKey = previousDay.toISOString().slice(0, 10);
    const previous = points.find((item) => item.date === previousKey);
    if (!previous || !Number.isFinite(Number(previous.mau)) || !Number.isFinite(Number(point.mau))) return null;
    return Number(point.mau) - Number(previous.mau);
  }

  function buildTrendSvg(points, gradientId) {
    const width = 404;
    const height = 158;
    const padding = { left: 34, right: 18, top: 26, bottom: 28 };
    const plotWidth = width - padding.left - padding.right;
    const plotHeight = height - padding.top - padding.bottom;
    const values = points.map((point) => Number(point.mau));
    let minValue = Math.min(...values);
    let maxValue = Math.max(...values);
    if (minValue === maxValue) {
      minValue = Math.max(0, minValue - 1);
      maxValue += 1;
    } else {
      const margin = Math.max(2, Math.round((maxValue - minValue) * 0.12));
      minValue = Math.max(0, minValue - margin);
      maxValue += margin;
    }

    const timeFor = (point) => Date.parse(`${point.date}T00:00:00Z`);
    const firstTime = timeFor(points[0]);
    const duration = timeFor(points.at(-1)) - firstTime;
    const xFor = (point) => (
      padding.left + (duration ? (timeFor(point) - firstTime) / duration : 0.5) * plotWidth
    );
    const yFor = (value) => (
      padding.top + ((maxValue - value) / (maxValue - minValue)) * plotHeight
    );
    const coordinates = points.map((point) => ({
      x: xFor(point),
      y: yFor(Number(point.mau)),
      ...point
    }));
    const path = coordinates.map((point, index) => (
      `${index === 0 ? 'M' : 'L'} ${point.x.toFixed(1)} ${point.y.toFixed(1)}`
    )).join(' ');
    const areaPath = `${path} L ${coordinates.at(-1).x.toFixed(1)} ${(padding.top + plotHeight).toFixed(1)} L ${coordinates[0].x.toFixed(1)} ${(padding.top + plotHeight).toFixed(1)} Z`;
    const gridValues = [maxValue, Math.round((maxValue + minValue) / 2), minValue];

    const grid = gridValues.map((value) => {
      const y = yFor(value);
      return `
        <line x1="${padding.left}" y1="${y.toFixed(1)}" x2="${width - padding.right}" y2="${y.toFixed(1)}" class="hmjhi-grid-line" />
        <text x="${padding.left - 7}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="hmjhi-axis-label">${value}</text>
      `;
    }).join('');

    const chartDensityClass = points.length > 20
      ? ' is-very-dense'
      : (points.length > 10 ? ' is-dense' : '');
    const labels = coordinates.map((point, index) => {
      const delta = dailyDelta(points, point);
      const labelOffset = points.length > 14 && index % 2 === 1 ? 15 : 9;
      const hitRadius = Math.min(10,
        (point.x - (coordinates[index - 1]?.x ?? -Infinity)) / 2,
        ((coordinates[index + 1]?.x ?? Infinity) - point.x) / 2);
      return `
        <g class="hmjhi-point-group" data-date="${escapeHtml(point.date)}" data-mau="${escapeHtml(String(point.mau))}" data-delta="${delta === null ? '' : delta}">
          <circle cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="3.5" class="hmjhi-chart-point" />
          <text x="${point.x.toFixed(1)}" y="${(point.y - labelOffset).toFixed(1)}" text-anchor="middle" class="hmjhi-point-label">${point.mau}</text>
          <circle cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="${hitRadius.toFixed(1)}" fill="transparent" pointer-events="all" />
        </g>
      `;
    }).join('');

    return `
      <svg class="hmjhi-chart${chartDensityClass}" viewBox="0 0 ${width} ${height}" aria-label="每日有效月活折线图">
        <defs>
          <linearGradient id="${gradientId}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--hmjhi-trend-color)" stop-opacity="0.22" />
            <stop offset="100%" stop-color="var(--hmjhi-trend-color)" stop-opacity="0.02" />
          </linearGradient>
        </defs>
        ${grid}
        <path d="${areaPath}" class="hmjhi-chart-area" style="fill: url(#${gradientId})" />
        <path d="${path}" class="hmjhi-chart-line" />
        ${labels}
        ${points.length === 1
          ? `<text x="${xFor(points[0])}" y="${height - 7}" text-anchor="middle" class="hmjhi-axis-label">${escapeHtml(points[0].date.slice(5))}</text>`
          : `<text x="${padding.left}" y="${height - 7}" text-anchor="start" class="hmjhi-axis-label">${escapeHtml(points[0].date.slice(5))}</text>
             <text x="${width - padding.right}" y="${height - 7}" text-anchor="end" class="hmjhi-axis-label">${escapeHtml(points.at(-1).date.slice(5))}</text>`}
      </svg>
    `;
  }

  function buildTrendCard(appId, details, nativeStatus, monthKey, currentMonthKey) {
    const store = readHistoryStore();
    const app = store?.profiles[activeProfileId]?.apps[appId];
    const cachedPoints = app?.months?.[monthKey];
    const points = Array.isArray(cachedPoints) ? cachedPoints : [];
    const gradientId = `${EXTENSION_ID}-area-${appId}`;
    const year = currentMonthKey?.slice(0, 4);
    const isQualified = nativeStatus === '满足';

    if (monthKey && monthKey !== currentMonthKey) {
      const detail = details.find((item) => detailMonthKey(item.month, year) === monthKey);
      const mau = detail?.mau ?? '暂无';
      const gap = /^\d+$/.test(mau) ? Math.max(0, GOAL_MAU - Number(mau)) : '暂无';
      const qualified = isQualified && Boolean(detail && isQualifiedMonth(detail));
      return {
        isQualified: qualified,
        isHistorical: true,
        markup: `
          <div class="hmjhi-trend-month">历史月份 · ${monthKey.replace('-', '/')}月</div>
          <div class="hmjhi-trend-metrics">
            <div><span>有效月活</span><strong>${escapeHtml(mau)}</strong></div>
            <div><span>距400月活还差</span><strong>${gap}</strong></div>
            <div><span>月末评分</span><strong>${escapeHtml(detail?.rating ?? '暂无')}</strong></div>
            <div><span>评分个数</span><strong>${escapeHtml(detail?.ratingCount ?? '暂无')}</strong></div>
          </div>
          ${points.length
            ? buildTrendSvg(points, gradientId)
            : '<div class="hmjhi-empty-trend">本机暂无该月的逐日记录。</div>'}
        `
      };
    }

    if (!points.length) {
      return {
        isQualified,
        markup: '<div class="hmjhi-empty-trend">今天尚未形成可缓存的数据。</div>'
      };
    }

    const qualifiedMonth = details.find(isQualifiedMonth) ?? null;
    const latest = points.at(-1);
    const goalPlan = getGoalPlan(monthKey, latest.date, latest.mau);
    const dailyNeededLabel = goalPlan.dailyNeeded === null
      ? '本月已结束'
      : `${Number(goalPlan.dailyNeeded.toFixed(1))}/天`;
    const metrics = isQualified && qualifiedMonth
      ? `
        <div><span>激励状态</span><strong class="hmjhi-qualified-value">已达标</strong></div>
        <div><span>达标月份</span><strong>${qualifiedMonth.month}月</strong></div>
        <div><span>达标月活</span><strong>${qualifiedMonth.mau}</strong></div>
        <div><span>月末评分</span><strong>${qualifiedMonth.rating}</strong></div>
      `
      : `
        <div><span>本月有效月活</span><strong>${latest.mau}</strong></div>
        <div><span>距400月活还差</span><strong>${goalPlan.remainingMau}</strong></div>
        <div><span>本月剩余天数</span><strong>${goalPlan.remainingDays}天</strong></div>
        <div><span>日均还需新增</span><strong class="hmjhi-daily-target">${dailyNeededLabel}</strong></div>
      `;
    return {
      isQualified,
      markup: `
        <div class="hmjhi-trend-metrics">${metrics}</div>
        ${buildTrendSvg(points, gradientId)}
      `
    };
  }

  function ensureTrendHeader(table) {
    const headerRow = table.querySelector('thead > tr');
    if (!headerRow || headerRow.querySelector(`.${EXTENSION_ID}-trend-header`)) {
      return;
    }
    const referenceHeader = headerRow.querySelector(':scope > th:nth-child(3)');
    const header = referenceHeader?.cloneNode(true) ?? document.createElement('th');
    header.className = `${EXTENSION_ID}-trend-header`;
    header.setAttribute('width', '460');
    header.querySelector('.tips-icon')?.remove();
    const label = header.querySelector('.t-cell > span');
    if (label) {
      label.textContent = '每日月活趋势';
    } else {
      header.innerHTML = '<div class="t-cell"><span>每日月活趋势</span></div>';
    }
    headerRow.appendChild(header);
  }

  function renderInlineTrend(row, appId, details, nativeStatus, monthKey, currentMonthKey) {
    let cell = row.querySelector(`:scope > .${EXTENSION_ID}-trend-cell`);
    if (!cell) {
      cell = document.createElement('td');
      cell.className = `${EXTENSION_ID}-trend-cell`;
      row.appendChild(cell);
    }
    const card = buildTrendCard(appId, details, nativeStatus, monthKey, currentMonthKey);
    let trendClass = '';
    if (card.isHistorical) {
      trendClass = ' is-historical';
    } else if (card.isQualified) {
      trendClass = ' is-qualified';
    } else if (nativeStatus === '暂不满足'
      && Number(currentMonthDetail(details, currentMonthKey)?.mau) >= GOAL_MAU) {
      trendClass = ' is-mau-reached';
    }
    cell.innerHTML = `<section class="${EXTENSION_ID}-inline-trend-card${trendClass}">${card.markup}</section>`;
  }

  function resolveCurrentProfile(table) {
    const appIds = getDataRows(table).map((row) => (
      row.querySelector(':scope > td:nth-child(2)')?.textContent?.trim() ?? ''
    )).sort();
    const portfolio = appIds.join('|');
    if (!portfolio || portfolio === currentPortfolio) return;
    currentPortfolio = portfolio;
    try {
      activeProfileId = historyStore.resolveProfile(
        window.localStorage, appIds, personalConfig.accountPortfolios
      );
      seedKnownHistory();
    } catch {
      activeProfileId = null;
    }
  }

  async function collectRow(row) {
    const cells = row.querySelectorAll(':scope > td');
    const appName = cells[0]?.textContent?.trim() ?? '未知应用';
    const appId = cells[1]?.textContent?.trim() ?? '';
    const statusCell = cells[2];
    const trigger = statusCell?.querySelector('a.link-btn');
    if (!statusCell || !trigger) {
      throw new Error('未找到详情入口');
    }

    const nativeStatus = trigger.textContent?.trim() || '未知';
    trigger.classList.add(`${EXTENSION_ID}-native-trigger`);

    const existingModal = findDetailModal();
    if (existingModal) {
      await closeDetailModal(existingModal);
    }

    dispatchClick(trigger);
    const modal = await waitFor(findDetailModal);
    const details = parseDetailRows(modal);
    await closeDetailModal(modal);

    if (!details.length) {
      throw new Error('详情中没有月份数据');
    }
    const snapshotDate = getSnapshotDate();
    const currentMonthKey = snapshotDate?.slice(0, 7);
    cacheDailySnapshot(appName, appId, details, snapshotDate);
    renderDetails(statusCell, details, nativeStatus, appId, currentMonthKey, (monthKey) => {
      renderInlineTrend(row, appId, details, nativeStatus, monthKey, currentMonthKey);
    });
  }

  async function collect(table, force = false) {
    if (collecting) {
      return;
    }
    if (!force && processedTables.has(table)) {
      return;
    }

    collecting = true;
    processedTables.add(table);
    table.classList.add(`${EXTENSION_ID}-data-table`);
    ensureTrendHeader(table);
    prioritizeRows(table);
    const rows = getDataRows(table);
    const thirdHeader = table.querySelector('thead th:nth-child(3)');
    if (thirdHeader) {
      thirdHeader.style.width = '300px';
    }

    document.body.classList.add(`${EXTENSION_ID}-collecting`);
    for (const row of rows) {
      const cells = row.querySelectorAll(':scope > td');
      try {
        await collectRow(row);
      } catch (error) {
        renderFailure(cells[2], error instanceof Error ? error.message : '读取失败');
      }
      await sleep(60);
    }
    document.body.classList.remove(`${EXTENSION_ID}-collecting`);
    collecting = false;
  }

  function scheduleCollection() {
    window.clearTimeout(observerTimer);
    observerTimer = window.setTimeout(() => {
      const table = findDataTable();
      if (table) {
        resolveCurrentProfile(table);
        const hasUnprocessedRows = getDataRows(table).some((row) => (
          !row.querySelector(`.${EXTENSION_ID}-details`)
        ));
        collect(table, hasUnprocessedRows);
      }
    }, 250);
  }

  function installTrendTooltip() {
    document.getElementById(`${EXTENSION_ID}-trend-tooltip`)?.remove();
    const tooltip = document.createElement('div');
    tooltip.id = `${EXTENSION_ID}-trend-tooltip`;
    tooltip.className = 'hmjhi-hover-tooltip';
    tooltip.hidden = true;
    tooltip.setAttribute('role', 'tooltip');
    const date = document.createElement('div');
    date.className = 'hmjhi-hover-date';
    const metric = document.createElement('div');
    metric.className = 'hmjhi-hover-metric';
    const label = document.createElement('span');
    label.textContent = '有效月活';
    const value = document.createElement('strong');
    metric.append(label, value);
    const change = document.createElement('div');
    change.className = 'hmjhi-hover-metric hmjhi-hover-change';
    const changeLabel = document.createElement('span');
    changeLabel.textContent = '较前一天';
    const changeValue = document.createElement('strong');
    change.append(changeLabel, changeValue);
    tooltip.append(date, metric, change);
    document.body.append(tooltip);
    let activePoint = null;
    const hide = () => { tooltip.hidden = true; activePoint = null; };
    document.addEventListener('pointermove', (event) => {
      const point = event.target instanceof Element
        ? event.target.closest('.hmjhi-point-group') : null;
      if (!point) { hide(); return; }
      if (activePoint !== point) {
        activePoint = point;
        const [year, month, day] = point.dataset.date.split('-');
        date.textContent = `${year}年${Number(month)}月${Number(day)}日`;
        value.textContent = point.dataset.mau;
        const delta = point.dataset.delta;
        changeValue.textContent = delta === '' || delta === undefined
          ? '暂无' : (Number(delta) > 0 ? `+${delta}` : delta);
        tooltip.classList.toggle('is-historical', Boolean(point.closest('.is-historical')));
        tooltip.classList.toggle('is-qualified', Boolean(point.closest('.is-qualified')));
        tooltip.classList.toggle('is-mau-reached', Boolean(point.closest('.is-mau-reached')));
      }
      tooltip.hidden = false;
      const bounds = tooltip.getBoundingClientRect();
      // 优先显示在指针右下方，临近视口边缘时翻转并保留边距。
      const left = event.clientX + 12 + bounds.width > window.innerWidth - 8
        ? event.clientX - bounds.width - 12 : event.clientX + 12;
      const top = event.clientY + 12 + bounds.height > window.innerHeight - 8
        ? event.clientY - bounds.height - 12 : event.clientY + 12;
      tooltip.style.left = `${Math.max(8, left)}px`;
      tooltip.style.top = `${Math.max(8, top)}px`;
    });
    document.addEventListener('pointerout', (event) => {
      if (!event.relatedTarget) hide();
    });
    document.addEventListener('scroll', hide, true);
    window.addEventListener('blur', hide);
    window.addEventListener('resize', hide);
  }

  installTrendTooltip();
  const observer = new MutationObserver(scheduleCollection);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  scheduleCollection();
})();
