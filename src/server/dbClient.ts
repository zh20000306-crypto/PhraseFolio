import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createClient, type Client, type InValue, type Transaction } from "@libsql/client/http";

export type SqlArg = string | number | null | Uint8Array;
export type SqlRow = Record<string, any>;

export interface ExecuteResult {
  changes: number;
}

export interface DbExecutor {
  queryAll<T = SqlRow>(sql: string, args?: SqlArg[]): Promise<T[]>;
  queryGet<T = SqlRow>(sql: string, args?: SqlArg[]): Promise<T | undefined>;
  execute(sql: string, args?: SqlArg[]): Promise<ExecuteResult>;
}

export interface DbClient extends DbExecutor {
  readonly isRemoteTurso: boolean;
  readonly driverName: "turso-http" | "local-sqlite";
  executeMultiple(sqlScript: string): Promise<void>;
  transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T>;
  ping(): Promise<boolean>;
}

function stripOuterQuotesAndWhitespace(value: string): string {
  let out = value.trim();
  while (
    (out.startsWith('"') && out.endsWith('"') && out.length >= 2) ||
    (out.startsWith("'") && out.endsWith("'") && out.length >= 2)
  ) {
    out = out.slice(1, -1).trim();
  }
  return out;
}

function normalizeTursoHttpUrl(rawUrl: string): string {
  let cleaned = stripOuterQuotesAndWhitespace(rawUrl);
  if (/^TURSO_DATABASE_URL\s*=/i.test(cleaned)) {
    cleaned = stripOuterQuotesAndWhitespace(cleaned.replace(/^TURSO_DATABASE_URL\s*=/i, ""));
  }
  if (cleaned.startsWith("libsql://")) {
    cleaned = `https://${cleaned.slice("libsql://".length)}`;
  } else if (cleaned.startsWith("wss://")) {
    cleaned = `https://${cleaned.slice("wss://".length)}`;
  } else if (cleaned.startsWith("ws://")) {
    cleaned = `http://${cleaned.slice("ws://".length)}`;
  }
  return cleaned.replace(/\/+$/, "");
}

function normalizeTursoAuthToken(rawToken?: string): string | undefined {
  if (!rawToken) return undefined;
  let cleaned = stripOuterQuotesAndWhitespace(rawToken);
  if (/^TURSO_AUTH_TOKEN\s*=/i.test(cleaned)) {
    cleaned = stripOuterQuotesAndWhitespace(cleaned.replace(/^TURSO_AUTH_TOKEN\s*=/i, ""));
  }
  if (/^Bearer\s+/i.test(cleaned)) {
    cleaned = stripOuterQuotesAndWhitespace(cleaned.replace(/^Bearer\s+/i, ""));
  }
  // Remove any accidental line breaks introduced when copying long JWTs
  cleaned = cleaned.replace(/[\r\n\s]+/g, "");
  return cleaned.length > 0 ? cleaned : undefined;
}

function splitSqlStatements(sqlScript: string): string[] {
  return sqlScript
    .split(";")
    .map((stmt) => stmt.trim())
    .filter((stmt) => stmt.length > 0);
}

function toLibsqlArgs(args?: SqlArg[]): InValue[] {
  if (!args || args.length === 0) return [];
  return args.map((v) => (v === undefined ? null : v));
}

function toPlainRow<T = SqlRow>(row: Record<string, any>): T {
  const out: Record<string, any> = {};
  for (const key of Object.keys(row)) {
    const val = row[key];
    out[key] = typeof val === "bigint" ? Number(val) : val;
  }
  return out as T;
}

