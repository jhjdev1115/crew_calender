/**
 * 스키마 드리프트 검사.
 * 프로덕션 D1은 drizzle 마이그레이션으로 만들어지고, 앱은 런타임에 ensureDatabase()로 한 번 더 CREATE IF NOT EXISTS 한다.
 * 둘 중 하나만 고치면 "로컬에선 되는데 배포하면 컬럼이 없다" 버그가 생기므로 두 스키마를 비교한다.
 * 비교 대상: 프로덕션 경로(마이그레이션 → ensureDatabase) vs 새 DB 경로(ensureDatabase만).
 */
import { describe, expect, test, vi } from "vitest";
import { FakeD1 } from "../shims/d1";

type Column = { name: string; type: string; notnull: number; dflt_value: string | null; pk: number };

function describeSchema(db: FakeD1) {
  const tables = db
    .query<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle%' ORDER BY name",
    )
    .map((row) => row.name);
  const schema: Record<string, Record<string, string>> = {};
  for (const table of tables) {
    schema[table] = {};
    for (const column of db.query<Column>(`PRAGMA table_info("${table}")`)) {
      schema[table][column.name] = [
        column.type.toUpperCase(),
        // PK 컬럼은 작성 방식(NOT NULL 명시 여부)만 다를 수 있어서 NULL 여부를 비교하지 않음
        column.pk ? "PK" : column.notnull ? "NOT NULL" : "NULL",
      ]
        .filter(Boolean)
        .join(" ");
    }
  }
  const indexes = db
    .query<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .map((row) => row.name);
  return { schema, indexes };
}

async function withEnsure(db: FakeD1) {
  vi.resetModules();
  const shim = await import("../shims/cloudflare-workers");
  shim.env.DB = db;
  const { ensureDatabase } = await import("../../db");
  await ensureDatabase();
  return describeSchema(db);
}

describe("스키마: drizzle 마이그레이션 vs ensureDatabase()", () => {
  test("테이블·컬럼·NOT NULL·PK가 일치한다", async () => {
    const production = await withEnsure(new FakeD1({ migrations: true }));
    const fresh = await withEnsure(new FakeD1({ migrations: false }));
    expect(fresh.schema).toEqual(production.schema);
  });

  test("인덱스 이름이 일치한다", async () => {
    const production = await withEnsure(new FakeD1({ migrations: true }));
    const fresh = await withEnsure(new FakeD1({ migrations: false }));
    expect(fresh.indexes).toEqual(production.indexes);
  });
});
