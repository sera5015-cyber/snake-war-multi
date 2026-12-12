# Render.com 무료 배포 가이드 (3단계)

`snake-war-multiplayer` 폴더는 **Render.com 무료 웹서비스 1곳에 그대로 올릴 수 있는 올인원 구조**입니다.
(정적 HTML은 서버가 직접 서빙하고, 실시간 통신은 같은 서버의 WebSocket으로 처리합니다. 별도 DB·Redis·CDN 불필요)

준비물
- GitHub 계정: `@sera5015-cyber`
- Render 계정: [render.com](https://render.com) 에서 **GitHub 계정으로 가입** (무료, 카드 등록 없이 시작 가능)
- 이 폴더: `/workspace/documents/snake-war-multiplayer` (이미 `git init` + 첫 커밋까지 되어 있는 상태)

---

## 1단계 — GitHub에 새 저장소 `snake-war-multi` 만들고 푸시

### 방법 A. 명령어 한 줄 (권장 · GitHub CLI 로그인 상태)

```bash
cd /workspace/documents/snake-war-multiplayer
gh repo create sera5015-cyber/snake-war-multi --public --source=. --remote=origin --push
```

### 방법 B. 웹에서 저장소를 만든 뒤 푸시

1. <https://github.com/new> → Repository name: `snake-war-multi` → `Public` → **Create repository**
   (`README`, `.gitignore`, `license`는 추가하지 말 것 — 이미 폴더에 들어 있습니다)
2. 터미널에서:

```bash
cd /workspace/documents/snake-war-multiplayer
git remote add origin https://github.com/sera5015-cyber/snake-war-multi.git
git push -u origin main
```

> 비밀번호를 물으면 GitHub **Personal Access Token**(repo 권한)을 비밀번호 자리에 넣습니다.
> 토큰이 없다면 <https://github.com/settings/tokens> → Generate new token (classic) → `repo` 체크 → 생성 후 복사.

푸시 확인: <https://github.com/sera5015-cyber/snake-war-multi> 에 `server.js`, `package.json`, `public/index.html` 이 보이면 성공입니다.

---

## 2단계 — Render에 Web Service 연결

1. <https://dashboard.render.com> 로그인 → 오른쪽 위 **New +** → **Web Service**
2. **Connect a repository** 에서 `sera5015-cyber/snake-war-multi` 선택 → **Connect**
   (처음이면 `Configure account` → GitHub 권한 허용 → 저장소 목록이 보입니다)
3. 아래 값으로 채웁니다.

| 항목 | 값 |
|---|---|
| **Name** | `snake-war-multi` (주소가 `https://snake-war-multi.onrender.com` 형태로 만들어집니다) |
| **Region** | `Singapore` (한국에서 가장 가까움) |
| **Branch** | `main` |
| **Root Directory** | (비워 둠) |
| **Language / Runtime** | `Node` |
| **Build Command** | `npm install` |
| **Start Command** | `npm start` |
| **Instance Type** | `Free` (0.1 CPU · 512MB) |
| **Environment Variables** (선택) | `NODE_VERSION` = `20` |
| **Health Check Path** (Advanced 탭) | `/health` |

4. **Create Web Service** → 빌드 로그가 흐르고, 마지막에 아래처럼 나오면 배포 완료입니다.

```
[snake-war-multi] listening on http://0.0.0.0:10000
[snake-war-multi] health: /health   test mode: off
```

> 서버는 Render가 넘겨주는 `PORT` 환경변수를 그대로 사용하므로 포트 설정을 따로 하지 않아도 됩니다.
> `PORT`, `HOST` 는 로컬 실행 때만 바꾸면 됩니다.

---

## 3단계 — 배포 확인 · 수업용 링크/QR · 수업 전 깨우기

### (1) 동작 확인

- `https://snake-war-multi.onrender.com/health` → `{"ok":true,"rooms":0,"players":0,...}` 가 보이면 정상
- `https://snake-war-multi.onrender.com/` → 입장 화면이 뜨면 정상
- 학생 폰과 같은 방 코드로 2명 이상 접속해 서로 보이면 실시간 통신(WebSocket)도 정상

### (2) 반별 링크와 QR

방 코드를 링크에 미리 넣으면 학생이 코드를 입력할 필요가 없습니다.

```
https://snake-war-multi.onrender.com/?room=1반
https://snake-war-multi.onrender.com/?room=2반
```

- 위 주소를 QR로 만들면 반별로 다른 QR을 나눠 줄 수 있습니다.
  (네이버 QR코드, QRCode Monkey, 구글 크롬 주소창 공유 등 아무 생성기나 사용 가능)
- QR이 잘 안 읽히면 짧은 주소를 쓰세요. 예: `?room=1` (한글 대신 숫자·영문 코드도 그대로 방 코드로 동작합니다)

### (3) 수업 시작 5분 전 서버 깨우기
Render 무료 웹서비스는 **15분간 들어오는 요청이 없으면 잠**들고, 다시 깨는 데 **약 1분**이 걸립니다.
(수업 중에는 학생들의 WebSocket 메시지가 계속 들어오므로 잠들지 않습니다)

수업 5분 전에 아래 중 하나를 해 두세요.

- 폰이나 PC에서 `https://snake-war-multi.onrender.com/health` 를 한 번 연다
- 게임 링크(`/?room=1반`)를 미리 열어 입장 화면까지 띄워 둔다
- 학생이 먼저 들어와 기다리는 것도 방법입니다 (첫 접속자가 1분쯤 로딩 화면을 보게 됨)

> 깨우는 동안 Render가 "서비스 시작 중" 로딩 페이지를 보여 줍니다. 이때 학생들은 새로고침하지 말고 기다리면 됩니다.

---

## 자주 막히는 곳

| 증상 | 원인 / 해결 |
|---|---|
| 빌드가 `Exited with status 1` 로 실패 | Build Command가 `npm install`, Start Command가 `npm start` 인지 확인. `package.json`의 `"main": "server.js"` 확인 |
| 배포는 됐는데 502/타임아웃 | 서버가 `0.0.0.0` 에 바인딩되어야 합니다. 코드는 기본값 `HOST=0.0.0.0` 이므로 `HOST` 환경변수를 따로 넣지 마세요 |
| 페이지는 뜨는데 실시간 대결이 안 됨 | `http://` 로 접속했는지 확인. Render 주소는 `https://` 이고, 클라이언트가 자동으로 `wss://` 로 연결합니다. 사내망에서 WebSocket을 막는 경우도 있습니다 |
| 첫 접속이 1분 넘게 걸림 | 무료 플랜 슬립 상태입니다. 위 (3)번처럼 미리 깨워 두세요 |
| 수업 중 갑자기 끊김 | 무료 인스턴스는 0.1 CPU라 학생 수가 아주 많거나 다른 무거운 작업이 겹치면 느려질 수 있습니다. 서버는 부하가 크면 자동으로 화면 갱신을 20Hz→10Hz로 낮춰 게임이 멈추지 않게 합니다. 그래도 불안하면 반을 나눠 방 코드를 분리하세요 |
| 배포를 다시 하고 싶음 | 대시보드에서 **Manual Deploy → Deploy latest commit** 을 누르면 바로 재배포됩니다. (재배포 시 진행 중이던 방/점수는 초기화) |
| `git push` 했는데 사이트가 그대로 | Render가 푸시를 받지 못하는 상태입니다(대시보드 Auto-Deploy는 `On Commit`인데 배포 이벤트가 없음). 서비스 → **Manual Deploy → Deploy latest commit** 으로 한 번 올리거나, Settings → Build 의 소스에서 GitHub 연결을 다시 잡아 주세요. 2026-12-12 확인 결과 이 서비스는 푸시만으로는 자동 재배포되지 않았습니다. |
| 무료 사용량 | 무료 인스턴스 시간은 워크스페이스당 월 750시간(잠든 동안은 차감 안 됨), 아웃바운드 대역폭은 월별 포함량이 있습니다. 25명 기준 1시간 수업 ≈ 5GB 이므로 보통 학급 사용에는 충분합니다. **결제 수단을 등록하지 않은 상태에서 포함량을 넘기면 그 달 남은 기간 서비스가 정지**되니, 학기 초에 대시보드의 사용량을 한 번 확인해 두세요 |

---

## 수업 당일 3분 체크리스트

- [ ] 수업 5분 전 `https://.../health` 열어 서버 깨우기
- [ ] 우리 반 링크(`/?room=1반`)로 폰에서 한 번 접속해 입장 화면 확인
- [ ] QR(또는 링크) 학생에게 공유
- [ ] 학생 절반이 들어오면 순위표 인원(`N명 접속`)이 맞는지 확인
- [ ] 게임 후 `https://.../api/rooms` 로 방별 인원 확인 (다른 반과 섞이지 않았는지)

---

## (참고) 다른 무료 호스팅으로 옮길 때

이 프로젝트는 특정 플랫폼에 묶여 있지 않습니다. `npm start` 로 뜨고 `PORT` 환경변수를 읽는 Node 웹서비스라면 어디든 올라갑니다.
다만 **WebSocket을 지원**해야 하고, 무료 플랜이 잠들지 않는 곳이라야 수업 중 끊김이 없습니다.
