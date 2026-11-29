"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs");
const https = require("node:https");
const path = require("node:path");
const test = require("node:test");
const { Pool } = require("pg");
const { chromium } = require("playwright-core");
const { POLICY, ROUTES } = require("../../../sync-service/pocket-sync-http-adapter.js");
const { createProductionIntegrationHandler } = require("../../../sync-service/pocket-sync-production-server.js");
const { createUnavailableRecoveryProofVerifier } = require("../../../sync-service/pocket-sync-server-config.js");
const { createSyncServerApplication } = require("../../../sync-service/pocket-sync-server-runtime.js");

const ROOT = path.resolve(__dirname, "../../..");
const SERVICE_ROOT = "/pocket-sync/v1";
const SEED = ["alpha", "beta", "restore"].map((id) => ({
  id, label: `Research ${id}`, details: `Synthetic notes for ${id}`, children: [],
}));

async function openBrowser(browser, origin) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  await context.route("**/*", (route) => new URL(route.request().url()).origin === origin
    ? route.continue() : route.abort());
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal",
      hasResidentKey: true, hasUserVerification: true, hasPrf: true,
      automaticPresenceSimulation: true, isUserVerified: true,
    },
  });
  const responses = [];
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.origin === origin && url.pathname.startsWith(SERVICE_ROOT + "/")) {
      responses.push({ route: url.pathname.slice(SERVICE_ROOT.length), response });
    }
  });
  assert.equal((await page.goto(origin)).status(), 200);
  assert.equal(await page.evaluate(() => Boolean(window.isSecureContext
    && window.PocketSyncActiveIntegration
    && window.PocketStarlingRealTruthAdmission)), true);
  return { context, page, cdp, authenticatorId, responses };
}

async function activate(page) {
  return page.evaluate(async (nodes) => {
    const directory = await navigator.storage.getDirectory();
    const source = await directory.getFileHandle("p383-source.json", { create: true });
    const writer = await source.createWritable();
    await writer.write(JSON.stringify({ schema: "portal.export.v1", mainThoughtTree: nodes }));
    await writer.close();
    if (!await loadFromFileHandle(source, { permissionAlreadyGranted: true })) {
      throw new Error("Synthetic source file could not be opened");
    }
    // Simulate choosing a destination. The real application writes the recovery
    // package through Chromium's origin-private filesystem. Never export it.
    window.showSaveFilePicker = () => directory.getFileHandle("p383-recovery.json", { create: true });
    const nativeCreate = navigator.credentials.create;
    let prf = null;
    navigator.credentials.create = async function (options) {
      const credential = await nativeCreate.call(this, options);
      const output = credential?.getClientExtensionResults().prf?.results?.first;
      if (output) {
        prf = { id: credential.id, salt: Array.from(new Uint8Array(options.publicKey.extensions.prf.eval.first)),
          output: Array.from(new Uint8Array(output)) };
      }
      return credential;
    };
    try {
      const result = await PocketSyncActiveIntegration.activate();
      return { ok: result.ok, reason: result.reason, pocket: result.owner?.syncedPocketId, prf };
    } finally {
      navigator.credentials.create = nativeCreate;
    }
  }, SEED);
}

async function openWithSyncedFixturePasskey(reader, writer, prf) {
  const { credentials } = await writer.cdp.send("WebAuthn.getCredentials", {
    authenticatorId: writer.authenticatorId,
  });
  assert.equal(credentials.length, 1);
  assert.equal(credentials[0].rpId, "localhost");
  try {
    await reader.cdp.send("WebAuthn.addCredential", {
      authenticatorId: reader.authenticatorId, credential: credentials[0],
    });
  } catch {
    throw new Error("Disposable CDP passkey import failed");
  }
  return reader.page.evaluate(async ({ id, salt, output }) => {
    const nativeGet = navigator.credentials.get;
    let prfTransfers = 0;
    navigator.credentials.get = async function (options) {
      const credential = await nativeGet.call(this, options);
      const input = options.publicKey.extensions?.prf?.eval?.first;
      if (!input || credential?.getClientExtensionResults().prf?.results?.first) return credential;
      const requested = Array.from(new Uint8Array(input));
      if (credential?.id !== id || requested.length !== salt.length
          || !requested.every((value, index) => value === salt[index])) {
        throw new Error("Disposable PRF transfer scope mismatch");
      }
      // CDP clones the test signing credential without its authenticator PRF
      // state. Simulate only that passkey-sync output, after the native get.
      Object.defineProperty(credential, "getClientExtensionResults", {
        value: () => ({ prf: { results: { first: Uint8Array.from(output).buffer } } }),
      });
      prfTransfers += 1;
      return credential;
    };
    try {
      const result = await PocketSyncActiveIntegration.openExisting();
      return { ok: result.ok, reason: result.reason, prfTransfers };
    } finally {
      navigator.credentials.get = nativeGet;
      output.fill(0);
    }
  }, prf);
}

