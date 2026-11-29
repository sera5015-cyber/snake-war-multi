'use strict';

/* ============================================================================
 *  클라이언트(index.html) 동작 검증
 *  - 실제 public/index.html 의 인라인 스크립트를 꺼내 가상 DOM 위에서 실행한다
 *  - 진짜 서버에 접속시키고(입장 → 스냅샷 → 순위표/점수 → 사망 화면 → 자동 부활)
 *    화면에 반영되는 값을 확인한다
 *  - 브라우저가 없는 환경에서도 클라이언트 자바스크립트 오류(오타, 없는 element id,
 *    프로토콜 불일치)를 잡아내는 것이 목적이다
 * ========================================================================== */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..');
const HTML_PATH = path.join(ROOT, 'public', 'index.html');
const results = [];
let failed = 0;

function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failed++;
  console.log('  [' + (ok ? 'PASS' : 'FAIL') + '] ' + name + (detail ? '  — ' + detail : ''));
  return !!ok;
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitFor(fn, timeoutMs, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    let v = null;
    try { v = fn(); } catch (e) { throw e; }
    if (v) return v;
    await sleep(25);
  }
  throw new Error('시간 초과: ' + label);
}

/* ------------------------------------------------------------------ 가상 DOM */

const ctxStub = new Proxy({}, {
  get(t, p) {
    if (p === 'createRadialGradient' || p === 'createLinearGradient') return () => ({ addColorStop() {} });
    if (p === 'measureText') return () => ({ width: 10 });
    if (p in t) return t[p];
    return () => {};
  },
  set(t, p, v) { t[p] = v; return true; }
});

function parseButtons(html) {
  const out = [];
  const re = /<button([^>]*)>/g;
  let m;
  while ((m = re.exec(html))) {
    const attrs = {};
    const ar = /([a-zA-Z-]+)="([^"]*)"/g;
    let a;
    while ((a = ar.exec(m[1]))) attrs[a[1]] = a[2];
    const cls = (attrs['class'] || '').split(/\s+/).filter(Boolean);
    out.push(makeEl(null, cls, attrs));
  }
  return out;
}

function makeEl(id, classes, attrs) {
  const el = {
    id: id || null,
    _classes: new Set(classes || []),
    _attrs: attrs || {},
    children: [],
    parentNode: null,
    style: {},
    value: '',
    checked: false,
    disabled: false,
    width: 0,
    height: 0,
    _text: '',
    _html: '',
    listeners: {},
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null; },
    setAttribute(k, v) { this._attrs[k] = String(v); },
    addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); },
    removeEventListener() {},
    dispatch(t, ev) {
      const list = (this.listeners[t] || []).slice();
      const e = Object.assign({ target: this, preventDefault() {}, stopPropagation() {} }, ev || {});
      list.forEach((fn) => fn(e));
      return e;
    },
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    querySelectorAll(sel) {
      const cls = String(sel).replace(/^\./, '');
      const out = [];
      const walk = (n) => {
        n.children.forEach((c) => {
          if (c._classes.has(cls)) out.push(c);
          walk(c);
        });
      };
      walk(this);
      return out;
    },
    getContext() { return ctxStub; }
  };
  Object.defineProperty(el, 'textContent', {
    get() { return el._text; },
    set(v) { el._text = String(v); }
  });
  Object.defineProperty(el, 'innerHTML', {
    get() { return el._html; },
    set(v) {
      el._html = String(v);
      el.children = parseButtons(el._html);
      el.children.forEach((c) => { c.parentNode = el; });
    }
  });
  el.classList = {
    add: (c) => el._classes.add(c),
    remove: (c) => el._classes.delete(c),
    contains: (c) => el._classes.has(c),
    toggle: (c, force) => {
      const has = el._classes.has(c);
      const want = (force === undefined) ? !has : !!force;
      if (want) el._classes.add(c); else el._classes.delete(c);
      return want;
    }
  };
  return el;
}

