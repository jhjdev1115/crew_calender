import { beforeEach, describe, expect, test } from "vitest";
import { getD1 } from "../../db";
import * as blocks from "../../app/api/blocks/route";
import * as duties from "../../app/api/duties/route";
import * as invites from "../../app/api/invites/route";
import { call, crew, crew2, partner, partner2, type TestUser } from "../helpers/api";
import { acceptInvite, befriend, createInvite, onboard } from "../helpers/scenario";

const friendsOf = async (user: TestUser, month = "2026-11") =>
  (await call(invites.GET, `/api/invites?month=${month}`, { user })).json;

beforeEach(async () => {
  await onboard(crew, "crew");
  await onboard(crew2, "crew");
  await onboard(partner, "partner");
  await onboard(partner2, "partner");
});

describe("초대 코드", () => {
  test("코드는 XXXX-XXXX 형식, 헷갈리는 글자(0,1,I,O) 없음, 7일 뒤 만료", async () => {
    const result = await call(invites.POST, "/api/invites", {
      method: "POST",
      user: crew,
      body: { action: "create" },
    });
    expect(result.status).toBe(201);
    expect(result.json.code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    const days = (new Date(result.json.expiresAt).getTime() - Date.now()) / 86400000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);
  });

  test("역할을 고르기 전 계정은 초대 코드를 만들 수 없다", async () => {
    const result = await call(invites.POST, "/api/invites", {
      method: "POST",
      user: { id: "user-no-role", name: "미가입" },
      body: { action: "create" },
    });
    expect(result.status).toBe(403);
  });

  test("DB에는 원본 코드가 아니라 해시만 저장된다", async () => {
    const code = await createInvite(crew);
    const raw = code.replace("-", "");
    const rows = (getD1() as unknown as { query: (sql: string) => Record<string, string>[] }).query(
      "SELECT code_hash, code_hint FROM invite_codes",
    );
    expect(rows[0].code_hash).not.toContain(raw);
    expect(rows[0].code_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  test("수락하면 양쪽 친구 목록에 서로 보인다", async () => {
    const code = await createInvite(crew);
    const accepted = await acceptInvite(partner, code.toLowerCase().replace("-", " "));
    expect(accepted.status).toBe(200);
    expect((await friendsOf(crew)).friends.map((f: { user_id: string }) => f.user_id)).toEqual([partner.id]);
    expect((await friendsOf(partner)).friends.map((f: { user_id: string }) => f.user_id)).toEqual([crew.id]);
  });

  test("자기 코드는 수락 불가 (422)", async () => {
    const code = await createInvite(crew);
    expect((await acceptInvite(crew, code)).status).toBe(422);
  });

  test("한 번 쓴 코드는 재사용 불가", async () => {
    const code = await createInvite(crew);
    await acceptInvite(partner, code);
    expect((await acceptInvite(partner2, code)).status).toBe(422);
  });

  test("새 코드를 만들면 이전 코드는 무효", async () => {
    const old = await createInvite(crew);
    await createInvite(crew);
    expect((await acceptInvite(partner, old)).status).toBe(422);
  });

  test("없는 코드·짧은 코드는 422", async () => {
    expect((await acceptInvite(partner, "ZZZZ-ZZZZ")).status).toBe(422);
    expect((await acceptInvite(partner, "ABC")).status).toBe(422);
  });

  test("만료된 코드는 422", async () => {
    const code = await createInvite(crew);
    await getD1()
      .prepare("UPDATE invite_codes SET expires_at = ?")
      .bind(new Date(Date.now() - 1000).toISOString())
      .run();
    expect((await acceptInvite(partner, code)).status).toBe(422);
  });

  test("이미 친구면 409", async () => {
    await befriend(crew, partner);
    const again = await createInvite(crew);
    expect((await acceptInvite(partner, again)).status).toBe(409);
  });
});

describe("차단", () => {
  test("차단하면 친구 관계가 끊기고, 차단 상대 코드로 다시 연결 불가", async () => {
    await befriend(crew, partner);
    const blocked = await call(blocks.POST, "/api/blocks", {
      method: "POST",
      user: crew,
      body: { userId: partner.id },
    });
    expect(blocked.status).toBe(200);
    expect((await friendsOf(crew)).friends).toHaveLength(0);

    const code = await createInvite(crew);
    expect((await acceptInvite(partner, code)).status).toBe(403);
  });

  test("자기 자신·없는 사용자는 차단 불가", async () => {
    const self = await call(blocks.POST, "/api/blocks", { method: "POST", user: crew, body: { userId: crew.id } });
    const ghost = await call(blocks.POST, "/api/blocks", { method: "POST", user: crew, body: { userId: "nobody" } });
    expect(self.status).toBe(422);
    expect(ghost.status).toBe(404);
  });

  test("차단 해제 후 목록이 비고 다시 친구 가능", async () => {
    await call(blocks.POST, "/api/blocks", { method: "POST", user: crew, body: { userId: partner.id } });
    await call(blocks.DELETE, `/api/blocks?userId=${partner.id}`, { method: "DELETE", user: crew });
    expect((await call(blocks.GET, "/api/blocks", { user: crew })).json.blocked).toHaveLength(0);
    await befriend(crew, partner);
  });
});

describe("친구에게 보이는 일정 (개인정보)", () => {
  test("친구는 내 비행의 호텔·메모·기종을 볼 수 없다", async () => {
    await befriend(crew, partner);
    await call(duties.POST, "/api/duties", {
      method: "POST",
      user: crew,
      body: {
        type: "flight",
        startAt: "2026-11-10T08:30",
        endAt: "2026-11-10T13:10",
        depAirport: "DOH",
        arrAirport: "LHR",
        aircraft: "A350",
        hotelName: "비밀 호텔",
        note: "개인 메모",
      },
    });
    const { friendDuties } = await friendsOf(partner);
    expect(friendDuties).toHaveLength(1);
    const visible = JSON.stringify(friendDuties[0]);
    expect(visible).not.toContain("비밀 호텔");
    expect(visible).not.toContain("개인 메모");
    expect(visible).not.toContain("A350");
  });

  test("친구가 아닌 사람 일정은 안 보이고, 친구 삭제 후에도 안 보인다", async () => {
    await befriend(crew, partner);
    await call(duties.POST, "/api/duties", {
      method: "POST",
      user: crew,
      body: { type: "off", startDate: "2026-11-05" },
    });
    expect((await friendsOf(partner2)).friendDuties).toHaveLength(0);
    await call(invites.POST, "/api/invites", {
      method: "POST",
      user: partner,
      body: { action: "remove", friendId: crew.id },
    });
    expect((await friendsOf(partner)).friendDuties).toHaveLength(0);
    expect((await friendsOf(crew)).friends).toHaveLength(0);
  });
});

describe("무료 플랜 친구 5명 제한", () => {
  async function makeFriends(owner: TestUser, count: number) {
    for (let index = 0; index < count; index += 1) {
      const friend = { id: `bulk-${owner.id}-${index}`, name: `친구${index}` };
      await onboard(friend, "partner");
      await befriend(owner, friend);
    }
  }

  test("6번째 친구는 403 (코드 생성 단계)", async () => {
    await makeFriends(crew, 5);
    const result = await call(invites.POST, "/api/invites", {
      method: "POST",
      user: crew,
      body: { action: "create" },
    });
    expect(result.status).toBe(403);
  });

  test("상대가 5명 꽉 찼으면 수락 단계에서 403", async () => {
    await makeFriends(partner, 5);
    const code = await createInvite(crew);
    expect((await acceptInvite(partner, code)).status).toBe(403);
  });

  test("Pro는 제한 없음", async () => {
    await getD1()
      .prepare(
        "INSERT INTO subscriptions (user_id, plan, status, updated_at) VALUES (?, 'pro', 'active', ?)",
      )
      .bind(crew.id, new Date().toISOString())
      .run();
    await makeFriends(crew, 6);
    expect((await friendsOf(crew)).friends).toHaveLength(6);
  });
});

describe("[BUG] 알려진 버그 재현 — 고치면 통과", () => {
  test("같은 코드를 두 명이 동시에 수락하면 한 명만 성공해야 한다 (경쟁 상태)", async () => {
    const code = await createInvite(crew);
    const results = await Promise.all([acceptInvite(partner, code), acceptInvite(partner2, code)]);
    const succeeded = results.filter((result) => result.status === 200);
    expect(succeeded).toHaveLength(1);
    expect((await friendsOf(crew)).friends).toHaveLength(1);
  });

  test("동시에 여러 코드를 수락해도 무료 5명 제한을 넘으면 안 된다", async () => {
    // crew 친구 4명인 상태에서 (partner2가 crew 코드 수락) + (crew가 crew2 코드 수락)이 동시에 일어나면
    // 둘 다 "아직 4명"을 보고 통과해서 6명이 될 수 있음
    for (let index = 0; index < 4; index += 1) {
      const friend = { id: `race-${index}`, name: `r${index}` };
      await onboard(friend, "partner");
      await befriend(crew, friend);
    }
    const crewCode = await createInvite(crew);
    const crew2Code = await createInvite(crew2);
    await Promise.all([acceptInvite(partner2, crewCode), acceptInvite(crew, crew2Code)]);
    expect((await friendsOf(crew)).friends.length).toBeLessThanOrEqual(5);
  });
});
