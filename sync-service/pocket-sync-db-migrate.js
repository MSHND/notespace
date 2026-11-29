"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");
const { readDatabaseConnection, createProductionServerConfig } = require("./pocket-sync-server-config.js");
const { verifyPocketSyncSchema, safeSchemaComponent } = require("./pocket-sync-postgres-schema.js");
const {
  verifyPocketProjectDocumentsSchema,
  safeProjectDocumentsSchemaComponent,
} = require("./pocket-project-documents-postgres-schema.js");

const MIGRATION_PATHS = Object.freeze([
  path.join(__dirname, "migrations", "001-pocket-sync-store.sql"),
  path.join(__dirname, "migrations", ["002", "pocket", "sync", "object", "head", "store.sql"].join("-")),
  path.join(__dirname, "migrations", ["003", "pocket", "sync", "persistence", "authority.sql"].join("-")),
  path.join(__dirname, "migrations", ["004", "pocket", "project", "documents.sql"].join("-")),
]);
const MIGRATION_STAGES = Object.freeze([
  "configuration", "migration-file", "migration-apply", "schema-verify", "project-documents-schema-verify", "unknown",
]);

function migrationError(stage = "unknown", component = "unknown") {
  const error = new Error("Pocket Sync migration failed.");
  error.code = "sync-server-migration-failed";
  const safe = MIGRATION_STAGES.includes(stage) ? stage : "unknown";
  Object.defineProperty(error, "stage", {
    enumerable: false,
    value: safe,
  });
  if (safe === "schema-verify") Object.defineProperty(error, "component", {
    enumerable: false,
    value: safeSchemaComponent({ component }),
  });
  if (safe === "project-documents-schema-verify") Object.defineProperty(error, "component", {
    enumerable: false,
    value: safeProjectDocumentsSchemaComponent({ component }),
  });
  return error;
}

function safeStage(error) {
  try { return MIGRATION_STAGES.includes(error?.stage) ? error.stage : "unknown"; }
  catch (_error) { return "unknown"; }
}

function migrationDiagnostic(error) {
  const stage = safeStage(error);
  const component = stage === "schema-verify" ? `/${safeSchemaComponent(error)}`
    : (stage === "project-documents-schema-verify" ? `/${safeProjectDocumentsSchemaComponent(error)}` : "");
  return `Pocket Sync migration failed: ${stage}${component}\n`;
}

async function applyLocalMigration(connectionString, hostedFictional = false) {
  if (typeof connectionString !== "string" || connectionString.length < 1
      || connectionString !== connectionString.trim()) {
    throw migrationError("configuration");
  }
  let migrations;
  try {
    migrations = (hostedFictional ? MIGRATION_PATHS.slice(0,3) : MIGRATION_PATHS)
      .map((migrationPath) => fs.readFileSync(migrationPath, "utf8"));
  } catch (_error) { throw migrationError("migration-file"); }
  if (migrations.some((sql) => typeof sql !== "string" || sql.length < 1)) {
    throw migrationError("migration-file");
  }
  let pool;
  try {
    pool = new Pool({ connectionString });
    if (!pool || typeof pool.query !== "function" || typeof pool.end !== "function") throw migrationError("migration-apply");
  } catch (_error) {
    throw migrationError("migration-apply");
  }
  try {
    try {
      for (const sql of migrations) await pool.query(sql);
    } catch (_error) {
      throw migrationError("migration-apply");
    }
    try {
      await verifyPocketSyncSchema(pool);
    } catch (error) {
      throw migrationError("schema-verify", safeSchemaComponent(error));
    }
    try {
      if (!hostedFictional) await verifyPocketProjectDocumentsSchema(pool);
    } catch (error) {
      throw migrationError("project-documents-schema-verify", safeProjectDocumentsSchemaComponent(error));
    }
  } finally {
    try { await pool.end(); } catch (_error) {}
  }
}

async function runMigration() {
  let connectionString;
  let hostedFictional = false;
  try {
    if (Object.keys(process.env).some(k=>k.startsWith("POCKET_WE01_HOSTED_"))
        || /^https:\/\/pocket-we01-fictional(?:-[a-z0-9]+)?\.onrender\.com$/.test(process.env.RENDER_EXTERNAL_URL||"")
        || /^pocket-we01-fictional(?:-[a-z0-9]+)?\.onrender\.com$/.test(process.env.POCKET_SYNC_RP_ID||"")) {
      const config = createProductionServerConfig({environment:process.env});
      if (!config.hostedFictional) throw migrationError("configuration");
      hostedFictional = true;
      connectionString = config.runtime.postgres.connectionString;
    } else connectionString = readDatabaseConnection({ environment: process.env });
  }
  catch (_error) { throw migrationError("configuration"); }
  try { await applyLocalMigration(connectionString, hostedFictional); }
  catch (error) {
    const stage = safeStage(error);
    throw migrationError(stage, stage === "schema-verify" ? safeSchemaComponent(error)
      : (stage === "project-documents-schema-verify" ? safeProjectDocumentsSchemaComponent(error) : "unknown"));
  }
}

if (require.main === module) {
  runMigration().catch((error) => {
    process.stderr.write(migrationDiagnostic(error));
    process.exitCode = 1;
  });
}

module.exports = Object.freeze({ applyLocalMigration, migrationDiagnostic, runMigration });