function buildSandbox(port) {
  const html = fs.readFileSync(HTML_PATH, 'utf8');

  // HTML에 실제로 존재하는 id만 element로 만든다 (없는 id 참조는 즉시 오류로 드러난다)
  const byId = {};
  const idRe = /id="([^"]+)"/g;
  let m;
  while ((m = idRe.exec(html))) {
    const id = m[1];
    if (byId[id]) continue;
    // class 속성도 함께 읽어 초기 hidden 상태 등을 맞춘다
    const tagStart = html.lastIndexOf('<', m.index);
    const tagEnd = html.indexOf('>', m.index);
    const tag = html.slice(tagStart, tagEnd + 1);
    const cm = tag.match(/class="([^"]*)"/);
    byId[id] = makeEl(id, cm ? cm[1].split(/\s+/).filter(Boolean) : [], {});
    // 실제 HTML의 checked / disabled 속성을 반영
    if (/\schecked(\s|\/|>)/.test(tag)) byId[id].checked = true;
    if (/\sdisabled(\s|\/|>)/.test(tag)) byId[id].disabled = true;
  }

  const document = {
    hidden: false,
    activeElement: null,
    listeners: {},
    getElementById: (id) => byId[id] || null,
    querySelectorAll: () => [],
    addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  };

  const storage = {};
  const localStorage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null),
    setItem: (k, v) => { storage[k] = String(v); },
    removeItem: (k) => { delete storage[k]; }
  };

  let rafEnabled = true;
  const t0 = Date.now();

  const win = {
    innerWidth: 1024,
    innerHeight: 768,
    devicePixelRatio: 2,
    listeners: {},
    addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); },
    removeEventListener() {},
    requestAnimationFrame(fn) {
      if (!rafEnabled) return 0;
      return setTimeout(() => fn(performanceNow()), 16);
    },
    cancelAnimationFrame(id) { clearTimeout(id); },
    setTimeout, clearTimeout, setInterval, clearInterval
  };
  win.window = win;

  function performanceNow() { return Date.now() - t0; }

  const sandbox = {
    window: win,
    document,
    location: { protocol: 'http:', host: '127.0.0.1:' + port, search: '?room=' + encodeURIComponent('1반'), href: 'http://127.0.0.1:' + port + '/' },
    localStorage,
    navigator: { userAgent: 'node-test' },
    performance: { now: performanceNow },
    WebSocket,
    setTimeout, clearTimeout, setInterval, clearInterval,
    console,
    // AudioContext 없음 → 사운드는 조용히 무시되어야 한다
    alert: () => {}
  };
  sandbox.globalThis = sandbox;

  // 인라인 스크립트 추출 (마지막 <script> ... </script>)
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((x) => x[1]);
  if (!scripts.length) throw new Error('index.html에서 스크립트를 찾지 못했습니다');
  const code = scripts[scripts.length - 1];

  return {
    run() { vm.runInNewContext(code, sandbox, { filename: 'index.html' }); },
    byId, document, win, storage,
    stop() { rafEnabled = false; }
  };
}

/* ------------------------------------------------------------------ 서버 */

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      env: Object.assign({}, process.env, { PORT: '0', HOST: '127.0.0.1', SNAKE_TEST: '1' }),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => reject(new Error('서버 시작 시간 초과')), 15000);
    child.stdout.on('data', (b) => {
      out += String(b);
      const m = out.match(/listening on https?:\/\/[^:]+:(\d+)/);
      if (m) { clearTimeout(timer); resolve({ child, port: Number(m[1]), log: () => out + err }); }
    });
    child.stderr.on('data', (b) => { err += String(b); });
    child.on('exit', (code) => { if (code !== null && code !== 0) { clearTimeout(timer); reject(new Error('서버 종료 code=' + code + '\n' + err)); } });
  });
}

function httpGet(port, p) {
  const http = require('http');
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p }, (res) => {
      const c = [];
      res.on('data', (b) => c.push(b));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(c).toString('utf8') }));
    }).on('error', reject);
  });
}

