"use strict";

const { settleHeadOperationInTransaction } = require("./pocket-sync-object-head-postgres-store.js");
const HEAD_OPERATION_KIND = "pocket.sync.starling-head-operation";
const legacyOperationOnly = " AND (record->>'kind') IS DISTINCT FROM 'pocket.sync.starling-head-operation'";

const COLLECTIONS = Object.freeze([
  "accounts",
  "credentials",
  "sessions",
  "ceremonies",
  "pockets",
  "operations",
  "keySets",
  "envelopes",
  "recoveryLocators",
  "recoveryCeremonies",
  "keyOperations",
  "persistenceAuthorities",
]);

const TABLE = "public.pocket_sync_records";
const SQL = Object.freeze({
  beginReadOnly: "BEGIN READ ONLY",
  beginReadWrite: "BEGIN",
  commit: "COMMIT",
  rollback: "ROLLBACK",
  get: `SELECT store_version, record FROM ${TABLE} WHERE collection = $1 AND record_key = $2`,
  insert: `INSERT INTO ${TABLE} (collection, record_key, store_version, record) VALUES ($1, $2, $3, $4::jsonb)`,
  replace: `UPDATE ${TABLE} SET store_version = $4, record = $5::jsonb WHERE collection = $1 AND record_key = $2 AND store_version = $3`,
  remove: `DELETE FROM ${TABLE} WHERE collection = $1 AND record_key = $2 AND store_version = $3`,
  selectExpiredCandidates: `SELECT collection, record_key, store_version, record FROM ${TABLE}
    WHERE collection = ANY($1::text[])
      AND jsonb_typeof(record) = 'object'
      AND jsonb_typeof(record->'expiresAt') = 'string'
      AND record->>'expiresAt' <= $2
    ORDER BY collection ASC, record_key ASC
    LIMIT $3
    FOR UPDATE`,
  authorityLock: "SELECT pg_advisory_lock(hashtextextended($1::text, 166)) AS locked",
  authorityUnlock: "SELECT pg_advisory_unlock(hashtextextended($1::text, 166)) AS unlocked",
});

function isObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isReference(value) {
  return !!value && (typeof value === "object" || typeof value === "function");
}

function storeError(code) {
  const error = new Error(`Pocket Sync PostgreSQL store ${code}.`);
  error.code = code;
  return error;
}

function validateCollection(collection) {
  if (!COLLECTIONS.includes(collection)) throw storeError("store-collection-invalid");
  return collection;
}

function validateKey(key) {
  if (typeof key !== "string" || key.length < 1) throw storeError("store-key-invalid");
  return key;
}

function validateStoreVersion(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw storeError("store-version-invalid");
  return value;
}

function validateRetentionCollections(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > COLLECTIONS.length
      || new Set(value).size !== value.length) throw storeError("store-retention-invalid");
  value.forEach(validateCollection);
  return value.slice();
}

function validateRetentionCutoff(value) {
  if (typeof value !== "string" || value.length > 80) throw storeError("store-retention-invalid");
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds) || new Date(milliseconds).toISOString() !== value) throw storeError("store-retention-invalid");
  return value;
}

function validateRetentionLimit(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 100) throw storeError("store-retention-invalid");
  return value;
}

function readRetentionCandidate(row) {
  if (!isObject(row) || !COLLECTIONS.includes(row.collection) || typeof row.record_key !== "string" || row.record_key.length < 1
      || !Object.prototype.hasOwnProperty.call(row, "store_version") || !Object.prototype.hasOwnProperty.call(row, "record")) throw storeError("store-state-invalid");
  const record = readStoredRecord({ store_version: row.store_version, record: row.record });
  return Object.freeze({ collection: row.collection, key: row.record_key, storeVersion: record.storeVersion, record });
}

function validateJson(value, seen) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw storeError("store-record-invalid");
    return;
  }
  if (!value || typeof value !== "object" || seen.has(value)) throw storeError("store-record-invalid");
  if (Array.isArray(value)) {
    seen.add(value);
    value.forEach((item) => validateJson(item, seen));
    seen.delete(value);
    return;
  }
  if (!isObject(value)) throw storeError("store-record-invalid");
  seen.add(value);
  Object.keys(value).forEach((key) => validateJson(value[key], seen));
  seen.delete(value);
}

