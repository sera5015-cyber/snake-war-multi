'use strict';

/* ============================================================================
 *  스네이크워 멀티플레이 자동 검증 (npm test)
 *   - 서버를 실제로 띄워(자식 프로세스) HTTP 응답을 확인한다
 *   - 여러 WebSocket 클라이언트를 동시에 붙여 방 입장 / 이동 / 부스트 /
 *     먹이 섭취 / 충돌(몸통·경계) / 순위표 브로드캐스트 / 방 분리 / 봇 자동
 *     보충 / 사망 후 1초 부활을 검증한다
 *   - 끝나면 서버 프로세스를 반드시 종료한다
 * ========================================================================== */

const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..');
const results = [];
let failed = 0;

function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failed++;
  const mark = ok ? 'PASS' : 'FAIL';
  console.log('  [' + mark + '] ' + name + (detail ? '  — ' + detail : ''));
  return !!ok;
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function httpGet(port, p) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: p, timeout: 5000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', reject);
  });
}

/* ------------------------------------------------------------------ 클라이언트 */

class Client {
  constructor(port, opts) {
    this.port = port;
    this.opts = opts;
    this.ws = null;
    this.welcome = null;
    this.snaps = [];
    this.errMsg = null;
    this.closed = false;
    this.inputTimer = null;
  }

  open() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket('ws://127.0.0.1:' + this.port);
      this.ws = ws;
      const t = setTimeout(() => reject(new Error('ws open timeout')), 6000);
      ws.on('open', () => {
        ws.send(JSON.stringify({
          t: 'join',
          room: this.opts.room,
          name: this.opts.name,
          skin: this.opts.skin || 0,
          bots: this.opts.bots !== false
        }));
      });
      ws.on('message', (raw) => {
        let d;
        try { d = JSON.parse(String(raw)); } catch (e) { return; }
        if (d.t === 'welcome') { this.welcome = d; clearTimeout(t); resolve(this); }
        else if (d.t === 's') { this.snaps.push(d); if (this.snaps.length > 400) this.snaps.shift(); }
        else if (d.t === 'dev') {
          this.lastDev = d;
          if (this.devWaiter) { const w = this.devWaiter; this.devWaiter = null; w(d); }
        }
        else if (d.t === 'err') { this.errMsg = d.msg; clearTimeout(t); reject(new Error(d.msg)); }
      });
      ws.on('error', (e) => { clearTimeout(t); reject(e); });
      ws.on('close', () => { this.closed = true; });
    });
  }

  send(obj) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj)); }

  input(a, b) { this.send({ t: 'in', a: a, b: !!b }); }

  holdAngle(a, boost, ms) {
    this.input(a, boost);
    clearInterval(this.inputTimer);
    this.inputTimer = setInterval(() => {
      if (this.closed) return;
      this.input(a, boost);
    }, 60);
    if (ms) setTimeout(() => clearInterval(this.inputTimer), ms);
  }

  stopInput() { clearInterval(this.inputTimer); }

  last() { return this.snaps.length ? this.snaps[this.snaps.length - 1] : null; }

  own(snap) {
    const d = snap || this.last();
    if (!d) return null;
    for (let i = 0; i < d.s.length; i++) if (d.s[i].i === this.welcome.id) return d.s[i];
    return null;
  }

  close() {
    clearInterval(this.inputTimer);
    try { if (this.ws) this.ws.close(); } catch (e) { /* 무시 */ }
  }

  // 테스트 전용 dev 명령 응답 요청
  dev(cmd, extra) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('dev ' + cmd + ' 응답 없음')), 2500);
      this.devWaiter = (d) => { clearTimeout(t); resolve(d); };
      this.send(Object.assign({ t: 'dev', cmd }, extra || {}));
    });
  }
}

async function waitUntil(fn, timeoutMs, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (fn()) return true;
    await sleep(30);
  }
  throw new Error('시간 초과: ' + label + ' (' + timeoutMs + 'ms)');
}

