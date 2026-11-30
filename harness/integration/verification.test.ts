/**
 * 승무원 인증(로스터 지문)과 친구 가입 제한.
 * - 승무원 인증 = 비행 3편 이상, 다른 계정이 먼저 쓰지 않은 로스터를 등록
 *   (지문은 인증 전에만, 계정당 하나 남김. 같은 계정은 같은 로스터를 다시 올려도 됨)
 * - 인증 전 승무원: 초대 코드 생성·후기 작성 불가, 무료 등록 횟수 제한 없음, 실패한 시도는 횟수에 안 셈
 * - 친구(partner) 역할은 인증된 승무원의 초대를 수락한 뒤에만 저장 가능
 */
import { beforeEach, describe, expect, test } from "vitest";
import * as account from "../../app/api/account/route";
import * as invites from "../../app/api/invites/route";
import * as profile from "../../app/api/profile/route";
import * as reviews from "../../app/api/reviews/route";
import * as rosterImport from "../../app/api/roster/import/route";
import * as subscription from "../../app/api/subscription/route";
import { FREE_ROSTER_IMPORTS } from "../../app/api/_lib";
import { getD1 } from "../../db";
import { call, crew, crew2, partner, type TestUser } from "../helpers/api";
import { acceptInvite, createInvite, markVerified } from "../helpers/scenario";

const flight = (day: number, flightNo: string) => ({
  type: "flight",
  startAt: `2026-11-${String(day).padStart(2, "0")}T08:30`,
  endAt: `2026-11-${String(day).padStart(2, "0")}T13:10`,
  flightNo,
  depAirport: "DOH",
  arrAirport: "LHR",
});
const roster = [flight(3, "1001"), flight(6, "1003"), flight(9, "1005"), { type: "off", startDate: "2026-11-12" }];

const saveRole = (user: TestUser, role: "crew" | "partner") =>
  call(profile.PUT, "/api/profile", { method: "PUT", user, body: { displayName: user.name, role } });
const verified = async (user: TestUser) =>
  (await call(profile.GET, "/api/profile", { user })).json.profile.verified;
const importRoster = (user: TestUser, items: unknown[]) =>
  call(rosterImport.POST, "/api/roster/import", { method: "POST", user, body: { items } });
const freeLeft = async (user: TestUser) =>
  (await call(subscription.GET, "/api/subscription", { user })).json.freeRosterImportsLeft;
const createCode = (user: TestUser) =>
  call(invites.POST, "/api/invites", { method: "POST", user, body: { action: "create" } });