function contents(page) {
  return page.evaluate(() => state.nodes.slice().sort((a, b) => a.order - b.order)
    .map(({ id, parentId, label, details }) => ({ id, parentId, label, details })));
}

function deviceId(page, pocket) {
  return page.evaluate(async (id) => {
    await PocketSyncDeviceStore.open();
    return (await PocketSyncDeviceStore.readStoredRecord(id))?.deviceId ?? null;
  }, pocket);
}

async function sqlState(pool, pocket) {
  const { rows } = await pool.query(`
    SELECT h.revision AS head, h.seal_storage_ref AS seal, p.record->>'revision' AS rollback
    FROM public.pocket_sync_heads h
    JOIN public.pocket_sync_records p ON p.collection = 'pockets' AND p.record_key = h.synced_pocket_id
    WHERE h.synced_pocket_id = $1`, [pocket]);
  assert.equal(rows.length, 1);
  return { revision: Number(rows[0].head), seal: rows[0].seal, rollback: Number(rows[0].rollback) };
}

async function moveAndSave(page, direction) {
  const edit = await page.evaluate((delta) => {
    moveNodeWithinSiblings("beta", delta);
    const sequence = getPocketHighestOperationSequence();
    return { dirty: hasPocketUnsavedChanges(), ...freezePocketStarlingOwnerWorkingSetThrough(sequence) };
  }, direction);
  assert.equal(edit.dirty, true);
  assert.deepEqual(edit.operations, [{ type: "reorder", input: {
    nodeId: "beta", fromIndex: direction < 0 ? 1 : 0, toIndex: direction < 0 ? 0 : 2,
  } }]);
  const saved = await page.evaluate(async () => {
    const result = await exportTree({ returnDetails: true, downloadFallback: false });
    return { ok: result.ok, reason: result.reason, dirty: hasPocketUnsavedChanges(),
      phase: PocketStarlingSaveDiagnostic.getLatest()?.highestStage };
  });
  assert.deepEqual(saved, { ok: true, reason: "synced-save", dirty: false, phase: "accepted" });
  return edit.ceiling;
}

function successful(entries, route) {
  return entries.some((entry) => entry.route === route && entry.response.status() === 200);
}

// Source-only diagnostic of the existing application path, adapted from P383.
// This deliberately uses the existing fictional activation and virtual passkey
// fixture, not an independently established restricted owner grant. A successful
// diagnostic would not establish WE01 semantic C/U/V, independent exact receipt,
// paper capture, physical-device recovery, H1 or release acceptance. UNRUN.

async function beginRootCapture(page) {
  return page.evaluate(() => {
    // Test arrangement only: no existing selection or context.
    state.selectedId = "";
    state.focusRootId = "";
    addItemsFromPrimaryAction();
    const id = state.inlineEdit.id;
    if (!id || state.inlineEdit.isNew !== true) throw new Error("Root capture did not start");
    return id;
  });
}

async function typeAndCommit(page, id, text) {
  const input = page.locator("input.labelEdit").filter({ visible: true });
  await input.waitFor({ state: "visible" });
  assert.equal(await input.getAttribute("data-edit-id"), id);
  await input.fill(text);
  await input.press("Enter");
  assert.equal(await page.evaluate((id) => state.inlineEdit.id === id, id), false);
  const rows = await contents(page);
  assert.equal(rows.filter((row) => row.id === id).length, 1);
  assert.equal(rows.find((row) => row.id === id).label, text);
}

