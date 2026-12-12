'use strict';

/* ============================================================================
 *  스네이크워 멀티플레이 서버 (Snake War Multiplayer)
 *  - Node 기본 http 모듈로 정적 파일(public/index.html) 서빙
 *  - ws 하나로 방(room) 단위 실시간 중계
 *  - 서버 권위(server-authoritative) 20Hz 게임 루프
 *  - Render.com 무료 웹서비스 1곳에 그대로 올릴 수 있는 올인원 구조
 * ========================================================================== */

const http = require('http');
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const { WebSocketServer } = require('ws');
const VERSION = require('./package.json').version;

/* ---------------------------------------------------------------- 기본 설정 */

const PORT = (process.env.PORT != null && process.env.PORT !== '') ? Number(process.env.PORT) : 3000;
const HOST = process.env.HOST || '0.0.0.0';
const TEST_MODE = process.env.SNAKE_TEST === '1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const TAU = Math.PI * 2;

const CFG = {
  tickMs: 50,               // 20Hz
  dt: 0.05,
  worldW: 3600,
  worldH: 2400,
  segSpacing: 11,
  headRadius: 15,
  baseSegments: 10,
  minSegments: 7,
  maxSegments: 110,         // 길이 상한 (접속자 30명 대역폭 보호)
  baseSpeed: 172,
  boostMul: 1.82,
  turnRate: 4.9,
  boostTurnRate: 3.9,
  boostDrain: 5.0,
  foodTarget: 320,
  foodMax: 900,
  minSnakes: 4,             // 방에 최소 이만큼의 뱀(사람 + 봇)
  maxBots: 6,
  maxPlayers: 40,           // 방 하나 최대 인원
  viewHalfW: 900,           // 뱀 전송 범위 (가로 절반)
  viewHalfH: 1150,          // 뱀 전송 범위 (세로 절반)
  foodHalfW: 700,           // 먹이 전송 범위 (실제 화면보다 조금 넓게)
  foodHalfH: 900,
  joinTimeoutMs: 15000,     // 접속만 하고 입장하지 않은 소켓 정리
  emptyRoomTtlMs: 60000,    // 빈 방 유지 시간
  respawnDelayMs: 1000,     // 사람 플레이어 자동 부활 (사망 후 1초)
  hostTickDiv: 2,           // 진행자(관전) 화면 스냅샷 주기: 2틱 = 10Hz
  maxHosts: 4,              // 방 하나에 붙을 수 있는 진행자 화면 수
  hostIdleMs: 1000          // 참가자가 없는 방에서도 진행자 화면에 보내는 갱신 주기
};

// 뱀 스킨(색) — 클라이언트도 welcome 메시지로 같은 목록을 받는다
const COLORS = [
  { body: '#39f5b0', dark: '#0f9c74', glow: '#7dffcd' }, // 0 민트 네온
  { body: '#43d9ff', dark: '#0e7fa6', glow: '#9beeff' }, // 1 시안 블루
  { body: '#ff6fa5', dark: '#b83a6c', glow: '#ffb3cd' }, // 2 핑크 캔디
  { body: '#ffc94a', dark: '#b8810f', glow: '#ffe59a' }, // 3 골드 스타
  { body: '#a97bff', dark: '#6b45c4', glow: '#d3bcff' }, // 4 바이올렛
  { body: '#ff7a59', dark: '#a63f26', glow: '#ffb59a' }, // 5 코랄
  { body: '#4ade80', dark: '#1f8b4c', glow: '#b4ffcf' }, // 6 라임
  { body: '#60a5fa', dark: '#2e63ac', glow: '#bfdaff' }, // 7 블루
  { body: '#f472b6', dark: '#a63b74', glow: '#ffc2df' }, // 8 로즈
  { body: '#facc15', dark: '#a6800a', glow: '#fff0a8' }  // 9 레몬
];
const FOOD_COLORS = ['#7cffb2', '#6ee7ff', '#ffd166', '#ff9ad5', '#c4b5fd', '#fca5a5', '#a7f3d0'];
const BOT_NAMES = ['네온', '코코', '루나', '망고', '두부', '타이거', '보라', '스파키', '콩이', '제리', '버디', '치즈', '펭귄', '몽글', '구름', '토토'];
const BOT_COLOR_BASE = 5; // 봇은 5번 이후 색부터 배정

/* ------------------------------------------------------------------ 유틸 */

function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
function normAngle(a) { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; }
function rand(a, b) { return a + Math.random() * (b - a); }
function toInt(v, def) { if (v == null || v === '') return def; const n = Number(v); return Number.isFinite(n) ? Math.round(n) : def; }

function sanitizeName(raw) {
  let s = String(raw == null ? '' : raw);
  s = s.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim();
  if (!s) s = '용사';
  if (s.length > 10) s = s.slice(0, 10);
  return s;
}

function sanitizeRoom(raw) {
  let s = String(raw == null ? '' : raw);
  s = s.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim();
  if (!s) s = '1반';
  if (s.length > 16) s = s.slice(0, 16);
  return s;
}

/* ------------------------------------------------------------------ 상태 */

const rooms = new Map();     // code -> room
let playerSeq = 1;
let botSeq = 1;
const startedAt = Date.now();

function countPlayers(room) {
  let n = 0;
  for (const s of room.snakes.values()) if (s.kind === 'player') n++;
  return n;
}

