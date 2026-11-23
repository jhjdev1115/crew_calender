/** 여러 테스트에서 반복되는 준비 동작 */
import { expect } from "vitest";
import * as invites from "../../app/api/invites/route";
import * as profile from "../../app/api/profile/route";
import { call, type TestUser } from "./api";

export async function onboard(user: TestUser, role: "crew" | "partner") {
  const result = await call(profile.PUT, "/api/profile", {
    method: "PUT",
    user,
    body: { displayName: user.name ?? user.id, role },
  });
  expect(result.status, `온보딩 실패: ${JSON.stringify(result.json)}`).toBe(200);
  return result.json.profile;
}

export async function createInvite(user: TestUser): Promise<string> {
  const result = await call(invites.POST, "/api/invites", {
    method: "POST",
    user,
    body: { action: "create" },
  });
  expect(result.status, `초대 코드 생성 실패: ${JSON.stringify(result.json)}`).toBe(201);
  return result.json.code;
}

export function acceptInvite(user: TestUser, code: string) {
  return call(invites.POST, "/api/invites", {
    method: "POST",
    user,
    body: { action: "accept", code },
  });
}

export async function befriend(issuer: TestUser, acceptor: TestUser) {
  const code = await createInvite(issuer);
  const result = await acceptInvite(acceptor, code);
  expect(result.status, `친구 등록 실패: ${JSON.stringify(result.json)}`).toBe(200);
}

/** 지금부터 offsetMs 뒤의 시각을 DOH(UTC+3, 서머타임 없음) 현지 "YYYY-MM-DDTHH:mm"으로 */
export function dohLocal(offsetMs: number) {
  return new Date(Date.now() + offsetMs + 3 * 3600_000).toISOString().slice(0, 16);
}