function byIdentity(rows) {
  return rows.slice().sort((a, b) => a.id.localeCompare(b.id));
}

// Inspect only the protected record revision and a fingerprint of its encrypted
// envelope, never the decrypted pending content or wrapping key.
async function protectedCustodyFingerprint(page, pocket) {
  return page.evaluate(async (id) => {
    await PocketStarlingOwnerState.open();
    const record = await PocketStarlingOwnerState.read(id);
    if (!record) return null;
    const bytes = new TextEncoder().encode(JSON.stringify(record));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return { revision: record.revision,
      fingerprint: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("") };
  }, pocket);
}

async function saveAndObserve(client, sql, pocket, beforeHead) {
  const start = client.responses.length;
  const saved = await client.page.evaluate(async () => {
    const result = await exportTree({ returnDetails: true, downloadFallback: false });
    return { ok: result.ok, reason: result.reason, dirty: hasPocketUnsavedChanges() };
  });
  assert.deepEqual(saved, { ok: true, reason: "synced-save", dirty: false });
  const writes = client.responses.slice(start);
  assert.equal(writes.filter(({ route }) => route === ROUTES.conditionalUpload).length, 0,
    "Ordinary edits must not fall back to whole-record upload");
  const cas = writes.filter(({ route }) => route === ROUTES.compareAndSetShadowHead);
  assert.equal(cas.length, 1);
  assert.equal(cas[0].response.status(), 200);
  const sent = cas[0].response.request().postDataJSON();
  const accepted = await cas[0].response.json();
  assert.ok(typeof sent.operationId === "string" && sent.operationId.length > 0);
  assert.equal(accepted.operationId, sent.operationId);
  assert.equal(sent.syncedPocketId, pocket);
  assert.equal(sent.expectedHead.revision, beforeHead.revision);
  assert.equal(sent.expectedHead.sealRef, beforeHead.seal);
  const observed = await sqlState(sql, pocket);
  assert.deepEqual(observed, { revision: beforeHead.revision + 1,
    seal: sent.candidateSealStorageRef, rollback: beforeHead.rollback });
  assert.equal(accepted.head.sealRef, observed.seal);
  // This independent database observation establishes only the legacy Head
  // advance. It is not the missing exact durable operation receipt.
  return observed;
}

