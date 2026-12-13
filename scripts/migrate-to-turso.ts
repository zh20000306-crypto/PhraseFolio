/**
 * One-shot idempotent migration from local SQLite (./data/nativeflow-telemetry.db)
 * to remote Turso (libSQL).
 *
 * Usage:
 *   TURSO_DATABASE_URL="libsql://..." TURSO_AUTH_TOKEN="..." npx tsx scripts/migrate-to-turso.ts
 */
import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ensureMvpTables } from "../src/server/mvpDb.ts";
import { getDbClient, type SqlArg } from "../src/server/dbClient.ts";

dotenv.config();

const TABLES_TO_MIGRATE: Array<{ name: string; columns: string[] }> = [
  {
    name: "admin_settings",
    columns: ["key", "value", "updated_at"],
  },
  {
    name: "invite_codes",
    columns: ["code", "note", "max_uses", "used_count", "is_active", "created_at"],
  },
  {
    name: "users",
    columns: [
      "id",
      "email",
      "password_hash",
      "name",
      "avatar",
      "daily_goal",
      "streak",
      "last_active_date",
      "invite_code_used",
      "created_at",
    ],
  },
  {
    name: "user_cards",
    columns: [
      "id",
      "user_id",
      "expression",
      "card_json",
      "starred",
      "repetition",
      "interval_days",
      "ease_factor",
      "next_review_date",
      "last_reviewed_at",
      "review_history_json",
      "mastery_stage",
      "created_at",
      "updated_at",
    ],
  },
  {
    name: "sentence_attempts",
    columns: [
      "id",
      "user_id",
      "card_id",
      "mode",
      "prompt_scenario",
      "user_sentence",
      "score",
      "status",
      "is_grammatically_correct",
      "is_collocation_natural",
      "is_sentence_complete",
      "missing_parts_json",
      "feedback",
      "native_alternative",
      "alternative_analysis",
      "praise_points_json",
      "created_at",
    ],
  },
  {
    name: "global_expressions",
    columns: [
      "normalized_key",
      "prompt_version",
      "expression",
      "register",
      "payload_json",
      "hit_count",
      "created_at",
      "updated_at",
    ],
  },
  {
    name: "word_lookup_cache",
    columns: [
      "cache_key",
      "word_key",
      "payload_json",
      "hit_count",
      "created_at",
      "updated_at",
    ],
  },
  {
    name: "ai_quota_usage",
    columns: ["subject_key", "usage_date", "used_count", "updated_at"],
  },
];

async function main() {
  if (!process.env.TURSO_DATABASE_URL || !process.env.TURSO_AUTH_TOKEN) {
    console.error("Missing TURSO_DATABASE_URL or TURSO_AUTH_TOKEN environment variables.");
    process.exit(1);
  }

  const localPath = path.resolve(
    process.cwd(),
    process.env.LOCAL_SQLITE_PATH || path.join("data", "nativeflow-telemetry.db")
  );
  if (!fs.existsSync(localPath)) {
    console.error(`Local SQLite file not found at ${localPath}`);
    process.exit(1);
  }

  const remote = getDbClient();
  if (!remote.isRemoteTurso) {
    console.error("Remote Turso client was not initialized. Check TURSO_DATABASE_URL.");
    process.exit(1);
  }

  console.info("Ensuring remote Turso schema...");
  await ensureMvpTables();

  const localDb = new DatabaseSync(localPath, { readOnly: true });

  for (const table of TABLES_TO_MIGRATE) {
    const exists = localDb
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
      .get(table.name);
    if (!exists) continue;

    const colsSql = table.columns.join(", ");
    const placeholders = table.columns.map(() => "?").join(", ");
    const rows = localDb.prepare(`SELECT ${colsSql} FROM ${table.name}`).all() as Record<
      string,
      any
    >[];

    let inserted = 0;
    for (const row of rows) {
      const args: SqlArg[] = table.columns.map((c) => {
        const val = row[c];
        if (val === undefined || val === null) return null;
        if (typeof val === "bigint") return Number(val);
        return val;
      });
      const res = await remote.execute(
        `INSERT OR IGNORE INTO ${table.name} (${colsSql}) VALUES (${placeholders})`,
        args
      );
      inserted += res.changes;
    }

    console.info(`[${table.name}] local=${rows.length}, migrated=${inserted}`);
  }

  console.info("Migration to Turso completed.");
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
