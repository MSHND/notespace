"use strict";

const { createRecoveryProofVerifier } = require("./pocket-sync-recovery-proof-verifier.js");

const LOCAL_CONFIG_FIELDS = Object.freeze(["environment", "readFile"]);
const PRODUCTION_CONFIG_FIELDS = Object.freeze(["environment"]);

function configError() {
  const error = new Error("Pocket Sync local configuration is invalid.");
  error.code = "sync-server-config-invalid";
  return error;
}

function isObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function exactObject(value, fields) {
  if (!isObject(value) || Object.keys(value).length !== fields.length
      || fields.some((field) => !Object.prototype.hasOwnProperty.call(value, field))) {
    throw configError();
  }
  return value;
}

function required(environment, name) {
  const value = environment[name];
  if (typeof value !== "string" || value.length < 1 || value !== value.trim()) throw configError();
  return value;
}

function optional(environment, name, fallback) {
  const value = environment[name];
  if (value === undefined) return fallback;
  if (typeof value !== "string" || value.length < 1 || value !== value.trim()) throw configError();
  return value;
}

function localPort(value) {
  if (!/^[1-9][0-9]{0,4}$/.test(value)) throw configError();
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port > 65535) throw configError();
  return port;
}

function productionAlphaAccessSecret(environment) {
  const value = required(environment, "POCKET_ALPHA_ACCESS_SECRET");
  const length = Buffer.byteLength(value, "utf8");
  if (length < 32 || length > 512) throw configError();
  return value;
}

function trustedOriginAndRpId(origin, rpId) {
  let parsed;
  try { parsed = new URL(origin); } catch (_error) { throw configError(); }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.pathname !== "/"
      || parsed.search || parsed.hash || parsed.origin !== origin || parsed.hostname !== rpId) {
    throw configError();
  }
}

