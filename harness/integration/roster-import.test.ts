import { beforeEach, describe, expect, test } from "vitest";
import * as analyze from "../../app/api/roster/analyze/route";
import * as rosterImport from "../../app/api/roster/import/route";
import * as duties from "../../app/api/duties/route";
import { call, crew, partner } from "../helpers/api";
import { onboard } from "../helpers/scenario";

const items = [
  { type: "flight", startAt: "2026-11-10T08:30", endAt: "2026-11-10T13:10", flightNo: "1009", depAirport: "DOH", arrAirport: "LHR" },
  { type: "flight", startAt: "2026-11-12T22:00", endAt: "2026-11-13T12:00", flightNo: "858", depAirport: "DOH", arrAirport: "ICN" },
  { type: "off", startDate: "2026-11-05" },
];

const importItems = (body: unknown, user = crew) =>
  call(rosterImport.POST, "/api/roster/import", { method: "POST", user, body });

describe("로스터 일괄 등록 (POST /api/roster/import)", () => {
  beforeEach(async () => {
    await onboard(crew, "crew");
    await onboard(partner, "partner");
  });

  test("승무원만 가능", async () => {
    expect((await importItems({ items }, partner)).status).toBe(403);
  });

  test("정상 등록 후 같은 파일을 다시 올리면 전부 중복 처리", async () => {
    const first = await importItems({ items });
    expect(first.json).toMatchObject({ imported: 3, duplicates: 0, incomplete: 0, month: "2026-11" });
    const second = await importItems({ items });
    expect(second.json).toMatchObject({ imported: 0, duplicates: 3 });
    const list = await call(duties.GET, "/api/duties?month=2026-11", { user: crew });
    expect(list.json.duties).toHaveLength(3);
  });

  test("손으로 넣은 하루 휴무와 같은 날의 로스터 휴무는 중복으로 본다", async () => {
    const manual = await call(duties.POST, "/api/duties", {
      method: "POST",
      user: crew,
      body: { type: "off", startDate: "2026-11-05", endDate: "2026-11-05" },
    });
    expect(manual.status).toBe(201);
    const result = await importItems({ items: [items[2]] });
    expect(result.json).toMatchObject({ imported: 0, duplicates: 1 });
  });

  test("한 요청 안의 중복도 한 번만 등록", async () => {
    const result = await importItems({ items: [items[0], items[0]] });
    expect(result.json).toMatchObject({ imported: 1, duplicates: 1 });
  });

  test("허용 안 된 유형·날짜 없는 항목은 incomplete로 건너뜀", async () => {
    const result = await importItems({
      items: [{ type: "layover", startDate: "2026-11-01" }, { type: "off" }, items[2]],
    });
    expect(result.json).toMatchObject({ imported: 1, incomplete: 2 });
  });

  test("공항 코드가 3글자 영문이 아니면 비움 (스크립트 주입 등 방지)", async () => {
    await importItems({
      items: [{ ...items[0], depAirport: "<sc", arrAirport: "l h" }],
    });
    const list = await call(duties.GET, "/api/duties?month=2026-11", { user: crew });
    expect(list.json.duties[0]).toMatchObject({ dep_airport: null, arr_airport: null });
  });

  test.each([
    ["빈 목록", { items: [] }],
    ["items 없음", {}],
    ["101개", { items: Array.from({ length: 101 }, () => items[2]) }],
  ])("잘못된 요청은 422: %s", async (_label, body) => {
    expect((await importItems(body)).status).toBe(422);
  });

  test("PDF 원본 업로드 API는 막혀 있어야 한다 (410)", async () => {
    const response = await analyze.POST();
    expect(response.status).toBe(410);
  });
});