function getRoom(code) {
  let room = rooms.get(code);
  if (!room) {
    room = {
      code,
      snakes: new Map(),
      hosts: new Map(),   // 진행자(관전 전용) 화면 소켓: id -> ws
      food: [],
      tick: 0,
      botsEnabled: true,
      round: 1,           // 라운드 번호 (진행자 화면의 '새 라운드' 마다 +1)
      createdAt: Date.now(),
      emptySince: null,
      lastHostAt: 0,      // 참가자가 없을 때 진행자 화면 갱신 시각
      every: 1,        // 스냅샷 전송 주기(틱)
      simMs: 0,        // 시뮬레이션 소요 시간(EMA)
      bcastMs: 0       // 브로드캐스트 소요 시간(EMA)
    };
    rooms.set(code, room);
    // 진행자 화면이 먼저 열린 방이라도 아레나가 비어 보이지 않게 먹이를 미리 깔아 둔다
    topUpFood(room);
  }
  return room;
}

function countHosts(room) {
  let n = 0;
  for (const ws of room.hosts.values()) if (ws.readyState === 1) n++;
  return n;
}

function countBots(room) {
  let n = 0;
  for (const s of room.snakes.values()) if (s.kind === 'bot') n++;
  return n;
}

/* ------------------------------------------------------------------ 먹이 */

function makeFood(room) {
  const big = Math.random() < 0.08;
  return {
    x: rand(60, CFG.worldW - 60),
    y: rand(60, CFG.worldH - 60),
    r: big ? 9.5 : 6.5,
    value: big ? 2.4 : 0.85,
    big,
    ci: Math.floor(Math.random() * FOOD_COLORS.length)
  };
}

function addFood(room, f) {
  if (room.food.length < CFG.foodMax) room.food.push(f);
}

function topUpFood(room) {
  const target = CFG.foodTarget;
  if (room.food.length >= target) return;
  let guard = 0;
  while (room.food.length < target && guard < 300) { addFood(room, makeFood(room)); guard++; }
}

function dropMassFood(room, s) {
  const step = Math.max(2, Math.floor(s.segs.length / 26));
  let count = 0;
  for (let i = 0; i < s.segs.length; i += step) {
    if (count >= 44) break;
    const p = s.segs[i];
    addFood(room, {
      x: clamp(p.x + rand(-8, 8), 30, CFG.worldW - 30),
      y: clamp(p.y + rand(-8, 8), 30, CFG.worldH - 30),
      r: 9.5,
      value: 2.2,
      big: true,
      ci: s.colorIdx % FOOD_COLORS.length
    });
    count++;
  }
}

/* ------------------------------------------------------------------ 뱀 */

function makeSegs(x, y, angle, n) {
  const segs = [];
  for (let i = 0; i < n; i++) {
    segs.push({ x: x - Math.cos(angle) * CFG.segSpacing * i, y: y - Math.sin(angle) * CFG.segSpacing * i });
  }
  return segs;
}

function findSpawn(room, selfId) {
  let best = { x: CFG.worldW / 2, y: CFG.worldH / 2 };
  let bestD = -1;
  for (let i = 0; i < 24; i++) {
    const x = rand(320, CFG.worldW - 320);
    const y = rand(320, CFG.worldH - 320);
    let d = Infinity;
    for (const s of room.snakes.values()) {
      if (!s.alive || s.id === selfId) continue;
      const h = s.segs[0];
      const dd = (h.x - x) * (h.x - x) + (h.y - y) * (h.y - y);
      if (dd < d) d = dd;
    }
    if (d > bestD) { bestD = d; best = { x, y }; }
    if (bestD > 640 * 640) break;
  }
  return best;
}

function newSnake(room, opts) {
  const id = opts.id;
  const angle = opts.angle == null ? Math.random() * TAU : opts.angle;
  let x = opts.x;
  let y = opts.y;
  if (x == null || y == null) { const pt = findSpawn(room, id); x = pt.x; y = pt.y; }
  const n = opts.segments || CFG.baseSegments;
  return {
    id,
    kind: opts.kind,
    name: opts.name,
    colorIdx: opts.colorIdx,
    ws: opts.ws || null,
    segs: makeSegs(x, y, angle, n),
    angle,
    targetAngle: angle,
    r: CFG.headRadius,
    score: 0,
    best: 0,
    grow: 0,
    alive: true,
    boosting: false,
    boostFx: 0,
    boostHold: false,
    speedMul: opts.speedMul || 1,
    turnMul: opts.turnMul || 1,
    aggro: opts.aggro == null ? 0.45 : opts.aggro,
    boostChance: opts.boostChance == null ? 0.5 : opts.boostChance,
    mode: 'food',
    modeTimer: rand(1, 3.5),
    aiTimer: 0,
    wanderAngle: Math.random() * TAU,
    tongue: 0,
    blink: 0,
    respawnAt: 0,
    deathReason: '',
    lastHead: { x, y }
  };
}

function respawnSnake(room, s, now) {
  const pt = findSpawn(room, s.id);
  const angle = Math.random() * TAU;
  s.segs = makeSegs(pt.x, pt.y, angle, CFG.baseSegments);
  s.angle = angle;
  s.targetAngle = angle;
  s.score = 0;
  s.grow = 0;
  s.r = CFG.headRadius;
  s.alive = true;
  s.boosting = false;
  s.boostHold = false;
  s.boostFx = 0;
  s.mode = 'food';
  s.modeTimer = rand(1, 3.5);
  s.wanderAngle = Math.random() * TAU;
  s.respawnAt = 0;
  s.deathReason = '';
  s.lastHead = { x: pt.x, y: pt.y };
}

function killSnake(room, s, reason, now) {
  if (!s.alive) return;
  s.alive = false;
  s.deathReason = reason;
  s.boosting = false;
  s.boostHold = false;
  s.best = Math.max(s.best, Math.round(s.score));
  s.lastHead = { x: s.segs[0].x, y: s.segs[0].y };
  dropMassFood(room, s);
  s.respawnAt = now + (s.kind === 'player' ? CFG.respawnDelayMs : rand(1600, 3200));
}

/* ------------------------------------------------------------------ 이동 */

