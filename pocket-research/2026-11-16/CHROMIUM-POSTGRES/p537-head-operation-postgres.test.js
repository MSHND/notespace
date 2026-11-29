"use strict";

const assert = require("node:assert/strict");
const { randomBytes, randomUUID, createCipheriv, createHash } = require("node:crypto");
const test = require("node:test");
const { Pool } = require("pg");
const { createPostgresStore } = require("../../../sync-service/pocket-sync-postgres-store.js");
const {
  createObjectHeadPostgresStore, referenceForRecord,
} = require("../../../sync-service/pocket-sync-object-head-postgres-store.js");

function opaqueFixture(text, key) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const ciphertext = Buffer.concat([cipher.update(text, "utf8"), cipher.final(), cipher.getAuthTag()]);
  const record = {
    format: "pocket.sync.starling-object.opaque", version: 1, algorithm: "AES-GCM-256",
    nonce: nonce.toString("base64url"), ciphertext: ciphertext.toString("base64url"),
  };
  return { record, ref: referenceForRecord(record) };
}

function recordKey(request) {
  return [request.accountId, request.syncedPocketId, request.operationId]
    .map((value) => Buffer.from(value, "utf8").toString("base64url")).join(".");
}

function expectedDigest(request) {
  return createHash("sha256").update(JSON.stringify([
    "pocket.sync.starling-head-operation.v1",
    request.accountId, request.syncedPocketId, request.operationId,
    request.expectedHead.schema, request.expectedHead.revision,
    request.expectedHead.sealRef, request.candidateSealStorageRef,
    request.expectedAuthorityRevision, request.changeDigest,
  ]), "utf8").digest("hex");
}

