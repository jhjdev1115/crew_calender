import { describe, expect, test } from "vitest";
import * as profile from "../../app/api/profile/route";
import { call, crew, partner, tokenFor } from "../helpers/api";
import { onboard } from "../helpers/scenario";

describe("인증 (getRequestUser)", () => {
  test("토큰 없이 실서버 호스트로 오면 401", async () => {
    const result = await call(profile.GET, "/api/profile", { user: null });
    expect(result.status).toBe(401);
  });

  test("이메일 미인증 계정은 401", async () => {
    const result = await call(profile.GET, "/api/profile", {
      user: { ...crew, verified: false },
    });
    expect(result.status).toBe(401);
  });

  test("콘솔에서 만든 이메일 계정은 메일 인증 없이 통과", async () => {
    const result = await call(profile.GET, "/api/profile", {
      user: { ...crew, verified: false, provider: "password" },
    });
    expect(result.status).toBe(200);
  });

  test("다른 Firebase 프로젝트에서 발급된 토큰은 401", async () => {
    const result = await call(profile.GET, "/api/profile", {
      user: { ...crew, audience: "someone-elses-project" },
    });
    expect(result.status).toBe(401);
  });

  test("로컬 개발 우회는 localhost에서만 동작", async () => {
    const local = await call(profile.GET, "/api/profile", {
      user: null,
      origin: "http://localhost:3000",
    });
    expect(local.status).toBe(200);
    expect(local.json.profile.user_id).toBe("local-development-user");

    const fakeHost = await call(profile.GET, "/api/profile", {
      user: null,
      origin: "https://localhost.evil.example",
    });
    expect(fakeHost.status).toBe(401);
  });

  test("첫 요청 시 프로필이 자동 생성된다 (역할은 비어 있음)", async () => {
    const result = await call(profile.GET, "/api/profile", { user: crew });
    expect(result.status).toBe(200);
    expect(result.json.profile).toMatchObject({ user_id: crew.id, role: null });
  });
});

describe("프로필 저장 (PUT /api/profile)", () => {
  const put = (body: unknown, user = crew) =>
    call(profile.PUT, "/api/profile", { method: "PUT", user, body });

  test("승무원 저장 시 항공사·베이스·기본 시간대가 채워진다", async () => {
    const result = await put({ displayName: "  지원  ", role: "crew" });
    expect(result.status).toBe(200);
    expect(result.json.profile).toMatchObject({
      display_name: "지원",
      role: "crew",
      airline: "Qatar Airways",
      base_airport: "DOH",
      schedule_tz: "Asia/Qatar",
    });
  });

  test("친구(partner)는 항공사 정보가 없고 기본 시간대는 서울", async () => {
    expect(await onboard(partner, "partner")).toMatchObject({
      role: "partner",
      airline: null,
      schedule_tz: "Asia/Seoul",
    });
  });

  test.each([
    ["이름 없음", { displayName: "   ", role: "crew" }],
    ["이름 21자", { displayName: "가".repeat(21), role: "crew" }],
    ["역할 없음", { displayName: "지원" }],
    ["역할 이상함", { displayName: "지원", role: "admin" }],
    ["시간대 이상함", { displayName: "지원", role: "crew", scheduleTz: "Mars/Base" }],
  ])("잘못된 입력은 422: %s", async (_label, body) => {
    const result = await put(body);
    expect(result.status).toBe(422);
  });

  test("JSON이 깨진 요청은 500이 아니라 4xx여야 한다 [BUG 의심]", async () => {
    const request = new Request("https://crewsync.test/api/profile", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: "{not json",
    });
    request.headers.set("authorization", `Bearer ${tokenFor(crew)}`);
    const response = await profile.PUT(request);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
  });
});