function moveSnake(room, s, dt, now) {
  const segs = s.segs;

  const canBoost = s.boosting && segs.length > CFG.minSegments && segs.length < CFG.maxSegments + 40;
  let boosting = s.boosting && segs.length > CFG.minSegments;
  if (boosting) {
    s.grow -= CFG.boostDrain * dt;
    let guard = 0;
    while (s.grow < 0 && segs.length > CFG.minSegments && guard < 60) {
      segs.pop();
      s.grow += 1;
      guard++;
    }
    if (segs.length <= CFG.minSegments) s.grow = Math.max(0, s.grow);
    s.score = Math.max(0, s.score - 4 * dt);
    s.boostFx = 1;
  } else {
    s.boostFx = Math.max(0, s.boostFx - dt * 3);
  }
  void canBoost;
  s.boosting = boosting;

  const turn = (boosting ? CFG.boostTurnRate : CFG.turnRate) * (s.turnMul || 1);
  let dA = normAngle(s.targetAngle - s.angle);
  const maxTurn = turn * dt;
  if (dA > maxTurn) dA = maxTurn;
  if (dA < -maxTurn) dA = -maxTurn;
  s.angle = normAngle(s.angle + dA);

  const speed = CFG.baseSpeed * (s.speedMul || 1) * (boosting ? CFG.boostMul : 1);
  const head = segs[0];
  head.x += Math.cos(s.angle) * speed * dt;
  head.y += Math.sin(s.angle) * speed * dt;

  const sp = CFG.segSpacing;
  for (let i = 1; i < segs.length; i++) {
    const p = segs[i - 1];
    const c = segs[i];
    const dx = p.x - c.x;
    const dy = p.y - c.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d > sp) {
      const k = (d - sp) / d;
      c.x += dx * k;
      c.y += dy * k;
    }
  }

  s.r = CFG.headRadius + Math.min(7, segs.length * 0.03);

  s.tongue = Math.max(0, s.tongue - dt);
  if (Math.random() < dt * 0.6) s.tongue = 0.32;
  s.blink = Math.max(0, s.blink - dt);
  if (Math.random() < dt * 0.22) s.blink = 0.12;

  if (head.x < s.r || head.x > CFG.worldW - s.r || head.y < s.r || head.y > CFG.worldH - s.r) {
    killSnake(room, s, 'wall', now);
  }
}

function eatFood(room, s) {
  const head = s.segs[0];
  const reach = s.r + 9;
  for (let i = room.food.length - 1; i >= 0; i--) {
    const f = room.food[i];
    const dx = f.x - head.x;
    const dy = f.y - head.y;
    const R = reach + f.r;
    if (dx * dx + dy * dy < R * R) {
      room.food.splice(i, 1);
      const gain = f.value * (s.kind === 'bot' ? 0.7 : 1);
      s.score += gain * 10 * (f.big ? 1.6 : 1);
      if (s.segs.length < CFG.maxSegments) {
        s.grow += gain;
        let guard = 0;
        while (s.grow >= 1 && guard < 60) {
          s.grow -= 1;
          if (s.segs.length >= CFG.maxSegments) { s.grow = 0; break; }
          const tail = s.segs[s.segs.length - 1];
          s.segs.push({ x: tail.x, y: tail.y });
          guard++;
        }
      }
      if (!f.big) addFood(room, makeFood(room));
    }
  }
}

function resolveCollisions(room, now) {
  const alive = [];
  for (const s of room.snakes.values()) if (s.alive) alive.push(s);
  for (let a = 0; a < alive.length; a++) {
    const A = alive[a];
    if (!A.alive) continue;
    const head = A.segs[0];
    for (let b = 0; b < alive.length; b++) {
      const B = alive[b];
      if (A === B || !B.alive) continue;
      const bh = B.segs[0];
      const reach = B.segs.length * CFG.segSpacing + 90;
      const hdx = head.x - bh.x;
      const hdy = head.y - bh.y;
      if (hdx * hdx + hdy * hdy > reach * reach) continue;
      const rr = (A.r + B.r) * 0.86;
      const rr2 = rr * rr;
      const bs = B.segs;
      for (let i = 0; i < bs.length; i++) {
        const dx = head.x - bs[i].x;
        const dy = head.y - bs[i].y;
        if (dx * dx + dy * dy < rr2) { killSnake(room, A, 'body', now); break; }
      }
      if (!A.alive) break;
    }
  }
}

/* ------------------------------------------------------------------ 봇 두뇌 */

