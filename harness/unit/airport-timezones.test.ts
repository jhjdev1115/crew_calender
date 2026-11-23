import { describe, expect, test } from "vitest";
import { airportLocalDateTimeToDate } from "../../app/airport-timezones";

const iso = (value: Date | null) => value?.toISOString() ?? null;

describe("airportLocalDateTimeToDate — 공항 현지 시각 → 절대 시각", () => {
  test("서머타임 없는 공항 (DOH UTC+3, ICN UTC+9)", () => {
    expect(iso(airportLocalDateTimeToDate("2026-05-10T10:00", "DOH"))).toBe(
      "2026-05-10T07:00:00.000Z",
    );
    expect(iso(airportLocalDateTimeToDate("2026-05-10T10:00", "icn"))).toBe(
      "2026-05-10T01:00:00.000Z",
    );
  });

  test("서머타임 공항은 계절에 따라 오프셋이 달라진다 (LHR, JFK)", () => {
    expect(iso(airportLocalDateTimeToDate("2026-07-01T10:00", "LHR"))).toBe(
      "2026-07-01T09:00:00.000Z",
    );
    expect(iso(airportLocalDateTimeToDate("2026-01-15T10:00", "LHR"))).toBe(
      "2026-01-15T10:00:00.000Z",
    );
    expect(iso(airportLocalDateTimeToDate("2026-07-01T10:00", "JFK"))).toBe(
      "2026-07-01T14:00:00.000Z",
    );
  });

  test("서머타임 시작 직후 '존재하지 않는 시각'에도 죽지 않는다", () => {
    const value = airportLocalDateTimeToDate("2026-03-29T01:30", "LHR");
    expect(value).not.toBeNull();
    expect(Number.isNaN(value!.getTime())).toBe(false);
  });

  test("모르는 공항은 fallback 시간대를 쓰고, 없으면 null", () => {
    expect(iso(airportLocalDateTimeToDate("2026-05-10T10:00", "XXX", "Asia/Seoul"))).toBe(
      "2026-05-10T01:00:00.000Z",
    );
    expect(airportLocalDateTimeToDate("2026-05-10T10:00", "XXX")).toBeNull();
    expect(airportLocalDateTimeToDate("2026-05-10T10:00", "XXX", "airport-local")).toBeNull();
  });

  test("이미 오프셋이 붙은 값은 그대로 해석", () => {
    expect(iso(airportLocalDateTimeToDate("2026-05-10T10:00Z", "ICN"))).toBe(
      "2026-05-10T10:00:00.000Z",
    );
    expect(iso(airportLocalDateTimeToDate("2026-05-10T10:00+09:00", null))).toBe(
      "2026-05-10T01:00:00.000Z",
    );
  });

  test("빈 값·깨진 값은 null", () => {
    expect(airportLocalDateTimeToDate(null, "ICN")).toBeNull();
    expect(airportLocalDateTimeToDate("내일 오후", "ICN")).toBeNull();
  });
});
