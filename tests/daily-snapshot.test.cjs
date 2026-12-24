const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const storageKey = 'hmjhi-daily-mau-history-v2';
const appId = 'C0000000000000000001';
const oldPoint = { date: '2026-11-11', mau: 185, source: 'page' };

function loadSnapshot(point = oldPoint) {
  const initial = { version: 2, profiles: {
    liang: { apps: { [appId]: { appName: '测试应用', months: { '2026-11': [point] } } } },
    legacy: { apps: { retained: { months: {} } } }
  } };
  const values = new Map([[storageKey, JSON.stringify(initial)]]);
  const context = {
    window: { localStorage: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value)
    } },
    document: { body: { innerText: '数据统计截至 2026-11-12 23:59' } }
  };
  const root = path.join(__dirname, '..');
  vm.runInNewContext(fs.readFileSync(path.join(root, 'history-store.js'), 'utf8'), context);
  // 只跳过页面启动，在隔离存储中执行实际的采集与趋势渲染函数。
  const source = fs.readFileSync(path.join(root, 'content.js'), 'utf8');
  const startup = source.lastIndexOf('  installTrendTooltip();');
  assert.ok(startup > 0);
  vm.runInNewContext(source.slice(0, startup) + `
    activeProfileId = 'liang';
    globalThis.snapshot = { cacheDailySnapshot, buildTrendCard, renderInlineTrend, detailMonthKey };
  })();`, context);
  return { ...context.snapshot, read: () => JSON.parse(values.get(storageKey)), context, initial };
}

test('新网页年月格式正常缓存昨天数据并更新图表和测算，保留历史及其他档案', () => {
  const snapshot = loadSnapshot();
  const details = [
    { month: '2026/10', mau: '59' },
    { month: '2026/11', mau: '212', rating: '暂无', ratingCount: '暂无' }
  ];
  snapshot.cacheDailySnapshot('测试应用', appId, details);
  snapshot.cacheDailySnapshot('测试应用', appId, details);
  const store = snapshot.read();
  const points = store.profiles.liang.apps[appId].months['2026-11'];
  assert.equal(points.length, 2);
  assert.deepEqual(points[0], oldPoint);
  assert.equal(points[1].date, '2026-11-12');
  assert.equal(points[1].mau, 212);
  assert.equal(points[1].source, 'page');
  assert.deepEqual(store.profiles.legacy, snapshot.initial.profiles.legacy);
  const { markup } = snapshot.buildTrendCard(appId, details, '暂不满足', '2026-11', '2026-11');
  assert.match(markup, /data-date="2026-11-12" data-mau="212" data-delta="27"/);
  assert.match(markup, /本月剩余天数<\/span><strong>18天/);
  assert.match(markup, /本月有效月活<\/span><strong>212/);
  assert.match(markup, /距400月活还差<\/span><strong>188/);
  assert.match(markup, /日均还需新增<\/span><strong class="hmjhi-daily-target">10.4\/天/);
});

test('历史月份仅展示所选年月的逐日记录及华为月末汇总', () => {
  const snapshot = loadSnapshot({ date: '2026-11-11', mau: 185, source: 'page' });
  const details = [
    { month: '2026/11', mau: '419', rating: '4.8', ratingCount: '20' },
    { month: '2027/11', mau: '22', rating: '暂无', ratingCount: '暂无' }
  ];
  snapshot.context.document.body.innerText = '数据统计截至 2027-11-02 23:59';
  snapshot.cacheDailySnapshot('测试应用', appId, details);
  const card = snapshot.buildTrendCard(appId, details, '满足', '2026-11', '2027-11');
  assert.equal(card.isQualified, true);
  assert.match(card.markup, /2026\/11月/);
  assert.match(card.markup, /有效月活<\/span><strong>419/);
  assert.match(card.markup, /月末评分<\/span><strong>4\.8/);
  assert.match(card.markup, /data-date="2026-11-11" data-mau="185"/);
  assert.doesNotMatch(card.markup, /data-date="2027-11-02"|本月剩余天数/);
  assert.deepEqual(snapshot.read().profiles.liang.apps[appId].months['2026-11'], [oldPoint]);
});