function botThink(room, s, dt) {
  s.boostTimer = Math.max(0, (s.boostTimer || 0) - dt);
  s.modeTimer -= dt;
  s.aiTimer -= dt;

  if (s.modeTimer <= 0) {
    s.mode = Math.random() < s.aggro ? 'hunt' : 'food';
    s.modeTimer = rand(2.5, 6);
  }
  s.boosting = s.boostTimer > 0 && s.segs.length > CFG.minSegments + 4;

  if (s.aiTimer > 0) return;
  s.aiTimer = rand(0.08, 0.16);

  const W = CFG.worldW;
  const H = CFG.worldH;
  const head = s.segs[0];
  let vx = 0;
  let vy = 0;

  // (1) 벽 회피
  const margin = 340;
  if (head.x < margin) vx += ((margin - head.x) / margin) * 2.9;
  if (head.x > W - margin) vx -= ((head.x - (W - margin)) / margin) * 2.9;
  if (head.y < margin) vy += ((margin - head.y) / margin) * 2.9;
  if (head.y > H - margin) vy -= ((head.y - (H - margin)) / margin) * 2.9;

  // (2) 사냥 또는 먹이
  let hunting = false;
  if (s.mode === 'hunt') {
    let prey = null;
    let preyD = Infinity;
    for (const o of room.snakes.values()) {
      if (o === s || !o.alive) continue;
      const oh = o.segs[0];
      const d = Math.hypot(oh.x - head.x, oh.y - head.y);
      if (d < 900 && d < preyD) { prey = o; preyD = d; }
    }
    if (prey) {
      hunting = true;
      const pHead = prey.segs[0];
      const lead = Math.min(170, preyD * 0.35);
      const tx = pHead.x + Math.cos(prey.angle) * lead;
      const ty = pHead.y + Math.sin(prey.angle) * lead;
      const ang = Math.atan2(ty - head.y, tx - head.x);
      vx += Math.cos(ang) * 2.0;
      vy += Math.sin(ang) * 2.0;
      if (preyD < 520 && s.segs.length > 16 && Math.random() < s.boostChance * 0.5) {
        s.boostTimer = rand(0.4, 0.85);
      }
    }
  }

  if (!hunting) {
    let best = null;
    let bestScore = 0;
    const foods = room.food;
    for (let i = 0; i < foods.length; i++) {
      const f = foods[i];
      const fdx = f.x - head.x;
      const fdy = f.y - head.y;
      const d2 = fdx * fdx + fdy * fdy;
      if (d2 > 810000) continue;
      const sc = (f.value * (f.big ? 2.2 : 1)) / (Math.sqrt(d2) + 70);
      if (sc > bestScore) { bestScore = sc; best = f; }
    }
    if (best) {
      const fang = Math.atan2(best.y - head.y, best.x - head.x);
      vx += Math.cos(fang) * 1.7;
      vy += Math.sin(fang) * 1.7;
    } else {
      vx += Math.cos(s.wanderAngle) * 1.2;
      vy += Math.sin(s.wanderAngle) * 1.2;
    }
  }

  // (3) 다른 뱀 몸통 회피
  const RR = 130;
  for (const o of room.snakes.values()) {
    if (o === s || !o.alive) continue;
    const osegs = o.segs;
    for (let j = 2; j < osegs.length; j += 2) {
      const sg = osegs[j];
      const odx = sg.x - head.x;
      const ody = sg.y - head.y;
      const od2 = odx * odx + ody * ody;
      if (od2 < RR * RR) {
        const od = Math.sqrt(od2) || 1;
        const ahead = Math.cos(s.angle) * odx + Math.sin(s.angle) * ody;
        if (ahead > -30) {
          const w = (1 - od / RR) * 2.4;
          vx -= (odx / od) * w;
          vy -= (ody / od) * w;
        }
      }
    }
  }

  if (Math.abs(vx) + Math.abs(vy) < 0.06) {
    vx += Math.cos(s.wanderAngle);
    vy += Math.sin(s.wanderAngle);
  }
  s.targetAngle = Math.atan2(vy, vx);
  s.wanderAngle = normAngle(s.wanderAngle + rand(-0.45, 0.45));
}

/* ------------------------------------------------------------------ 봇 관리 */

function spawnBot(room) {
  const id = 'b' + (botSeq++);
  const used = new Set();
  for (const s of room.snakes.values()) used.add(s.name);
  let name = 'AI';
  for (let i = 0; i < BOT_NAMES.length; i++) {
    const cand = BOT_NAMES[(botSeq + i) % BOT_NAMES.length];
    if (!used.has(cand)) { name = cand; break; }
  }
  const colorIdx = BOT_COLOR_BASE + (room.snakes.size % (COLORS.length - BOT_COLOR_BASE));
  const s = newSnake(room, {
    id, kind: 'bot', name, colorIdx,
    speedMul: 0.96, turnMul: 1.0, aggro: 0.42, boostChance: 0.5
  });
  room.snakes.set(id, s);
  return s;
}

function targetBotCount(room) {
  const humans = countPlayers(room);
  if (humans === 0) return 0;
  if (!room.botsEnabled) return 0;
  return clamp(CFG.minSnakes - humans, 0, CFG.maxBots);
}

function ensureBots(room) {
  const target = targetBotCount(room);
  const bots = [];
  for (const s of room.snakes.values()) if (s.kind === 'bot') bots.push(s);

  if (bots.length > target) {
    // 죽어 있는 봇을 먼저 정리하고, 그다음 마지막에 들어온 봇부터
    bots.sort((a, b) => (a.alive === b.alive ? 0 : (a.alive ? 1 : -1)));
    for (let i = 0; i < bots.length - target; i++) room.snakes.delete(bots[i].id);
  } else if (bots.length < target) {
    for (let i = bots.length; i < target; i++) spawnBot(room);
  }
}

/* ------------------------------------------------------------------ 스냅샷 */

function serializeSnake(s, now, decimate) {
  const out = {
    i: s.id,
    n: s.name,
    c: s.colorIdx,
    a: Math.round(s.angle * 100) / 100,
    sc: Math.round(s.score)
  };
  if (s.kind === 'player') out.h = 1;
  if (s.alive) {
    out.b = s.boosting ? 1 : 0;
    const segs = s.segs;
    const p = [];
    const step = decimate;
    for (let i = 0; i < segs.length; i += step) {
      p.push(Math.round(segs[i].x), Math.round(segs[i].y));
    }
    if (segs.length > 1) {
      const last = segs[segs.length - 1];
      const lx = Math.round(last.x);
      const ly = Math.round(last.y);
      if (p[p.length - 2] !== lx || p[p.length - 1] !== ly) p.push(lx, ly);
    }
    out.p = p;
    out.ln = segs.length;
  } else {
    out.al = 0;
    out.dp = Math.max(0, Math.round(s.respawnAt - now));
    out.dr = s.deathReason || 'body';
  }
  return out;
}

