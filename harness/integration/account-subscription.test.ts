import { beforeEach, describe, expect, test } from "vitest";
import { getD1 } from "../../db";
import * as account from "../../app/api/account/route";
import * as duties from "../../app/api/duties/route";
import * as invites from "../../app/api/invites/route";
import * as push from "../../app/api/push/route";
import * as subscription from "../../app/api/subscription/route";
import { call, crew, partner } from "../helpers/api";
import { befriend, onboard } from "../helpers/scenario";

type Queryable = { query: <T>(sql: string, ...params: unknown[]) => T[] };
const db = () => getD1() as unknown as Queryable;
const countFor = (table: string, column: string, userId: string) =>
  db().query<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`, userId)[0].n;

async function seedSubscription(values: {
  plan: string;
  status: string;
  productId?: string;
  periodEnd?: string | null;
}) {
  await getD1()
    .prepare(
      "INSERT INTO subscriptions (user_id, plan, status, provider, product_id, current_period_end, updated_at) VALUES (?, ?, ?, 'revenuecat', ?, ?, ?)",
    )
    .bind(
      crew.id,
      values.plan,
      values.status,
      values.productId ?? "crewsync_pro_monthly",
      values.periodEnd ?? null,
      new Date().toISOString(),
    )
    .run();
}

const getPlan = async () =>
  (await call(subscription.GET, "/api/subscription", { user: crew })).json.subscription;

describe("구독 상태 (GET /api/subscription)", () => {
  beforeEach(() => onboard(crew, "crew"));

  test("구독 정보가 없으면 free", async () => {
    expect((await getPlan()).plan).toBe("free");
  });

  test("active pro는 pro", async () => {
    await seedSubscription({ plan: "pro", status: "active" });
    expect((await getPlan()).plan).toBe("pro");
  });

  test("만료(expired)·해지(canceled)는 free", async () => {
    await seedSubscription({ plan: "pro", status: "expired" });
    expect((await getPlan()).plan).toBe("free");
  });

  describe("[BUG] 알려진 버그 재현 — 고치면 통과", () => {
    test("체험(trialing) 기간이 끝났으면 free여야 한다", async () => {
      // 현재: SQL은 current_period_end(스네이크)인데 코드는 row.currentPeriodEnd(카멜)를 읽어서
      // 항상 undefined → '기간 무제한'으로 판단 → 체험이 영원히 안 끝남
      await seedSubscription({
        plan: "pro",
        status: "trialing",
        periodEnd: new Date(Date.now() - 86400000).toISOString(),
      });
      expect((await getPlan()).plan).toBe("free");
    });

    test("응답 필드 이름이 앱 타입(productId, currentPeriodEnd)과 맞아야 한다", async () => {
      await seedSubscription({ plan: "pro", status: "active", periodEnd: "2027-01-01T00:00:00.000Z" });
      const plan = await getPlan();
      expect(plan.productId).toBe("crewsync_pro_monthly");
      expect(plan.currentPeriodEnd).toBe("2027-01-01T00:00:00.000Z");
    });
  });
});

describe("계정 삭제 (DELETE /api/account)", () => {
  beforeEach(async () => {
    await onboard(crew, "crew");
    await onboard(partner, "partner");
  });

  test("내 데이터가 모두 지워지고 친구 쪽 목록에서도 사라진다", async () => {
    await befriend(crew, partner);
    await call(duties.POST, "/api/duties", {
      method: "POST",
      user: crew,
      body: { type: "off", startDate: "2026-11-05" },
    });
    const result = await call(account.DELETE, "/api/account", { method: "DELETE", user: crew });
    expect(result.status).toBe(200);
    expect(countFor("profiles", "user_id", crew.id)).toBe(0);
    expect(countFor("duties", "user_id", crew.id)).toBe(0);
    const partnerView = await call(invites.GET, "/api/invites?month=2026-11", { user: partner });
    expect(partnerView.json.friends).toHaveLength(0);
    expect(partnerView.json.friendDuties).toHaveLength(0);
  });

  test("웹 푸시 구독이 있어도 삭제된다", async () => {
    await call(push.POST, "/api/push", {
      method: "POST",
      user: crew,
      body: { endpoint: "https://push.example/abc", keys: { p256dh: "k", auth: "a" } },
    });
    const result = await call(account.DELETE, "/api/account", { method: "DELETE", user: crew });
    expect(result.status).toBe(200);
    expect(countFor("push_subscriptions", "user_id", crew.id)).toBe(0);
  });

  describe("[BUG] 알려진 버그 재현 — 고치면 통과", () => {
    test("안드로이드 앱 알림 토큰이 있는 사용자도 탈퇴할 수 있어야 한다", async () => {
      // 현재: native_push_tokens를 안 지운 채 profiles를 지워서 외래키 위반 → batch 전체 롤백 → 500
      await call(push.POST, "/api/push", {
        method: "POST",
        user: crew,
        body: { platform: "android", token: "fcm-token-".padEnd(40, "x") },
      });
      const result = await call(account.DELETE, "/api/account", { method: "DELETE", user: crew });
      expect(result.status).toBe(200);
      expect(countFor("profiles", "user_id", crew.id)).toBe(0);
      expect(countFor("native_push_tokens", "user_id", crew.id)).toBe(0);
    });
  });
});
