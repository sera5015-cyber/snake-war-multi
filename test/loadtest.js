'use strict';

/* ============================================================================
 *  수업 규모 부하 점검 (선택 실행: npm run loadtest)
 *  - 학생 25명이 한 방에 동시 접속했을 때 20Hz 스냅샷이 안정적으로 오는지,
 *    클라이언트 1명당 대역폭이 얼마인지 측정한다 (Render 무료 플랜 용량 판단용)
 * ========================================================================== */

const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..');
const N = 25;
const DURATION_MS = 12000;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function httpGet(port, p) {
  const http = require('http');
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p }, (res) => {
      const c = [];
      res.on('data', (b) => c.push(b));
      res.on('end', () => resolve(Buffer.concat(c).toString('utf8')));
    }).on('error', reject);
  });
}

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      env: Object.assign({}, process.env, { PORT: '0', HOST: '127.0.0.1' }),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    let err = '';
    const t = setTimeout(() => reject(new Error('서버 시작 시간 초과')), 15000);
    child.stdout.on('data', (b) => {
      out += String(b);
      const m = out.match(/listening on https?:\/\/[^:]+:(\d+)/);
      if (m) { clearTimeout(t); resolve({ child, port: Number(m[1]) }); }
    });
    child.stderr.on('data', (b) => { err += String(b); });
    child.on('exit', (code) => { if (code !== null && code !== 0) { clearTimeout(t); reject(new Error('서버 종료 ' + code + ' ' + err)); } });
  });
}

async function run() {
  console.log('\n=== 수업 규모 부하 점검: ' + N + '명 동시 접속, ' + (DURATION_MS / 1000) + '초 ===\n');
  const srv = await startServer();
  const port = srv.port;
  const clients = [];
  let opens = 0;

  try {
    for (let i = 0; i < N; i++) {
      const c = {
        name: '학생' + (i + 1),
        ws: null,
        id: null,
        snaps: 0,
        bytes: 0,
        last: null,
        closed: false,
        timer: null
      };
      clients.push(c);
    }

    await Promise.all(clients.map((c) => new Promise((resolve) => {
      const ws = new WebSocket('ws://127.0.0.1:' + port);
      c.ws = ws;
      ws.on('open', () => {
        ws.send(JSON.stringify({ t: 'join', room: '1학년1반', name: c.name, bots: true }));
      });
      ws.on('message', (raw) => {
        const s = String(raw);
        c.bytes += s.length;
        let d = null;
        try { d = JSON.parse(s); } catch (e) { return; }
        if (d.t === 'welcome') { c.id = d.id; opens++; resolve(); }
        else if (d.t === 's') { c.snaps++; c.last = d; }
      });
      ws.on('close', () => { c.closed = true; });
      ws.on('error', () => { c.closed = true; });
    })));

    console.log('입장 완료: ' + opens + ' / ' + N);

    // 각자 조금씩 방향을 바꾸며 달린다 (일부는 부스트)
    clients.forEach((c, i) => {
      let ang = (i / N) * Math.PI * 2;
      c.timer = setInterval(() => {
        if (c.closed) return;
        ang += (Math.random() - 0.5) * 0.5;
        try { c.ws.send(JSON.stringify({ t: 'in', a: ang, b: Math.random() < 0.03 })); } catch (e) { /* 무시 */ }
      }, 100);
    });

    const t0 = Date.now();
    const baseSnaps = clients.map((c) => c.snaps);
    await sleep(DURATION_MS);
    const elapsed = (Date.now() - t0) / 1000;

    clients.forEach((c) => clearInterval(c.timer));

    const stats = clients.map((c, i) => ({
      name: c.name,
      hz: (c.snaps - baseSnaps[i]) / elapsed,
      bytesPerSec: c.bytes / (Date.now() - t0 + 12000) * 1, // 대략치
      closed: c.closed,
      n: c.last ? c.last.n : 0,
      tp: c.last ? c.last.tp : 0,
      alive: c.last ? c.last.ac : 0
    }));

    const hzArr = stats.map((s) => s.hz).sort((a, b) => a - b);
    const avgHz = hzArr.reduce((a, b) => a + b, 0) / hzArr.length;
    const minHz = hzArr[0];
    const closedCount = stats.filter((s) => s.closed).length;
    const totalBytes = clients.reduce((a, c) => a + c.bytes, 0);
    // 접속 후 전체 수신 바이트 / 시간 = 서버 전체 송신량
    const totalElapsed = elapsed + 2; // 입장 직후 구간 포함 여유
    const totalEgressKBps = totalBytes / 1024 / totalElapsed;
    const perClientKBps = totalBytes / clients.length / 1024 / totalElapsed;
    const gbPerHour = totalEgressKBps * 3600 / 1024 / 1024;

    const last = clients[0].last;
    const health = JSON.parse(await httpGet(port, '/health'));
    console.log('\n--- 측정 결과 ---');
    console.log('스냅샷 수신  : 평균 ' + avgHz.toFixed(1) + '회/초 (최저 ' + minHz.toFixed(1) + ')');
    console.log('접속자 동기화: ' + (last ? last.n : 0) + '명 / 방 전체 뱀 ' + (last ? last.tp : 0) + '마리 / 생존 ' + (last ? last.ac : 0));
    console.log('클라이언트당 : 약 ' + perClientKBps.toFixed(1) + ' KB/s');
    console.log('서버 전체 송신: 약 ' + totalEgressKBps.toFixed(0) + ' KB/s  (1시간 수업 기준 약 ' + gbPerHour.toFixed(2) + ' GB)');
    console.log('서버 틱 처리 : 평균 ' + (health.tickMsAvg || 0) + ' ms / 50 ms 예산');
    console.log('끊긴 클라이언트: ' + closedCount + '명');

    let fail = 0;
    const expect = (ok, label, detail) => {
      console.log('  [' + (ok ? 'PASS' : 'FAIL') + '] ' + label + (detail ? '  — ' + detail : ''));
      if (!ok) fail++;
    };
    console.log('\n--- 판정 ---');
    expect(closedCount === 0, N + '명 모두 연결 유지', 'closed=' + closedCount);
    expect(minHz > 15, '모든 클라이언트가 초당 15회 이상 스냅샷 수신 (20Hz 목표)', '최저 ' + minHz.toFixed(1) + 'Hz');
    expect(last && last.n === N, '같은 방 인원 동기화', 'n=' + (last ? last.n : 0));
    expect(perClientKBps < 120, '클라이언트당 대역폭 120KB/s 이하', perClientKBps.toFixed(1) + ' KB/s');
    expect(gbPerHour < 30, '1시간 수업 송신량 30GB 이하 (무료 100GB/월 범위)', gbPerHour.toFixed(2) + ' GB');

    console.log('\n=== 부하 점검 ' + (fail === 0 ? '통과' : '실패 ' + fail + '건') + ' ===');
    if (fail) process.exitCode = 1;
  } finally {
    clients.forEach((c) => { try { if (c.ws) c.ws.close(); } catch (e) { /* 무시 */ } });
    await sleep(200);
    try { srv.child.kill('SIGTERM'); } catch (e) { /* 무시 */ }
    await new Promise((resolve) => {
      const t = setTimeout(() => { try { srv.child.kill('SIGKILL'); } catch (e) { /* 무시 */ } resolve(); }, 4000);
      srv.child.on('exit', () => { clearTimeout(t); resolve(); });
    });
  }
}

run().then(() => process.exit(process.exitCode || 0)).catch((e) => {
  console.error('부하 점검 오류:', e && e.message ? e.message : e);
  process.exit(1);
});
