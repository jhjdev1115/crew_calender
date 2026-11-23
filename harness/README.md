# CrewSync 검수 하네스

앱 버그·문제를 4단계로 자동 검수한다.

| 단계 | 명령 | 무엇을 보나 |
|---|---|---|
| 1. 정적 분석 | `npm run typecheck` / `npm run lint` | 타입 오류, 위험한 코드 패턴 |
| 2. 유닛 | `npm run test:harness` (harness/unit) | 공항 시간대 변환, 로스터 PDF 파서, 공용 함수 |
| 3. API·DB 통합 | `npm run test:harness` (harness/integration) | 라우트 핸들러를 실제 SQL로 실행: 권한, 입력 검증, 친구/초대/차단, 구독, 탈퇴, 알림 발송, 스키마 드리프트 |
| 4. 화면 E2E | `npm run test:e2e` | 실제 브라우저(안드로이드·데스크톱 크기)로 온보딩·탭·달 이동, 콘솔 에러·API 5xx·가로 넘침 감지 |

전부 한 번에: `npm run check`

## 처음 한 번 설치

```bash
npm install
npx playwright install chromium
```

Node 22.13 이상 필요 (DB 흉내에 Node 내장 `node:sqlite` 사용).

## 구조

```
harness/
  shims/d1.ts                  D1 API를 node:sqlite로 흉내 (외래키 ON, batch=트랜잭션, undefined 바인딩 에러)
  shims/cloudflare-workers.ts  `cloudflare:workers` 대체 (env.DB, INVITE_PEPPER 등)
  setup.ts                     jose 목(테스트 토큰), 외부 fetch 차단, 테스트마다 DB 초기화
  helpers/api.ts               라우트 직접 호출 + 테스트 사용자
  helpers/scenario.ts          온보딩·친구 맺기 같은 반복 동작
  helpers/fetch.ts             외부 요청 기록/가짜 응답 (FCM 등)
  unit/  integration/  e2e/
```

- DB는 **drizzle 마이그레이션을 프로덕션과 같은 순서로 적용**한 뒤 `ensureDatabase()`까지 실행한 상태다.
- 로그인은 `test.<base64 JSON>` 토큰으로 흉내 내지만 aud/iss/email_verified 검사는 실제 코드 그대로 탄다.
- 등록 안 된 외부 주소로 fetch하면 테스트가 실패한다 → 몰래 나가는 요청을 잡는다.

## `[BUG]` 테스트

이름에 `[BUG]`가 붙은 테스트는 **코드를 읽다가 발견한 버그를 재현**하는 테스트라서 지금은 실패하는 게 정상이다.
고치면 통과한다. 버그만 따로 보려면:

```bash
npm run test:bugs
```

## E2E 로그인 우회

`app/page.tsx`에 **localhost + localStorage `crewsync-e2e-auth=1`** 일 때만 Firebase 로그인을 건너뛰는 코드가 들어 있다.
서버(`_lib.ts`)는 원래부터 localhost의 토큰 없는 요청을 `local-development-user`로 처리한다.
배포 도메인에서는 두 조건 모두 성립하지 않는다.

E2E는 매 테스트 전에 `DELETE /api/account`로 로컬 사용자를 지우고 "첫 실행" 상태에서 시작한다.
포트는 기본 3100 (`E2E_PORT`로 변경). 이미 떠 있는 서버를 쓰려면 `E2E_BASE_URL=http://localhost:3000`.

## 결과물

- `harness-report/unit-integration.xml` — JUnit 결과 (CI용)
- `harness-report/e2e/index.html` — Playwright 리포트 (실패 시 스크린샷·영상·trace 포함)
  - 열기: `npx playwright show-report harness-report/e2e`

## 새 테스트 추가 요령

- API: `call(route.POST, "/api/...", { method: "POST", user: crew, body })` → `{ status, json }`
- DB 직접 확인: `(getD1() as unknown as FakeD1).query("SELECT ...")`
- 외부 API 가짜 응답: `fetchMock.on(/googleapis/, () => Response.json({...}))`