test('没有逐日记录的月份保留月汇总，不借用其他月份的数据点', () => {
  const snapshot = loadSnapshot();
  const details = [{ month: '2026/10', mau: '0', rating: '0', ratingCount: '0' }];
  const historical = snapshot.buildTrendCard(appId, details, '暂不满足', '2026-10', '2026-12');
  assert.match(historical.markup, /有效月活<\/span><strong>0/);
  assert.match(historical.markup, /本机暂无该月的逐日记录/);
  assert.doesNotMatch(historical.markup, /<svg/);
  const current = snapshot.buildTrendCard(appId, details, '暂不满足', '2026-12', '2026-12');
  assert.match(current.markup, /今天尚未形成可缓存的数据/);
  assert.doesNotMatch(current.markup, /<svg/);
});

test('兼容旧月份格式和带年月的月份，不接受无效月份', () => {
  const snapshot = loadSnapshot();
  for (const value of ['11', '11月', '2026/11', '2026-11', '2026年11月']) {
    assert.equal(snapshot.detailMonthKey(value, '2026'), '2026-11');
    snapshot.cacheDailySnapshot('测试应用', appId, [{ month: value, mau: '212' }]);
    assert.equal(snapshot.read().profiles.liang.apps[appId].months['2026-11'].at(-1).mau, 212);
  }
  for (const value of ['暂无', '2026/13', '0', '2026/11/12']) {
    assert.equal(snapshot.detailMonthKey(value, '2026'), null);
  }
});

test('相同月份不同年份不混写，缺少当前月或数值时不写入', () => {
  const snapshot = loadSnapshot();
  for (const details of [
    [{ month: '2025/11', mau: '999' }],
    [{ month: '2026/10', mau: '59' }],
    [{ month: '2026/11', mau: '暂无' }]
  ]) {
    snapshot.cacheDailySnapshot('测试应用', appId, details);
    assert.deepEqual(snapshot.read(), snapshot.initial);
  }
  snapshot.context.document.body.innerText = '数据统计截至 2027-01-02 23:59';
  snapshot.cacheDailySnapshot('测试应用', appId, [
    { month: '2026/01', mau: '999' }, { month: '2027/01', mau: '12' }
  ]);
  assert.equal(snapshot.read().profiles.liang.apps[appId].months['2027-01'][0].mau, 12);
});

test('页面采集仍保留手动锁定值', () => {
  const manual = { date: '2026-11-12', mau: 210, source: 'manual' };
  const snapshot = loadSnapshot(manual);
  snapshot.cacheDailySnapshot('测试应用', appId, [{ month: '2026/11', mau: '212' }]);
  assert.deepEqual(snapshot.read().profiles.liang.apps[appId].months['2026-11'], [manual]);
});

test('切换月份时历史图表使用独立配色，切回当月恢复达标或普通样式', () => {
  const snapshot = loadSnapshot();
  const cell = {};
  const row = { querySelector: () => cell };
  const details = [{ month: '2026/11', mau: '419', rating: '4.8', ratingCount: '20' }];
  for (const status of ['满足', '暂不满足']) {
    snapshot.renderInlineTrend(row, appId, details, status, '2026-11', '2026-12');
    assert.match(cell.innerHTML, /hmjhi-inline-trend-card is-historical"/);
    assert.match(cell.innerHTML, /历史月份 · 2026\/11月/);
    snapshot.renderInlineTrend(row, appId, details, status, '2026-11', '2026-11');
    assert.doesNotMatch(cell.innerHTML, /is-historical|历史月份/);
    assert.equal(cell.innerHTML.includes('is-qualified'), status === '满足');
  }
});

test('当月满 400 且暂不满足时单独配色，历史月份和华为已满足状态优先', () => {
  const snapshot = loadSnapshot();
  const cell = {};
  const row = { querySelector: () => cell };
  const render = (mau, status = '暂不满足', month = '2026-11') => {
    const details = [{ month: '2026/10', mau: '500' }, { month: '2026/11', mau }];
    snapshot.cacheDailySnapshot('测试应用', appId, details);
    snapshot.renderInlineTrend(row, appId, details, status, month, '2026-11');
    return cell.innerHTML.split('"')[1];
  };
  assert.equal(render('399'), 'hmjhi-inline-trend-card');
  assert.equal(render('400'), 'hmjhi-inline-trend-card is-mau-reached');
  assert.equal(render('409', '暂不满足', '2026-10'), 'hmjhi-inline-trend-card is-historical');
  assert.equal(render('409'), 'hmjhi-inline-trend-card is-mau-reached');
  assert.equal(render('409', '满足'), 'hmjhi-inline-trend-card is-qualified');
  assert.equal(render('暂无'), 'hmjhi-inline-trend-card');
});
