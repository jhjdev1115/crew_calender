import { beforeEach, describe, expect, test } from "vitest";
import * as dutyById from "../../app/api/duties/[id]/route";
import * as duties from "../../app/api/duties/route";
import { call, crew, crew2, partner } from "../helpers/api";
import { onboard } from "../helpers/scenario";

const flight = {
  type: "flight",
  startAt: "2026-11-10T08:30",
  endAt: "2026-11-10T13:10",
  flightNo: " qr009 ",
  depAirport: "doh",
  arrAirport: "lhr",
};

const post = (body: unknown, user = crew) =>
  call(duties.POST, "/api/duties", { method: "POST", user, body });
const list = (month: string, user = crew) =>
  call(duties.GET, `/api/duties?month=${month}`, { user });

describe("일정 등록 권한", () => {
  test("프로필(역할) 설정 전에는 403", async () => {
    const result = await post(flight);
    expect(result.status).toBe(403);
  });

  test("친구(partner)는 휴무·연차만 등록 가능", async () => {
    await onboard(partner, "partner");
    expect((await post(flight, partner)).status).toBe(403);
    const off = await post({ type: "off", startDate: "2026-11-05" }, partner);
    expect(off.status).toBe(201);
    expect(off.json.duty).toMatchObject({ start_date: "2026-11-05", end_date: "2026-11-05" });
  });
});

describe("일정 CRUD (승무원)", () => {
  beforeEach(async () => {
    await onboard(crew, "crew");
    await onboard(crew2, "crew");
  });

  test("비행 등록 → 값 정규화(대문자·trim) + 공항 현지시각 표시", async () => {
    const result = await post(flight);
    expect(result.status).toBe(201);
    expect(result.json.duty).toMatchObject({
      type: "flight",
      flight_no: "QR009",
      dep_airport: "DOH",
      arr_airport: "LHR",
      event_tz: "airport-local",
      roster_month: "2026-11-01",
    });
  });

  test("월별 조회는 해당 달 일정만", async () => {
    await post(flight);
    await post({ type: "off", startDate: "2026-12-01", endDate: "2026-12-02" });
    expect((await list("2026-11")).json.duties).toHaveLength(1);
    expect((await list("2026-12")).json.duties).toHaveLength(1);
    expect((await list("2027-01")).json.duties).toHaveLength(0);
  });

  test("월을 걸친 휴무는 양쪽 달에 모두 보인다", async () => {
    await post({ type: "leave", startDate: "2026-11-29", endDate: "2026-12-03" });
    expect((await list("2026-11")).json.duties).toHaveLength(1);
    expect((await list("2026-12")).json.duties).toHaveLength(1);
  });

  test("다른 사용자 일정은 조회도 삭제도 안 된다", async () => {
    const { json } = await post(flight);
    expect((await list("2026-11", crew2)).json.duties).toHaveLength(0);
    const stolen = await call(dutyById.DELETE, `/api/duties/${json.duty.id}`, {
      method: "DELETE",
      user: crew2,
      params: { id: json.duty.id },
    });
    expect(stolen.status).toBe(404);
    expect((await list("2026-11")).json.duties).toHaveLength(1);
  });

  test("본인 일정 삭제 → 목록에서 사라지고 두 번째 삭제는 404", async () => {
    const { json } = await post(flight);
    const remove = () =>
      call(dutyById.DELETE, `/api/duties/${json.duty.id}`, {
        method: "DELETE",
        user: crew,
        params: { id: json.duty.id },
      });
    expect((await remove()).status).toBe(200);
    expect((await remove()).status).toBe(404);
    expect((await list("2026-11")).json.duties).toHaveLength(0);
  });

  test("월 초기화는 그 달 일정만 지운다", async () => {
    await post(flight);
    await post({ type: "off", startDate: "2026-12-01" });
    const reset = await call(duties.DELETE, "/api/duties?month=2026-11", {
      method: "DELETE",
      user: crew,
    });
    expect(reset.json.deleted).toBe(1);
    expect((await list("2026-12")).json.duties).toHaveLength(1);
  });

  test.each([
    ["알 수 없는 유형", { type: "vacation", startDate: "2026-11-01" }],
    ["출발=도착 공항", { ...flight, arrAirport: "DOH" }],
    ["공항 누락", { ...flight, arrAirport: "" }],
    ["시각 형식 틀림", { ...flight, startAt: "2026-11-10 08:30" }],
    ["휴무 종료일 < 시작일", { type: "off", startDate: "2026-11-10", endDate: "2026-11-09" }],
    ["대기(standby) 종료 ≤ 시작", { type: "standby", startAt: "2026-11-10T10:00", endAt: "2026-11-10T10:00" }],
    ["레이오버 도시 없음", { type: "layover", startAt: "2026-11-10T10:00", endAt: "2026-11-11T10:00" }],
  ])("잘못된 입력은 422: %s", async (_label, body) => {
    expect((await post(body)).status).toBe(422);
  });

  test("조회 월 형식이 틀리면 400", async () => {
    expect((await list("2026-1")).status).toBe(400);
  });

  describe("[BUG] 알려진 버그 재현 — 고치면 통과", () => {
    test("존재하지 않는 날짜·시각(2월 31일 25시)은 거부해야 한다", async () => {
      // 현재 정규식이 형식만 보고 실제 날짜인지 확인하지 않아 201로 저장됨
      const result = await post({ ...flight, startAt: "2026-02-31T25:61", endAt: "2026-02-31T26:00" });
      expect(result.status).toBe(422);
    });

    test("13월 조회는 400이어야 한다", async () => {
      expect((await list("2026-13")).status).toBe(400);
    });
  });
});
