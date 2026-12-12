'use strict';

/* ============================================================================
 *  스네이크워 진행자(관전) 화면 검증 (npm run test:host)
 *   - /host.html, /host.js 서빙과 /?room=..&mode=host → 진행자 화면 전환 확인
 *   - /api/qr 이 방 코드로 입장하는 PNG QR을 만들어 주는지 확인
 *   - 진행자 화면 + 학생 2명 동시 접속: 아레나 전체 동기화(전체 월드), TOP5 순위
 *     동기화, 인원/AI 수, 새 라운드 리셋, AI 봇 제어를 확인
 *   - 진행자가 뱀으로 스폰되지 않아 킬/인원/순위에 영향이 없는지 확인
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
  console.log('  [' + (ok ? 'PASS' : 'FAIL') + '] ' + name + (detail ? '  — ' + detail : ''));
  return !!ok;
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function httpGet(port, p, headers) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: p, timeout: 6000, headers: headers || {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

async function waitUntil(fn, timeoutMs, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (fn()) return true;
    await sleep(25);
  }
  throw new Error('시간 초과: ' + label + ' (' + timeoutMs + 'ms)');
}

/* ------------------------------------------------------------------ 클라이언트 */

class BaseClient {
  constructor(port, hello) {
    this.port = port;
    this.hello = hello;
    this.ws = null;
    this.welcome = null;
    this.snaps = [];
    this.notices = [];
    this.errMsg = null;
    this.lastDev = null;
    this.closed = false;
  }

  open() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket('ws://127.0.0.1:' + this.port);
      this.ws = ws;
      const t = setTimeout(() => reject(new Error('ws open timeout')), 6000);
      ws.on('open', () => ws.send(JSON.stringify(this.hello)));
      ws.on('message', (raw) => {
        let d;
        try { d = JSON.parse(String(raw)); } catch (e) { return; }
        if (d.t === 'welcome') { this.welcome = d; clearTimeout(t); resolve(this); }
        else if (d.t === 's') { this.snaps.push(d); if (this.snaps.length > 300) this.snaps.shift(); }
        else if (d.t === 'notice') { this.notices.push(d); if (this.notices.length > 50) this.notices.shift(); }
        else if (d.t === 'dev') {
          this.lastDev = d;
          if (this.devWaiter) { const w = this.devWaiter; this.devWaiter = null; w(d); }
        } else if (d.t === 'err') { this.errMsg = d.msg; clearTimeout(t); reject(new Error(d.msg)); }
      });
      ws.on('error', (e) => { clearTimeout(t); reject(e); });
      ws.on('close', () => { this.closed = true; });
    });
  }

  send(obj) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj)); }
  last() { return this.snaps.length ? this.snaps[this.snaps.length - 1] : null; }
  close() { try { if (this.ws) this.ws.close(); } catch (e) { /* 무시 */ } }

  dev(cmd, extra) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('dev ' + cmd + ' 응답 없음')), 2500);
      this.devWaiter = (d) => { clearTimeout(t); resolve(d); };
      this.send(Object.assign({ t: 'dev', cmd }, extra || {}));
    });
  }
}

class Player extends BaseClient {
  constructor(port, room, name, bots) {
    super(port, { t: 'join', room, name, skin: 0, bots: bots !== false });
  }
  input(a, b) { this.send({ t: 'in', a, b: !!b }); }
  own(snap) {
    const d = snap || this.last();
    if (!d || !this.welcome) return null;
    for (let i = 0; i < d.s.length; i++) if (d.s[i].i === this.welcome.id) return d.s[i];
    return null;
  }
  holdAngle(a, boost) {
    this.input(a, boost);
    clearInterval(this.timer);
    this.timer = setInterval(() => this.input(a, boost), 60);
  }
  stopInput() { clearInterval(this.timer); }
}