test("WE01 diagnostic: actual connected root capture, cancel, child connection, encrypted Save and fresh browser readback", { timeout: 150000 }, async (t) => {
  const db = new URL(process.env.POCKET_SYNC_DATABASE_URL);
  assert.ok(["localhost", "127.0.0.1"].includes(db.hostname)
    && db.pathname === "/pocket_we01_research",
  "Use an isolated loopback research database");
  const sql = new Pool({ connectionString: db.href });
  const server = https.createServer({
    cert: fs.readFileSync(process.env.POCKET_P382_CERT), key: fs.readFileSync(process.env.POCKET_P382_KEY),
  });
  let application, browser, prf;
  t.after(async () => {
    prf?.output.fill(0);
    try { await browser?.close(); } finally {
      if (server.listening) await new Promise((resolve) => server.close(resolve));
      try { await application?.close(); } finally { await sql.end(); }
    }
  });
  const { rows: [version] } = await sql.query("SELECT version()");
  assert.match(version.version, /^PostgreSQL 18\./);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `https://localhost:${server.address().port}`;
  application = createSyncServerApplication({
    trustedOrigin: origin, rpId: "localhost", rpName: "Pocket WE01 research",
    serviceRoot: SERVICE_ROOT, postgres: { connectionString: db.href }, credentialAlgorithms: [-7],
    ceremonyLifetimeMs: 300000, sessionLifetimeMs: 2592000000,
    recoveryProofVerifier: createUnavailableRecoveryProofVerifier(),
  });
  await application.preflight();
  // The production asset composition loads Starling. The P382 local handler
  // intentionally exercises only the earlier browser/server load checkpoint.
  server.on("request", createProductionIntegrationHandler({
    application, browserRoot: ROOT, serviceRoot: SERVICE_ROOT,
  }));
  browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN, headless: true, args: ["--disable-dev-shm-usage"],
  });

  const a = await openBrowser(browser, origin);
  const activated = await activate(a.page);
  prf = activated.prf;
  assert.equal(activated.ok, true, `Activation: ${activated.reason}`);
  assert.ok(prf?.salt.length === 32 && prf.output.length === 32);
  assert.ok(successful(a.responses, ROUTES.finishRegistration));
  // Preserve the previously demonstrated Starling transition/fixture setup.
  await moveAndSave(a.page, -1);
  await a.page.reload();
  const opened = await a.page.evaluate(() => PocketSyncActiveIntegration.openExisting());
  assert.equal(opened.ok, true, `Writer Open: ${opened.reason}`);
  const baseline = await contents(a.page);
  const h2 = await sqlState(sql, activated.pocket);
  const aDevice = await deviceId(a.page, activated.pocket);
  assert.ok(aDevice);
  assert.equal(await a.page.evaluate(() => hasPocketUnsavedChanges()), false);

  const abandoned = await beginRootCapture(a.page);
  const draft = a.page.locator("input.labelEdit").filter({ visible: true });
  await draft.waitFor({ state: "visible" });
  assert.equal(await draft.getAttribute("data-edit-id"), abandoned);
  await draft.press("Escape");
  assert.deepEqual(byIdentity(await contents(a.page)), byIdentity(baseline));
  assert.equal(await a.page.evaluate(() => hasPocketUnsavedChanges()), false);
  assert.deepEqual(await sqlState(sql, activated.pocket), h2);

  const root = await beginRootCapture(a.page);
  await typeAndCommit(a.page, root, "Call electrician.");
  assert.ok(!baseline.some(row => row.id === root));
  const child = await a.page.evaluate((id) => {
    insertChildUnder(id);
    return state.inlineEdit.id;
  }, root);
  assert.ok(child && child !== root);
  await typeAndCommit(a.page, child, "Ask about downstairs lighting.");
  const expected = await contents(a.page);
  assert.equal(expected.find(row => row.id === root).parentId, "root");
  assert.equal(expected.find(row => row.id === child).parentId, root);
  assert.equal(expected.length, baseline.length + 2);
  assert.deepEqual(byIdentity(expected.filter(row => row.id !== root && row.id !== child)), byIdentity(baseline));
  assert.equal(await a.page.evaluate(() => hasPocketUnsavedChanges()), true);
  const h3 = await saveAndObserve(a, sql, activated.pocket, h2);

  const b = await openBrowser(browser, origin);
  assert.equal((await b.context.cookies(origin)).length, 0);
  assert.equal(await deviceId(b.page, activated.pocket), null);
  assert.deepEqual(await contents(b.page), []);
  const reopened = await openWithSyncedFixturePasskey(b, a, prf);
  assert.equal(reopened.ok, true, `Reader Open: ${reopened.reason}`);
  assert.ok(successful(b.responses, ROUTES.finishAuthentication));
  const [aSession, bSession] = await Promise.all([a, b].map(async ({ context }) =>
    (await context.cookies(origin)).find(({ name }) => name === POLICY.sessionCookieName)));
  assert.ok(aSession?.httpOnly && bSession?.httpOnly && aSession.value !== bSession.value);
  const bDevice = await deviceId(b.page, activated.pocket);
  assert.ok(bDevice && bDevice !== aDevice);
  assert.deepEqual(byIdentity(await contents(b.page)), byIdentity(expected));
  assert.equal(b.responses.filter(({ route }) =>
    [ROUTES.compareAndSetShadowHead, ROUTES.conditionalUpload].includes(route)).length, 0);
  assert.deepEqual(await sqlState(sql, activated.pocket), h3);

  await b.page.evaluate((id) => { state.selectedId = id; renameSelected(); }, root);
  await typeAndCommit(b.page, root, "Email electrician.");
  const edited = expected.map(row => row.id === root ? { ...row, label: "Email electrician." } : row);
  assert.deepEqual(byIdentity(await contents(b.page)), byIdentity(edited));
  const h4 = await saveAndObserve(b, sql, activated.pocket, h3);
  await a.page.reload();
  const finalOpen = await a.page.evaluate(() => PocketSyncActiveIntegration.openExisting());
  assert.equal(finalOpen.ok, true, `Writer reopen: ${finalOpen.reason}`);
  assert.deepEqual(byIdentity(await contents(a.page)), byIdentity(edited));
  assert.deepEqual(await sqlState(sql, activated.pocket), h4);

  // Genuine native CAS with lost browser acknowledgement, followed by a
  // failed reconciliation read. This exercises the existing legacy Starling
  // Save path, not WE01's future distinct lawful receipt/authority contract.
  const settledCustody = await protectedCustodyFingerprint(a.page, activated.pocket);
  assert.ok(settledCustody);
  await a.page.evaluate((id) => { state.selectedId = id; renameSelected(); }, root);
  await typeAndCommit(a.page, root, "Phone electrician.");
  const casUrl = origin + SERVICE_ROOT + ROUTES.compareAndSetShadowHead;
  const readUrl = origin + SERVICE_ROOT + ROUTES.readShadowHead;
  let sent = null, attempts = 0, serverStatus = null;
  const loseAck = async route => {
    attempts += 1;
    if (attempts !== 1) { await route.abort(); return; }
    const request = route.request().postDataJSON();
    sent = { pocket: request.syncedPocketId, expectedHead: request.expectedHead,
      candidate: request.candidateSealStorageRef };
    const response = await route.fetch({ maxRedirects: 0 });
    try { serverStatus = response.status(); }
    finally { await response.dispose(); await route.abort(); }
  };
  const failConfirmation = route => sent === null ? route.continue() : route.abort();
  await a.page.route(casUrl, loseAck);
  await a.page.route(readUrl, failConfirmation);
  let unknown;
  try {
    unknown = await a.page.evaluate(async () => {
      const result = await exportTree({ returnDetails: true, downloadFallback: false });
      return { ok: result.ok, dirty: hasPocketUnsavedChanges() };
    });
  } finally {
    await a.page.unroute(casUrl, loseAck);
    await a.page.unroute(readUrl, failConfirmation);
  }
  assert.equal(attempts, 1, "Do not issue another CAS in this uncertain Save");
  assert.equal(serverStatus, 200, "Require actual native acceptance before dropping ACK");
  assert.equal(sent.pocket, activated.pocket);
  assert.equal(sent.expectedHead.revision, h4.revision);
  assert.equal(sent.expectedHead.sealRef, h4.seal);
  assert.deepEqual(unknown, { ok: false, dirty: true });
  const h5 = await sqlState(sql, activated.pocket);
  assert.deepEqual(h5, { revision: h4.revision + 1, seal: sent.candidate, rollback: h4.rollback });
  const pendingCustody = await protectedCustodyFingerprint(a.page, activated.pocket);
  assert.ok(pendingCustody && pendingCustody.revision > settledCustody.revision);
  assert.notEqual(pendingCustody.fingerprint, settledCustody.fingerprint);

  // Same browser storage, new page lifetime. Require a current service
  // authority read so an earlier authentication failure cannot satisfy this
  // witness merely by refusing Open. Re-entry must preserve exact custody
  // and not replay a mutation. Actual lawful recovery remains outstanding.
  const reopenStart = a.responses.length;
  await a.page.reload();
  const refused = await a.page.evaluate(() => PocketSyncActiveIntegration.openExisting());
  assert.equal(refused.ok, false, "Unsettled custody cannot be silently replaced by Open");
  assert.ok(successful(a.responses.slice(reopenStart), ROUTES.readPersistenceAuthority));
  assert.equal(a.responses.slice(reopenStart).filter(({ route }) =>
    [ROUTES.compareAndSetShadowHead, ROUTES.conditionalUpload].includes(route)).length, 0);
  assert.deepEqual(await protectedCustodyFingerprint(a.page, activated.pocket), pendingCustody);
  assert.deepEqual(await sqlState(sql, activated.pocket), h5);
});