function buildSnapshot(room, viewer, now, board, mini, humanCount, myRank, aliveCount) {
  const anchor = viewer.alive ? viewer.segs[0] : viewer.lastHead;
  const minX = anchor.x - CFG.viewHalfW;
  const maxX = anchor.x + CFG.viewHalfW;
  const minY = anchor.y - CFG.viewHalfH;
  const maxY = anchor.y + CFG.viewHalfH;

  const snakes = [];
  for (const s of room.snakes.values()) {
    if (s.alive) {
      if (s.id !== viewer.id) {
        let bx0 = Infinity, bx1 = -Infinity, by0 = Infinity, by1 = -Infinity;
        const segs = s.segs;
        for (let i = 0; i < segs.length; i++) {
          const p = segs[i];
          if (p.x < bx0) bx0 = p.x;
          if (p.x > bx1) bx1 = p.x;
          if (p.y < by0) by0 = p.y;
          if (p.y > by1) by1 = p.y;
        }
        if (bx1 < minX || bx0 > maxX || by1 < minY || by0 > maxY) continue;
      }
      const step = s.segs.length > 48 ? 2 : 1;
      snakes.push(serializeSnake(s, now, step));
    } else if (s.id === viewer.id) {
      snakes.push(serializeSnake(s, now, 1));
    }
  }

  const food = [];
  for (let i = 0; i < room.food.length; i++) {
    const f = room.food[i];
    if (f.x < anchor.x - CFG.foodHalfW || f.x > anchor.x + CFG.foodHalfW) continue;
    if (f.y < anchor.y - CFG.foodHalfH || f.y > anchor.y + CFG.foodHalfH) continue;
    food.push(Math.round(f.x), Math.round(f.y), f.big ? 10 : 7, f.ci);
  }

  return JSON.stringify({
    t: 's',
    k: room.tick,
    w: CFG.worldW,
    h: CFG.worldH,
    n: humanCount,
    tp: room.snakes.size,
    rk: myRank,
    ac: aliveCount,
    b: board,
    m: mini,
    s: snakes,
    f: food,
    ts: now,
    iv: CFG.tickMs * (room.every || 1)
  });
}

function liveRanking(room) {
  const alive = [];
  for (const s of room.snakes.values()) if (s.alive) alive.push(s);
  const sorted = alive.slice().sort((a, b) => b.score - a.score);
  const board = sorted.slice(0, 5).map((s) => ({ i: s.id, n: s.name, sc: Math.round(s.score), c: s.colorIdx }));
  return { alive, sorted, board };
}

function broadcast(room, now, rank) {
  const r = rank || liveRanking(room);
  const alive = r.alive;
  const sorted = r.sorted;
  const board = r.board;
  const rankOf = new Map();
  for (let i = 0; i < sorted.length; i++) rankOf.set(sorted[i].id, i + 1);
  const mini = [];
  for (let i = 0; i < alive.length; i++) {
    const s = alive[i];
    mini.push(Math.round(s.segs[0].x), Math.round(s.segs[0].y), s.colorIdx);
  }
  const humanCount = countPlayers(room);
  const aliveCount = alive.length;

  for (const s of room.snakes.values()) {
    if (s.kind !== 'player') continue;
    const ws = s.ws;
    if (!ws || ws.readyState !== 1) continue;
    // 죽어 있는 동안에는 마지막 순위를 그대로 보여 준다
    const myRank = rankOf.get(s.id) || s.lastRank || 1;
    s.lastRank = myRank;
    const msg = buildSnapshot(room, s, now, board, mini, humanCount, myRank, aliveCount);
    try { ws.send(msg); } catch (e) { /* 끊긴 소켓은 close 이벤트에서 정리 */ }
  }
}

/* ---------------------------------------------------- 진행자(관전) 화면 스냅샷 */

/* 진행자 화면은 카메라 기준으로 잘라 보내지 않고 아레나 전체를 한 번에 본다.
 * 진행자 자신은 뱀을 만들지 않으므로 이 스냅샷에는 진행자의 뱀이 없다. */
function buildHostSnapshot(room, now, rank) {
  const r = rank || liveRanking(room);

  const snakes = [];
  for (const s of room.snakes.values()) {
    if (!s.alive) continue;
    const step = s.segs.length > 72 ? 3 : (s.segs.length > 36 ? 2 : 1);
    const one = serializeSnake(s, now, step);
    one.ln = s.segs.length;
    snakes.push(one);
  }

  // 먹이도 아레나 전체 범위를 그대로 보낸다 (관전 화면은 맵 전체가 화면에 들어온다)
  const food = [];
  for (let i = 0; i < room.food.length; i++) {
    const f = room.food[i];
    food.push(Math.round(f.x), Math.round(f.y), f.big ? 10 : 7, f.ci);
  }

  // 참가자 명단 (사람만) — 진행자 화면의 참가자 패널/이름표에 쓴다
  const players = [];
  for (const s of room.snakes.values()) {
    if (s.kind !== 'player') continue;
    players.push({ i: s.id, n: s.name, c: s.colorIdx, sc: Math.round(s.score), al: s.alive ? 1 : 0, ln: s.segs.length });
  }
  players.sort((a, b) => b.sc - a.sc);

  return JSON.stringify({
    t: 's',
    host: 1,
    k: room.tick,
    w: CFG.worldW,
    h: CFG.worldH,
    n: countPlayers(room),
    tp: room.snakes.size,
    bn: countBots(room),
    ac: r.alive.length,
    rd: room.round,
    bt: room.botsEnabled ? 1 : 0,
    b: r.board,
    pl: players,
    s: snakes,
    f: food,
    ts: now,
    iv: CFG.tickMs * CFG.hostTickDiv
  });
}

function broadcastHost(room, now, rank) {
  if (!room.hosts.size) return;
  let msg = null;
  try { msg = buildHostSnapshot(room, now, rank); } catch (e) { console.error('[host snapshot error]', room.code, e); return; }
  for (const ws of room.hosts.values()) {
    if (ws.readyState !== 1) continue;
    try { ws.send(msg); } catch (e) { /* close 이벤트에서 정리 */ }
  }
}

