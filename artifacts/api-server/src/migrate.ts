import "dotenv/config";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pool } from "@workspace/db";
import { logger } from "./lib/logger";

async function migrate() {
  const schemaPath = path.resolve(process.cwd(), "../../schema.sql");
  const schema = await readFile(schemaPath, "utf8");
  await pool.query(schema);
  logger.info("PostgreSQL schema is ready");
  await pool.end();
}

migrate().catch(async (error: unknown) => {
  logger.error({ err: error }, "Database migration failed");
  await pool.end();
  process.exitCode = 1;
});
