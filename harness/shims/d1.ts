/**
 * Cloudflare D1 API를 node:sqlite(Node 22.13+ 내장)로 흉내 내는 테스트용 어댑터.
 *
 * 실제 D1과 맞춘 동작:
 *  - PRAGMA foreign_keys = ON (D1은 외래키를 항상 강제함)
 *  - batch()는 하나의 트랜잭션 (중간에 실패하면 전부 롤백)
 *  - bind(undefined)는 D1처럼 에러 (D1_TYPE_ERROR)
 *  - boolean은 0/1로 저장
 *  - 모든 호출은 비동기로 한 틱 양보 → 동시 요청이 실제처럼 서로 끼어듦(경쟁 상태 재현용)
 */
import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

type Row = Record<string, unknown>;

type Meta = {
  changes: number;
  last_row_id: number;
  duration: number;
  [key: string]: unknown;
};

type Result<T> = { results: T[]; success: true; meta: Meta };

const yieldTick = () => new Promise<void>((resolve) => setImmediate(resolve));

function toSqlValue(value: unknown, sql: string): SQLInputValue {
  if (value === undefined)
    throw new Error(
      `D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined' — SQL: ${sql.trim().slice(0, 80)}`,
    );
  if (value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number" || typeof value === "string" || typeof value === "bigint")
    return value;
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  throw new Error(`D1_TYPE_ERROR: Type '${typeof value}' not supported — SQL: ${sql.trim().slice(0, 80)}`);
}

function returnsRows(sql: string) {
  return /^\s*(SELECT|WITH|PRAGMA|VALUES)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);
}

export class FakeD1Statement {
  constructor(
    private readonly owner: FakeD1,
    readonly sql: string,
    private readonly params: SQLInputValue[] = [],
  ) {}

  bind(...values: unknown[]) {
    return new FakeD1Statement(
      this.owner,
      this.sql,
      values.map((value) => toSqlValue(value, this.sql)),
    );
  }

  /** 동기 실행 — batch 내부와 공개 메서드가 공유 */
  execute<T = Row>(): Result<T> {
    const statement = this.owner.sqlite.prepare(this.sql);
    if (returnsRows(this.sql)) {
      const results = statement.all(...this.params) as T[];
      return {
        results: results.map((row) => ({ ...(row as object) }) as T),
        success: true,
        meta: { changes: 0, last_row_id: 0, duration: 0 },
      };
    }
    const info = statement.run(...this.params);
    return {
      results: [],
      success: true,
      meta: {
        changes: Number(info.changes),
        last_row_id: Number(info.lastInsertRowid),
        duration: 0,
      },
    };
  }

  async first<T = Row>(column?: string): Promise<T | null> {
    await yieldTick();
    const row = (this.execute<Row>().results[0] ?? null) as Row | null;
    if (!row) return null;
    if (column) return (row[column] ?? null) as T;
    return row as T;
  }

  async all<T = Row>() {
    await yieldTick();
    return this.execute<T>();
  }

  async run<T = Row>() {
    await yieldTick();
    return this.execute<T>();
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    await yieldTick();
    return this.execute<Row>().results.map((row) => Object.values(row) as T);
  }
}

export class FakeD1 {
  readonly sqlite: DatabaseSync;

  constructor(options: { migrations?: boolean } = {}) {
    this.sqlite = new DatabaseSync(":memory:");
    this.sqlite.exec("PRAGMA foreign_keys = ON");
    if (options.migrations !== false) this.applyDrizzleMigrations();
  }

  prepare(sql: string) {
    return new FakeD1Statement(this, sql);
  }

  async batch<T = Row>(statements: FakeD1Statement[]) {
    await yieldTick();
    this.sqlite.exec("BEGIN");
    try {
      const results = statements.map((statement) => statement.execute<T>());
      this.sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  async exec(sql: string) {
    await yieldTick();
    this.sqlite.exec(sql);
    return { count: 1, duration: 0 };
  }

  async dump(): Promise<ArrayBuffer> {
    throw new Error("dump()는 테스트 어댑터에서 지원하지 않아요.");
  }

  /** 프로덕션과 같은 순서로 drizzle/*.sql 마이그레이션 적용 */
  applyDrizzleMigrations() {
    const base = new URL("../../drizzle/", import.meta.url);
    const journal = JSON.parse(readFileSync(new URL("meta/_journal.json", base), "utf8")) as {
      entries: { idx: number; tag: string }[];
    };
    for (const entry of [...journal.entries].sort((a, b) => a.idx - b.idx)) {
      const sql = readFileSync(new URL(`${entry.tag}.sql`, base), "utf8");
      for (const part of sql.split("--> statement-breakpoint")) {
        if (part.trim()) this.sqlite.exec(part);
      }
    }
  }

  /** 스키마는 두고 모든 행만 비움 (테스트 간 격리용) */
  clearAllRows() {
    const tables = this.sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle%'",
      )
      .all() as { name: string }[];
    this.sqlite.exec("PRAGMA foreign_keys = OFF");
    for (const { name } of tables) this.sqlite.exec(`DELETE FROM "${name}"`);
    this.sqlite.exec("PRAGMA foreign_keys = ON");
  }

  /** 테스트에서 직접 확인용 동기 쿼리 */
  query<T = Row>(sql: string, ...params: unknown[]): T[] {
    return this.prepare(sql)
      .bind(...params)
      .execute<T>().results;
  }
}