function broadcastNotice(room, text) {
  const msg = JSON.stringify({ t: 'notice', msg: text, rd: room.round });
  for (const s of room.snakes.values()) {
    if (s.kind !== 'player' || !s.ws || s.ws.readyState !== 1) continue;
    try { s.ws.send(msg); } catch (e) { /* 무시 */ }
  }
  for (const ws of room.hosts.values()) {
    if (ws.readyState !== 1) continue;
    try { ws.send(msg); } catch (e) { /* 무시 */ }
  }
}

/* 진행자 화면의 '새 라운드' — 모든 뱀(사람·봇)을 새 위치에서 다시 시작하고 먹이를 새로 깐다 */
function startNewRound(room) {
  const now = Date.now();
  room.round = (room.round || 1) + 1;
  room.food.length = 0;
  topUpFood(room);
  for (const s of room.snakes.values()) respawnSnake(room, s, now);
  ensureBots(room);
  broadcastNotice(room, 'ROUND ' + room.round + ' 시작!');
  broadcastHost(room, now);
}

/* ------------------------------------------------------------------ 룸 루프 */

function stepRoom(room, now) {
  const t0 = Date.now();
  room.tick++;
  ensureBots(room);

  for (const s of room.snakes.values()) {
    if (!s.alive) continue;
    if (s.kind === 'bot') botThink(room, s, CFG.dt);
    moveSnake(room, s, CFG.dt, now);
  }

  for (const s of room.snakes.values()) if (s.alive) eatFood(room, s);

  resolveCollisions(room, now);

  // 부활 처리 (반복 중 Map 수정을 피하려고 목록을 먼저 만든다)
  const dead = [];
  for (const s of room.snakes.values()) if (!s.alive && now >= s.respawnAt) dead.push(s);
  for (const s of dead) {
    if (s.kind === 'player') respawnSnake(room, s, now);
    else {
      // 봇이 더 필요 없으면 정리, 필요하면 부활
      if (room.snakes.size > targetBotCount(room) + countPlayers(room)) room.snakes.delete(s.id);
      else respawnSnake(room, s, now);
    }
  }

  topUpFood(room);

  // --- 무료 인스턴스(0.1 CPU)에서도 20Hz 시뮬레이션을 지키기 위한 자동 조절 ---
  const simMs = Date.now() - t0;
  room.simMs = room.simMs * 0.85 + simMs * 0.15;
  const load = room.simMs + (room.bcastMs || 0) / (room.every || 1);
  if (load > 30 && room.every < 3) room.every += 1;
  else if (load < 18 && room.every > 1) room.every -= 1;

  // 스냅샷은 기본 매 틱(20Hz), 부하가 끌면 1/2, 1/3 주기로 줄인다
  const sendPlayers = room.tick % room.every === 0;
  const sendHosts = room.hosts.size > 0 && room.tick % CFG.hostTickDiv === 0;
  if (sendPlayers || sendHosts) {
    const rank = liveRanking(room);
    if (sendPlayers) {
      const b0 = Date.now();
      broadcast(room, now, rank);
      room.bcastMs = (room.bcastMs || 0) * 0.85 + (Date.now() - b0) * 0.15;
    }
    // 진행자 화면은 10Hz로 아레나 전체를 보낸다
    if (sendHosts) broadcastHost(room, now, rank);
  }
}

function cleanupRooms(now) {
  for (const [code, room] of rooms) {
    const humans = countPlayers(room);
    // 진행자 화면만 남아 있는 방은 지우지 않는다 (프로젝터에 방 코드·QR이 계속 떠 있어야 한다)
    if (humans === 0 && room.hosts.size === 0) {
      if (room.emptySince == null) room.emptySince = now;
      else if (now - room.emptySince > CFG.emptyRoomTtlMs) rooms.delete(code);
    } else {
      room.emptySince = null;
    }
  }
}

/* ------------------------------------------------------------------ QR */

const qrCache = new Map();   // '방코드|기본주소|크기' -> PNG Buffer

function baseUrlOf(req) {
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim() || 'http';
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim();
  return proto + '://' + host;
}

function sendPng(res, buf) {
  res.writeHead(200, {
    'Content-Type': 'image/png',
    'Content-Length': buf.length,
    'Cache-Control': 'public, max-age=300',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(buf);
}

/* 학생이 찍으면 그 방 코드로 바로 입장하는 QR 이미지 */
function handleQr(req, res, url) {
  const code = sanitizeRoom(url.searchParams.get('room'));
  const size = clamp(toInt(url.searchParams.get('size'), 560), 160, 1200);
  const base = baseUrlOf(req);
  const joinUrl = base + '/?room=' + encodeURIComponent(code);
  const key = code + '|' + base + '|' + size;

  const cached = qrCache.get(key);
  if (cached) { sendPng(res, cached); return; }

  QRCode.toBuffer(joinUrl, {
    type: 'png',
    width: size,
    margin: 1,
    errorCorrectionLevel: 'M',
    color: { dark: '#06131c', light: '#ffffff' }
  }, (err, buf) => {
    if (err) {
      sendJson(res, 500, { ok: false, error: 'qr_failed', message: String(err && err.message || err) });
      return;
    }
    if (qrCache.size > 60) qrCache.clear();
    qrCache.set(key, buf);
    sendPng(res, buf);
  });
}

/* ------------------------------------------------------------------ 정적 파일 */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8'
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(body);
}

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  const safe = path.normalize(rel).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '');
  const file = path.join(PUBLIC_DIR, safe);
  if (!file.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('403 Forbidden');
    return;
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      if (safe === 'favicon.ico') { res.writeHead(204); res.end(); return; }
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><meta charset="utf-8"><title>404</title><body style="background:#05070f;color:#e8f7f4;font-family:sans-serif;padding:40px">페이지를 찾을 수 없어요.<br><a style="color:#46f5cf" href="/">스네이크워로 돌아가기</a></body>');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': buf.length,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600'
    });
    if (req.method === 'HEAD') res.end();
    else res.end(buf);
  });
}