describe("승무원 인증", () => {
  beforeEach(async () => {
    await saveRole(crew, "crew");
  });

  test("새 승무원은 인증 전: 초대 코드·후기 작성 불가", async () => {
    expect(await verified(crew)).toBe(false);
    expect((await createCode(crew)).status).toBe(403);
    const review = await call(reviews.POST, "/api/reviews", {
      method: "POST",
      user: crew,
      body: { airport: "LHR", rating: 5, body: "열 글자가 넘는 후기입니다." },
    });
    expect(review.status).toBe(403);
    const list = await call(reviews.GET, "/api/reviews?airport=LHR", { user: crew });
    expect(list.json.canWrite).toBe(false);
  });

  test("비행 3편 이상 로스터를 등록하면 인증되고 초대 코드를 만들 수 있다", async () => {
    expect((await importRoster(crew, roster)).status).toBe(200);
    expect(await verified(crew)).toBe(true);
    expect((await createCode(crew)).status).toBe(201);
  });

  test("비행 2편짜리 등록은 인증 근거가 안 된다", async () => {
    await importRoster(crew, roster.slice(0, 2));
    expect(await verified(crew)).toBe(false);
  });

  test("이전에 일부 등록했어도, 다시 올린 전체 로스터로 인증된다", async () => {
    await importRoster(crew, roster.slice(0, 2));
    await importRoster(crew, roster);
    expect(await verified(crew)).toBe(true);
  });

  test("다른 계정이 이미 쓴 로스터로는 인증되지 않는다", async () => {
    await importRoster(crew, roster);
    await saveRole(crew2, "crew");
    await importRoster(crew2, roster);
    expect(await verified(crew2)).toBe(false);
    expect(await freeLeft(crew2)).toBe(FREE_ROSTER_IMPORTS);
  });

  test("탈퇴하면 로스터 지문도 지워져 다른 계정이 쓸 수 있다", async () => {
    await importRoster(crew, roster);
    expect((await call(account.DELETE, "/api/account", { method: "DELETE", user: crew })).status).toBe(200);
    await saveRole(crew2, "crew");
    await importRoster(crew2, roster);
    expect(await verified(crew2)).toBe(true);
  });

  test("인증 전에는 무료 등록 횟수 제한을 받지 않는다", async () => {
    for (let index = 0; index < 3; index += 1) {
      const items = [flight(20 + index, `20${index}`)];
      expect((await importRoster(crew, items)).status).toBe(200);
    }
  });

  test("가입일이 오래됐다는 이유만으로는 인증되지 않는다 (예전 친구 계정이 승무원으로 바꾸는 우회 방지)", async () => {
    await getD1()
      .prepare("UPDATE profiles SET created_at = ? WHERE user_id = ?")
      .bind("2026-11-01T00:00:00.000Z", crew.id)
      .run();
    expect(await verified(crew)).toBe(false);
  });

  test("남의 로스터에서 한 줄만 빼거나 바꿔 올려도 인증되지 않는다", async () => {
    const full = [flight(3, "1001"), flight(6, "1003"), flight(9, "1005"), flight(12, "1007"), flight(15, "1009"), flight(18, "1011")];
    await importRoster(crew, full);
    expect(await verified(crew)).toBe(true);
    await saveRole(crew2, "crew");
    // 휴무 한 줄을 더하고 비행 한 편을 뺀 로스터: 전체 해시는 다르지만 비행 6편 중 5편이 같다
    await importRoster(crew2, [...full.slice(0, 5), { type: "off", startDate: "2026-11-20" }]);
    expect(await verified(crew2)).toBe(false);
  });

  test("같은 비행을 몇 편 같이 탄 다른 승무원은 자기 로스터로 인증된다", async () => {
    const mine = [flight(3, "1001"), flight(6, "1003"), flight(9, "1005"), flight(12, "1007")];
    await importRoster(crew, mine);
    await saveRole(crew2, "crew");
    // 4편 중 2편만 겹친다
    await importRoster(crew2, [mine[0], mine[1], flight(21, "2001"), flight(24, "2003")]);
    expect(await verified(crew2)).toBe(true);
  });

  test("같은 계정은 이미 등록한 일정만 든 로스터를 다시 올려도 인증된다", async () => {
    await importRoster(crew, roster.slice(0, 2));
    await importRoster(crew, roster.slice(2));
    const again = await importRoster(crew, roster);
    expect(again.json).toMatchObject({ imported: 0, duplicates: roster.length });
    expect(await verified(crew)).toBe(true);
  });

  test("인증 지문은 계정당 하나: 인증 뒤에 올린 로스터는 남기지 않는다", async () => {
    await importRoster(crew, roster);
    const later = [flight(20, "2001"), flight(22, "2003"), flight(24, "2005")];
    await importRoster(crew, later);
    const owned = await getD1()
      .prepare("SELECT COUNT(*) AS count FROM roster_fingerprints WHERE user_id = ?")
      .bind(crew.id)
      .first<{ count: number }>();
    expect(owned?.count).toBe(1);
    await saveRole(crew2, "crew");
    await importRoster(crew2, later);
    expect(await verified(crew2)).toBe(true);
  });

  test("인증 전 실패한 시도는 무료 횟수에 안 들어가고, 인증된 등록부터 센다", async () => {
    await importRoster(crew, roster.slice(0, 2)); // 비행 2편: 인증 실패
    await importRoster(crew, [flight(15, "1111")]); // 비행 1편: 인증 실패
    expect(await freeLeft(crew)).toBe(FREE_ROSTER_IMPORTS);
    await importRoster(crew, roster); // 인증 성공: 1회 사용
    expect(await verified(crew)).toBe(true);
    expect(await freeLeft(crew)).toBe(FREE_ROSTER_IMPORTS - 1);
  });
});

describe("친구(partner) 가입 제한", () => {
  test("초대 수락 없이 친구 역할로 저장하면 403", async () => {
    expect((await saveRole(partner, "partner")).status).toBe(403);
  });

  test("인증된 승무원 초대를 수락하면 친구 역할로 저장된다", async () => {
    await saveRole(crew, "crew");
    await markVerified(crew);
    expect((await acceptInvite(partner, await createInvite(crew))).status).toBe(200);
    const result = await saveRole(partner, "partner");
    expect(result.status).toBe(200);
    expect(result.json.profile.role).toBe("partner");
  });

  test("다른 친구 계정의 초대로는 친구 역할을 얻을 수 없다", async () => {
    // partner2가 이미 친구 계정이라도, 승무원과 연결된 게 아니면 안 됨
    await saveRole(crew, "crew");
    await markVerified(crew);
    const partner2: TestUser = { id: "user-partner-x", name: "친구X" };
    await acceptInvite(partner2, await createInvite(crew));
    expect((await saveRole(partner2, "partner")).status).toBe(200);
    expect((await acceptInvite(partner, await createInvite(partner2))).status).toBe(200);
    expect((await saveRole(partner, "partner")).status).toBe(403);
  });
});
