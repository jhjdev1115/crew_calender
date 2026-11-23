import { beforeEach, describe, expect, test } from "vitest";
import { getD1 } from "../../db";
import { dispatchAllDue, dispatchDueForUser } from "../../app/api/_push";
import * as duties from "../../app/api/duties/route";
import * as notifications from "../../app/api/notifications/route";
import * as push from "../../app/api/push/route";
import { call, crew, partner, type TestUser } from "../helpers/api";
import { fetchMock } from "../helpers/fetch";
import { befriend, dohLocal, onboard } from "../helpers/scenario";
import { env } from "../shims/cloudflare-workers";

const FCM = /fcm\.googleapis\.com/;

/** FCM 발송 경로를 실제 코드 그대로 타게 하려고 진짜 RSA 키를 즉석 생성 */
async function enableFakeFcm() {
  const { privateKey } = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = Buffer.from(await crypto.subtle.exportKey("pkcs8", privateKey)).toString("base64");
  env.FIREBASE_CLIENT_EMAIL = "harness@crewsync-test.iam.gserviceaccount.com";
  env.FIREBASE_PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----\n`;
  fetchMock.on(/oauth2\.googleapis\.com\/token/, () =>
    Response.json({ access_token: "fake-access-token", expires_in: 3600 }),
  );
  fetchMock.on(FCM, () => Response.json({ name: "projects/x/messages/1" }));
}

const registerAndroid = (user: TestUser, suffix = "a") =>
  call(push.POST, "/api/push", {
    method: "POST",
    user,
    body: { platform: "android", token: `fcm-${user.id}-${suffix}`.padEnd(40, "x") },
  });

/** 3시간 전 알림 창(0~10분)에 딱 걸리는 비행 */
const dueFlight = (user: TestUser) =>
  call(duties.POST, "/api/duties", {
    method: "POST",
    user,
    body: {
      type: "flight",
      startAt: dohLocal(3 * 3600_000 - 60_000),
      endAt: dohLocal(10 * 3600_000),
      flightNo: "QR858",
      depAirport: "DOH",
      arrAirport: "ICN",
    },
  });

const fcmBodies = () =>
  fetchMock
    .callsTo(FCM)
    .map((callInfo) => JSON.parse(String(callInfo.init?.body)).message.notification.body as string);

describe("알림 설정 (GET/PUT /api/notifications)", () => {
  beforeEach(() => onboard(crew, "crew"));

  test("기본값은 모두 켜짐 + 상세 숨김", async () => {
    const { json } = await call(notifications.GET, "/api/notifications", { user: crew });
    expect(json.settings).toEqual({
      all: true,
      mine: true,
      partnerPre: true,
      partnerPost: true,
      roster: true,
      shared: true,
      private: true,
      notificationTz: "auto",
    });
  });

  test("저장한 값이 그대로 다시 읽힌다", async () => {
    const body = { all: true, mine: false, partnerPre: true, partnerPost: false, roster: true, shared: false, private: false, notificationTz: "Asia/Seoul" };
    const { json } = await call(notifications.PUT, "/api/notifications", { method: "PUT", user: crew, body });
    expect(json.settings).toEqual(body);
  });

  test("[BUG 의심] 존재하지 않는 시간대 문자열은 거부해야 한다", async () => {
    const { status } = await call(notifications.PUT, "/api/notifications", {
      method: "PUT",
      user: crew,
      body: { all: true, notificationTz: "Not/AZone" },
    });
    expect(status).toBe(422);
  });
});

describe("푸시 등록 (POST /api/push)", () => {
  beforeEach(() => onboard(crew, "crew"));

  test.each([
    ["너무 짧은 앱 토큰", { platform: "android", token: "short" }],
    ["http 웹푸시 엔드포인트", { endpoint: "http://push.example/abc", keys: { p256dh: "k", auth: "a" } }],
    ["키 없는 웹푸시", { endpoint: "https://push.example/abc" }],
  ])("잘못된 구독은 422: %s", async (_label, body) => {
    expect((await call(push.POST, "/api/push", { method: "POST", user: crew, body })).status).toBe(422);
  });

  test("같은 앱 토큰을 다른 계정이 등록하면 소유자가 옮겨간다 (기기 공유·재로그인)", async () => {
    await onboard(partner, "partner");
    const token = "shared-device-token".padEnd(40, "x");
    await call(push.POST, "/api/push", { method: "POST", user: crew, body: { platform: "android", token } });
    await call(push.POST, "/api/push", { method: "POST", user: partner, body: { platform: "android", token } });
    const owners = (getD1() as unknown as { query: <T>(sql: string) => T[] }).query<{ user_id: string }>(
      "SELECT user_id FROM native_push_tokens",
    );
    expect(owners).toEqual([{ user_id: partner.id }]);
  });
});

describe("예약 알림 발송 (_push)", () => {
  beforeEach(async () => {
    await onboard(crew, "crew");
    await enableFakeFcm();
  });

  test("안드로이드 사용자에게 '내 비행 3시간 전' 알림이 1번 간다", async () => {
    await registerAndroid(crew);
    await dueFlight(crew);
    expect(await dispatchDueForUser(getD1(), crew.id)).toBe(1);
    // 같은 이벤트는 다시 보내지 않음
    expect(await dispatchDueForUser(getD1(), crew.id)).toBe(0);
    expect(fetchMock.callsTo(FCM)).toHaveLength(1);
  });

  test("상세 숨김(기본값)이면 알림 본문에 편명·공항이 노출되지 않는다", async () => {
    await registerAndroid(crew);
    await dueFlight(crew);
    await dispatchDueForUser(getD1(), crew.id);
    expect(fcmBodies()).toEqual(["새 알림이 있어요"]);
  });

  test("친구 일정이 바뀌면 친구에게 '일정 변경' 알림", async () => {
    await onboard(partner, "partner");
    await befriend(crew, partner);
    await registerAndroid(partner);
    await call(duties.POST, "/api/duties", {
      method: "POST",
      user: crew,
      body: { type: "off", startDate: "2026-11-05" },
    });
    expect(fetchMock.callsTo(FCM)).toHaveLength(1);
  });

  test("FCM이 토큰 무효(404)를 주면 토큰을 정리한다", async () => {
    fetchMock.routes = fetchMock.routes.filter(([pattern]) => pattern !== FCM);
    fetchMock.on(FCM, () => new Response("not found", { status: 404 }));
    await registerAndroid(crew);
    await dueFlight(crew);
    await dispatchDueForUser(getD1(), crew.id);
    const left = (getD1() as unknown as { query: <T>(sql: string) => T[] }).query("SELECT id FROM native_push_tokens");
    expect(left).toHaveLength(0);
  });

  describe("[BUG] 알려진 버그 재현 — 고치면 통과", () => {
    test("크론(dispatchAllDue)이 앱 알림만 쓰는 사용자도 처리해야 한다", async () => {
      // 현재: SELECT DISTINCT user_id FROM push_subscriptions (웹푸시 테이블만) → 안드로이드 전용 사용자는 예약 알림 0건
      await registerAndroid(crew);
      await dueFlight(crew);
      await dispatchAllDue(getD1());
      expect(fetchMock.callsTo(FCM)).toHaveLength(1);
    });
  });
});