const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, 'http://' + (req.headers.host || 'localhost')); }
  catch (e) { sendJson(res, 400, { ok: false, error: 'bad_url' }); return; }

  const pathname = decodeURIComponent(url.pathname);

  if (pathname === '/health' || pathname === '/healthz') {
    let players = 0;
    let hosts = 0;
    let snakes = 0;
    for (const room of rooms.values()) {
      players += countPlayers(room);
      hosts += countHosts(room);
      snakes += room.snakes.size;
    }
    sendJson(res, 200, {
      ok: true,
      service: 'snake-war-multi',
      version: VERSION,
      hostMode: true,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      rooms: rooms.size,
      players,
      hosts,
      snakes,
      tick: CFG.tickMs,
      tickMsAvg: Math.round(tickMsEma * 10) / 10,
      now: new Date().toISOString()
    });
    return;
  }

  if (pathname === '/api/qr') {
    handleQr(req, res, url);
    return;
  }

  if (pathname === '/api/rooms') {
    const list = [];
    for (const room of rooms.values()) {
      list.push({
        code: room.code,
        players: countPlayers(room),
        hosts: countHosts(room),
        snakes: room.snakes.size,
        bots: countBots(room),
        round: room.round
      });
    }
    list.sort((a, b) => (b.players + b.hosts) - (a.players + a.hosts));
    sendJson(res, 200, { ok: true, rooms: list });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
    res.end('405 Method Not Allowed');
    return;
  }

  serveStatic(req, res, pathname);
});

/* ------------------------------------------------------------------ WebSocket */

const wss = new WebSocketServer({ server, maxPayload: 16 * 1024 });

function wsSend(ws, obj) {
  if (ws.readyState !== 1) return;
  try { ws.send(JSON.stringify(obj)); } catch (e) { /* 무시 */ }
}

function handleJoin(ws, msg) {
  if (ws.meta && ws.meta.room) { wsSend(ws, { t: 'err', msg: '이미 방에 입장했어요.' }); return; }

  const code = sanitizeRoom(msg.room);
  const room = getRoom(code);
  if (countPlayers(room) >= CFG.maxPlayers) {
    wsSend(ws, { t: 'err', code: 'room_full', msg: '방 정원(' + CFG.maxPlayers + '명)이 가득 찼어요. 다른 방 코드로 입장해 주세요.' });
    return;
  }

  let name = sanitizeName(msg.name);
  const usedNames = new Set();
  for (const s of room.snakes.values()) usedNames.add(s.name);
  if (usedNames.has(name)) {
    for (let i = 2; i < 100; i++) {
      const cand = (name + i).slice(0, 12);
      if (!usedNames.has(cand)) { name = cand; break; }
    }
  }

  const colorIdx = clamp(toInt(msg.skin, 0), 0, COLORS.length - 1);
  const id = 'p' + (playerSeq++);
  const snake = newSnake(room, { id, kind: 'player', name, colorIdx, ws });
  room.snakes.set(id, snake);
  if (typeof msg.bots === 'boolean') room.botsEnabled = msg.bots;
  room.emptySince = null;

  ws.meta = { room, id, joinedAt: Date.now() };
  wsSend(ws, {
    t: 'welcome',
    id,
    room: room.code,
    name,
    skin: colorIdx,
    world: { w: CFG.worldW, h: CFG.worldH },
    tickMs: CFG.tickMs,
    palette: { snake: COLORS, food: FOOD_COLORS },
    bots: room.botsEnabled
  });
  ensureBots(room);
  wsSend(ws, { t: 'ok' });
}

function handleInput(ws, msg) {
  const meta = ws.meta;
  if (!meta || !meta.room) return;
  if (meta.host) return;   // 진행자 화면은 관전 전용 — 조종할 뱀이 없다
  const s = meta.room.snakes.get(meta.id);
  if (!s || !s.alive) return;
  const a = Number(msg.a);
  if (Number.isFinite(a)) s.targetAngle = normAngle(a);
  s.boosting = !!msg.b;
}

/* ---------------------------------------------------------------- 진행자(관전) */

let hostSeq = 1;

/* 진행자 화면은 뱀을 만들지 않고 방에 붙어 아레나 전체를 관전한다.
 * 킬/충돌/점수/인원 수에 전혀 영향을 주지 않는다. */
function handleHost(ws, msg) {
  if (ws.meta && ws.meta.room) { wsSend(ws, { t: 'err', msg: '이미 방에 접속했어요.' }); return; }

  const code = sanitizeRoom(msg.room);
  const room = getRoom(code);
  if (room.hosts.size >= CFG.maxHosts) {
    wsSend(ws, { t: 'err', code: 'host_full', msg: '진행자 화면이 이미 ' + CFG.maxHosts + '개 열려 있어요.' });
    return;
  }

  const id = 'h' + (hostSeq++);
  room.hosts.set(id, ws);
  room.emptySince = null;
  ws.meta = { room, id, host: true, joinedAt: Date.now() };

  wsSend(ws, {
    t: 'welcome',
    host: true,
    id,
    room: room.code,
    name: '진행자',
    round: room.round,
    world: { w: CFG.worldW, h: CFG.worldH },
    tickMs: CFG.tickMs,
    palette: { snake: COLORS, food: FOOD_COLORS },
    bots: room.botsEnabled
  });
  broadcastHost(room, Date.now());
}

function handleHostCmd(ws, msg) {
  const meta = ws.meta;
  if (!meta || !meta.room || !meta.host) return;
  const room = meta.room;

  if (msg.cmd === 'reset') {
    startNewRound(room);
  } else if (msg.cmd === 'bots') {
    room.botsEnabled = !!msg.on;
    ensureBots(room);
    broadcastHost(room, Date.now());
  } else if (msg.cmd === 'state') {
    broadcastHost(room, Date.now());
  }
}