function createTursoDbClient(rawUrl: string, authToken?: string): DbClient {
  const httpUrl = normalizeTursoHttpUrl(rawUrl);
  const cleanToken = normalizeTursoAuthToken(authToken);

  try {
    const parsed = new URL(httpUrl);
    const looksLikeJwt = Boolean(cleanToken && cleanToken.split(".").length === 3);
    console.info(
      `[DB] Turso target host=${parsed.host} path=${parsed.pathname || "/"} tokenPresent=${Boolean(cleanToken)} tokenLooksLikeJwt=${looksLikeJwt}`
    );
    if (parsed.host === "app.turso.tech" || parsed.host === "turso.tech") {
      console.error(
        "[DB] TURSO_DATABASE_URL points to the Turso web dashboard instead of the database URL (expected libsql://<db>-<org>.turso.io)."
      );
    }
    if (!cleanToken) {
      console.error(
        "[DB] TURSO_AUTH_TOKEN is missing! Turso databases require a Database Auth Token (Read & Write JWT)."
      );
    }
  } catch {
    console.error(
      "[DB] TURSO_DATABASE_URL is not a valid URL! Expected format: libsql://<db>-<org>.turso.io"
    );
  }

  const client: Client = createClient({
    url: httpUrl,
    authToken: cleanToken,
  });

  const wrapExecutor = (runner: Client | Transaction): DbExecutor => ({
    async queryAll<T = SqlRow>(sql: string, args?: SqlArg[]): Promise<T[]> {
      const rs = await runner.execute({ sql, args: toLibsqlArgs(args) });
      return rs.rows.map((r) => toPlainRow<T>(r as unknown as Record<string, any>));
    },
    async queryGet<T = SqlRow>(sql: string, args?: SqlArg[]): Promise<T | undefined> {
      const rs = await runner.execute({ sql, args: toLibsqlArgs(args) });
      const first = rs.rows[0];
      return first ? toPlainRow<T>(first as unknown as Record<string, any>) : undefined;
    },
    async execute(sql: string, args?: SqlArg[]): Promise<ExecuteResult> {
      const rs = await runner.execute({ sql, args: toLibsqlArgs(args) });
      return { changes: Number(rs.rowsAffected || 0) };
    },
  });

  const base = wrapExecutor(client);

  return {
    ...base,
    isRemoteTurso: true,
    driverName: "turso-http",
    async executeMultiple(sqlScript: string): Promise<void> {
      const statements = splitSqlStatements(sqlScript);
      for (const sql of statements) {
        await client.execute(sql);
      }
    },
    async transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      const tx = await client.transaction("write");
      try {
        const result = await fn(wrapExecutor(tx));
        await tx.commit();
        return result;
      } catch (err) {
        try {
          await tx.rollback();
        } catch {
          // ignore rollback error after failed write
        }
        throw err;
      } finally {
        tx.close();
      }
    },
    async ping(): Promise<boolean> {
      const row = await base.queryGet<{ ok?: number }>("SELECT 1 AS ok");
      return Number(row?.ok) === 1;
    },
  };
}

function createLocalSqliteClient(): DbClient {
  const configuredPath = (process.env.LOCAL_SQLITE_PATH || "").trim();
  const dbPath = configuredPath
    ? path.resolve(process.cwd(), configuredPath)
    : path.resolve(process.cwd(), "data", "nativeflow-telemetry.db");

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 5000;");

  const executor: DbExecutor = {
    async queryAll<T = SqlRow>(sql: string, args?: SqlArg[]): Promise<T[]> {
      const stmt = db.prepare(sql);
      const rows = (args && args.length > 0 ? stmt.all(...args) : stmt.all()) as Record<
        string,
        any
      >[];
      return rows.map((r) => toPlainRow<T>(r));
    },
    async queryGet<T = SqlRow>(sql: string, args?: SqlArg[]): Promise<T | undefined> {
      const stmt = db.prepare(sql);
      const row = (args && args.length > 0 ? stmt.get(...args) : stmt.get()) as
        | Record<string, any>
        | undefined;
      return row ? toPlainRow<T>(row) : undefined;
    },
    async execute(sql: string, args?: SqlArg[]): Promise<ExecuteResult> {
      const stmt = db.prepare(sql);
      const res = args && args.length > 0 ? stmt.run(...args) : stmt.run();
      return { changes: Number(res.changes || 0) };
    },
  };

  return {
    ...executor,
    isRemoteTurso: false,
    driverName: "local-sqlite",
    async executeMultiple(sqlScript: string): Promise<void> {
      db.exec(sqlScript);
    },
    async transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn(executor);
        db.exec("COMMIT");
        return result;
      } catch (err) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // ignore rollback error
        }
        throw err;
      }
    },
    async ping(): Promise<boolean> {
      const row = await executor.queryGet<{ ok?: number }>("SELECT 1 AS ok");
      return Number(row?.ok) === 1;
    },
  };
}

let cachedClient: DbClient | null = null;

export function getDbClient(): DbClient {
  if (cachedClient) return cachedClient;

  const tursoUrl = (process.env.TURSO_DATABASE_URL || "").trim();
  const tursoToken = (process.env.TURSO_AUTH_TOKEN || "").trim();

  if (tursoUrl) {
    cachedClient = createTursoDbClient(tursoUrl, tursoToken);
    console.info("[DB] Connected using Turso libSQL HTTP driver");
  } else {
    cachedClient = createLocalSqliteClient();
    console.info("[DB] Connected using local Node SQLite driver");
  }

  return cachedClient;
}