class Host extends BaseClient {
  constructor(port, room) {
    super(port, { t: 'host', room });
  }
  cmd(obj) { this.send(Object.assign({ t: 'hostcmd' }, obj)); }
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
    const timer = setTimeout(() => reject(new Error('서버 시작 시간 초과\n' + out + err)), 15000);
    child.stdout.on('data', (b) => {
      out += String(b);
      const m = out.match(/listening on https?:\/\/[^:]+:(\d+)/);
      if (m) { clearTimeout(timer); resolve({ child, port: Number(m[1]), log: () => out + err }); }
    });
    child.stderr.on('data', (b) => { err += String(b); });
    child.on('exit', (code) => {
      if (code !== null && code !== 0) { clearTimeout(timer); reject(new Error('서버 종료 code=' + code + '\n' + out + err)); }
    });
  });
}

/* PNG IHDR 파싱 (QR 이미지 크기 확인) */
function pngSize(buf) {
  if (buf.length < 24) return null;
  if (buf.slice(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/* ------------------------------------------------------------------ 테스트 */

async function run() {
  console.log('\n=== 스네이크워 진행자(관전) 화면 검증 시작 ===\n');
  const srv = await startServer();
  const port = srv.port;
  console.log('서버 포트: ' + port + '\n');
  const clients = [];

  try {
    /* ---------- 1. HTTP / QR ---------- */
    console.log('[1] 진행자 화면 파일과 QR API');
    const hostPage = await httpGet(port, '/host.html');
    const hostHtml = hostPage.body.toString('utf8');
    check('GET /host.html → 200', hostPage.status === 200, 'status=' + hostPage.status);
    check('진행자 화면 UI 포함', hostHtml.includes('진행자') && hostHtml.includes('id="arena"') && hostHtml.includes('id="qrImg"'),
      'length=' + hostHtml.length);
    check('/host.js 로드 태그 포함', hostHtml.includes('/host.js'));

    const hostJs = await httpGet(port, '/host.js');
    const hostJsText = hostJs.body.toString('utf8');
    check('GET /host.js → 200 (javascript)', hostJs.status === 200 && /javascript/.test(hostJs.headers['content-type'] || ''),
      hostJs.headers['content-type']);
    check('host.js 에 진행자 프로토콜 구현', hostJsText.includes("t: 'host'") && hostJsText.includes('hostcmd') && hostJsText.includes('SnakeWarHost'));

    const entry = await httpGet(port, '/?room=' + encodeURIComponent('1반') + '&mode=host');
    const entryHtml = entry.body.toString('utf8');
    check('GET /?room=1반&mode=host → 200', entry.status === 200, 'status=' + entry.status);
    check('mode=host 주소가 진행자 화면으로 연결', entryHtml.includes('/host.html') && entryHtml.includes("q.mode === 'host'"));
    check('입장 화면에 진행자 화면 버튼', entryHtml.includes('id="hostBtn"') && entryHtml.includes('진행자 화면으로 열기'));

    const qr1 = await httpGet(port, '/api/qr?room=' + encodeURIComponent('1반'));
    const qrSize = pngSize(qr1.body);
    check('GET /api/qr → 200 image/png', qr1.status === 200 && /image\/png/.test(qr1.headers['content-type'] || ''),
      qr1.headers['content-type'] + ' / ' + qr1.body.length + ' bytes');
    check('QR PNG 형식·크기 정상', !!(qrSize && qrSize.width >= 200 && qrSize.width === qrSize.height),
      qrSize ? qrSize.width + 'x' + qrSize.height : 'not png');

    const qr1b = await httpGet(port, '/api/qr?room=' + encodeURIComponent('1반'));
    check('같은 방 QR은 캐시로 동일 응답', qr1b.body.equals(qr1.body), qr1.body.length + ' bytes');

    const qr2 = await httpGet(port, '/api/qr?room=' + encodeURIComponent('2반') + '&size=320');
    const qr2Size = pngSize(qr2.body);
    check('방 코드가 다르면 다른 QR', !qr2.body.equals(qr1.body), '2반 QR ' + (qr2Size ? qr2Size.width + 'px' : ''));
    check('?size 로 QR 크기 조절', !!(qr2Size && qr2Size.width === 320), qr2Size ? String(qr2Size.width) : 'n/a');

    const health0 = JSON.parse((await httpGet(port, '/health')).body.toString('utf8'));
    check('/health 에 진행자 모드 표시', health0.hostMode === true && typeof health0.version === 'string',
      'version=' + health0.version);

    /* ---------- 2. 진행자만 접속 ---------- */
    console.log('\n[2] 진행자만 접속 (뱀 없이 관전)');
    const H = new Host(port, '진행자반');
    clients.push(H);
    await H.open();
    check('진행자 welcome 수신 (host:true)', !!(H.welcome && H.welcome.host === true), JSON.stringify(H.welcome && { host: H.welcome.host, room: H.welcome.room, id: H.welcome.id }));
    check('진행자에게 팔레트·맵 정보 전달', !!(H.welcome.palette && H.welcome.world && H.welcome.tickMs === 50),
      JSON.stringify(H.welcome.world));

    await waitUntil(() => H.last() && H.last().host === 1, 4000, '진행자 스냅샷 수신');
    const h0 = H.last();
    check('진행자 스냅샷에 아레나 전체 크기', h0.w === 3600 && h0.h === 2400, h0.w + 'x' + h0.h);
    check('진행자는 뱀으로 스폰되지 않음', h0.s.length === 0 && h0.tp === 0, 'snakes=' + h0.s.length);
    check('참가자 0명 상태 전달', h0.n === 0 && h0.ac === 0, 'n=' + h0.n);
    check('빈 방에도 먹이가 미리 깔림', h0.f.length / 4 >= 200, (h0.f.length / 4) + '개');
    check('진행자 스냅샷 주기 10Hz', h0.iv === 100, 'iv=' + h0.iv);

    const roomsApi1 = JSON.parse((await httpGet(port, '/api/rooms')).body.toString('utf8'));
    const roomRec = roomsApi1.rooms.find((r) => r.code === '진행자반');
    check('/api/rooms 에 진행자 수 표시', !!(roomRec && roomRec.hosts === 1 && roomRec.players === 0),
      roomRec ? JSON.stringify(roomRec) : '없음');

    /* ---------- 3. 진행자 + 학생 2명 ---------- */
    console.log('\n[3] 진행자 + 학생 2명 동시 접속');
    const A = new Player(port, '진행자반', '가람', true);
    const B = new Player(port, '진행자반', '나래', true);
    clients.push(A, B);
    await Promise.all([A.open(), B.open()]);
    await waitUntil(() => H.last() && H.last().n === 2, 5000, '진행자 화면 참가자 2명');
    const h1 = H.last();
    check('진행자 화면 참가자 수 2명', h1.n === 2, 'n=' + h1.n);
    check('진행자 화면 AI 봇 수 표시', h1.bn === 2 && h1.tp === 4, 'AI=' + h1.bn + ' 전체=' + h1.tp);
    const hostNames = h1.b.map((r) => r.n);
    check('진행자 TOP5 에 학생 이름', hostNames.includes('가람') && hostNames.includes('나래'), hostNames.join(', '));
    check('진행자 스냅샷에 학생 뱀 포함', h1.s.some((x) => x.i === A.welcome.id) && h1.s.some((x) => x.i === B.welcome.id),
      h1.s.map((x) => x.i).join(','));
    check('진행자 id 는 뱀 목록에 없음', !h1.s.some((x) => x.i === H.welcome.id), 'hostId=' + H.welcome.id);

    // 두 학생을 아레나 양 끝으로 보낸 뒤: 진행자 화면은 둘 다, 학생 화면은 자기 근처만 본다
    A.send({ t: 'dev', cmd: 'bots', on: false });
    B.send({ t: 'dev', cmd: 'bots', on: false });
    await sleep(150);
    A.send({ t: 'dev', cmd: 'place', x: 320, y: 320, angle: 0 });
    B.send({ t: 'dev', cmd: 'place', x: 3280, y: 2080, angle: Math.PI });
    await sleep(500);
    const hFar = H.last();
    const aFar = A.last();
    check('아레나 뷰: 떨어져 있는 뱀도 모두 보임',
      hFar.s.some((x) => x.i === A.welcome.id) && hFar.s.some((x) => x.i === B.welcome.id),
      '진행자 뱀 ' + hFar.s.length + '마리');
    check('학생 화면은 시야 밖 뱀을 받지 않음', !aFar.s.some((x) => x.i === B.welcome.id),
      '학생 화면 뱀 ' + aFar.s.length + '마리');
    check('진행자 화면이 학생보다 넓은 먹이 범위', hFar.f.length > aFar.f.length,
      '진행자 ' + (hFar.f.length / 4) + '개 / 학생 ' + (aFar.f.length / 4) + '개');

    /* ---------- 4. 순위 동기화 ---------- */
    console.log('\n[4] 실시간 순위 동기화');
    A.send({ t: 'dev', cmd: 'clearFood' });
    A.send({ t: 'dev', cmd: 'place', x: 1200, y: 1200, angle: 0 });
    await sleep(200);
    A.send({ t: 'dev', cmd: 'feed', x: 1280, y: 1200 });
    A.send({ t: 'dev', cmd: 'feed', x: 1350, y: 1200 });
    A.send({ t: 'dev', cmd: 'feed', x: 1420, y: 1200 });
    A.holdAngle(0, false);
    await waitUntil(() => {
      const o = A.own();
      const hb = H.last() && H.last().b[0];
      return o && o.sc > 0 && hb && hb.i === A.welcome.id && hb.sc === Math.round(o.sc);
    }, 5000, '진행자·학생 순위 동기화');
    A.stopInput();
    const hb = H.last().b;
    const ab = A.last().b;
    check('진행자·학생 TOP5 순서 동일', JSON.stringify(hb.map((r) => r.i)) === JSON.stringify(ab.map((r) => r.i)),
      hb.map((r) => r.n + ':' + r.sc).join(' > '));
    check('1위가 점수 얻은 학생', hb[0].i === A.welcome.id && hb[0].sc > 0, hb[0].n + ':' + hb[0].sc);
    check('진행자 화면에 참가자 명단(pl)', Array.isArray(H.last().pl) && H.last().pl.length === 2,
      JSON.stringify(H.last().pl.map((p) => p.n + ':' + p.sc)));

    /* ---------- 5. 새 라운드 ---------- */
    console.log('\n[5] 진행자 화면의 새 라운드 리셋');
    const beforeHead = A.own() ? A.own().p.slice(0, 2) : null;
    const roundBefore = H.last().rd;
    H.cmd({ cmd: 'reset' });
    await waitUntil(() => H.last().rd === roundBefore + 1, 4000, '라운드 번호 증가');
    check('라운드 번호 증가', H.last().rd === roundBefore + 1, roundBefore + ' → ' + H.last().rd);
    await waitUntil(() => A.notices.some((x) => /ROUND/.test(x.msg)) && B.notices.some((x) => /ROUND/.test(x.msg)), 4000,
      '학생에게 새 라운드 알림');
    check('학생 화면에 새 라운드 알림', A.notices.some((x) => /ROUND/.test(x.msg)),
      A.notices.map((x) => x.msg).join(' | '));
    await waitUntil(() => {
      const o = A.own();
      return o && o.al !== 0 && o.sc === 0;
    }, 4000, '리셋 후 학생 점수 0');
    const afterHead = A.own() ? A.own().p.slice(0, 2) : null;
    check('리셋 후 점수 초기화', A.own().sc === 0, 'score=' + A.own().sc);
    check('리셋 후 새 위치에서 시작', !!(beforeHead && afterHead) && Math.hypot(afterHead[0] - beforeHead[0], afterHead[1] - beforeHead[1]) > 120,
      beforeHead && afterHead ? '이동 ' + Math.round(Math.hypot(afterHead[0] - beforeHead[0], afterHead[1] - beforeHead[1])) + 'px' : 'n/a');
    check('리셋 후 먹이 다시 깔림', H.last().f.length / 4 >= 200, (H.last().f.length / 4) + '개');
    check('진행자 순위표도 리셋 반영', (H.last().b[0] ? H.last().b[0].sc : 0) === 0, JSON.stringify(H.last().b));

    /* ---------- 6. AI 봇 제어 ---------- */
    console.log('\n[6] 진행자 화면에서 AI 봇 끄기/켜기');
    H.cmd({ cmd: 'bots', on: true });
    await waitUntil(() => H.last().bn >= 2 && A.last().tp >= 4, 4000, 'AI 봇 켜짐');
    check('AI 봇 켜기 → 진행자·학생 화면 동시 반영', H.last().bn >= 2 && A.last().tp >= 4,
      'AI=' + H.last().bn + ', 학생 화면 전체=' + A.last().tp);
    H.cmd({ cmd: 'bots', on: false });
    await waitUntil(() => H.last().bn === 0 && A.last().tp === 2, 4000, 'AI 봇 꺼짐');
    check('AI 봇 끄기 → 진행자·학생 화면 동시 반영', H.last().bn === 0 && A.last().tp === 2,
      'AI=' + H.last().bn + ', 학생 화면 전체=' + A.last().tp);

    /* ---------- 7. 진행자는 관전 전용 ---------- */
    console.log('\n[7] 진행자는 관전 전용 (점수·충돌·인원에 영향 없음)');
    const playersBefore = A.last().n;
    H.send({ t: 'in', a: 0, b: 1 });          // 진행자가 조종을 시도해도
    H.send({ t: 'in', a: Math.PI, b: 0 });
    await sleep(400);
    check('진행자 입력은 무시됨 (뱀 없음)', !A.last().s.some((x) => x.i === H.welcome.id) && !H.last().s.some((x) => x.i === H.welcome.id),
      '진행자 id=' + H.welcome.id);
    check('진행자 접속은 참가자 수에 포함되지 않음', A.last().n === playersBefore && A.last().n === 2, 'n=' + A.last().n);
    check('진행자는 순위표에 없음', !A.last().b.some((r) => r.i === H.welcome.id) && !H.last().b.some((r) => r.i === H.welcome.id));

    const health1 = JSON.parse((await httpGet(port, '/health')).body.toString('utf8'));
    check('/health 집계에 진행자 분리', health1.players === 2 && health1.hosts === 1,
      'players=' + health1.players + ', hosts=' + health1.hosts);

    /* ---------- 8. 진행자 종료 ---------- */
    console.log('\n[8] 진행자 화면 종료');
    H.close();
    await sleep(500);
    const health2 = JSON.parse((await httpGet(port, '/health')).body.toString('utf8'));
    check('진행자 종료 후 진행자 수 0', health2.hosts === 0, 'hosts=' + health2.hosts);
    check('학생은 그대로 접속 유지', health2.players === 2, 'players=' + health2.players);
    await sleep(300);
    check('학생 화면은 계속 수신', !!(A.last() && A.last().n === 2), 'n=' + (A.last() && A.last().n));

    /* ---------- 9. 서버 오류 로그 ---------- */
    const log = srv.log();
    check('서버 내부 오류 로그 없음', !/\[room error\]|\[host snapshot error\]|TypeError|ReferenceError/.test(log),
      (log.trim().split('\n').pop() || '(없음)'));
  } finally {
    clients.forEach((c) => { try { c.stopInput && c.stopInput(); } catch (e) { /* 무시 */ } c.close(); });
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
  console.log('\n=== 진행자 화면 결과: ' + passed + '/' + total + ' 통과 ===');
  if (failed) {
    results.filter((r) => !r.ok).forEach((r) => console.log(' - ' + r.name + (r.detail ? ' (' + r.detail + ')' : '')));
    process.exitCode = 1;
  }
}).catch((e) => {
  console.error('\n진행자 화면 검증 중 오류:', e && e.message ? e.message : e);
  process.exitCode = 1;
});
