/** 여러 테스트에서 반복되는 준비 동작 */
import { expect } from "vitest";
import * as invites from "../../app/api/invites/route";
import * as profile from "../../app/api/profile/route";
import { getD1 } from "../../db";
import { call, type TestUser } from "./api";

function saveProfile(user: TestUser, role: "crew" | "partner") {
  return call(profile.PUT, "/api/profile", {
    method: "PUT",
    user,
    body: { displayName: user.name ?? user.id, role },
  });
}

/**
 * 승무원 인증 처리. 로스터 지문 행을 직접 넣는다.
 * shortcut: 실제 로스터 등록으로 인증되는 경로는 verification.test.ts에서 따로 검사
 */
export async function markVerified(user: TestUser) {
  await getD1()
    .prepare("INSERT INTO roster_fingerprints (hash, user_id, created_at) VALUES (?, ?, ?)")
    .bind(`test-fingerprint-${user.id}`, user.id, new Date().toISOString())
    .run();
}

/**
 * 승무원: 프로필 저장 + 인증.
 * 친구: 실제 규칙대로 인증된 승무원 초대 코드를 먼저 수락한 뒤 프로필 저장.
 *       그 승무원(sponsor)과의 연결은 끊어서 테스트의 친구 수에 영향이 없게 한다.
 */
export async function onboard(user: TestUser, role: "crew" | "partner") {
  if (role === "partner") {
    const sponsor: TestUser = { id: `sponsor-${user.id}`, name: "초대한승무원" };
    expect((await saveProfile(sponsor, "crew")).status).toBe(200);
    await markVerified(sponsor);
    const accepted = await acceptInvite(user, await createInvite(sponsor));
    expect(accepted.status, `초대 수락 실패: ${JSON.stringify(accepted.json)}`).toBe(200);
  }
  const result = await saveProfile(user, role);
  expect(result.status, `온보딩 실패: ${JSON.stringify(result.json)}`).toBe(200);
  if (role === "crew") await markVerified(user);
  else
    await call(invites.POST, "/api/invites", {
      method: "POST",
      user,
      body: { action: "remove", friendId: `sponsor-${user.id}` },
    });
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
