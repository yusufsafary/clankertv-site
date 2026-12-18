const API = 'https://clankertv-api.houseartbase.workers.dev';
const OFFICIAL_CA = '';
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = a => a ? a.slice(0, 6) + '…' + a.slice(-4) : '';
const fmt = (n, digits = 2) => {
  n = Number(n || 0);
  if (!Number.isFinite(n)) return '0';
  if (Math.abs(n) >= 1e9) return (n / 1e9).toFixed(digits) + 'B';
  if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(digits) + 'M';
  if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(digits) + 'K';
  return n.toLocaleString('en-US', { maximumFractionDigits: digits });
};
const money = n => '$' + fmt(n, Number(n) >= 1000 ? 1 : 2);
const age = sec => {
  sec = Math.max(0, Math.round(Number(sec || 0)));
  if (sec < 60) return sec + ' sec ago';
  if (sec < 3600) return Math.round(sec / 60) + ' min ago';
  return Math.round(sec / 3600) + ' hr ago';
};
const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} },
};
let liveData = null;
let rankedCams = [];
let activeFilter = 'ALL';
let soundOn = store.get('ctv-sound', false);
let lastAlarmTx = store.get('ctv-last-alarm', '');

function toast(message) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 4200);
}
function beep() {
  if (!soundOn) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(.001, ctx.currentTime + .35);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + .36);
  } catch {}
}
async function fetchJson(url) {
  const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(9000) });
  if (!res.ok) throw new Error('Request failed: ' + res.status);
  return res.json();
}
async function enrichMarket(cams) {
  try {
    const best = {};
    const pairSets = await Promise.all([0, 20].map(async offset => {
      const addresses = cams.slice(offset, offset + 20).map(c => c.contract).join(',');
      if (!addresses) return [];
      const data = await fetchJson('https://api.dexscreener.com/latest/dex/tokens/' + addresses);
      return data.pairs || [];
    }));
    for (const p of pairSets.flat()) {
      if (p.chainId !== 'base') continue;
      const key = (p.baseToken?.address || '').toLowerCase();
      const score = (p.volume?.h1 || 0) + (p.liquidity?.usd || 0) / 100;
      if (!best[key] || score > best[key]._score) best[key] = { ...p, _score: score };
    }
    for (const cam of cams) {
      const p = best[cam.contract.toLowerCase()];
      if (!p) continue;
      cam.priceUsd = Number(p.priceUsd || cam.priceUsd || 0);
      cam.marketCap = Number(p.marketCap || p.fdv || cam.marketCap || 0);
      cam.volumeM5 = Number(p.volume?.m5 || 0);
      cam.volumeH1 = Number(p.volume?.h1 || 0);
      cam.volume24h = Number(p.volume?.h24 || cam.volume24h || 0);
      cam.buysH1 = Number(p.txns?.h1?.buys || 0);
      cam.sellsH1 = Number(p.txns?.h1?.sells || 0);
      cam.liquidityUsd = Number(p.liquidity?.usd || cam.liquidityUsd || 0);
      cam.pairUrl = p.url || cam.pairUrl;
      if (!cam.image && p.info?.imageUrl) cam.image = p.info.imageUrl;
    }
  } catch {}
  return cams.map(cam => ({
    ...cam,
    liveScore: (cam.volumeH1 || 0) + (cam.volumeM5 || 0) * 6 + (cam.buysH1 || 0) * 8 + Math.max(0, 180 - (cam.ageMin || 0)) + (cam.latestMove ? 500 : 0),
  })).sort((a, b) => b.liveScore - a.liveScore).slice(0, 10).map((cam, i) => ({ ...cam, rank: i + 1 }));
}
function heroCam() {
  return rankedCams.find(c => c.latestMove) || rankedCams[0] || null;
}
function renderHero() {
  const cam = heroCam();
  if (!cam) return;
  const screen = $('#screen');
  const move = cam.latestMove;
  if (screen) screen.classList.toggle('alarm', Boolean(move));
  $('#cam-label').textContent = 'CAM ' + String(cam.rank).padStart(2, '0');
  const screenImg = $('#screen-img');
  screenImg.onerror = () => { screenImg.onerror = null; screenImg.src = '/img/logo.svg?v=4'; };
  screenImg.src = cam.image || '/img/logo.svg?v=4';
  $('#screen-img').alt = cam.symbol + ' logo';
  $('#screen-symbol').textContent = '$' + cam.symbol;
  $('#screen-sub').textContent = cam.status + ' · DEV HOLDS ' + cam.devPct.toFixed(2) + '%';
  $('#alert-kicker').textContent = move ? 'DEV MOVED' : 'NOW WATCHING';
  $('#alert-token').textContent = '$' + cam.symbol;
  $('#alert-meta').innerHTML = move
    ? '<b>' + fmt(move.amount) + '</b> moved · ' + move.pctSupply.toFixed(2) + '% supply · ' + age(move.ageSec)
    : '<b>' + cam.devPct.toFixed(2) + '%</b> held by dev wallet · ' + money(cam.volumeH1) + ' volume in one hour';
  const proof = $('#proof-btn');
  proof.href = move?.proof || cam.devUrl;
  proof.textContent = move ? 'TX PROOF ↗' : 'DEV WALLET ↗';
  const alarmBtn = $('#alarm-btn');
  alarmBtn.dataset.tx = move?.tx || '';
  alarmBtn.dataset.symbol = cam.symbol;
  alarmBtn.textContent = move ? 'PRESS ALARM' : 'ARM ALARM';
}
function detailHtml(cam) {
  const move = cam.latestMove;
  return '<div class="detail-grid">' +
    stat('DEV HOLDS', cam.devPct.toFixed(2) + '%') +
    stat('DEV BALANCE', fmt(cam.devBalance)) +
    stat('VOLUME 1H', money(cam.volumeH1)) +
    stat('MARKET CAP', money(cam.marketCap)) +
    stat('BUYS / SELLS 1H', cam.buysH1 + ' / ' + cam.sellsH1) +
    stat('LIQUIDITY', money(cam.liquidityUsd)) +
    stat('AGE', cam.ageMin < 60 ? cam.ageMin + ' min' : Math.round(cam.ageMin / 60) + ' hr') +
    stat('LATEST MOVE', move ? fmt(move.amount) + ' · ' + age(move.ageSec) : 'None in one hour') +
    '</div><div class="link-row">' +
    '<a href="' + esc(cam.clankerUrl) + '" target="_blank" rel="noopener">Clanker ↗</a>' +
    (cam.pairUrl ? '<a href="' + esc(cam.pairUrl) + '" target="_blank" rel="noopener">Chart ↗</a>' : '') +
    '<a href="' + esc(cam.devUrl) + '" target="_blank" rel="noopener">Dev wallet ↗</a>' +
    (move ? '<a href="' + esc(move.proof) + '" target="_blank" rel="noopener">Move proof ↗</a>' : '') +
    '<button type="button" data-copy="' + esc(cam.contract) + '">Copy CA</button>' +
    '<button type="button" data-watch="' + esc(cam.contract) + '" data-dev="' + esc(cam.dev) + '">Pin camera</button>' +
    '</div><p class="small" style="margin-top:14px">CA ' + esc(cam.contract) + '<br>Dev ' + esc(cam.dev) + '</p>';
}
const stat = (label, value) => '<div class="stat"><span>' + esc(label) + '</span><b>' + esc(value) + '</b></div>';
function renderCams() {
  const list = $('#cam-list');
  if (!list) return;
  const rows = rankedCams.filter(c => activeFilter === 'ALL' || c.status === activeFilter);
  list.innerHTML = rows.length ? rows.map(cam =>
    '<div><button class="cam-row" type="button" data-cam="' + esc(cam.contract) + '" aria-expanded="false">' +
    '<img src="' + esc(cam.image || '/img/logo.svg?v=4') + '" width="46" height="46" alt="" loading="lazy" onerror="this.src=\'/img/logo.svg?v=4\'">' +
    '<span class="cam-main"><span class="cam-name">$' + esc(cam.symbol) + '</span><span class="cam-sub">dev holds ' + cam.devPct.toFixed(2) + '% · ' + money(cam.volumeH1) + ' vol 1h</span></span>' +
    '<span class="status ' + cam.status.toLowerCase() + '"><i></i>' + cam.status + '</span></button>' +
    '<div class="detail" id="detail-' + esc(cam.contract) + '">' + detailHtml(cam) + '</div></div>'
  ).join('') : '<p class="loading">No camera matches this filter right now.</p>';
}
function renderAlarms() {
  const list = $('#alarm-list');
  if (!list || !liveData) return;
  const alarms = liveData.alarms || [];
  list.innerHTML = alarms.length ? alarms.map(a =>
    '<article class="alarm-card"><div class="kicker">DEV MOVED · ' + age(a.ageSec).toUpperCase() + '</div>' +
    '<h3>$' + esc(a.symbol) + '</h3><p class="meta"><b>' + fmt(a.amount) + '</b> moved · ' + a.pctSupply.toFixed(2) + '% supply · block ' + a.block.toLocaleString() + '</p>' +
    '<div class="link-row"><a href="' + esc(a.proof) + '" target="_blank" rel="noopener">TX proof ↗</a>' +
    '<button type="button" data-spot="' + esc(a.tx) + '" data-symbol="' + esc(a.symbol) + '">Press alarm</button></div></article>'
  ).join('') : '<div class="notice">No dev transfer from watched wallets in latest one-hour window. Cameras stay live and refresh every 30 seconds.</div>';
}
function spot(tx, symbol) {
  const profile = store.get('ctv-spotter', { name: '', wallet: '', score: 0, spots: [] });
  if (!tx) {
    soundOn = true;
    store.set('ctv-sound', true);
    updateSoundButton();
    toast('Alarm armed. Sound stays on for next dev move.');
    return;
  }
  if (profile.spots.some(s => s.tx === tx)) {
    toast('Alarm already recorded for $' + symbol + '.');
    return;
  }
  const alarm = (liveData?.alarms || []).find(a => a.tx === tx);
  const responseSec = alarm ? alarm.ageSec : 0;
  const points = Math.max(10, 100 - Math.min(90, Math.floor(responseSec / 60)));
  profile.score += points;
  profile.spots.unshift({ tx, symbol, points, at: new Date().toISOString(), responseSec });
  profile.spots = profile.spots.slice(0, 50);
  store.set('ctv-spotter', profile);
  toast('Alarm recorded. +' + points + ' points for $' + symbol + '.');
  renderSpotter();
  makeShareCard(symbol, points, tx);
}
function makeShareCard(symbol, points, tx) {
  const canvas = document.createElement('canvas');
  canvas.width = 1200; canvas.height = 675;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f7f3ea'; ctx.fillRect(0, 0, 1200, 675);
  ctx.fillStyle = '#0052ff'; ctx.fillRect(64, 64, 1072, 300);
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 8;
  ctx.beginPath(); ctx.ellipse(600, 214, 210, 118, 0, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#0a1633'; ctx.beginPath(); ctx.arc(600, 214, 76, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#ff3b30'; ctx.beginPath(); ctx.arc(600, 214, 25, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#e0311d'; ctx.font = '700 28px monospace'; ctx.fillText('DEV MOVED', 64, 440);
  ctx.fillStyle = '#0a1633'; ctx.font = '900 82px Georgia'; ctx.fillText('$' + symbol, 64, 530);
  ctx.font = '500 30px Arial'; ctx.fillStyle = '#5a6478';
  ctx.fillText('Alarm pressed on ClankerTV · +' + points + ' points', 64, 590);
  ctx.font = '24px monospace'; ctx.fillText(short(tx) + ' · clankertv.fun', 64, 632);
  const a = document.createElement('a');
  a.download = 'clankertv-' + symbol.toLowerCase() + '-alarm.png';
  a.href = canvas.toDataURL('image/png');
  a.click();
}
function renderSpotter() {
  const profile = store.get('ctv-spotter', { name: '', wallet: '', score: 0, spots: [] });
  if ($('#spot-score')) $('#spot-score').textContent = profile.score;
  if ($('#spot-count')) $('#spot-count').textContent = profile.spots.length;
  if ($('#spot-name')) $('#spot-name').value = profile.name || '';
  if ($('#spot-wallet')) $('#spot-wallet').value = profile.wallet || '';
  const list = $('#spot-history');
  if (list) list.innerHTML = profile.spots.length ? profile.spots.map(s =>
    '<tr><td><b>$' + esc(s.symbol) + '</b></td><td>+' + s.points + '</td><td>' + new Date(s.at).toLocaleString() + '</td><td><a href="https://basescan.org/tx/' + esc(s.tx) + '" target="_blank" rel="noopener">Proof ↗</a></td></tr>'
  ).join('') : '<tr><td colspan="4">No alarm recorded yet. Open cameras and press alarm on a live dev move.</td></tr>';
}
function updateSoundButton() {
  const btn = $('#sound-btn');
  if (btn) btn.textContent = soundOn ? 'SOUND ON' : 'SOUND OFF';
}
async function loadLive() {
  const status = $('#live-status');
  try {
    if (status) status.textContent = 'READING BASE…';
    liveData = await fetchJson(API + '/cams');
    rankedCams = (liveData.cams || []).slice(0, 10).map((cam, i) => ({ ...cam, rank: i + 1 }));
    renderHero();
    renderCams();
    renderAlarms();
    rankedCams = await enrichMarket(liveData.cams || []);
    renderHero();
    renderCams();
    if (status) status.textContent = 'BLOCK ' + Number(liveData.block || 0).toLocaleString() + ' · UPDATED ' + new Date(liveData.updatedAt).toLocaleTimeString();
    const newest = liveData.alarms?.[0]?.tx || '';
    if (newest && newest !== lastAlarmTx) {
      if (lastAlarmTx) beep();
      lastAlarmTx = newest;
      store.set('ctv-last-alarm', newest);
    }
  } catch (e) {
    if (status) status.textContent = 'LIVE FEED RETRYING';
    const list = $('#cam-list');
    if (list && !rankedCams.length) list.innerHTML = '<div class="notice red">Live feed could not load. <button type="button" id="retry-btn">Retry now</button></div>';
  }
}
async function loadCustom(contract, dev, target) {
  target.innerHTML = '<p class="loading">OPENING CAMERA…</p>';
  try {
    const data = await fetchJson(API + '/custom?contract=' + encodeURIComponent(contract) + '&dev=' + encodeURIComponent(dev));
    const cam = (await enrichMarket([data.cam]))[0];
    target.innerHTML = '<article class="card"><div class="kicker">CUSTOM CAMERA · ' + esc(cam.status) + '</div>' +
      '<h3 style="font-size:42px;margin-top:10px">$' + esc(cam.symbol) + '</h3>' +
      '<p>' + esc(cam.name) + ' · dev holds <b>' + cam.devPct.toFixed(2) + '%</b></p>' +
      '<div style="margin-top:18px">' + detailHtml(cam) + '</div></article>';
    const pinned = store.get('ctv-pinned', []);
    if (!pinned.some(p => p.contract.toLowerCase() === contract.toLowerCase())) {
      pinned.unshift({ contract, dev });
      store.set('ctv-pinned', pinned.slice(0, 12));
    }
  } catch (e) {
    target.innerHTML = '<div class="notice red">Camera could not open. Check contract and dev wallet, then retry.</div>';
  }
}
document.addEventListener('click', async e => {
  const row = e.target.closest('[data-cam]');
  if (row) {
    const detail = document.getElementById('detail-' + row.dataset.cam);
    const open = detail.classList.toggle('open');
    row.setAttribute('aria-expanded', String(open));
  }
  const copy = e.target.closest('[data-copy]');
  if (copy) {
    try { await navigator.clipboard.writeText(copy.dataset.copy); toast('Contract copied.'); }
    catch { toast(copy.dataset.copy); }
  }
  const watch = e.target.closest('[data-watch]');
  if (watch) {
    const pinned = store.get('ctv-pinned', []);
    if (!pinned.some(p => p.contract.toLowerCase() === watch.dataset.watch.toLowerCase())) pinned.unshift({ contract: watch.dataset.watch, dev: watch.dataset.dev });
    store.set('ctv-pinned', pinned.slice(0, 12));
    toast('Camera pinned on this device.');
  }
  const spotBtn = e.target.closest('[data-spot]');
  if (spotBtn) spot(spotBtn.dataset.spot, spotBtn.dataset.symbol);
  if (e.target.id === 'retry-btn') loadLive();
});
document.addEventListener('DOMContentLoaded', () => {
  updateSoundButton();
  renderSpotter();
  if ($('#cam-list') || $('#alarm-list')) {
    loadLive();
    setInterval(loadLive, 30000);
  }
  $$('.chip[data-filter]').forEach(chip => chip.addEventListener('click', () => {
    activeFilter = chip.dataset.filter;
    $$('.chip[data-filter]').forEach(c => c.classList.toggle('active', c === chip));
    renderCams();
  }));
  $('#alarm-btn')?.addEventListener('click', e => spot(e.currentTarget.dataset.tx, e.currentTarget.dataset.symbol));
  $('#sound-btn')?.addEventListener('click', () => {
    soundOn = !soundOn;
    store.set('ctv-sound', soundOn);
    updateSoundButton();
    if (soundOn) beep();
  });
  $('#refresh-btn')?.addEventListener('click', loadLive);
  $('#custom-form')?.addEventListener('submit', e => {
    e.preventDefault();
    loadCustom($('#custom-contract').value.trim(), $('#custom-dev').value.trim(), $('#custom-result'));
  });
  const pinned = store.get('ctv-pinned', []);
  if ($('#pinned-list') && pinned.length) {
    $('#pinned-list').innerHTML = pinned.map((p, i) => '<button class="chip" type="button" data-pinned="' + i + '">' + short(p.contract) + '</button>').join('');
    $$('[data-pinned]').forEach(btn => btn.addEventListener('click', () => {
      const p = pinned[Number(btn.dataset.pinned)];
      $('#custom-contract').value = p.contract;
      $('#custom-dev').value = p.dev;
      loadCustom(p.contract, p.dev, $('#custom-result'));
    }));
  }
  $('#spotter-form')?.addEventListener('submit', e => {
    e.preventDefault();
    const profile = store.get('ctv-spotter', { name: '', wallet: '', score: 0, spots: [] });
    profile.name = $('#spot-name').value.trim();
    profile.wallet = $('#spot-wallet').value.trim();
    store.set('ctv-spotter', profile);
    toast('Spotter profile saved on this device.');
  });
  $('#checker-form')?.addEventListener('submit', e => {
    e.preventDefault();
    const value = $('#checker-input').value.trim();
    const out = $('#checker-result');
    if (!/^0x[a-fA-F0-9]{40}$/.test(value)) {
      out.innerHTML = '<div class="notice red">Enter a valid Base contract address.</div>';
      return;
    }
    if (!OFFICIAL_CA) {
      out.innerHTML = '<div class="notice red"><b>Not official.</b> ClankerTV token has not launched. No official contract exists yet.</div>';
      return;
    }
    out.innerHTML = value.toLowerCase() === OFFICIAL_CA.toLowerCase()
      ? '<div class="notice"><b>Official contract.</b> Address matches ClankerTV launch record.</div>'
      : '<div class="notice red"><b>Imitation warning.</b> Address does not match official contract.</div>';
  });
  initCamVideo();
});

function initCamVideo() {
  const screen = $('#screen');
  const canvas = $('#cam-video');
  if (!screen || !canvas) return;
  const ctx = canvas.getContext('2d');
  const btn = $('#feed-btn');
  const timeEl = $('#cam-time');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let w = 0, h = 0, raf = 0, running = !reduced, visible = true;
  let gazeX = -0.78, gazeY = -0.12, lastT = 0, targetX = null, targetY = null, pointerUntil = 0;

  function resize() {
    const r = screen.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    w = Math.max(280, Math.round(r.width));
    h = Math.max(180, Math.round(r.height));
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!running) draw(performance.now() / 1000);
  }
  function corner(x, y, dx, dy, len) {
    ctx.beginPath();
    ctx.moveTo(x + dx * len, y);
    ctx.lineTo(x, y);
    ctx.lineTo(x, y + dy * len);
    ctx.stroke();
  }
  function draw(t) {
    const alarm = screen.classList.contains('alarm');
    const bg = ctx.createLinearGradient(0, 0, w, h);
    if (alarm) { bg.addColorStop(0, '#f0442a'); bg.addColorStop(1, '#a8160a'); }
    else { bg.addColorStop(0, '#0a63ff'); bg.addColorStop(.55, '#0052ff'); bg.addColorStop(1, '#0036ad'); }
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // moving surveillance grid
    ctx.strokeStyle = 'rgba(255,255,255,.10)';
    ctx.lineWidth = 1;
    const gap = 44, shift = (t * 9) % gap;
    ctx.beginPath();
    for (let x = -gap + shift; x < w + gap; x += gap) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
    for (let y = 0; y < h; y += gap) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
    ctx.stroke();

    // radar rings behind eye
    const cx = w / 2, cy = h * .44;
    const rx = Math.min(w * .305, 172), ry = rx * .565;
    ctx.strokeStyle = 'rgba(255,255,255,.16)';
    for (let i = 1; i <= 3; i++) {
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx + i * 26 + Math.sin(t * 1.4 + i) * 3, ry + i * 15, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // autonomous gaze: scan, hold, dart. Pointer overrides briefly.
    let wantX, wantY;
    if (targetX !== null && performance.now() < pointerUntil) { wantX = targetX; wantY = targetY; }
    else {
      const cycle = t % 7.2;
      if (cycle < 2.1) { wantX = -0.78; wantY = -0.12; }
      else if (cycle < 3.0) { wantX = -0.78 + (cycle - 2.1) / .9 * 1.56; wantY = .18; }
      else if (cycle < 5.0) { wantX = .78; wantY = -.18; }
      else if (cycle < 5.7) { wantX = .78 - (cycle - 5.0) / .7 * .78; wantY = 0; }
      else { wantX = Math.sin(t * 2.2) * .16; wantY = Math.cos(t * 1.7) * .12; }
    }
    const dt = Math.min(.25, Math.max(.001, t - lastT || .016));
    lastT = t;
    const alpha = 1 - Math.exp(-dt * 7);
    gazeX += (wantX - gazeX) * alpha;
    gazeY += (wantY - gazeY) * alpha;

    // blink every ~3.9s
    const blinkPhase = t % 3.9;
    const blink = blinkPhase > 3.68 ? Math.sin((blinkPhase - 3.68) / .22 * Math.PI) : 0;
    const open = Math.max(.06, 1 - blink * .94);

    // eye body, clipped so iris stays inside
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry * open, 0, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = 'rgba(255,255,255,.08)';
    ctx.fillRect(cx - rx, cy - ry, rx * 2, ry * 2);
    const ix = cx + gazeX * rx * .46;
    const iy = cy + gazeY * ry * .42;
    const ir = ry * .74;
    ctx.fillStyle = '#0a1633';
    ctx.beginPath(); ctx.arc(ix, iy, ir, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.35)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(ix, iy, ir * .72, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = alarm ? '#ffffff' : '#ff3b30';
    ctx.beginPath(); ctx.arc(ix, iy, ir * .27 * (1 + Math.sin(t * 4) * .08), 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.9)';
    ctx.beginPath(); ctx.arc(ix - ir * .34, iy - ir * .36, ir * .10, 0, Math.PI * 2); ctx.fill();
    ctx.restore();

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry * open, 0, 0, Math.PI * 2);
    ctx.stroke();

    // tracking reticle follows iris
    const ix2 = cx + gazeX * rx * .46, iy2 = cy + gazeY * ry * .42, box = ry * .98;
    ctx.strokeStyle = alarm ? 'rgba(255,255,255,.95)' : 'rgba(255,255,255,.72)';
    ctx.lineWidth = 2;
    corner(ix2 - box, iy2 - box * .72, 1, 1, 18);
    corner(ix2 + box, iy2 - box * .72, -1, 1, 18);
    corner(ix2 - box, iy2 + box * .72, 1, -1, 18);
    corner(ix2 + box, iy2 + box * .72, -1, -1, 18);
    // scan sweep
    const sweepX = ((t * .16) % 1.25 - .12) * w;
    const sweep = ctx.createLinearGradient(sweepX - 70, 0, sweepX + 70, 0);
    sweep.addColorStop(0, 'rgba(255,255,255,0)');
    sweep.addColorStop(.5, 'rgba(255,255,255,.16)');
    sweep.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = sweep;
    ctx.fillRect(sweepX - 70, 0, 140, h);

    // light video noise
    ctx.fillStyle = 'rgba(255,255,255,.13)';
    for (let i = 0; i < 55; i++) {
      const nx = (Math.sin(i * 127.1 + Math.floor(t * 24) * 311.7) * 43758.5453) % 1;
      const ny = (Math.sin(i * 269.5 + Math.floor(t * 24) * 183.3) * 28001.8384) % 1;
      ctx.fillRect(Math.abs(nx) * w, Math.abs(ny) * h, 1.4, 1.4);
    }

    // alarm glitch slices
    if (alarm && Math.sin(t * 13) > .72) {
      ctx.fillStyle = 'rgba(255,255,255,.20)';
      ctx.fillRect(0, h * (.22 + (Math.sin(t * 29) * .5 + .5) * .45), w, 3);
      ctx.fillStyle = 'rgba(10,22,51,.22)';
      ctx.fillRect(0, h * (.3 + (Math.cos(t * 23) * .5 + .5) * .4), w, 5);
    }
  }
  function frame(now) {
    if (!running || !visible || document.hidden) { raf = 0; return; }
    draw(now / 1000);
    raf = requestAnimationFrame(frame);
  }
  function start() {
    if (running && visible && !document.hidden && !raf) raf = requestAnimationFrame(frame);
  }
  function setRunning(next) {
    running = next;
    if (btn) {
      btn.textContent = running ? 'PAUSE FEED' : 'PLAY FEED';
      btn.setAttribute('aria-pressed', String(!running));
    }
    if (running) start();
    else if (raf) { cancelAnimationFrame(raf); raf = 0; draw(performance.now() / 1000); }
  }
  btn?.addEventListener('click', () => setRunning(!running));
  screen.addEventListener('pointermove', e => {
    const r = screen.getBoundingClientRect();
    targetX = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width - .5) * 2));
    targetY = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height - .5) * 2));
    pointerUntil = performance.now() + 1800;
  });
  screen.addEventListener('pointerleave', () => { targetX = null; targetY = null; });
  new ResizeObserver(resize).observe(screen);
  new IntersectionObserver(entries => {
    visible = entries[0].isIntersecting;
    start();
  }, { threshold: .08 }).observe(screen);
  document.addEventListener('visibilitychange', start);
  function tickClock() {
    if (timeEl) timeEl.textContent = new Date().toISOString().slice(11, 19) + ' UTC';
  }
  tickClock();
  setInterval(tickClock, 500);
  resize();
  setRunning(running);
}

(function initCountdowns() {
  $$('[data-countdown]').forEach(el => {
    const target = Date.parse(el.dataset.countdown);
    if (!Number.isFinite(target)) return;
    const h = $('[data-cd="h"]', el), m = $('[data-cd="m"]', el), s = $('[data-cd="s"]', el);
    const note = $('[data-cd-note]', el);
    const pad = n => String(n).padStart(2, '0');
    function tick() {
      const diff = target - Date.now();
      if (diff <= 0) {
        h.textContent = '00'; m.textContent = '00'; s.textContent = '00';
        el.classList.add('done');
        if (note) note.textContent = 'Launch window open. Official contract appears here after deploy.';
        return;
      }
      const total = Math.floor(diff / 1000);
      h.textContent = pad(Math.floor(total / 3600));
      m.textContent = pad(Math.floor(total % 3600 / 60));
      s.textContent = pad(total % 60);
      setTimeout(tick, 250);
    }
    tick();
  });
})();