function handleDev(ws, msg) {
  if (!TEST_MODE) return;
  const meta = ws.meta;
  if (!meta || !meta.room) return;
  const room = meta.room;
  const s = room.snakes.get(meta.id);
  if (!s) return;
  const now = Date.now();

  if (msg.cmd === 'place') {
    const x = clamp(toInt(msg.x, 500), 40, CFG.worldW - 40);
    const y = clamp(toInt(msg.y, 500), 40, CFG.worldH - 40);
    const angle = Number.isFinite(Number(msg.angle)) ? Number(msg.angle) : 0;
    s.segs = makeSegs(x, y, angle, CFG.baseSegments);
    s.angle = angle;
    s.targetAngle = angle;
    s.alive = true;
    s.score = 0;
    s.grow = 0;
    s.respawnAt = 0;
    s.lastHead = { x, y };
  } else if (msg.cmd === 'feed') {
    addFood(room, {
      x: clamp(toInt(msg.x, 0), 20, CFG.worldW - 20),
      y: clamp(toInt(msg.y, 0), 20, CFG.worldH - 20),
      r: 6.5,
      value: 0.85,
      big: !!msg.big,
      ci: 0
    });
  } else if (msg.cmd === 'clearFood') {
    room.food.length = 0;
  } else if (msg.cmd === 'count') {
    wsSend(ws, { t: 'dev', ok: true, cmd: 'count', food: room.food.length, snakes: room.snakes.size, tick: room.tick, every: room.every });
  } else if (msg.cmd === 'bots') {
    room.botsEnabled = !!msg.on;
    ensureBots(room);
  }
  wsSend(ws, { t: 'dev', ok: true, cmd: msg.cmd });
}

wss.on('connection', (ws, req) => {
  ws.meta = null;
  ws.msgCount = 0;
  ws.msgWindow = Date.now();
  ws.isAlive = true;
  ws.joinAt = Date.now();

  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (data) => {
    // 초당 메시지 제한 (입력 폭주 방지)
    const now = Date.now();
    if (now - ws.msgWindow > 1000) { ws.msgWindow = now; ws.msgCount = 0; }
    ws.msgCount++;
    if (ws.msgCount > 90) return;

    let msg;
    try { msg = JSON.parse(String(data)); } catch (e) { return; }
    if (!msg || typeof msg !== 'object') return;

    switch (msg.t) {
      case 'join': handleJoin(ws, msg); break;
      case 'host': handleHost(ws, msg); break;
      case 'hostcmd': handleHostCmd(ws, msg); break;
      case 'in': handleInput(ws, msg); break;
      case 'leave': ws.close(1000, 'leave'); break;
      case 'ping': wsSend(ws, { t: 'pong', ts: now }); break;
      case 'dev': handleDev(ws, msg); break;
      default: break;
    }
  });

  ws.on('close', () => {
    const meta = ws.meta;
    if (!meta || !meta.room) return;
    if (meta.host) {
      meta.room.hosts.delete(meta.id);
      if (countPlayers(meta.room) === 0) meta.room.emptySince = Date.now();
      return;
    }
    meta.room.snakes.delete(meta.id);
    if (countPlayers(meta.room) === 0) meta.room.emptySince = Date.now();
  });

  ws.on('error', () => { /* close 이벤트에서 정리됨 */ });
  wsSend(ws, { t: 'hello', test: TEST_MODE, tickMs: CFG.tickMs });
});

// 접속만 하고 입장하지 않은 소켓 / 끊긴 소켓 정리
const heartbeat = setInterval(() => {
  const now = Date.now();
  for (const ws of wss.clients) {
    if (ws.meta == null && now - ws.joinAt > CFG.joinTimeoutMs) {
      try { ws.close(4000, 'join timeout'); } catch (e) { /* 무시 */ }
      continue;
    }
    if (ws.isAlive === false) { try { ws.terminate(); } catch (e) { /* 무시 */ } continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch (e) { /* 무시 */ }
  }
}, 20000);

/* ------------------------------------------------------------------ 게임 루프 */

let gameTimer = null;
let tickMsEma = 0;

function tick() {
  const now = Date.now();
  const t0 = Date.now();
  for (const room of rooms.values()) {
    if (countPlayers(room) === 0) {
      // 사람이 없는 방은 시뮬레이션을 멈추되, 진행자 화면에는 1초에 한 번 상태를 보내 준다
      if (room.hosts.size && now - (room.lastHostAt || 0) >= CFG.hostIdleMs) {
        room.lastHostAt = now;
        broadcastHost(room, now);
      }
      continue;
    }
    try { stepRoom(room, now); } catch (e) { console.error('[room error]', room.code, e); }
  }
  cleanupRooms(now);
  // 진단용: 틱 1회 처리 시간(전체 방 합계, EMA)
  tickMsEma = tickMsEma * 0.9 + (Date.now() - t0) * 0.1;
}

gameTimer = setInterval(tick, CFG.tickMs);

/* ------------------------------------------------------------------ 시작 / 종료 */

server.listen(PORT, HOST, () => {
  const addr = server.address();
  console.log('[snake-war-multi] listening on http://' + HOST + ':' + (addr ? addr.port : PORT));
  console.log('[snake-war-multi] health: /health   test mode: ' + (TEST_MODE ? 'on' : 'off'));
});

function shutdown(signal) {
  console.log('[snake-war-multi] shutting down (' + signal + ')');
  if (gameTimer) clearInterval(gameTimer);
  clearInterval(heartbeat);
  try { wss.clients.forEach((ws) => { try { ws.close(1001, 'server shutdown'); } catch (e) { /* 무시 */ } }); } catch (e) { /* 무시 */ }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

module.exports = { server, CFG, getRoom, rooms };