/* ------------------------------------------------------------------ 서버 실행 */

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      env: Object.assign({}, process.env, { PORT: '0', HOST: '127.0.0.1', SNAKE_TEST: '1' }),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => reject(new Error('서버 시작 시간 초과\n' + out + err)), 15000);
    child.stdout.on('data', (b) => {
      out += String(b);
      const m = out.match(/listening on https?:\/\/[^:]+:(\d+)/);
      if (m) { clearTimeout(timer); resolve({ child, port: Number(m[1]), log: () => out + err }); }
    });
    child.stderr.on('data', (b) => { err += String(b); });
    child.on('exit', (code) => {
      if (code !== null && code !== 0) { clearTimeout(timer); reject(new Error('서버가 종료됨 code=' + code + '\n' + out + err)); }
    });
  });
}

/* ------------------------------------------------------------------ 테스트 본문 */

async function run() {
  console.log('\n=== 스네이크워 멀티플레이 자동 검증 시작 ===\n');
  const srv = await startServer();
  const port = srv.port;
  console.log('서버 포트: ' + port + '\n');
  const clients = [];

  try {
    /* ---------- 1. HTTP ---------- */
    console.log('[1] HTTP 정적 서빙 / 헬스체크');
    const home = await httpGet(port, '/');
    check('GET / → 200', home.status === 200, 'status=' + home.status);
    check('GET / 본문에 게임 UI 포함', home.body.includes('SNAKE WAR') && home.body.includes('방 코드'), 'length=' + home.body.length);
    check('GET / Content-Type html', /text\/html/.test(home.headers['content-type'] || ''), home.headers['content-type']);

    const health = await httpGet(port, '/health');
    let hj = null;
    try { hj = JSON.parse(health.body); } catch (e) { /* 무시 */ }
    check('GET /health → 200', health.status === 200, 'status=' + health.status);
    check('/health ok:true, 20Hz', !!(hj && hj.ok === true && hj.tick === 50), JSON.stringify(hj));

    const missing = await httpGet(port, '/no-such-page');
    check('없는 페이지 → 404', missing.status === 404, 'status=' + missing.status);

    /* ---------- 2. 방 입장 ---------- */
    console.log('\n[2] 세 명이 같은 방에 입장');
    const A = new Client(port, { room: '테스트반', name: '가람' });
    const B = new Client(port, { room: '테스트반', name: '나래' });
    const C = new Client(port, { room: '테스트반', name: '다온' });
    clients.push(A, B, C);
    await Promise.all([A.open(), B.open(), C.open()]);
    const ids = new Set([A.welcome.id, B.welcome.id, C.welcome.id]);
    check('welcome 수신 · 고유 id 3개', ids.size === 3, [...ids].join(','));
    check('welcome 팔레트/맵 정보 포함', !!(A.welcome.palette && A.welcome.world && A.welcome.tickMs === 50),
      JSON.stringify({ world: A.welcome.world, tickMs: A.welcome.tickMs }));

    await waitUntil(() => A.last() && A.last().n === 3, 4000, 'A 스냅샷 n=3');
    const s1 = A.last();
    check('같은 방 접속자 수 동기화 (n=3)', s1.n === 3, 'n=' + s1.n);
    check('AI 봇 자동 보충 (사람3 + 봇 ≥ 1)', s1.tp >= 4, '전체 뱀 ' + s1.tp + '마리');
    check('TOP5 순위표 수신', Array.isArray(s1.b) && s1.b.length >= 1 && s1.b.length <= 5, 'board=' + s1.b.length + '행');
    const boardNames = s1.b.map((r) => r.n);
    check('순위표에 접속자 이름 포함', boardNames.includes('가람') || boardNames.includes('나래') || boardNames.includes('다온'), boardNames.join(', '));
    check('내 순위/생존자 수 필드', typeof s1.rk === 'number' && typeof s1.ac === 'number', 'rank=' + s1.rk + ' alive=' + s1.ac);

    /* ---------- 3. 방 분리 ---------- */
    console.log('\n[3] 다른 방 코드는 섞이지 않음');
    const D = new Client(port, { room: '다른반', name: '라온', bots: false });
    clients.push(D);
    await D.open();
    await waitUntil(() => D.last() && D.last().n === 1, 4000, 'D 스냅샷 n=1');
    const sd = D.last();
    check('다른 방은 인원 1명으로 분리', sd.n === 1, 'n=' + sd.n);
    const dNames = sd.b.map((r) => r.n);
    check('다른 방 순위표에 이전 방 이름 없음', !dNames.some((n) => ['가람', '나래', '다온'].includes(n)), dNames.join(','));
    const aNames = A.last().b.map((r) => r.n);
    check('원래 방 순위표에 다른 방 이름 없음', !aNames.includes('라온'), aNames.join(','));

    /* ---------- 4. 이동 ---------- */
    console.log('\n[4] 서버 권위 이동 (입력 → 위치 변화)');
    A.send({ t: 'dev', cmd: 'bots', on: false });
    B.send({ t: 'dev', cmd: 'bots', on: false });
    await sleep(200);
    A.send({ t: 'dev', cmd: 'place', x: 1200, y: 1200, angle: 0 });
    await sleep(200);
    const p0 = A.own().p.slice(0, 2);
    A.holdAngle(0, false);
    await sleep(800);
    const p1 = A.own().p.slice(0, 2);
    check('오른쪽 입력 시 머리 x 증가', p1[0] - p0[0] > 60, 'dx=' + (p1[0] - p0[0]) + 'px');
    check('진행 방향(y) 유지', Math.abs(p1[1] - p0[1]) < 30, 'dy=' + (p1[1] - p0[1]));
    A.holdAngle(Math.PI / 2, false);
    await sleep(700);
    const p2 = A.own().p.slice(0, 2);
    check('아래쪽 입력 시 머리 y 증가', p2[1] - p1[1] > 50, 'dy=' + (p2[1] - p1[1]));
    A.stopInput();

    /* ---------- 5. 부스트 ---------- */
    console.log('\n[5] 부스트 (길이 소모 + 속도 증가)');
    A.send({ t: 'dev', cmd: 'place', x: 1500, y: 900, angle: 0 });
    A.send({ t: 'dev', cmd: 'clearFood' });
    await sleep(250);
    const lenBefore = A.own().ln;
    A.holdAngle(0, true);
    await sleep(1400);
    const lenAfter = A.own().ln;
    A.stopInput();
    check('부스트 중 길이 감소', lenAfter < lenBefore, lenBefore + ' → ' + lenAfter);
    check('최소 길이(7) 미만으로 줄지 않음', lenAfter >= 7, 'len=' + lenAfter);
    A.holdAngle(0, false);

    /* ---------- 6. 먹이 섭취 ---------- */
    console.log('\n[6] 먹이 섭취 (점수 · 성장)');
    A.send({ t: 'dev', cmd: 'clearFood' });
    A.send({ t: 'dev', cmd: 'place', x: 900, y: 1800, angle: 0 });
    await sleep(250);
    const scoreBefore = A.own().sc;
    const lenB = A.own().ln;
    // 작은 먹이 3개(성장 0.85씩)를 진행 경로에 놓아 점수와 길이가 함께 늘어나는지 본다
    A.send({ t: 'dev', cmd: 'feed', x: 1020, y: 1800 });
    A.send({ t: 'dev', cmd: 'feed', x: 1090, y: 1800 });
    A.send({ t: 'dev', cmd: 'feed', x: 1160, y: 1800 });
    A.holdAngle(0, false);
    await waitUntil(() => A.own().sc > scoreBefore, 4000, '먹이 섭취 점수 증가');
    // 성장(0.85)은 1이 모여야 몸통 한 칸이 되므로 길이 변화까지 기다린다
    await waitUntil(() => A.own().ln > lenB, 4000, '먹이 섭취 길이 증가');
    const own1 = A.own();
    check('먹이 섭취 후 점수 증가', own1.sc > scoreBefore, scoreBefore + ' → ' + own1.sc);
    check('먹이 섭취 후 길이 증가', own1.ln > lenB, lenB + ' → ' + own1.ln);

    /* ---------- 7. 몸통 충돌 ---------- */
    console.log('\n[7] 충돌 — 다른 뱀 몸통');
    A.send({ t: 'dev', cmd: 'place', x: 1600, y: 600, angle: 0 });   // A 부활/정리
    B.send({ t: 'dev', cmd: 'place', x: 2200, y: 1400, angle: 0 });  // B: 동쪽으로 이동
    await sleep(400);
    const bHead = B.own().p.slice(0, 2);
    const bLen = B.own().ln;
    // B의 몸통(머리 뒤쪽) 위에 A를 배치 → 다음 틱에 몸통 충돌
    const targetX = bHead[0] - Math.round((bLen - 2) * 11);
    const foodBefore = (await A.dev('count')).food;   // 사망 직전 먹이 수
    const deaths = [];
    const watchA = setInterval(() => {
      const o = A.own();
      if (o && o.al === 0 && deaths.length === 0) deaths.push({ at: Date.now(), dr: o.dr, dp: o.dp });
    }, 25);
    A.send({ t: 'dev', cmd: 'place', x: targetX, y: bHead[1], angle: 0 });
    await waitUntil(() => deaths.length > 0, 3000, 'A 몸통 충돌 사망');
    clearInterval(watchA);
    check('몸통 충돌로 사망', deaths.length === 1, 'reason=' + (deaths[0] && deaths[0].dr));
    check('사망 사유가 body', deaths[0] && deaths[0].dr === 'body', deaths[0] && deaths[0].dr);
    check('1초 부활 대기값 전달', deaths[0] && deaths[0].dp > 0 && deaths[0].dp <= 1200, 'dp=' + (deaths[0] && deaths[0].dp) + 'ms');
    const deathAt = deaths[0].at;
    check('B는 살아 있음', B.own().al !== 0, 'B alive=' + B.own().al);

    // 죽은 뱀 자리에 대량 먹이가 생기는지 (사망 직후 방의 먹이 개수 비교)
    const foodAfter = (await A.dev('count')).food;
    check('사망한 뱀 자리에 먹이 생성', foodAfter - foodBefore >= 3, foodBefore + ' → ' + foodAfter + '개');

    await waitUntil(() => A.own() && A.own().al !== 0, 3000, 'A 자동 부활');
    const reviveMs = Date.now() - deathAt;
    check('사망 후 1초 뒤 같은 방 자동 부활', reviveMs >= 900 && reviveMs < 2500, reviveMs + 'ms');
    check('부활 시 점수 초기화', A.own().sc === 0, 'score=' + A.own().sc);

    /* ---------- 8. 경계 충돌 ---------- */
    console.log('\n[8] 충돌 — 맵 경계');
    const wallDeaths = [];
    A.send({ t: 'dev', cmd: 'place', x: 250, y: 1000, angle: Math.PI });
    A.holdAngle(Math.PI, false);
    const watchW = setInterval(() => {
      const o = A.own();
      if (o && o.al === 0 && wallDeaths.length === 0) wallDeaths.push({ dr: o.dr });
    }, 25);
    await waitUntil(() => wallDeaths.length > 0, 3000, 'A 경계 충돌 사망');
    clearInterval(watchW);
    A.stopInput();
    check('경계 충돌로 사망', wallDeaths.length === 1, 'reason=' + (wallDeaths[0] && wallDeaths[0].dr));
    check('사망 사유가 wall', wallDeaths[0] && wallDeaths[0].dr === 'wall', wallDeaths[0] && wallDeaths[0].dr);

    /* ---------- 9. 순위표 ---------- */
    console.log('\n[9] 실시간 순위표');
    // 점수를 얻은 '그 스냅샷'에서 순위표를 함께 검사한다 (그 사이 죽으면 점수가 0으로 초기화되므로)
    let s9 = null;
    for (let attempt = 0; attempt < 4 && !s9; attempt++) {
      A.send({ t: 'dev', cmd: 'place', x: 1200, y: 1200, angle: 0 });
      A.send({ t: 'dev', cmd: 'feed', x: 1260, y: 1200 });
      A.send({ t: 'dev', cmd: 'feed', x: 1320, y: 1200 });
      A.holdAngle(0, false);
      try {
        await waitUntil(() => {
          const s = A.last();
          const o = A.own(s);
          if (o && o.al !== 0 && o.sc > 0) { s9 = s; return true; }
          return false;
        }, 2500, 'A 점수 획득');
      } catch (e) { /* 죽었으면 다시 시도 */ }
    }
    A.stopInput();
    if (!s9) s9 = A.last();
    check('점수 획득 스냅샷 확보', !!s9, 'score=' + (A.own(s9) ? A.own(s9).sc : 0));
    const sortedOk = s9.b.every((r, i) => i === 0 || s9.b[i - 1].sc >= r.sc);
    check('순위표 내림차순 정렬', sortedOk, s9.b.map((r) => r.n + ':' + r.sc).join(' > '));
    check('순위표에 내 기록 반영', s9.b.some((r) => r.i === A.welcome.id && r.sc > 0), JSON.stringify(s9.b));
    check('TOP5 최대 5행', s9.b.length <= 5, 'rows=' + s9.b.length);
    check('내 순위 계산', s9.rk >= 1 && s9.rk <= Math.max(1, s9.ac), 'rank=' + s9.rk + '/' + s9.ac);

    /* ---------- 10. 혼자 입장 + 봇 ---------- */
    console.log('\n[10] 혼자 입장해도 봇과 연습 가능');
    const E = new Client(port, { room: '연습방', name: '혼자', bots: true });
    clients.push(E);
    await E.open();
    await waitUntil(() => E.last() && E.last().tp >= 4, 4000, '봇 자동 보충');
    const se = E.last();
    check('혼자 입장 시 봇 자동 보충 (총 4마리)', se.tp >= 4, '전체 ' + se.tp + '마리 (사람 ' + se.n + ')');
    const botNames = se.b.filter((r) => r.i !== E.welcome.id);
    check('봇이 순위표에 함께 표시', botNames.length >= 1, botNames.map((r) => r.n).join(','));

    const F = new Client(port, { room: '연습방', name: '친구', bots: false });
    clients.push(F);
    await F.open();
    await waitUntil(() => E.last().n === 2, 3000, '연습방 2명');
    check('같은 방 두 번째 입장자도 같은 방으로', E.last().n === 2 && F.last().n === 2, 'E=' + E.last().n + ', F=' + F.last().n);

    /* ---------- 11. 방 목록 API ---------- */
    const roomsApi = await httpGet(port, '/api/rooms');
    let rj = null;
    try { rj = JSON.parse(roomsApi.body); } catch (e) { /* 무시 */ }
    check('/api/rooms 방 목록', !!(rj && rj.ok && rj.rooms.length >= 3), rj ? rj.rooms.map((r) => r.code + ':' + r.players).join(' ') : '');

    /* ---------- 12. 헬스 집계 ---------- */
    const h2 = await httpGet(port, '/health');
    const hj2 = JSON.parse(h2.body);
    check('/health 접속자 집계', hj2.players >= 6, 'players=' + hj2.players + ', rooms=' + hj2.rooms);

    /* ---------- 13. 서버 오류 로그 ---------- */
    const log = srv.log();
    check('서버 내부 오류 로그 없음', !/\[room error\]|Error:/.test(log), log.trim().split('\n').slice(-1)[0] || '(없음)');
  } finally {
    clients.forEach((c) => c.close());
    await sleep(200);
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
  console.log('\n=== 결과: ' + passed + '/' + total + ' 통과 ===');
  if (failed > 0) {
    console.log('실패 항목:');
    results.filter((r) => !r.ok).forEach((r) => console.log(' - ' + r.name + (r.detail ? ' (' + r.detail + ')' : '')));
    process.exitCode = 1;
  } else {
    console.log('모든 검증 통과 · 서버 프로세스 종료 완료');
  }
}).catch((e) => {
  console.error('\n테스트 실행 중 오류:', e && e.message ? e.message : e);
  process.exitCode = 1;
});
