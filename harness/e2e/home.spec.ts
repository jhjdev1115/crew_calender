// 홈 "다음 출근": 오늘 이미 끝난 비행은 건너뛰고, 월말에는 다음 달 비행까지 본다.
import { expect, test } from "@playwright/test";

test("home skips finished duties and looks into next month", async ({ page, request }) => {
  await request.delete("/api/account");
  await page.addInitScript(() => { localStorage.setItem("crewsync-e2e-auth", "1"); localStorage.setItem("crewsync-lang", "ko"); });
  await page.goto("/");
  await page.locator("main button.button-primary").first().click();
  await page.getByRole("button", { name: "다음", exact: true }).click();
  await page.getByLabel("표시 이름").fill("테스트");
  await page.getByRole("button", { name: "시작하기", exact: true }).click();
  const doha = new Date(Date.now() + 3 * 3600_000); // 도하 현지 시각(UTC+3)을 UTC 필드로 읽는다
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const today = day(doha);
  const nextMonthDay = day(new Date(Date.UTC(doha.getUTCFullYear(), doha.getUTCMonth() + 1, 2)));
  const flight = (d: string, s: string, e: string, no: string) => ({ type: "flight", startAt: `${d}T${s}`, endAt: `${d}T${e}`, flightNo: no, depAirport: "DOH", arrAirport: "BAH" });
  const items = [
    flight(today, "00:00", "00:01", "101"), // 오늘 이미 끝난 비행
    flight(nextMonthDay, "08:00", "09:00", "202"), // 다음 달 비행
    flight(nextMonthDay, "12:00", "13:00", "303"),
  ];
  expect((await page.request.post("/api/roster/import", { data: { items } })).ok()).toBe(true);
  await page.goto("/");
  await expect(page.getByRole("navigation", { name: "주요 메뉴" })).toBeVisible();
  const card = page.locator("button.next-duty");
  await expect(card).toContainText("비행 202 DOH → BAH");
  await expect(card).not.toContainText("비행 101");
  await expect(page.locator("main")).toContainText("비행 303 DOH → BAH");
});
