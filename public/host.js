'use strict';

/* ============================================================================
 *  스네이크워 진행자(관전) 화면 — public/host.html 에서 로드
 *  - 방에 '진행자'로 접속한다. 뱀을 만들지 않으므로 점수·충돌·인원 수에 영향 없음
 *  - 아레나 전체(3600x2400)를 프로젝터 화면에 맞춰 한눈에 보여 준다
 *  - 실시간 TOP 5, 참가자/AI/생존 수, 라운드, 접속 QR, 새 라운드·AI 봇 제어
 * ========================================================================== */
(function () {
  var TAU = Math.PI * 2;

  function $(id) { return document.getElementById(id); }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function fmt(n) { n = Math.floor(n || 0); return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function now() { return (window.performance && performance.now) ? performance.now() : Date.now(); }
  function withAlpha(hex, a) {
    if (!hex || hex.charAt(0) !== '#') return String(hex);
    var h = hex.slice(1);
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    if (isNaN(n)) return String(hex);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  /* =========================================================
     귀여운 뱀 머리 렌더러 (학생 화면 index.html 과 동일 코드)
     ========================================================= */
/* =========================================================
   귀여운 뱀 머리 렌더러 (스네이크워 공통)
   drawCuteHead(g, o)
     o.x, o.y  : 머리 기준점(월드 좌표 — 서버 판정 기준점 그대로)
     o.a       : 진행 방향(라디안)
     o.r       : 몸통 반지름
     o.body, o.dark, o.glow : 스킨 색
     o.style   : 0..5 스킨별 머리 장식(새싹·거품·하트·별·달·꽃)
     o.boosting: 부스트 중 표정(반짝이는 눈 + 신난 입)
     o.time    : 초 단위 시간
     o.phase   : 0..1 뱀별 위상(혀·깜빡임·반짝임을 서로 다르게)
     o.px      : 화면 1px 에 해당하는 월드 단위(선 굵기 보정, 기본 1)
     o.blink   : true/false (생략하면 시간 기반 자동 깜빡임)
     o.tongue  : 0..1 혀 내밀기 정도 (생략하면 시간 기반 자동 낼름)
   ※ 판정(hitbox)은 건드리지 않는 순수 렌더링 함수.
   ========================================================= */
function drawCuteHead(g, o) {
  var r = o.r, x = o.x, y = o.y, a = o.a;
  var px = o.px || 1;
  var t = o.time || 0;
  var ph = ((o.phase || 0) % 1 + 1) % 1;
  var body = o.body, dark = o.dark, glow = o.glow || '#ffffff';
  var boosting = !!o.boosting;
  var style = ((o.style || 0) % 6 + 6) % 6;
  var lw = Math.max(r * 0.20, px * 1.6);            // 머리 외곽선
  var sw = Math.max(r * 0.075, px * 0.9);           // 세부선
  var blink = (o.blink !== undefined)
    ? !!o.blink
    : (((t * 0.21 + ph * 0.61) % 1) < 0.035);

  // 혀 내밀기(0..1): 1.6초 주기로 낼름, 부스트 중엔 더 자주·길게
  var ext;
  if (o.tongue !== undefined) {
    ext = o.tongue;
  } else {
    var cyc = ((t * (boosting ? 1.15 : 0.62)) + ph * 0.83) % 1;
    ext = cyc < 0.30 ? Math.sin(cyc / 0.30 * Math.PI) : 0;
  }

  // 붐비는 볼살 + 살짝 오목한 목 → 둥근 하트/복숭아 같은 뱀머리 실루엣
  // closeBack=true 면 목 뒷선까지 닫아 채우기·클립용, false 면 앞쪽 외곽선만 그리기용(몸통과 자연스럽게 연결)
  function traceHead(c, forFill) {
    c.beginPath();
    if (forFill) {
      // 채우기·클립용: 뒤쪽으로 길게 채워 몸통(둥근 끝)과 이음새 없이 붙는다
      c.moveTo(-1.62 * r, -1.00 * r);
      c.lineTo(-1.20 * r, -1.00 * r);
      c.bezierCurveTo(-1.00 * r, -1.08 * r, -0.86 * r, -1.40 * r, -0.50 * r, -1.56 * r);
      c.bezierCurveTo(-0.22 * r, -1.67 * r, 0.06 * r, -1.66 * r, 0.34 * r, -1.64 * r);
      c.bezierCurveTo(1.18 * r, -1.74 * r, 1.92 * r, -1.08 * r, 1.92 * r, 0);
      c.bezierCurveTo(1.92 * r, 1.08 * r, 1.18 * r, 1.74 * r, 0.34 * r, 1.64 * r);
      c.bezierCurveTo(0.06 * r, 1.66 * r, -0.22 * r, 1.67 * r, -0.50 * r, 1.56 * r);
      c.bezierCurveTo(-0.86 * r, 1.40 * r, -1.00 * r, 1.08 * r, -1.20 * r, 1.00 * r);
      c.lineTo(-1.62 * r, 1.00 * r);
      c.closePath();
    } else {
      // 외곽선용: 몸통 외곽선에서 이어져 목→볼살이 오목하게 부풀고 앞쪽(코끝)만 닫혀 있지 않은 열린 곡선
      // (목 시작점을 짧게 해서 급회전 때 몸통 밖으로 튀어나오지 않게)
      c.moveTo(-1.00 * r, -0.92 * r);
      c.bezierCurveTo(-0.88 * r, -1.24 * r, -0.78 * r, -1.45 * r, -0.46 * r, -1.56 * r);
      c.bezierCurveTo(-0.20 * r, -1.66 * r, 0.06 * r, -1.66 * r, 0.34 * r, -1.64 * r);
      c.bezierCurveTo(1.18 * r, -1.74 * r, 1.92 * r, -1.08 * r, 1.92 * r, 0);
      c.bezierCurveTo(1.92 * r, 1.08 * r, 1.18 * r, 1.74 * r, 0.34 * r, 1.64 * r);
      c.bezierCurveTo(0.06 * r, 1.66 * r, -0.20 * r, 1.66 * r, -0.46 * r, 1.56 * r);
      c.bezierCurveTo(-0.78 * r, 1.45 * r, -0.88 * r, 1.24 * r, -1.00 * r, 0.92 * r);
    }
  }

  g.save();
  g.translate(x, y);
  g.rotate(a);
  g.translate(-r * 0.22, 0);   // 큰 머리 중심을 살짝 뒤로 — 앞으로 뻗는 길이를 줄여 판정과 어긋남 완화

  // 1) 머리 뒤 은은한 발광
  g.save();
  g.globalCompositeOperation = 'lighter';
  var ga = g.createRadialGradient(0.45 * r, 0, r * 0.45, 0.45 * r, 0, r * 1.70);
  ga.addColorStop(0, withAlpha(glow, boosting ? 0.34 : 0.20));
  ga.addColorStop(1, withAlpha(glow, 0));
  g.fillStyle = ga;
  g.beginPath();
  g.arc(0.45 * r, 0, r * 1.70, 0, TAU);
  g.fill();
  g.restore();

  // 2) 머리 몸체
  traceHead(g, true);
  g.fillStyle = body;
  g.fill();

  // 3) 머리 안쪽 음영·광택·볼터치·장식 (실루엣 안쪽으로 클립)
  g.save();
  traceHead(g, true);
  g.clip();

  // 위쪽 광택
  var hg = g.createRadialGradient(0.30 * r, -0.58 * r, r * 0.04, 0.30 * r, -0.55 * r, r * 1.30);
  hg.addColorStop(0, withAlpha(glow, 0.70));
  hg.addColorStop(0.5, withAlpha(glow, 0.16));
  hg.addColorStop(1, withAlpha(glow, 0));
  g.fillStyle = hg;
  g.fillRect(-1.25 * r, -1.85 * r, 3.3 * r, 3.7 * r);

  // 아래쪽 그늘(입체감)
  var sg = g.createRadialGradient(0.15 * r, 1.12 * r, r * 0.10, 0.15 * r, 1.05 * r, r * 1.15);
  sg.addColorStop(0, withAlpha(dark, 0.62));
  sg.addColorStop(1, withAlpha(dark, 0));
  g.fillStyle = sg;
  g.fillRect(-1.25 * r, -1.85 * r, 3.3 * r, 3.7 * r);

  // 볼터치 (발그레)
  for (var bs = -1; bs <= 1; bs += 2) {
    var bkx = 1.04 * r, bky = bs * 1.16 * r;
    var bg = g.createRadialGradient(bkx, bky, 0, bkx, bky, r * 0.40);
    bg.addColorStop(0, 'rgba(255,96,150,' + (boosting ? 0.88 : 0.72) + ')');
    bg.addColorStop(1, 'rgba(255,96,150,0)');
    g.fillStyle = bg;
    g.beginPath();
    g.arc(bkx, bky, r * 0.40, 0, TAU);
    g.fill();
  }

  // 스킨별 머리 장식 (눈 뒤쪽 이마 위)
  drawHeadBadge(g, style, r, t, ph, boosting, dark, sw);

  g.restore();

  // 4) 머리 외곽선 (목 뒤쪽은 열어 두어 몸통과 이어지게)
  traceHead(g, false);
  g.lineJoin = 'round';
  g.lineCap = 'round';
  g.lineWidth = lw;
  g.strokeStyle = withAlpha(dark, 0.96);
  g.stroke();

  // 6) 입 (부스트 중엔 신나게 벌린 입)
  if (boosting) {
    g.beginPath();
    g.ellipse(1.46 * r, 0, 0.26 * r, 0.36 * r, 0, 0, TAU);
    g.fillStyle = '#7c1c3d';
    g.fill();
    g.lineWidth = sw * 1.2;
    g.strokeStyle = withAlpha(dark, 0.95);
    g.stroke();
    g.beginPath();
    g.ellipse(1.40 * r, 0.08 * r, 0.13 * r, 0.18 * r, 0, 0, TAU);
    g.fillStyle = '#ff7aa8';
    g.fill();
  } else {
    // 잔잔한 미소
    g.lineCap = 'round';
    g.lineWidth = sw;
    g.strokeStyle = withAlpha(dark, 0.85);
    g.beginPath();
    g.moveTo(1.52 * r, -0.17 * r);
    g.quadraticCurveTo(1.68 * r, 0, 1.52 * r, 0.17 * r);
    g.stroke();
  }

  // 5) 낼름 혀 (부스트 중엔 더 길게)
  if (ext > 0.02) {
    var tlen = r * (0.55 + 0.70 * ext) * (boosting ? 1.18 : 1);
    var tx0 = 1.58 * r, ty0 = 0;
    var wob = Math.sin(t * 26 + ph * 9) * 0.06 * r * ext;
    var ttx = tx0 + tlen, tty = wob;
    var fork = 0.30 * r * (0.55 + 0.45 * ext);
    var sp = 0.46;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    for (var pass = 0; pass < 2; pass++) {
      g.strokeStyle = pass === 0 ? 'rgba(150,16,74,.95)' : '#ff6fa5';
      g.lineWidth = pass === 0 ? Math.max(r * 0.21, px * 1.6) : Math.max(r * 0.12, px * 0.95);
      g.beginPath();
      g.moveTo(tx0, ty0);
      g.quadraticCurveTo(tx0 + tlen * 0.55, wob * 0.6, ttx, tty);
      g.moveTo(ttx, tty);
      g.lineTo(ttx + Math.cos(sp) * fork, tty + Math.sin(sp) * fork);
      g.moveTo(ttx, tty);
      g.lineTo(ttx + Math.cos(-sp) * fork, tty + Math.sin(-sp) * fork);
      g.stroke();
    }
  }

  // 7) 큰 만화풍 눈
  var eyeX = 0.60 * r, eyeY = 0.82 * r, eyeR = 0.52 * r;
  for (var si = -1; si <= 1; si += 2) {
    var ex = eyeX, ey = si * eyeY;

    if (blink) {
      g.beginPath();
      g.ellipse(ex, ey, eyeR * 0.98, eyeR * 0.20, 0, 0, TAU);
      g.fillStyle = '#ffffff';
      g.fill();
      g.lineWidth = sw * 1.2;
      g.strokeStyle = withAlpha(dark, 0.9);
      g.stroke();
      continue;
    }

    // 흰자
    g.beginPath();
    g.arc(ex, ey, eyeR, 0, TAU);
    g.fillStyle = '#ffffff';
    g.fill();
    g.lineWidth = sw * 1.25;
    g.strokeStyle = withAlpha(dark, 0.62);
    g.stroke();

    // 눈동자(진행 방향을 살짝 바라보는 시선 + 반짝 흔들림)
    var look = boosting ? 0.20 * r : 0.12 * r;
    var pdx = ex + look + Math.sin(t * 1.6 + ph * 7 + si) * 0.028 * r;
    var pdy = ey + si * 0.025 * r;
    var pr = (boosting ? 0.37 : 0.325) * r;
    g.beginPath();
    g.arc(pdx, pdy, pr, 0, TAU);
    g.fillStyle = dark;
    g.fill();
    g.beginPath();
    g.arc(pdx, pdy, pr * 0.62, 0, TAU);
    g.fillStyle = '#08111d';
    g.fill();

    // 하이라이트 (큰 반짝 + 작은 반짝)
    g.beginPath();
    g.arc(pdx - pr * 0.36, pdy - pr * 0.40, pr * 0.36, 0, TAU);
    g.fillStyle = '#ffffff';
    g.fill();
    g.beginPath();
    g.arc(pdx + pr * 0.34, pdy + pr * 0.34, pr * 0.17, 0, TAU);
    g.fillStyle = 'rgba(255,255,255,.88)';
    g.fill();

    // 부스트: 눈가에 반짝 별
    if (boosting) {
      var tw = 0.75 + 0.35 * Math.sin(t * 14 + si * 1.7 + ph * 5);
      drawHeadSparkle(g, ex - eyeR * 0.78, ey + si * eyeR * 0.72, r * 0.21 * tw, '#ffffff');
      drawHeadSparkle(g, ex + eyeR * 0.62, ey - si * eyeR * 0.86, r * 0.12 * tw, withAlpha(glow, 0.95));
    }
  }

  g.restore();
}

/* 네 갈래 반짝 별 */
function drawHeadSparkle(g, cx, cy, ro, col) {
  if (ro <= 0.1) return;
  var ri = ro * 0.30;
  g.beginPath();
  for (var i = 0; i < 8; i++) {
    var rr = (i % 2 === 0) ? ro : ri;
    var an = i * Math.PI / 4;
    var xx = cx + Math.cos(an) * rr, yy = cy + Math.sin(an) * rr;
    if (i === 0) g.moveTo(xx, yy); else g.lineTo(xx, yy);
  }
  g.closePath();
  g.fillStyle = col;
  g.fill();
}

/* 스킨별 머리 장식: 0 민트 새싹 · 1 시안 거품 · 2 핑크 하트 · 3 골드 별 · 4 바이올렛 달 · 5 코랄 꽃 */
function drawHeadBadge(g, style, r, t, ph, boosting, dark, sw) {
  var cx = -0.44 * r, cy = 0;
  var bob = Math.sin(t * 3.2 + ph * 6.28) * (boosting ? 0.035 : 0.018) * r;
  cy += bob;

  g.save();
  g.lineJoin = 'round';
  g.lineCap = 'round';

  if (style === 0) {
    // 새싹 잎 두 장
    for (var s = -1; s <= 1; s += 2) {
      g.beginPath();
      g.moveTo(cx + 0.10 * r, cy);
      g.quadraticCurveTo(cx - 0.12 * r, cy + s * 0.46 * r, cx - 0.60 * r, cy + s * 0.38 * r);
      g.quadraticCurveTo(cx - 0.32 * r, cy + s * 0.05 * r, cx + 0.10 * r, cy);
      g.closePath();
      g.fillStyle = '#9dffd0';
      g.fill();
      g.lineWidth = sw;
      g.strokeStyle = 'rgba(8,92,64,.92)';
      g.stroke();
    }
    g.beginPath();
    g.moveTo(cx + 0.08 * r, cy);
    g.lineTo(cx - 0.18 * r, cy);
    g.lineWidth = Math.max(r * 0.10, sw);
    g.strokeStyle = 'rgba(8,92,64,.92)';
    g.stroke();
  } else if (style === 1) {
    // 동글동글 거품 세 개
    var bubs = [
      [cx + 0.02 * r, cy - 0.12 * r, 0.27 * r],
      [cx - 0.36 * r, cy + 0.22 * r, 0.15 * r],
      [cx + 0.14 * r, cy + 0.28 * r, 0.11 * r]
    ];
    for (var bi = 0; bi < bubs.length; bi++) {
      var b = bubs[bi];
      g.beginPath();
      g.arc(b[0], b[1], b[2], 0, TAU);
      g.fillStyle = 'rgba(214,250,255,.94)';
      g.fill();
      g.lineWidth = sw;
      g.strokeStyle = 'rgba(14,127,166,.9)';
      g.stroke();
      g.beginPath();
      g.arc(b[0] - b[2] * 0.32, b[1] - b[2] * 0.34, b[2] * 0.28, 0, TAU);
      g.fillStyle = 'rgba(255,255,255,.95)';
      g.fill();
    }
  } else if (style === 2) {
    // 하트 (꼭지가 뒤쪽, 뾰족한 끝이 앞쪽)
    var k = 0.40 * r;
    g.save();
    g.translate(cx, cy);
    g.rotate(-Math.PI / 2);
    g.beginPath();
    g.moveTo(0, k * 0.98);
    g.bezierCurveTo(-k * 1.28, k * 0.08, -k * 1.02, -k * 0.92, -k * 0.48, -k * 0.92);
    g.bezierCurveTo(-k * 0.18, -k * 0.92, 0, -k * 0.64, 0, -k * 0.36);
    g.bezierCurveTo(0, -k * 0.64, k * 0.18, -k * 0.92, k * 0.48, -k * 0.92);
    g.bezierCurveTo(k * 1.02, -k * 0.92, k * 1.28, k * 0.08, 0, k * 0.98);
    g.closePath();
    g.fillStyle = '#ff4d8d';
    g.fill();
    g.lineWidth = sw;
    g.strokeStyle = 'rgba(150,20,70,.92)';
    g.stroke();
    g.beginPath();
    g.arc(-k * 0.52, -k * 0.56, k * 0.17, 0, TAU);
    g.fillStyle = 'rgba(255,255,255,.78)';
    g.fill();
    g.restore();
  } else if (style === 3) {
    // 골드 별
    var ro = 0.42 * r;
    g.beginPath();
    for (var i = 0; i < 10; i++) {
      var rr = (i % 2 === 0) ? ro : ro * 0.48;
      var an = -Math.PI / 2 + i * Math.PI / 5 + Math.sin(t * 2 + ph * 6.28) * 0.12;
      var xx = cx + Math.cos(an) * rr, yy = cy + Math.sin(an) * rr;
      if (i === 0) g.moveTo(xx, yy); else g.lineTo(xx, yy);
    }
    g.closePath();
    g.fillStyle = '#fff1a6';
    g.fill();
    g.lineWidth = sw;
    g.strokeStyle = 'rgba(122,80,0,.9)';
    g.stroke();
    g.beginPath();
    g.arc(cx - ro * 0.28, cy - ro * 0.22, ro * 0.15, 0, TAU);
    g.fillStyle = 'rgba(255,255,255,.85)';
    g.fill();
  } else if (style === 4) {
    // 초승달 + 작은 반짝 별
    g.lineCap = 'round';
    g.lineWidth = r * 0.30;
    g.strokeStyle = '#f1e8ff';
    g.beginPath();
    g.arc(cx + 0.10 * r, cy, 0.36 * r, Math.PI * 0.32, Math.PI * 1.68);
    g.stroke();
    g.lineWidth = sw;
    g.strokeStyle = 'rgba(107,69,196,.85)';
    g.beginPath();
    g.arc(cx + 0.10 * r, cy, 0.36 * r, Math.PI * 0.32, Math.PI * 1.68);
    g.stroke();
    drawHeadSparkle(g, cx + 0.30 * r, cy - 0.04 * r, 0.20 * r, '#ffffff');
  } else {
    // 코랄 꽃 (꽃잎 5장 + 노랑 꽃술)
    var pet = 0.17 * r, pr2 = 0.24 * r;
    for (var pi = 0; pi < 5; pi++) {
      var pa = -Math.PI / 2 + pi * TAU / 5 + Math.sin(t * 1.5 + ph * 6.28) * 0.10;
      var px2 = cx + Math.cos(pa) * pr2, py2 = cy + Math.sin(pa) * pr2;
      g.beginPath();
      g.arc(px2, py2, pet, 0, TAU);
      g.fillStyle = '#fff1f5';
      g.fill();
      g.lineWidth = sw * 0.9;
      g.strokeStyle = 'rgba(166,63,38,.78)';
      g.stroke();
    }
    g.beginPath();
    g.arc(cx, cy, 0.14 * r, 0, TAU);
    g.fillStyle = '#ffd166';
    g.fill();
    g.lineWidth = sw * 0.9;
    g.strokeStyle = 'rgba(166,63,38,.78)';
    g.stroke();
  }

  g.restore();
}

  /* 뱀마다 다른 위상(0..1) */
  function headPhase(id) {
    var str = String(id == null ? 0 : id), h = 0;
    for (var i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) % 997;
    return h / 997;
  }

  /* 서버 팔레트와 같은 순서(웰컴 메시지가 오면 서버 값으로 교체된다) */
  var PALETTE = [
    { body: '#39f5b0', dark: '#0f9c74', glow: '#7dffcd' },
    { body: '#43d9ff', dark: '#0e7fa6', glow: '#9beeff' },
    { body: '#ff6fa5', dark: '#b83a6c', glow: '#ffb3cd' },
    { body: '#ffc94a', dark: '#b8810f', glow: '#ffe59a' },
    { body: '#a97bff', dark: '#6b45c4', glow: '#d3bcff' },
    { body: '#ff7a59', dark: '#a63f26', glow: '#ffb59a' },
    { body: '#4ade80', dark: '#1f8b4c', glow: '#b4ffcf' },
    { body: '#60a5fa', dark: '#2e63ac', glow: '#bfdaff' },
    { body: '#f472b6', dark: '#a63b74', glow: '#ffc2df' },
    { body: '#facc15', dark: '#a6800a', glow: '#fff0a8' }
  ];
  var FOOD_COLORS = ['#7cffb2', '#6ee7ff', '#ffd166', '#ff9ad5', '#c4b5fd', '#fca5a5', '#a7f3d0'];
  var FONT = '"Apple SD Gothic Neo","Malgun Gothic","Noto Sans KR",-apple-system,system-ui,sans-serif';

  var state = {
    room: '1반',
    world: { w: 3600, h: 2400 },
    connected: false,
    round: 1,
    humans: 0,
    bots: 0,
    alive: 0,
    botsOn: true,
    board: [],
    players: [],
    snaps: [],
    delay: 150,
    lastMsgAt: 0,
    cw: 960,
    ch: 540,
    dpr: 1,
    scale: 1,
    ox: 0,
    oy: 0
  };

  /* ---------------------------------------------------------------- DOM */
  var canvas = $('arena');
  var ctx = canvas.getContext('2d');
  var elPlayer = $('playerCnt');
  var elBot = $('botCnt');
  var elAlive = $('aliveCnt');
  var elRound = $('roundNum');
  var elConn = $('conn');
  var elConnText = $('connText');
  var elEmpty = $('emptyHint');
  var elBanner = $('banner');
  var elBoard = $('board');
  var elBoardFoot = $('boardFoot');
  var elRoomBig = $('roomBig');
  var elQrRoom = $('qrRoom');
  var elQrImg = $('qrImg');
  var elJoinUrl = $('joinUrl');
  var elRoundBtn = $('roundBtn');
  var elBotsBtn = $('botsBtn');
  var elFullBtn = $('fullBtn');
  var elRoomInput = $('roomInput');
  var elRoomGo = $('roomGo');

  /* ---------------------------------------------------------------- 소켓 */
  var ws = null;
  var WANT = true;

  function wsUrl() {
    return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host;
  }

  function setConn(kind, text) {
    if (!elConn) return;
    elConn.className = 'conn' + (kind ? ' ' + kind : '');
    if (elConnText) elConnText.textContent = text;
  }

  function send(obj) {
    if (!ws || ws.readyState !== 1) return false;
    try { ws.send(JSON.stringify(obj)); return true; } catch (e) { return false; }
  }

  function connect() {
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
    setConn('', '연결 중…');
    var sock;
    try { sock = new WebSocket(wsUrl()); }
    catch (e) { setConn('off', '연결 실패'); setTimeout(connect, 1500); return; }
    ws = sock;

    sock.onopen = function () {
      if (ws !== sock) return;
      sock.send(JSON.stringify({ t: 'host', room: state.room }));
    };

    sock.onmessage = function (ev) {
      if (ws !== sock) return;
      var d;
      try { d = JSON.parse(ev.data); } catch (e) { return; }
      onMessage(d);
    };

    sock.onclose = function () {
      if (ws !== sock) return;
      ws = null;
      state.connected = false;
      state.snaps.length = 0;
      setConn('off', '재연결 중…');
      if (WANT) setTimeout(connect, 1200);
    };

    sock.onerror = function () { /* onclose 에서 처리 */ };
  }

  function onMessage(d) {
    if (d.t === 'welcome') {
      if (d.host) {
        state.room = d.room || state.room;
        state.hostId = d.id || null;
        if (d.world) state.world = d.world;
        if (d.palette && d.palette.snake && d.palette.snake.length) PALETTE = d.palette.snake;
        if (d.palette && d.palette.food && d.palette.food.length) FOOD_COLORS = d.palette.food;
        if (d.round) state.round = d.round;
        state.connected = true;
        state.lastMsgAt = Date.now();
        setConn('on', '관전 중');
        updateRoomUI();
        updateHud();
      }
      return;
    }
    if (d.t === 's') { onSnapshot(d); return; }
    if (d.t === 'notice') {
      banner(d.msg, false, 2400);
      if (d.rd) { state.round = d.rd; if (elRound) elRound.textContent = String(d.rd); }
      return;
    }
    if (d.t === 'err') {
      banner(d.msg || '진행자 화면을 열 수 없어요', true, 4000);
      return;
    }
  }

  function onSnapshot(d) {
    d.at = now();
    state.snaps.push(d);
    if (state.snaps.length > 5) state.snaps.shift();
    state.humans = d.n | 0;
    state.bots = d.bn | 0;
    state.alive = d.ac | 0;
    state.round = d.rd || 1;
    state.board = d.b || [];
    state.players = d.pl || [];
    state.botsOn = d.bt !== 0;
    state.delay = clamp((d.iv || 100) * 1.4, 100, 420);
    state.lastMsgAt = Date.now();
    updateHud();
  }

  /* ---------------------------------------------------------------- 화면 값 */
  var hudAt = 0;
  function updateHud() {
    var t = now();
    if (t - hudAt < 120) return;
    hudAt = t;
    if (elPlayer) elPlayer.textContent = fmt(state.humans);
    if (elBot) elBot.textContent = fmt(state.bots);
    if (elAlive) elAlive.textContent = fmt(state.alive);
    if (elRound) elRound.textContent = String(state.round || 1);
    if (elBotsBtn) elBotsBtn.textContent = state.botsOn ? 'AI 봇 끄기' : 'AI 봇 켜기';
    if (elEmpty) elEmpty.classList.toggle('on', state.connected && state.humans === 0);
    if (elBoardFoot) {
      elBoardFoot.textContent = state.connected
        ? '참가 ' + state.humans + '명 · 생존 ' + state.alive + ' · AI ' + state.bots + '마리'
        : '서버에 연결하는 중입니다…';
    }
    renderBoard();
  }

  function humanIds() {
    var set = {};
    for (var i = 0; i < state.players.length; i++) set[state.players[i].i] = 1;
    return set;
  }

  function renderBoard() {
    if (!elBoard) return;
    var rows = state.board || [];
    var humans = humanIds();
    var html = '';
    if (!rows.length) {
      html = '<li class="brow empty">아직 순위가 없습니다</li>';
    } else {
      for (var i = 0; i < rows.length; i++) {
        var b = rows[i];
        var col = PALETTE[(b.c || 0) % PALETTE.length];
        var isHuman = humans[b.i] === 1 || (typeof b.i === 'string' && b.i.charAt(0) === 'p');
        html += '<li class="brow' + (i === 0 ? ' first' : '') + '">' +
          '<span class="r">' + (i + 1) + '</span>' +
          '<span class="dot" style="background:' + col.body + ';color:' + col.body + '"></span>' +
          '<span class="n">' + (isHuman ? '' : '🤖 ') + escapeHtml(b.n) + '</span>' +
          '<span class="s">' + fmt(b.sc) + '</span></li>';
      }
    }
    elBoard.innerHTML = html;
  }

  function updateRoomUI() {
    if (elRoomBig) elRoomBig.textContent = state.room;
    if (elQrRoom) elQrRoom.textContent = state.room;
    if (elRoomInput && document.activeElement !== elRoomInput) elRoomInput.value = state.room;
    if (elQrImg) elQrImg.src = '/api/qr?room=' + encodeURIComponent(state.room) + '&size=560';
    if (elJoinUrl) {
      var host = String(location.host || 'snake-war-multi.onrender.com');
      elJoinUrl.textContent = host + '/  ·  방 코드 ' + state.room;
    }
    document.title = '스네이크워 진행자 · ' + state.room;
  }

  var bannerTimer = 0;
  function banner(text, warn, ms) {
    if (!elBanner) return;
    elBanner.textContent = text || '';
    elBanner.className = 'banner on' + (warn ? ' warn' : '');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(function () { elBanner.className = 'banner' + (warn ? ' warn' : ''); }, ms || 2200);
  }

  /* ---------------------------------------------------------------- 크기 */
  var stage = $('stage');

  function resize() {
    var w = stage ? stage.clientWidth : window.innerWidth;
    var h = stage ? stage.clientHeight : window.innerHeight;
    state.cw = Math.max(200, w);
    state.ch = Math.max(160, h);
    state.dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(state.cw * state.dpr);
    canvas.height = Math.round(state.ch * state.dpr);
  }

  if (window.ResizeObserver && stage) {
    new ResizeObserver(function () { resize(); }).observe(stage);
  } else {
    window.addEventListener('resize', resize);
  }

  /* ---------------------------------------------------------------- 보간 */
  function pickFrame(t) {
    var arr = state.snaps;
    if (!arr.length) return null;
    var i = arr.length - 1;
    while (i > 0 && arr[i].at > t) i--;
    var A = arr[i];
    var B = arr[i + 1] || null;
    var span = B ? Math.max(1, B.at - A.at) : 100;
    return { A: A, B: B, alpha: clamp((t - A.at) / span, 0, 1) };
  }

  function buildSnakes(frame) {
    var out = [];
    if (!frame) return out;
    var A = frame.A;
    var B = frame.B || null;
    var prev = {};
    for (var i = 0; i < A.s.length; i++) prev[A.s[i].i] = A.s[i];
    var list = B ? B.s : A.s;

    for (var j = 0; j < list.length; j++) {
      var s = list[j];
      var p = s.p;
      var ang = s.a;
      var pv = prev[s.i];
      if (B && pv && pv.p && p && pv.p.length >= 4 && p.length >= 4 && Math.abs(pv.p.length - p.length) <= 8) {
        var n = Math.min(pv.p.length, p.length);
        var ip = new Array(n);
        for (var k = 0; k < n; k++) ip[k] = pv.p[k] + (p[k] - pv.p[k]) * frame.alpha;
        if (p.length > n) for (var q = n; q < p.length; q++) ip[q] = p[q];
        p = ip;
        var da = s.a - pv.a;
        while (da > Math.PI) da -= TAU;
        while (da < -Math.PI) da += TAU;
        ang = pv.a + da * frame.alpha;
      }
      out.push({
        id: s.i, name: s.n, c: s.c, angle: ang, score: s.sc, ln: s.ln || 10,
        p: p, human: s.h === 1, boosting: !!s.b
      });
    }
    return out;
  }

  /* ---------------------------------------------------------------- 그리기 */
  function lw(px) { return px / Math.max(0.04, state.scale); }

  function drawGrid() {
    var W = state.world.w, H = state.world.h;
    var step = 120;
    ctx.strokeStyle = 'rgba(90,240,220,.055)';
    ctx.lineWidth = lw(1);
    ctx.beginPath();
    for (var x = step; x < W; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
    for (var y = step; y < H; y += step) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
    ctx.stroke();
  }

  function drawWalls() {
    var W = state.world.w, H = state.world.h;
    ctx.lineWidth = lw(9);
    ctx.strokeStyle = 'rgba(70,245,207,.16)';
    ctx.strokeRect(0, 0, W, H);
    ctx.lineWidth = lw(2.4);
    ctx.strokeStyle = 'rgba(110,255,235,.55)';
    ctx.strokeRect(0, 0, W, H);
  }

  function drawFood(food, ms) {
    if (!food || !food.length) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (var i = 0; i < food.length; i += 4) {
      var x = food[i], y = food[i + 1], r = food[i + 2], ci = food[i + 3];
      var col = FOOD_COLORS[ci % FOOD_COLORS.length];
      var big = r >= 9;
      var pulse = 1 + Math.sin(ms / 320 + (x + y) * 0.01) * (big ? 0.12 : 0.06);
      ctx.beginPath();
      ctx.arc(x, y, r * pulse, 0, TAU);
      ctx.fillStyle = withAlpha(col, big ? 0.95 : 0.78);
      ctx.fill();
    }
    ctx.restore();
  }

  function trace(g, p) {
    g.beginPath();
    g.moveTo(p[0], p[1]);
    for (var i = 2; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]);
  }

  function drawSnake(sn, ms) {
    var p = sn.p;
    if (!p || p.length < 4) return;
    var col = PALETTE[(sn.c || 0) % PALETTE.length];
    var r = 15 + Math.min(7, (sn.ln || 10) * 0.03);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = withAlpha(col.body, sn.boosting ? 0.20 : 0.11);
    ctx.lineWidth = r * 3.1;
    trace(ctx, p);
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = withAlpha(col.dark, 0.95);
    ctx.lineWidth = r * 2.3;
    trace(ctx, p);
    ctx.stroke();

    ctx.strokeStyle = col.body;
    ctx.lineWidth = r * 2.0;
    trace(ctx, p);
    ctx.stroke();

    // 머리 (학생 화면과 같은 귀여운 뱀머리 렌더러)
    drawCuteHead(ctx, {
      x: p[0], y: p[1], a: sn.angle || 0, r: r,
      body: col.body, dark: col.dark, glow: col.glow,
      style: sn.c || 0, boosting: sn.boosting,
      time: (ms || 0) / 1000,
      phase: headPhase(sn.id),
      px: 1 / Math.max(0.04, state.scale || 1)
    });
  }

  function roundRect(g, x, y, w, h, r) {
    if (g.roundRect) { g.beginPath(); g.roundRect(x, y, w, h, r); return; }
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }

  function drawLabels(labels, ms) {
    if (!labels.length) return;
    var fs = clamp(Math.round(Math.min(state.cw, state.ch * 1.7) / 70), 11, 22);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.font = '800 ' + fs + 'px ' + FONT;

    for (var i = 0; i < labels.length; i++) {
      var l = labels[i];
      var text = (l.human ? '' : 'AI ') + l.name;
      var tw = ctx.measureText(text).width;
      var padX = fs * 0.46;
      var bh = fs * 1.45;
      var bx = l.x - tw / 2 - padX;
      var by = l.y - l.r - fs * 0.65 - bh;
      if (bx < 2) bx = 2;
      if (bx + tw + padX * 2 > state.cw - 2) bx = state.cw - 2 - (tw + padX * 2);
      if (by < 2) by = 2;

      roundRect(ctx, bx, by, tw + padX * 2, bh, bh * 0.42);
      ctx.fillStyle = 'rgba(4,10,18,.66)';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = withAlpha(l.col, 0.45);
      ctx.stroke();

      ctx.fillStyle = l.human ? '#f2fffb' : '#bfe6e0';
      ctx.fillText(text, bx + padX + tw / 2, by + bh - fs * 0.34);

      if (l.leader) {
        ctx.font = '700 ' + Math.round(fs * 1.15) + 'px ' + FONT;
        ctx.fillStyle = '#ffd166';
        ctx.fillText('👑', l.x, by - fs * 0.25);
        ctx.font = '800 ' + fs + 'px ' + FONT;
      }
    }
  }

  function draw(ms) {
    if (!ctx) return;
    var W = state.world.w, H = state.world.h;
    var s = Math.min(state.cw / W, state.ch / H);
    var ox = (state.cw - W * s) / 2;
    var oy = (state.ch - H * s) / 2;
    state.scale = s;
    state.ox = ox;
    state.oy = oy;

    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.clearRect(0, 0, state.cw, state.ch);

    var bg = ctx.createRadialGradient(state.cw * 0.5, state.ch * 0.42, state.cw * 0.05, state.cw * 0.5, state.ch * 0.5, Math.max(state.cw, state.ch) * 0.75);
    bg.addColorStop(0, '#071322');
    bg.addColorStop(1, '#04070e');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, state.cw, state.ch);

    var frame = pickFrame(ms);
    var snakes = buildSnakes(frame);
    var latest = state.snaps.length ? state.snaps[state.snaps.length - 1] : null;
    var leaderId = (state.board[0] && state.board[0].i) || null;

    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(s, s);

    drawGrid();
    drawWalls();
    if (latest) drawFood(latest.f, ms);

    var ordered = snakes.slice().sort(function (a, b) { return (a.ln || 0) - (b.ln || 0); });
    var labels = [];
    for (var i = 0; i < ordered.length; i++) {
      var sn = ordered[i];
      if (!sn.p || sn.p.length < 2) continue;
      drawSnake(sn, ms);
      var r = 15 + Math.min(7, (sn.ln || 10) * 0.03);
      var px = ox + sn.p[0] * s;
      var py = oy + sn.p[1] * s;
      labels.push({
        x: px, y: py, r: r * 1.78 * s,   // 커진 머리 위로 이름표가 뜨도록 반지름 보정
        name: sn.name,
        human: sn.human,
        col: PALETTE[(sn.c || 0) % PALETTE.length].body,
        leader: leaderId === sn.id
      });
    }

    ctx.restore();

    drawLabels(labels, ms);
  }

  /* ---------------------------------------------------------------- 루프 */
  var lastFrame = 0;
  function loop(t) {
    window.requestAnimationFrame(loop);
    if (!lastFrame) lastFrame = t;
    lastFrame = t;
    draw(t - state.delay);
  }

  /* ---------------------------------------------------------------- 컨트롤 */
  var armed = false;
  var armTimer = 0;

  function disarmRound() {
    armed = false;
    clearTimeout(armTimer);
    if (!elRoundBtn) return;
    elRoundBtn.classList.remove('armed');
    elRoundBtn.textContent = '새 라운드 시작';
  }

  function sendReset() {
    if (!state.connected) return false;
    return send({ t: 'hostcmd', cmd: 'reset' });
  }

  function pressRound() {
    if (!state.connected) { banner('서버에 연결되면 새 라운드를 시작할 수 있어요', true, 2600); return; }
    if (!armed) {
      armed = true;
      elRoundBtn.classList.add('armed');
      elRoundBtn.textContent = '한 번 더 누르면 시작';
      clearTimeout(armTimer);
      armTimer = setTimeout(disarmRound, 3200);
      return;
    }
    disarmRound();
    if (sendReset()) banner('새 라운드를 시작합니다…', false, 1800);
  }

  function toggleBots() {
    if (!state.connected) return;
    send({ t: 'hostcmd', cmd: 'bots', on: !state.botsOn });
  }

  function applyRoom(raw) {
    var room = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim().slice(0, 16) || '1반';
    if (room === state.room && state.connected) {
      if (elRoomInput) elRoomInput.value = state.room;
      return;
    }
    state.room = room;
    state.snaps.length = 0;
    state.board = [];
    state.players = [];
    state.humans = 0;
    state.bots = 0;
    state.alive = 0;
    state.connected = false;
    updateRoomUI();
    updateHud();

    var old = ws;
    ws = null;
    if (old) { try { old.close(); } catch (e) { /* 무시 */ } }
    setConn('', '연결 중…');
    connect();
  }

  function toggleFull() {
    try {
      if (!document.fullscreenElement) {
        if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen();
      } else if (document.exitFullscreen) {
        document.exitFullscreen();
      }
    } catch (e) { /* 무시 */ }
  }

  function readRoomFromQuery() {
    var s = (location.search || '').replace(/^\?/, '');
    if (!s) return '';
    var parts = s.split('&');
    for (var i = 0; i < parts.length; i++) {
      var k = parts[i].split('=');
      if (decodeURIComponent(k[0]) === 'room') {
        return decodeURIComponent((k[1] || '').replace(/\+/g, ' '));
      }
    }
    return '';
  }

  function bind() {
    if (elRoundBtn) elRoundBtn.addEventListener('click', pressRound);
    if (elBotsBtn) elBotsBtn.addEventListener('click', toggleBots);
    if (elFullBtn) elFullBtn.addEventListener('click', toggleFull);
    if (elRoomGo) elRoomGo.addEventListener('click', function () { applyRoom(elRoomInput.value); });
    if (elRoomInput) elRoomInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { applyRoom(elRoomInput.value); elRoomInput.blur(); }
    });
    document.addEventListener('keydown', function (e) {
      if (e.target === elRoomInput) return;
      var k = String(e.key || '').toLowerCase();
      if (k === 'f') { e.preventDefault(); toggleFull(); }
      else if (k === 'r') { e.preventDefault(); pressRound(); }
    });
    window.addEventListener('beforeunload', function () { WANT = false; send({ t: 'leave' }); });
    window.addEventListener('resize', resize);

    // 3.5초 넘게 스냅샷이 없으면 화면에 알린다
    setInterval(function () {
      if (!state.connected) return;
      if (Date.now() - state.lastMsgAt > 3500) setConn('off', '응답 없음 · 재연결 대기');
      else if (ws && ws.readyState === 1) setConn('on', '관전 중');
    }, 1200);
  }

  function boot() {
    var qRoom = readRoomFromQuery();
    state.room = (qRoom || '1반').slice(0, 16) || '1반';
    resize();
    bind();
    updateRoomUI();
    updateHud();
    window.requestAnimationFrame(loop);
    connect();
  }

  boot();

  /* 자동 검증용 핸들 (화면 동작에는 영향 없음) */
  window.SnakeWarHost = {
    version: '1.1.0',
    state: state,
    hostId: function () { return state.hostId || null; },
    setRoom: applyRoom,
    newRound: function () { disarmRound(); return sendReset(); },
    toggleBots: toggleBots,
    lastSnapshot: function () { return state.snaps.length ? state.snaps[state.snaps.length - 1] : null; },
    isConnected: function () { return state.connected; }
  };
})();
