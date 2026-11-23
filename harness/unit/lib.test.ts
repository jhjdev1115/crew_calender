import { describe, expect, test } from "vitest";
import { monthBounds, normalizeInviteCode, toBool } from "../../app/api/_lib";

describe("monthBounds", () => {
  test("월의 첫날과 마지막 날을 돌려준다", () => {
    expect(monthBounds("2026-11")).toEqual({ start: "2026-11-01", end: "2026-11-30" });
    expect(monthBounds("2026-12")).toEqual({ start: "2026-12-01", end: "2026-12-31" });
  });

  test("윤년 2월을 처리한다", () => {
    expect(monthBounds("2028-02")?.end).toBe("2028-02-29");
    expect(monthBounds("2026-02")?.end).toBe("2026-02-28");
  });

  test("형식이 틀리면 null", () => {
    for (const value of [null, "", "2026-1", "2026/11", "26-11", "abcd-ef", "2026-11-01"]) {
      expect(monthBounds(value), String(value)).toBeNull();
    }
  });

  describe("[BUG] 알려진 버그 재현 — 고치면 통과", () => {
    test("없는 달(00, 13)은 null이어야 한다", () => {
      // 현재: "2026-13" → start "2026-13-01", end "2027-01-31" 같은 엉뚱한 범위가 나옴
      expect(monthBounds("2026-13")).toBeNull();
      expect(monthBounds("2026-00")).toBeNull();
    });
  });
});

describe("normalizeInviteCode", () => {
  test("대소문자·하이픈·공백을 정리한다", () => {
    expect(normalizeInviteCode(" abcd-2345 ")).toBe("ABCD2345");
  });

  test("이상한 입력도 안전하게 문자열로 바꾼다", () => {
    expect(normalizeInviteCode(undefined)).toBe("");
    expect(normalizeInviteCode(null)).toBe("");
    expect(normalizeInviteCode(12345678)).toBe("2345678"); // 0,1은 코드 알파벳에 없음
  });
});

describe("toBool", () => {
  test("D1이 주는 1/0과 true/false만 인정", () => {
    expect(toBool(1)).toBe(true);
    expect(toBool(true)).toBe(true);
    expect(toBool(0)).toBe(false);
    expect(toBool("1")).toBe(false);
    expect(toBool(null)).toBe(false);
  });
});