function serialiseRecord(record) {
  if (!isObject(record)) throw storeError("store-record-invalid");
  validateStoreVersion(record.storeVersion);
  validateJson(record, new Set());
  let json;
  try {
    json = JSON.stringify(record);
  } catch (_error) {
    throw storeError("store-record-invalid");
  }
  if (typeof json !== "string") throw storeError("store-record-invalid");
  try {
    const copy = JSON.parse(json);
    if (!isObject(copy) || copy.storeVersion !== record.storeVersion) throw storeError("store-record-invalid");
    return { json, record: copy };
  } catch (error) {
    if (error && error.code === "store-record-invalid") throw error;
    throw storeError("store-record-invalid");
  }
}

function parseStoreVersion(value) {
  if (Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^[1-9][0-9]*$/.test(value)) {
    const number = Number(value);
    if (Number.isSafeInteger(number) && String(number) === value) return number;
  }
  throw storeError("store-state-invalid");
}

function readStoredRecord(row) {
  if (!isObject(row) || !isObject(row.record)) throw storeError("store-state-invalid");
  const version = parseStoreVersion(row.store_version);
  let serialised;
  try {
    serialised = serialiseRecord(row.record);
  } catch (_error) {
    throw storeError("store-state-invalid");
  }
  if (serialised.record.storeVersion !== version) throw storeError("store-state-invalid");
  return serialised.record;
}

function databaseError(error) {
  if (error && error.code === "23505") return storeError("store-duplicate");
  return storeError("store-storage-failed");
}

function validatePool(options) {
  if (!isObject(options)
      || Object.keys(options).length !== 1
      || Object.keys(options)[0] !== "pool"
      || !isReference(options.pool)
      || typeof options.pool.connect !== "function") {
    throw storeError("store-options-invalid");
  }
  return options.pool;
}