function serviceRoot(value) {
  if (typeof value !== "string" || value.length < 2 || value !== value.trim()
      || !value.startsWith("/") || value.startsWith("//") || value.includes("//")
      || /[:?#\\@%]/.test(value)) throw configError();
  const normalised = value.endsWith("/") ? value.slice(0, -1) : value;
  if (normalised.length < 2
      || normalised.split("/").some((segment, index) => index > 0 && ["", ".", ".."].includes(segment))) {
    throw configError();
  }
  return normalised;
}

function createUnavailableRecoveryProofVerifier() {
  const verifier = {
    async verifyRecoveryProof() {
      const error = new Error("Pocket Sync recovery proof is unavailable.");
      error.code = "recovery-proof-unavailable";
      throw error;
    },
  };
  Object.defineProperty(verifier, "assertSupported", {
    enumerable: false,
    value: async function assertSupported() { return Object.freeze({ supported: true }); },
  });
  return Object.freeze(verifier);
}

function createApplicationConfig(environment, rpNameFallback) {
  if (!isObject(environment)) throw configError();
  const trustedOrigin = required(environment, "POCKET_SYNC_TRUSTED_ORIGIN");
  const rpId = required(environment, "POCKET_SYNC_RP_ID");
  trustedOriginAndRpId(trustedOrigin, rpId);
  return Object.freeze({
    trustedOrigin,
    rpId,
    rpName: optional(environment, "POCKET_SYNC_RP_NAME", rpNameFallback),
    serviceRoot: serviceRoot(optional(environment, "POCKET_SYNC_SERVICE_ROOT", "/pocket-sync/v1")),
    postgres: Object.freeze({ connectionString: required(environment, "POCKET_SYNC_DATABASE_URL") }),
    credentialAlgorithms: Object.freeze([-7, -257]),
    ceremonyLifetimeMs: 300000,
    sessionLifetimeMs: 2592000000,
    recoveryProofVerifier: createRecoveryProofVerifier(),
  });
}

function readTlsMaterial(input, environment) {
  const certFile = required(environment, "POCKET_SYNC_TLS_CERT_FILE");
  const keyFile = required(environment, "POCKET_SYNC_TLS_KEY_FILE");
  let cert;
  let key;
  try {
    cert = input.readFile(certFile);
    key = input.readFile(keyFile);
  } catch (_error) {
    throw configError();
  }
  if (!(cert instanceof Uint8Array) || !(key instanceof Uint8Array) || cert.byteLength < 1 || key.byteLength < 1) {
    throw configError();
  }
  return Object.freeze({ cert: new Uint8Array(cert), key: new Uint8Array(key) });
}

function createLocalServerConfig(input) {
  exactObject(input, LOCAL_CONFIG_FIELDS);
  if (!isObject(input.environment) || typeof input.readFile !== "function") throw configError();
  const runtime = createApplicationConfig(input.environment, "Pocket local Sync");
  return Object.freeze({
    runtime,
    application: runtime,
    tls: readTlsMaterial(input, input.environment),
    listen: Object.freeze({ host: "127.0.0.1", port: localPort(optional(input.environment, "POCKET_SYNC_PORT", "8443")) }),
  });
}

// Hosted fictional mode is explicit, bounded, isolated, and off by default.
// The gate credential is issued exclusively to the approved fictional witness.
// No live Project Documents credentials are permitted in this process.
function hostedFictionalConfig(environment, runtime) {
  if (environment.POCKET_WE01_HOSTED_FICTIONAL === undefined) {
    if (Object.keys(environment).some(k=>k.startsWith("POCKET_WE01_HOSTED_"))
        || /^https:\/\/pocket-we01-fictional(?:-[a-z0-9]+)?\.onrender\.com$/.test(environment.RENDER_EXTERNAL_URL||"")
        || /^pocket-we01-fictional(?:-[a-z0-9]+)?\.onrender\.com$/.test(runtime.rpId)) throw configError();
    return null;
  }
  if (environment.POCKET_WE01_HOSTED_FICTIONAL !== "1"
      || Object.keys(environment).some(k=>k.startsWith("POCKET_PROJECT_DOCS_"))) throw configError();
  const origin = runtime.trustedOrigin;
  const host = runtime.rpId;
  const db = new URL(runtime.postgres.connectionString);
  // Expected name is independently bound by the deployment operator to the
  // authenticated new database creation/readback receipt, never to this URL alone.
  const dbName = required(environment, "POCKET_WE01_HOSTED_DB_NAME");
  const policyId = required(environment, "POCKET_WE01_HOSTED_POLICY_ID");
  const expiresAt = required(environment, "POCKET_WE01_HOSTED_EXPIRES_AT");
  const hostedOwnerAccountId = required(environment, "POCKET_WE01_HOSTED_OWNER_ACCOUNT_ID");
  const commit = required(environment, "RENDER_GIT_COMMIT");
  if (!/^pocket-we01-fictional(?:-[a-z0-9]+)?\.onrender\.com$/.test(host)
      || origin !== "https://" + host
      || required(environment, "RENDER_EXTERNAL_URL") !== origin
      || !/^dpg-[a-z0-9]+-a$/.test(db.hostname) || db.hostname === "dpg-da4nb8jtqb8s738ckppg-a"
      || db.hostname !== required(environment,"POCKET_WE01_HOSTED_DB_HOST")
      || !["postgres:","postgresql:"].includes(db.protocol) || !/^[a-z_][a-z0-9_]{0,62}$/.test(dbName)
      || db.pathname !== "/" + dbName
      || db.username !== "pocket_we01_hosted_user" || !db.password || db.search || db.hash
      || !/^we01-hosted-[a-f0-9-]{36}$/.test(policyId)
      || !/^[A-Za-z0-9_-]{43}$/.test(hostedOwnerAccountId)
      || !Number.isFinite(Date.parse(expiresAt)) || new Date(expiresAt).toISOString() !== expiresAt
      || Date.parse(expiresAt) <= Date.now() || Date.parse(expiresAt) > Date.now()+2*3600000
      || !/^[a-f0-9]{40}$/.test(commit)) throw configError();
  return Object.freeze({host,commit,expiresAt,policy:Object.freeze({
    schema:"pocket.working-edition.fictional-owner.v1",policyId,expiresAt,hostedOwnerAccountId,
  })});
}

function createProductionServerConfig(input) {
  exactObject(input, PRODUCTION_CONFIG_FIELDS);
  if (!isObject(input.environment)) throw configError();
  const environment = input.environment;
  const baseRuntime = createApplicationConfig(environment, "Pocket");
  const hostedFictional = hostedFictionalConfig(environment, baseRuntime);
  const runtime = hostedFictional ? Object.freeze({...baseRuntime, workingEditionPolicy: hostedFictional.policy}) : baseRuntime;
  return Object.freeze({
    runtime,
    application: runtime,
    ...(hostedFictional ? {hostedFictional} : {}),
    productionShell: Object.freeze({ alphaAccessSecret: productionAlphaAccessSecret(environment) }),
    listen: Object.freeze({ host: "0.0.0.0", port: localPort(required(environment, "PORT")) }),
  });
}

function readDatabaseConnection(input) {
  if (!isObject(input) || Object.keys(input).length !== 1 || !Object.hasOwn(input, "environment")
      || !isObject(input.environment)) {
    throw configError();
  }
  return required(input.environment, "POCKET_SYNC_DATABASE_URL");
}

module.exports = Object.freeze({
  createLocalServerConfig,
  createProductionServerConfig,
  createUnavailableRecoveryProofVerifier,
  readDatabaseConnection,
});