/* ------------------------------------------------------------------ 테스트 */

async function run() {
  console.log('\n=== 스네이크워 클라이언트(index.html) 동작 검증 ===\n');
  const srv = await startServer();
  const port = srv.port;
  const page = buildSandbox(port);
  console.log('서버 포트: ' + port + '\n');

  try {
    page.run();
    const el = page.byId;
    const SW = page.win.SnakeWar;

    console.log('[1] 화면 구성');
    check('클라이언트 스크립트 로드 (오류 없음)', !!SW, 'version=' + (SW && SW.version));
    check('스킨 6개 버튼 생성', el.skinList.children.length === 6, el.skinList.children.length + '개');
    check('방 코드 빠른 선택 6개', el.roomChips.children.length === 6,
      el.roomChips.children.map((c) => c.getAttribute('data-room')).join(', '));
    check('시작 상태: 입장 화면 표시 / HUD 숨김',
      !el.lobby.classList.contains('hidden') && el.hud.classList.contains('hidden'));
    check('URL의 ?room= 값이 방 코드로 채워짐', el.roomInput.value === '1반', 'room="' + el.roomInput.value + '"');

    console.log('\n[2] 입장');
    el.nameInput.value = '테스터';
    el.joinBtn.dispatch('click');
    await waitFor(() => el.hud.classList.contains('hidden') === false, 6000, 'HUD 표시');
    check('입장 후 HUD 표시', !el.hud.classList.contains('hidden'));
    check('입장 후 로비 숨김', el.lobby.classList.contains('hidden'));
    check('방 코드가 HUD에 표시', el.roomTagName.textContent === '1반', 'tag="' + el.roomTagName.textContent + '"');

    await waitFor(() => (SW.lastSnapshot() && SW.lastSnapshot().b && SW.lastSnapshot().b.length), 4000, '순위표 수신');
    const snap = SW.lastSnapshot();
    const myName = SW.state.myName;
    check('내 닉네임이 순위표에 표시', el.boardRows.innerHTML.includes(myName), 'name=' + myName);
    check('접속자 수 표시', /명 접속$/.test(el.liveCount.textContent), 'live="' + el.liveCount.textContent + '"');
    check('AI 봇 자동 보충 (혼자 입장 → 봇 포함 4마리)', snap.tp >= 4, '전체 ' + snap.tp + '마리');

    console.log('\n[3] 조작 → 서버 반영');
    // 도중에 죽으면(벽/몸통) 부활 위치가 바뀌므로, 살아 있는 구간만 골라 측정한다
    let dx = 0;
    for (let attempt = 0; attempt < 4; attempt++) {
      const o0 = SW.lastSnapshot().s.find((x) => x.i === SW.state.myId && x.al !== 0);
      if (!o0) { await sleep(300); continue; }
      const x0 = o0.p[0];
      SW.sendInput(0, false);   // 오른쪽
      await sleep(600);
      const o1 = SW.lastSnapshot().s.find((x) => x.i === SW.state.myId && x.al !== 0);
      const deadNow = !el.dead.classList.contains('hidden');
      if (!o1 || deadNow) { await sleep(300); continue; }
      dx = o1.p[0] - x0;
      if (dx > 50) break;
    }
    check('방향 입력이 서버 위치에 반영', dx > 50, 'dx=' + dx + 'px');
    check('HUD 점수/길이 갱신', el.scoreVal.textContent !== '' && Number(el.lenVal.textContent) >= 7,
      'score=' + el.scoreVal.textContent + ', len=' + el.lenVal.textContent);

    el.boostBtn.dispatch('mousedown', { button: 0 });
    check('부스트 버튼 → 입력 상태 on', SW.state.input.boost === true && el.boostBtn.classList.contains('on'));
    el.boostBtn.dispatch('mouseup');
    check('부스트 버튼 떼면 off', SW.state.input.boost === false);

    console.log('\n[4] 사망 화면 → 자동 부활');
    // 현재 위치에서 가장 가까운 벽으로 돌진 (죽어 있으면 부활을 기다린다)
    let meNow = null;
    try {
      meNow = await waitFor(() => SW.lastSnapshot().s.find((x) => x.i === SW.state.myId && x.al !== 0 && x.p && x.p.length), 6000, '내 뱀 생존 확인');
    } catch (e) { /* 아래 check에서 실패 처리 */ }
    check('사망 테스트 시작 상태 확보', !!meNow);
    const pos = meNow ? meNow.p : [0, 0];
    const W = SW.state.world.w, H = SW.state.world.h;
    const dLeft = pos[0], dRight = W - pos[0], dTop = pos[1], dBottom = H - pos[1];
    const min = Math.min(dLeft, dRight, dTop, dBottom);
    let ang = 0;
    if (min === dLeft) ang = Math.PI;
    else if (min === dRight) ang = 0;
    else if (min === dTop) ang = -Math.PI / 2;
    else ang = Math.PI / 2;
    SW.sendInput(ang, true);

    await waitFor(() => !el.dead.classList.contains('hidden'), 8000, '사망 화면 표시');
    check('사망 시 GAME OVER 화면 표시', !el.dead.classList.contains('hidden'));
    check('사망 사유 문구 표시', /부딪혔어요/.test(el.deadReason.textContent), 'reason="' + el.deadReason.textContent + '"');
    check('사망 점수 표시', el.deadScore.textContent.length > 0, 'score=' + el.deadScore.textContent);
    check('자동 부활 안내 문구', /자동으로 부활/.test(el.reviveLine.textContent), el.reviveLine.textContent);

    await waitFor(() => el.dead.classList.contains('hidden'), 5000, '자동 부활');
    check('1초 뒤 자동 부활 → 사망 화면 사라짐', el.dead.classList.contains('hidden'));
    check('부활 후에도 HUD 유지', !el.hud.classList.contains('hidden'));

    console.log('\n[5] 방 나가기');
    el.hudExitBtn.dispatch('click');
    await waitFor(() => !el.lobby.classList.contains('hidden'), 4000, '로비 복귀');
    check('나가기 → 입장 화면 복귀', !el.lobby.classList.contains('hidden') && el.hud.classList.contains('hidden'));
    check('안내 메시지 표시', el.lobbyMsg.textContent.length > 0, '"' + el.lobbyMsg.textContent + '"');

    const h = await httpGet(port, '/health');
    const hj = JSON.parse(h.body);
    let players = hj.players;
    // 소켓 종료가 서버에 반영될 때까지 잠시 기다린다
    for (let i = 0; i < 40 && players !== 0; i++) {
      await sleep(50);
      players = JSON.parse((await httpGet(port, '/health')).body).players;
    }
    check('나간 뒤 서버 접속자 0명', players === 0, 'players=' + players);

    console.log('\n[6] 오류 로그');
    const log = srv.log();
    check('서버/클라이언트 런타임 오류 없음', !/\[room error\]|TypeError|ReferenceError/.test(log), (log.trim().split('\n').pop() || ''));
  } finally {
    page.stop();
    try { srv.child.kill('SIGTERM'); } catch (e) { /* 무시 */ }
    await new Promise((resolve) => {
      const t = setTimeout(() => { try { srv.child.kill('SIGKILL'); } catch (e) { /* 무시 */ } resolve(); }, 4000);
      srv.child.on('exit', () => { clearTimeout(t); resolve(); });
    });
  }
}

run().then(() => {
  const total = results.length;
  const passed = total - failed;
  console.log('\n=== 클라이언트 결과: ' + passed + '/' + total + ' 통과 ===');
  if (failed) {
    results.filter((r) => !r.ok).forEach((r) => console.log(' - ' + r.name + (r.detail ? ' (' + r.detail + ')' : '')));
    process.exitCode = 1;
  }
  process.exit(process.exitCode || 0);
}).catch((e) => {
  console.error('\n클라이언트 검증 중 오류:', e && e.message ? e.message : e);
  process.exit(1);
});