function createPostgresStore(options) {
  const pool = validatePool(options);

  async function transact(mode, callback) {
    if (!['readonly', 'readwrite'].includes(mode) || typeof callback !== "function") {
      throw storeError("store-transaction-invalid");
    }

    let client;
    let began = false;
    let committed = false;
    let completed = false;
    let primaryError = null;
    const operations = new Set();
    let headSettlementStarted = false;
    let headSettlementFailed = false;
    let genericOperationWriteStarted = false;

    function guardGenericOperationWrite(collection) {
      const safeCollection = validateCollection(collection);
      if (safeCollection === "operations") {
        // Synchronous admission before starting any SQL. This works in both
        // call orders, including unawaited/observed-and-caught calls.
        genericOperationWriteStarted = true;
        if (headSettlementStarted) {
          headSettlementFailed = true;
          throw storeError("store-transaction-invalid");
        }
      }
      return safeCollection;
    }

    function rejectReservedOperationKind(collection, value) {
      if (collection === "operations" && value.record.kind === HEAD_OPERATION_KIND)
        throw storeError("store-record-invalid");
    }

    function assertActive() {
      if (completed) throw storeError("store-transaction-expired");
    }

    async function query(sql, values) {
      try {
        const result = await client.query(sql, values);
        if (!isReference(result)
            || !Array.isArray(result.rows)
            || (result.rowCount !== null && !Number.isSafeInteger(result.rowCount))) {
          throw storeError("store-storage-failed");
        }
        return result;
      } catch (error) {
        if (error && error.code === "store-storage-failed") throw error;
        throw databaseError(error);
      }
    }

    function track(operation) {
      const pending = Promise.resolve(operation);
      const tracked = { pending, observed: false };
      operations.add(tracked);
      // Observe rejection now, but retain every started operation until finalisation.
      pending.catch(() => {});
      function observe() {
        tracked.observed = true;
      }
      return Object.freeze({
        then(onFulfilled, onRejected) {
          observe();
          return pending.then(onFulfilled, onRejected);
        },
        catch(onRejected) {
          observe();
          return pending.catch(onRejected);
        },
        finally(onFinally) {
          observe();
          return pending.finally(onFinally);
        },
      });
    }

    function start(factory) {
      let operation;
      try { operation = factory(); }
      catch (error) { operation = Promise.reject(error); }
      return track(operation);
    }

    async function settleOperations() {
      // A transaction callback may accidentally omit await.  Do not commit until
      // every façade operation it started has settled successfully.
      await Promise.all([...operations].map((operation) => operation.observed
        ? operation.pending.catch(() => {}) : operation.pending));
    }

    const transaction = {
      get(collection, key) {
        return start(() => {
          assertActive();
          return query(SQL.get, [validateCollection(collection), validateKey(key)]).then((result) => {
          if (result.rowCount === 0) return null;
          if (result.rowCount !== 1 || result.rows.length !== 1) throw storeError("store-state-invalid");
          return readStoredRecord(result.rows[0]);
          });
        });
      },
      insert(collection, key, record) {
        return start(() => {
          assertActive();
          if (mode !== "readwrite") throw storeError("store-readonly-write");
          const safeCollection = guardGenericOperationWrite(collection);
          const value = serialiseRecord(record);
          rejectReservedOperationKind(safeCollection, value);
          return query(SQL.insert, [safeCollection, validateKey(key), value.record.storeVersion, value.json]).then((result) => {
          if (result.rowCount !== 1) throw storeError("store-storage-failed");
          });
        });
      },
      replace(collection, key, expectedStoreVersion, record) {
        return start(() => {
          assertActive();
          if (mode !== "readwrite") throw storeError("store-readonly-write");
          const safeCollection = guardGenericOperationWrite(collection);
          const value = serialiseRecord(record);
          rejectReservedOperationKind(safeCollection, value);
          // Predicate is part of the native UPDATE, not a racy prior read.
          const statement = safeCollection === "operations" ? SQL.replace + legacyOperationOnly : SQL.replace;
          return query(statement, [
          safeCollection, validateKey(key), validateStoreVersion(expectedStoreVersion), value.record.storeVersion, value.json,
          ]).then((result) => {
          if (result.rowCount === 0) throw storeError("store-version-conflict");
          if (result.rowCount !== 1) throw storeError("store-storage-failed");
          });
        });
      },
      remove(collection, key, expectedStoreVersion) {
        return start(() => {
          assertActive();
          if (mode !== "readwrite") throw storeError("store-readonly-write");
          const safeCollection = guardGenericOperationWrite(collection);
          const statement = safeCollection === "operations" ? SQL.remove + legacyOperationOnly : SQL.remove;
          return query(statement, [
          safeCollection, validateKey(key), validateStoreVersion(expectedStoreVersion),
          ]).then((result) => {
          if (result.rowCount === 0) throw storeError("store-version-conflict");
          if (result.rowCount !== 1) throw storeError("store-storage-failed");
          });
        });
      },
    };
    // Non-enumerable internal capabilities preserve the service's exact
    // existing four-method transaction shape. Not an authority issuer.
    Object.defineProperty(transaction, "getForUpdate", {
      value(collection, key) {
        return start(() => {
          assertActive();
          if (mode !== "readwrite") throw storeError("store-readonly-write");
          return query(SQL.get + " FOR UPDATE", [validateCollection(collection), validateKey(key)])
            .then((result) => {
              if (result.rowCount === 0 && result.rows.length === 0) return null;
              if (result.rowCount !== 1 || result.rows.length !== 1) throw storeError("store-state-invalid");
              return readStoredRecord(result.rows[0]);
            });
        });
      },
    });
    Object.defineProperty(transaction, "settleHeadOperation", {
      value(input, beforeAdmission = null) {
        return start(async () => {
          assertActive();
          if (mode !== "readwrite") throw storeError("store-readonly-write");
          if (headSettlementStarted || genericOperationWriteStarted) {
            headSettlementFailed = true;
            throw storeError("store-transaction-invalid");
          }
          headSettlementStarted = true;
          try {
            return await settleHeadOperationInTransaction(query, input, beforeAdmission);
          } catch (error) {
            // Even if the outer callback observes and swallows the failure,
            // a partially completed Head/receipt sequence must roll back.
            headSettlementFailed = true;
            throw error;
          }
        });
      },
    });
    Object.defineProperty(transaction, "selectExpiredCandidates", {
      value(collections, cutoff, limit) {
        return start(() => {
          assertActive();
          if (mode !== "readwrite") throw storeError("store-readonly-write");
          const safeCollections = validateRetentionCollections(collections);
          const safeCutoff = validateRetentionCutoff(cutoff);
          const safeLimit = validateRetentionLimit(limit);
          return query(SQL.selectExpiredCandidates, [safeCollections, safeCutoff, safeLimit]).then((result) => {
            if (result.rowCount !== result.rows.length || result.rows.length > safeLimit) throw storeError("store-state-invalid");
            return Object.freeze(result.rows.map(readRetentionCandidate));
          });
        });
      },
    });
    Object.freeze(transaction);

    try {
      try {
        client = await pool.connect();
      } catch (error) {
        throw databaseError(error);
      }
      if (!isReference(client) || typeof client.query !== "function" || typeof client.release !== "function") {
        throw storeError("store-storage-failed");
      }
      await query(mode === "readonly" ? SQL.beginReadOnly : SQL.beginReadWrite);
      began = true;
      const result = await callback(transaction);
      completed = true;
      await settleOperations();
      if (headSettlementFailed) throw storeError("store-transaction-invalid");
      const commitResult = await query(SQL.commit);
      if (headSettlementStarted && commitResult.command !== "COMMIT")
        throw storeError("store-transaction-invalid");
      committed = true;
      return result;
    } catch (error) {
      primaryError = error;
      await Promise.allSettled([...operations].map((operation) => operation.pending));
      completed = true;
      if (began && !committed) {
        try {
          await query(SQL.rollback);
        } catch (_rollbackError) {}
      }
      throw error;
    } finally {
      completed = true;
      if (client && typeof client.release === "function") {
        try {
          client.release();
        } catch (_releaseError) {
          if (!primaryError) throw storeError("store-storage-failed");
        }
      }
    }
  }

  async function withPocketAuthorityLock(syncedPocketId, callback) {
    const pocket = validateKey(syncedPocketId);
    if (pocket.length > 160 || pocket !== pocket.trim() || typeof callback !== "function") {
      throw storeError("store-key-invalid");
    }
    let client = null;
    let locked = false;
    let primaryError = null;
    try {
      try { client = await pool.connect(); }
      catch (_error) { throw storeError("store-storage-failed"); }
      if (!isReference(client) || typeof client.query !== "function"
          || typeof client.release !== "function") throw storeError("store-storage-failed");
      let acquired;
      try { acquired = await client.query(SQL.authorityLock, [pocket]); }
      catch (_error) { throw storeError("store-storage-failed"); }
      if (!isReference(acquired) || !Array.isArray(acquired.rows) || acquired.rows.length !== 1) {
        throw storeError("store-storage-failed");
      }
      locked = true;
      return await callback();
    } catch (error) {
      primaryError = error;
      throw error;
    } finally {
      if (client) {
        let unlockError = null;
        if (locked) {
          try {
            const released = await client.query(SQL.authorityUnlock, [pocket]);
            if (!isReference(released) || !Array.isArray(released.rows)
                || released.rows.length !== 1 || released.rows[0]?.unlocked !== true) {
              unlockError = storeError("store-storage-failed");
            }
          } catch (_error) { unlockError = storeError("store-storage-failed"); }
        }
        try { client.release(); }
        catch (_error) { if (!unlockError) unlockError = storeError("store-storage-failed"); }
        if (unlockError && !primaryError) throw unlockError;
      }
    }
  }

  Object.defineProperty(transact, "withPocketAuthorityLock", { value: withPocketAuthorityLock });
  return Object.freeze({ transact });
}

module.exports = Object.freeze({
  COLLECTIONS,
  createPostgresStore,
});
