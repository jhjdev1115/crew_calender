import { describe, expect, test } from "vitest";
import { analyzeRosterTokens, type PdfToken } from "../../app/roster-token-parser";

/**
 * 카타르 로스터 PDF를 흉내 낸 토큰 생성기.
 * 날짜 헤더(예: "10NOV") 아래로 같은 x 좌표에 값들이 위→아래로 쌓인다 (PDF 좌표는 아래로 갈수록 y가 작음).
 */
let nextX = 100;
function column(header: string, values: string[], page = 1): PdfToken[] {
  const x = nextX;
  nextX += 60;
  const top = 700;
  return [
    { page, text: header, x, y: top, width: 24 },
    ...values.map((text, index) => ({ page, text, x, y: top - 14 * (index + 1), width: 24 })),
  ];
}
function period(text: string): PdfToken[] {
  return [{ page: 1, text, x: 10, y: 800, width: 300 }];
}
const nov = () => period("Period: 01-Nov-2026 - 30-Nov-2026");

describe("analyzeRosterTokens — 로스터 PDF 토큰 해석", () => {
  test("휴무(OFF)와 교육(FAID)을 날짜별로 뽑는다", () => {
    nextX = 100;
    const result = analyzeRosterTokens([
      ...nov(),
      ...column("05NOV", ["OFF"]),
      ...column("06NOV", ["FAID"]),
    ]);
    expect(result.items.map((item) => [item.type, item.startDate])).toEqual([
      ["off", "2026-11-05"],
      ["training", "2026-11-06"],
    ]);
    expect(result.summary).toBe("비행 0개 · 휴무 1개 · 교육 1개");
  });

  test("일정표 아래 STATISTICS 표의 GROUND는 교육이 아니다", () => {
    nextX = 100;
    const flightColumn = column("06NOV", ["846", "DOH", "05:18", "HKT", "11:42"]);
    const x = flightColumn[0].x;
    const result = analyzeRosterTokens([
      ...nov(),
      ...flightColumn,
      { page: 1, text: "STATISTICS", x: 10, y: 521, width: 60 },
      { page: 1, text: "GROUND", x, y: 504, width: 24 },
      { page: 1, text: "DAYS", x, y: 495, width: 24 },
    ]);
    expect(result.items.map((item) => item.type)).toEqual(["flight"]);
  });

  test("한 자리 편명(QR1~QR9)도 비행으로 읽는다", () => {
    nextX = 100;
    const [flight] = analyzeRosterTokens([
      ...nov(),
      ...column("08NOV", ["3", "DOH", "07:40", "LHR", "12:30"]),
    ]).items;
    expect(flight).toMatchObject({ type: "flight", flightNo: "3", depAirport: "DOH", arrAirport: "LHR" });
  });

  test("공항 코드가 뒤따르지 않는 한 자리 숫자는 편명으로 보지 않는다", () => {
    nextX = 100;
    const result = analyzeRosterTokens([
      ...nov(),
      ...column("09NOV", ["846", "DOH", "2", "05:18", "HKT", "11:42", "1"]),
    ]);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ flightNo: "846", arrAirport: "HKT" });
  });

  test("UTC로 적힌 카타르 로스터는 공항 현지 시각으로 바꾼다", () => {
    nextX = 100;
    const result = analyzeRosterTokens([
      ...nov(),
      { page: 1, text: "All times are in UTC except for OFF & Leave", x: 900, y: 807, width: 250 },
      // DOH(UTC+3) 05:18Z → HKT(UTC+7) 11:42Z, 블록 6시간 24분
      ...column("06NOV", ["846", "DOH", "05:18", "HKT", "11:42"]),
      // DOH 22:42Z → DAC(UTC+6) 03:23Z 다음 날: 현지로는 둘 다 11일
      ...column("10NOV", ["640", "DOH", "22:42", "DAC", "03:23(+1)"]),
    ]);
    expect(result.items.map((item) => [item.flightNo, item.startAt, item.endAt])).toEqual([
      ["846", "2026-11-06T08:18", "2026-11-06T18:42"],
      ["640", "2026-11-11T01:42", "2026-11-11T09:23"],
    ]);
  });

  test("같은 날 도착하는 비행", () => {
    nextX = 100;
    const [flight] = analyzeRosterTokens([
      ...nov(),
      ...column("10NOV", ["1009", "DOH", "08:30", "LHR", "13:10"]),
    ]).items;
    expect(flight).toMatchObject({
      type: "flight",
      flightNo: "1009",
      depAirport: "DOH",
      arrAirport: "LHR",
      startAt: "2026-11-10T08:30",
      endAt: "2026-11-10T13:10",
    });
  });

  test("다음 날 도착하는 야간 비행은 도착 날짜가 +1", () => {
    nextX = 100;
    const [flight] = analyzeRosterTokens([
      ...nov(),
      ...column("12NOV", ["858", "DOH", "22:00", "ICN", "12:00(+1)"]),
    ]).items;
    expect(flight.startAt).toBe("2026-11-12T22:00");
    expect(flight.endAt).toBe("2026-11-13T12:00");
  });

  test("한 날짜에 비행 두 편 (퀵턴)", () => {
    nextX = 100;
    const result = analyzeRosterTokens([
      ...nov(),
      ...column("15NOV", ["1076", "DOH", "02:00", "KWI", "03:20", "1077", "KWI", "04:30", "DOH", "05:45"]),
    ]);
    expect(result.items.map((item) => `${item.flightNo}:${item.depAirport}-${item.arrAirport}`)).toEqual([
      "1076:DOH-KWI",
      "1077:KWI-DOH",
    ]);
  });

  test("공항이 아닌 3글자 코드(RPT, STB…)를 공항으로 착각하지 않는다", () => {
    nextX = 100;
    const [flight] = analyzeRosterTokens([
      ...nov(),
      ...column("16NOV", ["1009", "RPT", "DOH", "08:30", "LHR", "13:10"]),
    ]).items;
    expect(flight.depAirport).toBe("DOH");
  });

  test("일정을 하나도 못 찾으면 사용자에게 보여줄 에러", () => {
    nextX = 100;
    expect(() => analyzeRosterTokens([...nov(), ...column("05NOV", ["???"])])).toThrow(
      /찾지 못했어요/,
    );
  });

  test("결과는 날짜순으로 정렬된다", () => {
    nextX = 100;
    const result = analyzeRosterTokens([
      ...nov(),
      ...column("20NOV", ["OFF"]),
      ...column("03NOV", ["OFF"]),
    ]);
    expect(result.items.map((item) => item.startDate)).toEqual(["2026-11-03", "2026-11-20"]);
    expect(result.periodStart).toBe("2026-11-03");
    expect(result.periodEnd).toBe("2026-11-20");
  });

  describe("[BUG] 알려진 버그 재현 — 고치면 통과", () => {
    test("12월→1월에 걸친 로스터에서 1월 날짜는 다음 해여야 한다", () => {
      // 현재: Period의 '시작 연도'만 써서 02JAN → 2026-01-02 (1년 전)로 들어감
      nextX = 100;
      const result = analyzeRosterTokens([
        ...period("Period: 28-Dec-2026 - 31-Jan-2027"),
        ...column("30DEC", ["OFF"]),
        ...column("02JAN", ["OFF"]),
      ]);
      expect(result.items.map((item) => item.startDate)).toEqual(["2026-12-30", "2027-01-02"]);
    });
  });
});