test("P537 native PostgreSQL atomic Head and exact operation settlement",
  { timeout: 45000 }, async (t) => {
    // An independently qualified disposable instance is a separate execution
    // prerequisite. This local guard is not proof of isolation.
    assert.equal(process.env.POCKET_P537_DISPOSABLE_ONLY, "yes");
    const db = new URL(process.env.POCKET_SYNC_DATABASE_URL);
    assert.ok(["postgres:", "postgresql:"].includes(db.protocol));
    assert.ok(["localhost", "127.0.0.1"].includes(db.hostname));
    assert.equal(db.pathname, "/pocket_p537_research");
    assert.equal(db.search, "");
    assert.equal(db.hash, "");
    const writer = new Pool({ connectionString: db.href, max: 3 });
    const observer = new Pool({ connectionString: db.href, max: 1 });
    const key = randomBytes(32);
    t.after(async () => {
      key.fill(0);
      try { await writer.end(); } finally { await observer.end(); }
    });
    const { rows: [version] } = await observer.query("SELECT version()");
    assert.match(version.version, /^PostgreSQL 18\./);
    for (const statement of [
      "SELECT count(*)::int AS count FROM public.pocket_sync_heads",
      "SELECT count(*)::int AS count FROM public.pocket_sync_objects",
      "SELECT count(*)::int AS count FROM public.pocket_sync_records",
    ]) {
      const { rows: [row] } = await observer.query(statement);
      assert.equal(row.count, 0, "Require a newly migrated empty disposable database");
    }

    const objects = createObjectHeadPostgresStore({ pool: writer });
    const store = createPostgresStore({ pool: writer });
    const accountId = randomUUID(), pocket = randomUUID();
    const head0 = await objects.initialiseHead(pocket);
    const candidates = ["first", "second", "third"].map((text) => opaqueFixture(text, key));
    for (const item of candidates)
      await objects.putObject(pocket, item.ref, item.record);
    function request(head, candidate, operationId = randomUUID()) {
      return Object.freeze({
        accountId, syncedPocketId: pocket, operationId, expectedHead: head,
        candidateSealStorageRef: candidate.ref, expectedAuthorityRevision: 1,
        changeDigest: createHash("sha256").update("fictional-frozen-binding:" + operationId).digest("hex"),
      });
    }
    function settle(input) {
      return store.transact("readwrite", (tx) => tx.settleHeadOperation(input));
    }
    async function observedHead() {
      const { rows } = await observer.query(
        "SELECT revision, seal_storage_ref FROM public.pocket_sync_heads WHERE synced_pocket_id=$1",
        [pocket]);
      assert.equal(rows.length, 1);
      return { schema: "pocket.starling.head.v1", revision: Number(rows[0].revision),
        sealRef: rows[0].seal_storage_ref };
    }
    async function observedOperation(input) {
      const { rows } = await observer.query(
        "SELECT store_version, record FROM public.pocket_sync_records WHERE collection='operations' AND record_key=$1",
        [recordKey(input)]);
      assert.ok(rows.length <= 1);
      if (!rows.length) return null;
      assert.equal(Number(rows[0].store_version), 1);
      return rows[0].record;
    }
    function assertRecord(row, input, result) {
      assert.deepEqual(row, {
        kind: "pocket.sync.starling-head-operation", schemaVersion: 1, storeVersion: 1,
        accountId: input.accountId, syncedPocketId: input.syncedPocketId,
        operationId: input.operationId, requestDigest: expectedDigest(input), result,
      });
    }

    const first = request(head0, candidates[0]);
    // Actual native UPDATE and receipt INSERT run; a separate observer must
    // see neither until commit. Explicit callback failure rolls both back.
    await assert.rejects(store.transact("readwrite", async (tx) => {
      const prepared = await tx.settleHeadOperation(first);
      assert.equal(prepared.result.status, "committed");
      assert.deepEqual(await observedHead(), head0);
      assert.equal(await observedOperation(first), null);
      throw new Error("intentional-rollback");
    }), /intentional-rollback/);
    assert.deepEqual(await observedHead(), head0);
    assert.equal(await observedOperation(first), null);

    const a = await settle(first);
    const head1 = { schema: head0.schema, revision: 1, sealRef: candidates[0].ref };
    assert.deepEqual(a, { replayed: false, result: { status: "committed", head: head1 } });
    assert.deepEqual(await observedHead(), head1);
    assertRecord(await observedOperation(first), first, a.result);

    const duplicate = await settle(first);
    assert.deepEqual(duplicate, { replayed: true, result: a.result });
    assert.deepEqual(await observedHead(), head1);
    await assert.rejects(settle({ ...first, candidateSealStorageRef: candidates[1].ref }),
      { code: "object-head-store-operation-reuse" });
    assert.deepEqual(await observedHead(), head1);
    assertRecord(await observedOperation(first), first, a.result);

    // Two independent DB connections submit conflicting base revisions.
    // This witnesses serial native storage conflict, not classification of
    // genuinely unordered pre-admission proposals.
    const second = request(head1, candidates[1]);
    const third = request(head1, candidates[2]);
    const outcomes = await Promise.all([settle(second), settle(third)]);
    const winnerIndex = outcomes.findIndex((o) => o.result.status === "committed");
    assert.ok(winnerIndex === 0 || winnerIndex === 1);
    const loserIndex = 1 - winnerIndex;
    assert.deepEqual(outcomes[loserIndex], { replayed: false,
      result: { status: "conflict", reason: "head-conflict" } });
    const proposals = [second, third];
    const head2 = { schema: head0.schema, revision: 2,
      sealRef: proposals[winnerIndex].candidateSealStorageRef };
    assert.deepEqual(await observedHead(), head2);
    assertRecord(await observedOperation(proposals[winnerIndex]), proposals[winnerIndex],
      { status: "committed", head: head2 });
    assertRecord(await observedOperation(proposals[loserIndex]), proposals[loserIndex],
      { status: "conflict", reason: "head-conflict" });
    assert.deepEqual(await settle(proposals[loserIndex]),
      { replayed: true, result: outcomes[loserIndex].result });

    // Historical original settlement can be recovered even after supersession.
    // Discarding the returned value models absent caller knowledge only; not
    // actual HTTP ACK loss, independent lawful receipt entitlement or H1.
    assert.deepEqual(await settle(first), { replayed: true, result: a.result });
    assert.deepEqual(await observedHead(), head2);
    assertRecord(await observedOperation(first), first, a.result);

    const poisoned = request(head2, candidates[0]);
    await assert.rejects(store.transact("readwrite", async (tx) => {
      await tx.settleHeadOperation(poisoned);
      // A second use is forbidden. Swallowing the failure must not permit
      // either the first Head update or receipt to commit.
      await tx.settleHeadOperation(poisoned).catch(() => {});
    }), { code: "store-transaction-invalid" });
    assert.deepEqual(await observedHead(), head2);
    assert.equal(await observedOperation(poisoned), null);

    // A genuine generic SQL duplicate outside the protected operations
    // collection still aborts PostgreSQL even if its rejection is caught.
    const legacyCollision = request(head2, candidates[0]);
    const duplicateKey = randomUUID();
    const duplicateRecord = { storeVersion: 1 };
    await store.transact("readwrite", tx => tx.insert("accounts", duplicateKey, duplicateRecord));
    try {
      await assert.rejects(store.transact("readwrite", async (tx) => {
        const prepared = await tx.settleHeadOperation(legacyCollision);
        assert.equal(prepared.result.status, "committed");
        await assert.rejects(tx.insert("accounts", duplicateKey, duplicateRecord),
          { code: "store-duplicate" });
        return prepared;
      }), { code: "store-transaction-invalid" });
      assert.deepEqual(await observedHead(), head2);
      assert.equal(await observedOperation(legacyCollision), null);
      assertRecord(await observedOperation(first), first, a.result);
    } finally {
      await store.transact("readwrite", tx => tx.remove("accounts", duplicateKey, 1));
    }

    // Receipt cannot be minted directly or replaced/deleted through the
    // current generic store, including a legacy-shaped replacement.
    const savedFirst = await observedOperation(first);
    const direct = request(head2, candidates[0]);
    const reserved = { ...savedFirst, operationId: direct.operationId,
      requestDigest: expectedDigest(direct) };
    await assert.rejects(store.transact("readwrite", tx =>
      tx.insert("operations", recordKey(direct), reserved)),
      { code: "store-record-invalid" });
    await assert.rejects(store.transact("readwrite", tx =>
      tx.replace("operations", recordKey(first), 1,
        { kind: "pocket.sync.service-operation", storeVersion: 2 })),
      { code: "store-version-conflict" });
    await assert.rejects(store.transact("readwrite", tx =>
      tx.remove("operations", recordKey(first), 1)),
      { code: "store-version-conflict" });
    assert.equal(await observedOperation(direct), null);
    assert.deepEqual(await observedOperation(first), savedFirst);
    assert.deepEqual(await observedHead(), head2);

    // Both mixed-write call orders are disallowed, and caught failures
    // roll back any earlier SQL, not merely the later rejected call.
    const mixed = request(head2, candidates[0]);
    const foreign = request(head2, candidates[1]);
    const legacyShape = { kind: "pocket.sync.service-operation", storeVersion: 1 };
    await assert.rejects(store.transact("readwrite", async tx => {
      await tx.settleHeadOperation(mixed);
      await assert.rejects(tx.insert("operations", recordKey(foreign), legacyShape),
        { code: "store-transaction-invalid" });
    }), { code: "store-transaction-invalid" });
    await assert.rejects(store.transact("readwrite", async tx => {
      await tx.insert("operations", recordKey(foreign), legacyShape);
      await assert.rejects(tx.settleHeadOperation(mixed),
        { code: "store-transaction-invalid" });
    }), { code: "store-transaction-invalid" });
    assert.deepEqual(await observedHead(), head2);
    assert.equal(await observedOperation(mixed), null);
    assert.equal(await observedOperation(foreign), null);
    assert.deepEqual(await observedOperation(first), savedFirst);

    // Exact scoped key occupied by a different operation kind is never
    // interpreted as a Starling replay. Store-level shape fixture only.
    const crossKind = request(head2, candidates[1]);
    const priorKind = { kind: "pocket.sync.service-operation",
      schemaVersion: 1, storeVersion: 1, accountId, syncedPocketId: pocket,
      operationId: crossKind.operationId, requestDigest: expectedDigest(crossKind) };
    await store.transact("readwrite", (tx) =>
      tx.insert("operations", recordKey(crossKind), priorKind));
    try {
      await assert.rejects(settle(crossKind),
        { code: "object-head-store-operation-reuse" });
      assert.deepEqual(await observedHead(), head2);
      assert.deepEqual(await observedOperation(crossKind), priorKind);
    } finally {
      // Only the exact isolated test fixture, not an accepted receipt.
      await store.transact("readwrite", (tx) =>
        tx.remove("operations", recordKey(crossKind), 1));
    }

    // Direct readonly use never changes storage.
    await assert.rejects(store.transact("readonly", (tx) => tx.settleHeadOperation(poisoned)),
      { code: "store-readonly-write" });
    assert.deepEqual(await observedHead(), head2);
    assert.equal(await observedOperation(poisoned), null);
    const { rows: [count] } = await observer.query(
      "SELECT count(*)::int AS count FROM public.pocket_sync_records WHERE collection='operations'");
    assert.equal(count.count, 3);
    console.info("P537_STORAGE_WITNESS: native PG18; atomic rollback, visibility, scoped replay, conflict, supersession, poison and readonly assertions passed");
  });
