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

async function installNativeAckFault(page) {
  // Fault the acknowledgement of the actual native browser fetch, not a
  // second APIRequestContext request that may change browser-only headers.
  await page.addInitScript(({casPath}) => {
    const nativeFetch = window.fetch.bind(window);
    let armed = false, status = null, reason = "other";
    const safe = new Set(["service-origin-rejected","service-request-context-invalid","service-session-invalid","service-session-expired","service-authorisation-failed","service-persistence-authority-transition-active","service-request-invalid","service-storage-failed","service-state-invalid","service-operation-reuse"]);
    window.__we01NativeAckFault = Object.freeze({
      arm() { armed = true; status = null; reason = "other"; },
      stop() { armed = false; return {status, reason}; },
    });
    window.fetch = async (input, init) => {
      if (!armed || typeof input !== "string" || init?.method !== "POST") return nativeFetch(input, init);
      const url = new URL(input, location.href);
      if (url.origin !== location.origin || url.pathname !== casPath) return nativeFetch(input, init);
      const response = await nativeFetch(input, init);
      status = response.status;
      if (status !== 200) {
        try { const code = (await response.json())?.reason; if (safe.has(code)) reason = code; } catch (_error) {}
      } else {
        try { await response.body?.cancel(); } catch (_error) {}
      }
      throw new TypeError("WE01 fictional acknowledgement unavailable");
    };
  }, {casPath: SERVICE_ROOT + ROUTES.compareAndSetShadowHead});
}

async function openBrowser(browser, origin, nativeAckFault = false, paperPreview = false, hosted = null) {
  const context = await browser.newContext({ ignoreHTTPSErrors: !hosted });
  await context.route("**/*", (route) => new URL(route.request().url()).origin === origin
    ? route.continue() : route.abort());
  const page = await context.newPage();
  if (nativeAckFault) await installNativeAckFault(page);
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
  if (hosted) {
    const denied = await context.request.post(origin + SERVICE_ROOT + ROUTES.beginRegistration, {data:{}});
    try { assert.equal(denied.status(),404); } finally { await denied.dispose(); }
    const gate=await page.goto(origin+"/pocket-alpha");
    assert.equal(gate?.status(),200);
    assert.equal(gate.headers()["x-pocket-build"],hosted.commit);
    await page.locator("#accessCode").fill(hosted.accessSecret);
    await page.getByRole("button",{name:"Continue",exact:true}).click();
    await page.waitForURL(origin+"/");
    const gateCookies=await context.cookies(origin);
    const alpha=gateCookies.find(x=>x.name==="__Host-pocket-alpha-access");
    assert.ok(alpha?.secure&&alpha.httpOnly&&alpha.sameSite==="Strict"&&alpha.path==="/");
    assert.equal(gateCookies.some(x=>x.name===POLICY.sessionCookieName),false);
    const cross=await context.request.post(origin+SERVICE_ROOT+ROUTES.beginRegistration,{
      headers:{origin:"https://not-the-pocket.invalid","sec-fetch-site":"same-origin"},data:{}});
    try { assert.equal(cross.status(),403); } finally { await cross.dispose(); }
  }
  if (paperPreview) {
    // Preserve the reviewed static boundary: the former query entry must
    // remain denied. No weakening of the server or its approved asset paths.
    const denied = await context.request.get(origin + "/?we01-fictional=1");
    try { assert.equal(denied.status(), 404); } finally { await denied.dispose(); }
    console.log("WE01_WRITING_ENTRY query-denied");
  }
  const response = await page.goto(paperPreview ? origin + "/#we01-fictional" : origin);
  if (paperPreview) console.log("WE01_WRITING_ENTRY status=" + (response?.status() ?? "none"));
  assert.equal(response?.status(), 200);
  if(hosted) {
    assert.equal(response.headers()["x-pocket-build"],hosted.commit);
    assert.match(response.headers()["content-security-policy"],/script-src 'self'/);
    assert.match(response.headers()["strict-transport-security"]||"",/max-age=/);
  }
  if (paperPreview) {
    assert.equal(new URL(page.url()).hash, "#we01-fictional");
    assert.equal(await page.evaluate(() => location.search === "" && workingEditionPaperPreview() === true), true);
    assert.equal(await page.evaluate(() => canShowPocketTree()), false);
    assert.equal(await page.locator("#pocketIntegratedPaper").count(),0);
    console.log("WE01_WRITING_ENTRY closed-preview-ready");
  }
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

async function openWithSyncedFixturePasskey(reader, writer, prf, closeWriter = false) {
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
  if (closeWriter) {
    await writer.context.close();
    assert.equal(writer.page.isClosed(), true);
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

// Fixed public diagnostic codes and HTTP status only; never emit request
// bodies, passkey material, identifiers, content or arbitrary errors.
const SAFE_WE01_REASONS = new Set(["starling-save-unsettled","starling-save-preparation-invalid","starling-save-local-confirmation-unsettled","starling-reentry-required","starling-cutover-adoption-ineligible","starling-cutover-bootstrap-failed","starling-cutover-preparation-invalid","starling-cutover-authority-unavailable","additional-device-open-failed","owner-adoption-failed","account-fresh-passkey-required","additional-device-target-stale","additional-device-target-dirty","service-session-invalid","service-session-expired","service-webauthn-failed","service-authorisation-failed","service-request-invalid","service-storage-failed","service-state-invalid"]);
const SAFE_WE01_PREPARATION = new Set(["source-unavailable","editor-unavailable","working-set-rejected","base-input-invalid","base-preservation-invalid","base-not-empty","base-lineage-invalid","operation-not-admitted","compose-operation-rejected","change-node-unproved","change-effects-invalid","change-canonical-invalid","change-digest-unavailable","change-metadata-invalid","projection-rejected","candidate-materialization","candidate-authority-invalid","canon-binding-invalid","canon-content-mismatch","ordinary-equivalence-mismatch","semantic-fingerprint-mismatch","descriptor-invalid","descriptor-head-mismatch","canon-invalid","fingerprint-invalid","fingerprint-mismatch","change-binding-invalid","digest-unavailable","prepare-threw","prepared-custody-invalid"]);
const SAFE_WE01_STAGES = new Set(["pre-authority","authority-read","reentry-validated","payload-prepared","captured","prepared","objects-present","cas-ambiguous","conflict","remote-proved","accepted"]);
async function diagnoseWe01(client, start, kind, reason) {
  const safe = value => SAFE_WE01_REASONS.has(value) ? value : "other";
  const stage = await client.page.evaluate(() =>
    window.PocketStarlingSaveDiagnostic?.getLatest()?.highestStage ?? null).catch(() => null);
  console.log("WE01_DIAG " + kind + " reason=" + safe(reason)
    + " stage=" + (SAFE_WE01_STAGES.has(stage) ? stage : "other"));
  if (kind === "restricted-save") {
    const preparation = await client.page.evaluate(() => window.PocketStarlingSaveDiagnostic?.getPreparationFailure?.() ?? null).catch(() => null);
    console.log("WE01_DIAG restricted-preparation gate=" + (SAFE_WE01_PREPARATION.has(preparation) ? preparation : "other"));
  }
  const names = ["beginAuthentication","finishAuthentication","readShadowHead","compareAndSetShadowHead","putOpaqueObject","objectPresence","getOpaqueObject","readPersistenceAuthority","commitStarlingAuthorityAdoption"];
  for (const item of client.responses.slice(start).filter(x => x.response.status() >= 400).slice(0, 12)) {
    const name = names.find(key => ROUTES[key] === item.route) || "other";
    let code = "other";
    try { code = safe((await item.response.json())?.reason); } catch (_error) {}
    console.log("WE01_DIAG http route=" + name + " status=" + item.response.status() + " reason=" + code);
  }
}

// CDP copies the virtual passkey without synchronising its counter back to
// the original. Advance only the original virtual authenticator by local
// assertions; do not change real service verification, credentials or session.
async function synchroniseVirtualCounter(writer, reader) {
  const read = async client => (await client.cdp.send("WebAuthn.getCredentials", {
    authenticatorId: client.authenticatorId,
  })).credentials;
  const [old, newer] = await Promise.all([read(writer), read(reader)]);
  assert.equal(old.length, 1); assert.equal(newer.length, 1);
  assert.ok(old[0].credentialId === newer[0].credentialId, "same fictional passkey identity");
  assert.ok(Number.isSafeInteger(old[0].signCount) && Number.isSafeInteger(newer[0].signCount));
  const delta = Math.max(0, newer[0].signCount - old[0].signCount);
  assert.ok(delta <= 8, "bounded virtual passkey counter drift");
  console.log("WE01_DIAG counter drift=" + (delta > 0 ? "yes" : "no"));
  const before = writer.responses.length;
  if (delta) {
    await writer.page.bringToFront();
    await writer.page.evaluate(async ({ id, count }) => {
      const raw = Uint8Array.from(atob(id.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
      for (let i = 0; i < count; i++) {
        const credential = await navigator.credentials.get({ publicKey: {
          challenge: crypto.getRandomValues(new Uint8Array(32)), rpId: "localhost",
          allowCredentials: [{ id: raw, type: "public-key" }], userVerification: "required",
        } });
        if (!credential) throw new Error("Virtual counter advance failed");
      }
    }, { id: old[0].credentialId, count: delta });
  }
  const updated = await read(writer);
  assert.equal(updated.length, 1);
  assert.ok(updated[0].credentialId === old[0].credentialId, "virtual credential unchanged");
  assert.ok(updated[0].signCount >= newer[0].signCount, "virtual counter caught up");
  assert.equal(writer.responses.length, before, "counter simulation must not call service");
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

async function observeEditor(page,id,phase) {
  const observed=await page.evaluate(id=>{
    const inputs=Array.from(document.querySelectorAll("input.labelEdit"));
    const editor=inputs.find(input=>input.getAttribute("data-edit-id")===id);
    return {current:state.inlineEdit.id===id,mounted:!!editor,
      focused:!!editor&&document.activeElement===editor,
      visible:!!editor&&editor.getClientRects().length>0&&getComputedStyle(editor).visibility==="visible",
      single:inputs.length===1,dialog:window.PocketSyncUi?.isDialogOpen?.()===true};
  },id);
  console.log("WE01_EDITOR phase="+phase+" current="+observed.current+" mounted="+observed.mounted
    +" focused="+observed.focused+" visible="+observed.visible+" single="+observed.single+" dialog="+observed.dialog);
  return observed;
}
async function typeAndCommit(page, id, text) {
  const input = page.locator("input.labelEdit[data-edit-id="+JSON.stringify(id)+"]").filter({ visible: true });
  try {
    await input.waitFor({ state: "visible" });
    assert.equal(await input.getAttribute("data-edit-id"), id);
    await input.fill(text);
    // Let already queued navigation/focus callbacks settle before Enter.
    // Do not refocus, refill, or retry: prove the same visible editor survived.
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const ready=await observeEditor(page,id,"before-enter");
    assert.deepEqual(ready,{current:true,mounted:true,focused:true,visible:true,single:true,dialog:false});
    assert.equal(await input.inputValue(),text);
    await input.press("Enter");
  } catch(error) {
    await observeEditor(page,id,"failure").catch(()=>{});
    throw error;
  }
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
  await synchroniseVirtualCounter(a, b);
  await installNativeAckFault(a.page);
  await a.page.reload();
  const finalOpenStart = a.responses.length;
  const finalOpen = await a.page.evaluate(() => PocketSyncActiveIntegration.openExisting());
  if (!finalOpen.ok) await diagnoseWe01(a, finalOpenStart, "legacy-open", finalOpen.reason);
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
    await route.continue();
  };
  const failConfirmation = route => sent === null ? route.continue() : route.abort();
  await a.page.route(casUrl, loseAck);
  await a.page.route(readUrl, failConfirmation);
  await a.page.evaluate(() => window.__we01NativeAckFault.arm());
  let unknown, nativeAck;
  try {
    unknown = await a.page.evaluate(async () => {
      const result = await exportTree({ returnDetails: true, downloadFallback: false });
      return { ok: result.ok, dirty: hasPocketUnsavedChanges() };
    });
  } finally {
    try { nativeAck = await a.page.evaluate(() => window.__we01NativeAckFault.stop()); }
    finally {
      await a.page.unroute(casUrl, loseAck);
      await a.page.unroute(readUrl, failConfirmation);
    }
  }
  serverStatus = nativeAck.status;
  if (serverStatus !== 200) console.log("WE01_DIAG legacy-native-cas status=" +
    (Number.isInteger(serverStatus) && serverStatus >= 100 && serverStatus <= 599 ? serverStatus : "none") +
    " reason=" + nativeAck.reason);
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


// Restricted WE01 actual-product witness. This is additional to the unchanged
// legacy diagnostic above. No fixtures or SQL writes into the authority ledger:
// create via actual product, observe through an independent SQL connection.
async function createRestrictedOwner(page) {
  return page.evaluate(async () => {
    const directory = await navigator.storage.getDirectory();
    window.showSaveFilePicker = () => directory.getFileHandle("we01-fictional-recovery.json",{create:true});
    const original = navigator.credentials.create;
    let prf = null;
    navigator.credentials.create = async function(options) {
      const credential = await original.call(this,options);
      const output = credential?.getClientExtensionResults().prf?.results?.first;
      if (output) prf = {id:credential.id,salt:Array.from(new Uint8Array(options.publicKey.extensions.prf.eval.first)),
        output:Array.from(new Uint8Array(output))};
      return credential;
    };
    try {
      let result = await PocketSyncActiveIntegration.startOwnerlessFirstCreate({accountPath:"new-account",initialDocument:"blank"});
      if (!result.ok || !result.activationId) throw new Error("Ownerless start: " + result.reason);
      const activationId = result.activationId;
      const visited = new Set();
      for (let step=0;step<10 && result.stage !== "adopted";step++) {
        if (!result.ok || result.activationId !== activationId || visited.has(result.stage))
          throw new Error("Ownerless continuation not advancing: " + result.reason);
        visited.add(result.stage);
        result = await PocketSyncActiveIntegration.continueOwnerlessFirstCreate({activationId});
      }
      if (!result.ok || result.stage !== "adopted" || result.adopted !== true)
        throw new Error("Ownerless adoption incomplete: " + result.reason);
      return {pocket:result.syncedPocketId,prf};
    } finally { navigator.credentials.create = original; }
  });
}

async function readRestrictedCanon(page,pocket) {
  // Independent accepted-content read, not the Save controller's cached state.
  return page.evaluate(async (id) => {
    await PocketSyncDeviceStore.open();
    const record = await PocketSyncDeviceStore.readPocket(id);
    const bundle = await PocketSyncCrypto.openMasterKeyBundle(record.deviceEnvelope.record,
      record.deviceWrappingKey,record.deviceEnvelope.context,[],{semanticAuthority:true});
    const transport = PocketSyncRemoteClient.createBrowserJsonTransport({serviceRoot:"/pocket-sync/v1"});
    const service = PocketSyncRemoteClient.createObjectHeadService({transport});
    const opened = await PocketStarlingRemoteOpenShadow.createRemoteOpener({
      objectHeadService:service,operationIdFactory:()=>crypto.randomUUID()
    }).openRemote({masterKey:bundle.masterKey,context:{syncedPocketId:id},semanticAuthority:bundle.semanticAuthority});
    if (opened.outcome !== "opened") throw new Error("Independent Canon open failed");
    const result = await PocketStarlingMaterializeShadow.materializeAccepted(opened.session);
    const value = result.document?.dataExtras?.[PocketStarlingLogicalEditShadow.WE01_CANON_KEY];
    if (!result.ok || !PocketStarlingLogicalEditShadow.validEditionMetadata(value,id))
      throw new Error("Canonical provenance missing");
    return {head:opened.head,metadata:value,nodes:result.document.nodes.map(({id,parentId,label})=>({id,parentId,label}))};
  },pocket);
}
async function observeRestrictedReceipt(sql,pocket,request) {
  const result = await sql.query("SELECT record FROM public.pocket_sync_records WHERE collection='operations' AND record->>'syncedPocketId'=$1 AND record->>'operationId'=$2",[pocket,request.operationId]);
  assert.equal(result.rows.length,1);
  const r = result.rows[0].record;
  assert.equal(r.kind,"pocket.sync.starling-head-operation");
  assert.equal(r.result.status,"committed");
  assert.equal(r.result.head.revision,request.expectedHead.revision+1);
  assert.equal(r.result.head.sealRef,request.candidateSealStorageRef);
  const {createHash} = require("node:crypto");
  const digest = createHash("sha256").update(JSON.stringify(["pocket.sync.starling-head-operation.v1",
    r.accountId,pocket,request.operationId,request.expectedHead.schema,request.expectedHead.revision,
    request.expectedHead.sealRef,request.candidateSealStorageRef,request.expectedAuthorityRevision,request.changeDigest]),"utf8").digest("hex");
  assert.equal(r.requestDigest,digest);
  return r.result.head;
}

test("WE01 restricted new owner: permanent identity, atomic receipt, independent reopen and receipt withdrawal", {timeout:180000}, async t => {
  const db = new URL(process.env.POCKET_SYNC_DATABASE_URL);
  assert.ok(["localhost","127.0.0.1"].includes(db.hostname) && db.pathname === "/pocket_we01_research");
  const sql = new Pool({connectionString:db.href});
  const server = https.createServer({cert:fs.readFileSync(process.env.POCKET_P382_CERT),key:fs.readFileSync(process.env.POCKET_P382_KEY)});
  let application,browser,prf;
  t.after(async()=>{prf?.output.fill(0);try{await browser?.close();}finally{
    if(server.listening)await new Promise(resolve=>server.close(resolve));
    try{await application?.close();}finally{await sql.end();}
  }});
  const {rows:[version]}=await sql.query("SELECT version()");
  assert.match(version.version,/^PostgreSQL 18\./);
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const origin=`https://localhost:${server.address().port}`;
  const policyId="we01-fictional-"+require("node:crypto").randomUUID();
  application=createSyncServerApplication({trustedOrigin:origin,rpId:"localhost",rpName:"WE01 fictional research",
    serviceRoot:SERVICE_ROOT,postgres:{connectionString:db.href},credentialAlgorithms:[-7],
    ceremonyLifetimeMs:300000,sessionLifetimeMs:2592000000,recoveryProofVerifier:createUnavailableRecoveryProofVerifier(),
    workingEditionPolicy:{schema:"pocket.working-edition.fictional-owner.v1",policyId,expiresAt:new Date(Date.now()+3600000).toISOString()}});
  await application.preflight();
  server.on("request",createProductionIntegrationHandler({application,browserRoot:ROOT,serviceRoot:SERVICE_ROOT}));
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true,args:["--disable-dev-shm-usage"]});
  const a=await openBrowser(browser,origin);
  const created=await createRestrictedOwner(a.page);prf=created.prf;
  assert.ok(prf?.output.length===32);
  const pocket=created.pocket;
  const {rows:[initial]}=await sql.query("SELECT record FROM public.pocket_sync_records WHERE collection='pockets' AND record_key=$1",[pocket]);
  assert.equal(initial.record.workingEdition.policyId,policyId);
  assert.equal(initial.record.workingEdition.stage,"setup");
  assert.equal(initial.record.revision,1);
  // Independently read and authenticate the actual uploaded revision 1,
  // rather than treating the initially empty editor as proof of genesis.
  const initialContent=await a.page.evaluate(async id=>{
    await PocketSyncDeviceStore.open();
    const record=await PocketSyncDeviceStore.readPocket(id);
    const bundle=await PocketSyncCrypto.openMasterKeyBundle(record.deviceEnvelope.record,
      record.deviceWrappingKey,record.deviceEnvelope.context,[]);
    const transport=PocketSyncRemoteClient.createBrowserJsonTransport({serviceRoot:"/pocket-sync/v1"});
    const remote=await PocketSyncRemoteClient.createContentService({transport}).downloadEncryptedRecord({
      apiVersion:1,operationId:crypto.randomUUID(),syncedPocketId:id,revision:1
    });
    const payload=await PocketSyncCrypto.openContent(remote.encryptedRecord,bundle.masterKey,record.content.context);
    const local=await PocketSyncCrypto.openContent(record.content.record,bundle.masterKey,record.content.context);
    const normalised=normaliseInput(payload);
    const empty=value=>Array.isArray(value)&&value.length===0;
    return {revision:remote.revision,localRevision:record.content.context.revision,
      same:JSON.stringify(payload)===JSON.stringify(local),
      schema:payload.schema,blank:empty(payload.mainThoughtTree)&&empty(payload.mainThoughtTreeTombstones)
        &&empty(payload.data?.mainThoughtTree)&&empty(payload.data?.mainThoughtTreeTombstones)
        &&empty(normalised.nodes)&&empty(normalised.tombstones)};
  },pocket);
  assert.deepEqual(initialContent,{revision:1,localRevision:1,same:true,schema:"portal.export.v1",blank:true});
  assert.deepEqual(await contents(a.page),[]);
  const root=await beginRootCapture(a.page);
  await typeAndCommit(a.page,root,"Call electrician.");
  const child=await a.page.evaluate(id=>{insertChildUnder(id);return state.inlineEdit.id;},root);
  await typeAndCommit(a.page,child,"Ask about downstairs lighting.");
  const save=async client=>{
    const start=client.responses.length;
    const detailed=await client.page.evaluate(async()=>{const r=await exportTree({returnDetails:true,downloadFallback:false});return {ok:r.ok,dirty:hasPocketUnsavedChanges(),reason:window.PocketStarlingSaveDiagnostic?.getLatest()?.failureCode ?? null};});
    const result={ok:detailed.ok,dirty:detailed.dirty};
    if (!result.ok || result.dirty) await diagnoseWe01(client,start,"restricted-save",detailed.reason);
    assert.deepEqual(result,{ok:true,dirty:false});
    const calls=client.responses.slice(start);
    const settlements=calls.filter(x=>x.route===ROUTES.compareAndSetShadowHead&&x.response.request().postDataJSON().workingEdition==="settle");
    assert.equal(settlements.length,1);
    const sent=settlements[0].response.request().postDataJSON();
    const receipt=calls.filter(x=>x.route===ROUTES.readShadowHead&&x.response.request().postDataJSON().workingEdition==="receipt");
    assert.equal(receipt.length,1);
    assert.equal((await receipt[0].response.json()).status,"committed");
    assert.equal(calls.filter(x=>x.route===ROUTES.conditionalUpload).length,0);
    const head=await observeRestrictedReceipt(sql,pocket,sent);
    return {sent,head};
  };
  const first=await save(a);
  const canonA=await readRestrictedCanon(a.page,pocket);
  assert.equal(first.sent.expectedHead.revision,1);
  assert.equal(first.head.revision,2);
  assert.deepEqual(canonA.metadata.lastChange.originalHead,first.sent.expectedHead);
  assert.equal(canonA.metadata.units.length,2);
  assert.equal(canonA.nodes.length,2);
  assert.deepEqual(canonA.head,first.head);
  const rootA=canonA.metadata.units.find(x=>x.nodeId===root);
  const childA=canonA.metadata.units.find(x=>x.nodeId===child);
  assert.ok(rootA.unitId!==root&&childA.unitId!==child&&rootA.unitId!==childA.unitId);
  assert.equal(canonA.nodes.find(x=>x.id===child).parentId,root);
  const b=await openBrowser(browser,origin,true);
  assert.equal((await b.context.cookies(origin)).length,0);
  assert.equal(await deviceId(b.page,pocket),null);
  assert.deepEqual(await contents(b.page),[]);
  assert.equal((await openWithSyncedFixturePasskey(b,a,prf,true)).ok,true);
  const canonB=await readRestrictedCanon(b.page,pocket);
  assert.deepEqual(canonB,canonA);
  await b.page.evaluate(id=>{state.selectedId=id;renameSelected();},root);
  await typeAndCommit(b.page,root,"Email electrician.");
  const second=await save(b);
  const canonC=await readRestrictedCanon(b.page,pocket);
  const rootC=canonC.metadata.units.find(x=>x.nodeId===root);
  assert.equal(rootC.unitId,rootA.unitId);
  assert.notEqual(rootC.versionId,rootA.versionId);
  assert.deepEqual(canonC.metadata.units.find(x=>x.nodeId===child),childA);
  assert.notEqual(first.sent.operationId,second.sent.operationId);
  assert.notEqual(canonC.metadata.lastChange.changeId,canonA.metadata.lastChange.changeId);
  // Genuine committed operation with dropped HTTP acknowledgement and
  // unavailable receipt. Open must recover the exact receipt, not resubmit.
  const casUrl=origin+SERVICE_ROOT+ROUTES.compareAndSetShadowHead;
  const readUrl=origin+SERVICE_ROOT+ROUTES.readShadowHead;
  let lostRequest=null,settleCount=0;
  const dropAck=async route=>{
    const request=route.request().postDataJSON();
    if(request.workingEdition!=="settle")return route.continue();
    settleCount++;
    if(settleCount!==1)return route.abort();
    lostRequest=request;
    await route.continue();
  };
  const dropReceipt=route=>route.request().postDataJSON().workingEdition==="receipt"?route.abort():route.continue();
  await b.page.evaluate(id=>{state.selectedId=id;renameSelected();},root);
  await typeAndCommit(b.page,root,"Message electrician.");
  await b.page.route(casUrl,dropAck);
  await b.page.route(readUrl,dropReceipt);
  await b.page.evaluate(()=>window.__we01NativeAckFault.arm());
  let unsettled,nativeAck;
  try{
    unsettled=await b.page.evaluate(async()=>{const r=await exportTree({returnDetails:true,downloadFallback:false});return {ok:r.ok,dirty:hasPocketUnsavedChanges()};});
  }finally{
    try{nativeAck=await b.page.evaluate(()=>window.__we01NativeAckFault.stop());}
    finally{await b.page.unroute(casUrl,dropAck);await b.page.unroute(readUrl,dropReceipt);}
  }
  assert.equal(nativeAck.status,200,"Require native restricted settlement before dropping ACK");
  assert.equal(settleCount,1);
  assert.deepEqual(unsettled,{ok:false,dirty:true});
  const committed=await observeRestrictedReceipt(sql,pocket,lostRequest);
  const pending=await protectedCustodyFingerprint(b.page,pocket);
  const recoveryStart=b.responses.length;
  await b.page.reload();
  const recovered=await b.page.evaluate(()=>PocketSyncActiveIntegration.openExisting());
  assert.equal(recovered.ok,true);
  const recoveryCalls=b.responses.slice(recoveryStart);
  assert.equal(recoveryCalls.filter(x=>x.route===ROUTES.compareAndSetShadowHead||x.route===ROUTES.conditionalUpload).length,0);
  const recoveryReceipts=recoveryCalls.filter(x=>x.route===ROUTES.readShadowHead&&x.response.request().postDataJSON().workingEdition==="receipt");
  assert.equal(recoveryReceipts.length,1);
  assert.equal(recoveryReceipts[0].response.request().postDataJSON().operationId,lostRequest.operationId);
  assert.equal((await recoveryReceipts[0].response.json()).status,"committed");
  assert.ok((await protectedCustodyFingerprint(b.page,pocket)).revision>pending.revision);
  const recoveredCanon=await readRestrictedCanon(b.page,pocket);
  assert.deepEqual(recoveredCanon.head,committed);
  assert.equal(recoveredCanon.nodes.find(x=>x.id===root).label,"Message electrician.");
  assert.equal(recoveredCanon.metadata.units.find(x=>x.nodeId===root).unitId,rootA.unitId);

  await application.withdrawWorkingEdition({accountId:initial.record.accountId,syncedPocketId:pocket,right:"receipt"});
  const before=await sqlState(sql,pocket);
  await b.page.evaluate(id=>{state.selectedId=id;renameSelected();},root);
  await typeAndCommit(b.page,root,"Phone electrician.");
  const uncertain=await b.page.evaluate(async()=>{const r=await exportTree({returnDetails:true,downloadFallback:false});return {ok:r.ok,dirty:hasPocketUnsavedChanges()};});
  assert.deepEqual(uncertain,{ok:false,dirty:true});
  const after=await sqlState(sql,pocket);
  assert.equal(after.revision,before.revision+1);
  const retained=await protectedCustodyFingerprint(b.page,pocket);
  assert.ok(retained);
  await b.page.reload();
  const refused=await b.page.evaluate(()=>PocketSyncActiveIntegration.openExisting());
  assert.equal(refused.ok,false);
  assert.deepEqual(await protectedCustodyFingerprint(b.page,pocket),retained);
  assert.deepEqual(await sqlState(sql,pocket),after);
});


// New real-controls witness; prior native, legacy and restricted witnesses remain intact.
async function we01Door(page, action, selector, nextSelector) {
  await page.locator("#treeRoot").getByRole("button",{name:action,exact:true}).click();
  const choice=page.locator(selector+":visible");
  const next=page.locator(".vaultDialogOverlay:has(#syncSetupTitle)").locator(nextSelector+":visible");
  await choice.or(next).first().waitFor({state:"visible"});
  if (await choice.isVisible()) await choice.click();
  await next.waitFor({state:"visible"});
}
const WE01_SETUP_REASONS = new Set(["ownerless-account-ready","ownerless-activated","ownerless-attempt-exists","ownerless-first-create-unavailable","ownerless-foundation-unavailable","ownerless-target-stale","ownerless-local-staging-failed","ownerless-first-use-failed","ownerless-account-ready-failed","ownerless-account-binding-attention","ownerless-activation-state-invalid","first-create-authentication-failed","ownerless-content-committed","ownerless-device-envelope-committed","ownerless-prf-envelope-committed","ownerless-prf-envelope-skipped","ownerless-recovery-initialised","ownerless-recovery-copy-pending","ownerless-ready-for-adoption"]);
const WE01_SETUP_STAGES = new Set(["account-ready","content-committed","device-envelope-committed","prf-envelope-committed","prf-envelope-skipped","recovery-initialised","recovery-copy-pending","ready-for-adoption","adopted"]);
const WE01_SETUP_RESULTS = new Set(["idle","pending","ok","denied","blocked"]);
const WE01_SETUP_MODES = new Set(["ownerless-create","ownerless-continue","ownerless-attention"]);
const WE01_FIXTURE_STATES = new Set(["idle","pending","credential","prf","NotAllowedError","SecurityError","InvalidStateError","AbortError"]);
function setupLabel(set,value){return set.has(value)?value:"other";}
async function observeSetup(page){
  const raw=await page.evaluate(()=>{
    const overlay=document.querySelector(".vaultDialogOverlay:has(#syncSetupTitle)");
    const primary=overlay?.querySelector(".vaultDialogPrimary");
    return {mode:primary?.dataset.mode,result:overlay?.dataset.we01SetupResult,
      reason:overlay?.dataset.we01SetupReason,stage:overlay?.dataset.we01SetupStage,
      fixture:window.__we01SetupFixtureState?.(),dialog:!!overlay&&!overlay.hidden,
      busy:!!primary?.disabled,focused:document.hasFocus()};
  });
  const v={mode:setupLabel(WE01_SETUP_MODES,raw.mode),result:setupLabel(WE01_SETUP_RESULTS,raw.result),
    reason:setupLabel(WE01_SETUP_REASONS,raw.reason),stage:setupLabel(WE01_SETUP_STAGES,raw.stage),
    fixture:setupLabel(WE01_FIXTURE_STATES,raw.fixture),dialog:raw.dialog===true,busy:raw.busy===true,focused:raw.focused===true};
  console.log("WE01_SETUP mode="+v.mode+" result="+v.result+" reason="+v.reason+" stage="+v.stage
    +" fixture="+v.fixture+" dialog="+v.dialog+" busy="+v.busy+" focused="+v.focused);
  return v;
}
// Verify the actual default surface before deliberately returning to Tree for
// all earlier witness assertions. No scripted opening or focus of Paper.
async function verifyPrimaryLanding(client){
  const page=client.page;
  const surface=page.getByRole("dialog",{name:"Paper writing surface",exact:true});
  const field=surface.getByRole("textbox",{name:"Paper",exact:true});
  await surface.waitFor({state:"visible"});
  await page.waitForFunction(()=>document.activeElement?.id==="paperText"&&document.hasFocus(),null,{timeout:30000});
  assert.equal(await field.inputValue(),"");
  assert.equal(await field.isEditable(),true);
  assert.equal(await surface.evaluate(node=>node.matches(":modal")),true);
  assert.equal(await surface.getByRole("button",{name:"Filter",exact:true}).isEnabled(),true);
  assert.equal(await surface.getByRole("button",{name:"Close editor",exact:true}).isEnabled(),true);
  assert.equal(await page.evaluate(()=>canShowPocketTree()&&canModifyPocket()),true);
  assert.equal(await page.evaluate(()=>PocketSyncUi.isDialogOpen()),false);
  const before=await contents(page),offset=client.responses.length,pages=client.context.pages().length;
  await surface.getByRole("button",{name:"Close editor",exact:true}).click();
  await surface.waitFor({state:"hidden"});
  assert.deepEqual(await contents(page),before);
  assert.equal(client.responses.slice(offset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);
  assert.equal(client.context.pages().length,pages);
  // Ordinary rendering must not reopen Paper after the explicit Tree choice.
  if(before.length) await page.locator("#search").fill("");
  assert.equal(await surface.count(),0);
}
async function we01VisibleCreate(client) {
  const {page,responses}=client;
  const start=responses.length;
  await page.evaluate(async()=>{
    const directory=await navigator.storage.getDirectory();
    window.showSaveFilePicker=()=>directory.getFileHandle("we01-fictional-recovery.json",{create:true});
    const original=navigator.credentials.create;
    let prf=null,fixture="idle";
    navigator.credentials.create=async function(options){
      fixture="pending";
      try {
        const credential=await original.call(this,options);
        fixture="credential";
        const output=credential?.getClientExtensionResults().prf?.results?.first;
        if(output){
          prf={id:credential.id,salt:Array.from(new Uint8Array(options.publicKey.extensions.prf.eval.first)),output:Array.from(new Uint8Array(output))};
          fixture="prf";
        }
        return credential;
      } catch(error) {
        fixture=["NotAllowedError","SecurityError","InvalidStateError","AbortError"].includes(error?.name)?error.name:"other";
        throw error;
      }
    };
    window.__we01SetupFixtureState=()=>fixture;
    window.__we01TakePrf=()=>{navigator.credentials.create=original;delete window.__we01SetupFixtureState;delete window.__we01TakePrf;return prf;};
  });
  try{
    await we01Door(page,"New","#cmdNewSyncedPocket",".vaultDialogCreateAccount");
    const dialog=page.locator(".vaultDialogOverlay:has(#syncSetupTitle)");
    await dialog.getByRole("button",{name:"Create blank fictional Pocket",exact:true}).click();
    console.log("WE01_WRITING_ENTRY create-selected");
    const next=dialog.getByRole("button",{name:"Continue setup",exact:true});
    const paper=page.getByRole("button",{name:"Write a thought",exact:true});
    const visited=new Set();
    for(let step=0;step<10;step++){
      // Observe the settled stage rather than an old visible button.
      await page.waitForFunction(()=>{
        const overlay=document.querySelector(".vaultDialogOverlay:has(#syncSetupTitle)");
        return ["ok","denied","blocked"].includes(overlay?.dataset.we01SetupResult)
          && !overlay?.querySelector(".vaultDialogPrimary")?.disabled;
      },null,{timeout:45000});
      const observed=await observeSetup(page);
      assert.equal(observed.result,"ok","Visible setup must succeed without automatic retry");
      assert.ok(WE01_SETUP_STAGES.has(observed.stage)&&!visited.has(observed.stage),"Setup must advance");
      visited.add(observed.stage);
      if(observed.stage==="adopted") break;
      assert.equal(observed.mode,"ownerless-continue");
      await next.waitFor({state:"visible"});
      await next.click();
    }
    const observePaper=async phase=>{
      const v=await page.evaluate(()=>{
        const button=document.querySelector("#treeRoot .we01BlankPaper .emptyStateAction");
        return {gate:canShowPocketTree()===true,shell:document.body.classList.contains("pocketShellOpen"),
          preview:document.querySelector("#treeRoot").classList.contains("we01PaperPreview"),
          blank:state.nodes.length===0,mounted:!!button,
          visible:!!button&&button.getClientRects().length>0&&getComputedStyle(button).visibility==="visible",
          focused:!!button&&document.activeElement===button,dialog:window.PocketSyncUi?.isDialogOpen?.()===true};
      });
      console.log("WE01_PAPER phase="+phase+" gate="+v.gate+" shell="+v.shell+" preview="+v.preview
        +" blank="+v.blank+" mounted="+v.mounted+" visible="+v.visible+" focused="+v.focused+" dialog="+v.dialog);
      return v;
    };
    await observePaper("adopted");
    try {
      await page.locator(".vaultDialogOverlay:has(#syncSetupTitle)").waitFor({state:"hidden"});
      await verifyPrimaryLanding(client);
      await paper.waitFor({state:"visible"});
      // The old empty-Tree entry remains focused after choosing Tree.
      const ready=await observePaper("ready");
      assert.deepEqual(ready,{gate:true,shell:true,preview:true,blank:true,mounted:true,visible:true,focused:true,dialog:false});
    } catch(error) {
      await observePaper("failure").catch(()=>{});
      throw error;
    }
    console.log("WE01_WRITING_ENTRY blank-ready");
    return await page.evaluate(()=>window.__we01TakePrf());
  }finally{
    await observeSetup(page).catch(()=>{});
    // Bounded status only; no URLs, response bodies or identifiers.
    const labels=new Map([[ROUTES.beginRegistration,"registration-begin"],[ROUTES.finishRegistration,"registration-finish"],
      [ROUTES.readSyncedPocket,"account-binding"],[ROUTES.conditionalUpload,"content-upload"],
      [ROUTES.addEnvelope,"envelope-add"],[ROUTES.initialiseRecovery,"recovery-init"]]);
    for(const entry of responses.slice(start).filter(x=>labels.has(x.route)).slice(0,18)){
      const code=entry.response.status();
      if(Number.isInteger(code)&&code>=100&&code<=599)console.log("WE01_SETUP_HTTP route="+labels.get(entry.route)+" status="+code);
    }
    await page.evaluate(()=>window.__we01TakePrf?.()).catch(()=>{});
  }
}
async function we01VisibleOpen(reader,writer,prf){
  const {credentials}=await writer.cdp.send("WebAuthn.getCredentials",{authenticatorId:writer.authenticatorId});
  assert.equal(credentials.length,1);
  assert.equal(credentials[0].rpId,new URL(reader.page.url()).hostname);
  await reader.cdp.send("WebAuthn.addCredential",{authenticatorId:reader.authenticatorId,credential:credentials[0]});
  await writer.context.close();
  assert.equal(writer.page.isClosed(),true);
  await reader.page.evaluate(({id,salt,output})=>{
    const native=navigator.credentials.get;
    navigator.credentials.get=async function(options){
      const credential=await native.call(this,options);
      const input=options.publicKey.extensions?.prf?.eval?.first;
      if(!input||credential?.getClientExtensionResults().prf?.results?.first)return credential;
      const requested=Array.from(new Uint8Array(input));
      if(credential?.id!==id||requested.length!==salt.length||!requested.every((v,i)=>v===salt[i]))
        throw new Error("Disposable PRF transfer scope mismatch");
      Object.defineProperty(credential,"getClientExtensionResults",{value:()=>({prf:{results:{first:Uint8Array.from(output).buffer}}})});
      return credential;
    };
    window.__we01RestoreGet=()=>{navigator.credentials.get=native;output.fill(0);delete window.__we01RestoreGet;};
  },prf);
  try{
    await we01Door(reader.page,"Open","#cmdOpenSyncedPocket",".vaultDialogPrimary");
    // Open may pass through the existing asynchronous recovery discovery.
    // Wait for the actual Sync dialog action, not any hidden vault button.
    await reader.page.locator(".vaultDialogOverlay:has(#syncSetupTitle)")
      .getByRole("button",{name:"Open synced Pocket",exact:true}).click();
    await reader.page.locator(".vaultDialogOverlay:has(#syncSetupTitle)").waitFor({state:"hidden"});
    await verifyPrimaryLanding(reader);
    await reader.page.locator(".we01PaperPreview .row[data-node-id]").first().waitFor({state:"visible"});
  }finally{
    await reader.page.evaluate(()=>window.__we01RestoreGet?.()).catch(()=>{});
  }
}
async function we01VisibleSave(client,sql,pocket){
  const start=client.responses.length;
  assert.equal(await client.page.evaluate(()=>hasPocketUnsavedChanges()),true);
  await client.page.locator("#btnExportTree").click();
  await client.page.waitForFunction(()=>!hasPocketUnsavedChanges(),null,{timeout:45000});
  const calls=client.responses.slice(start);
  const settlements=calls.filter(x=>x.route===ROUTES.compareAndSetShadowHead&&x.response.request().postDataJSON().workingEdition==="settle");
  assert.equal(settlements.length,1);
  assert.equal(settlements[0].response.status(),200);
  const sent=settlements[0].response.request().postDataJSON();
  const receipts=calls.filter(x=>x.route===ROUTES.readShadowHead&&x.response.request().postDataJSON().workingEdition==="receipt");
  assert.equal(receipts.length,1);
  assert.equal((await receipts[0].response.json()).status,"committed");
  assert.equal(calls.filter(x=>x.route===ROUTES.conditionalUpload).length,0);
  return {sent,head:await observeRestrictedReceipt(sql,pocket,sent)};
}
async function we01Filter(page,query,id){
  const search=page.locator("#search");
  await search.fill(query);
  // A child can also match its authorised parent's path. Verify the exact
  // visible row; do not require an unrelated selection change.
  const row=page.locator(".we01PaperPreview .row[data-node-id="+JSON.stringify(id)+"]");
  await row.waitFor({state:"visible"});
  assert.equal(await row.getAttribute("data-node-id"),id);
  assert.equal(await row.getByRole("button",{name:"Edit thought",exact:true}).count(),1);
}
test("WE01 writing-first: visible capture, Filter, Save and fresh browser continuity",{timeout:240000},t=>runWritingWitness(t,null));
test("WE01 hosted fictional: actual gated HTTPS writing and independent persistent continuity",
  {timeout:300000,skip:process.env.POCKET_WE01_HOSTED_WITNESS!=="1"},t=>runWritingWitness(t,hostedWitnessConfig()));
function hostedWitnessConfig(){
  const origin=process.env.WE01_HOSTED_ORIGIN;
  const commit=process.env.WE01_HOSTED_SHA;
  const policyId=process.env.WE01_HOSTED_POLICY_ID;
  const accessSecret=process.env.WE01_HOSTED_ALPHA_SECRET;
  const db=new URL(process.env.WE01_HOSTED_READONLY_DB);
  // Future independent observer route only; expected name is from the DB receipt.
  const dbName=process.env.WE01_HOSTED_DB_NAME;
  assert.match(origin,/^https:\/\/pocket-we01-fictional(?:-[a-z0-9]+)?\.onrender\.com$/);
  assert.match(commit,/^[a-f0-9]{40}$/);
  assert.match(policyId,/^we01-hosted-[a-f0-9-]{36}$/);
  assert.ok(typeof accessSecret==="string"&&accessSecret.length>=32);
  assert.ok(/^dpg-[a-z0-9]+-a$/.test(db.hostname)&&db.hostname!=="dpg-da4nb8jtqb8s738ckppg-a"
    &&db.hostname===process.env.WE01_HOSTED_DB_HOST&&typeof dbName==="string"&&/^[a-z_][a-z0-9_]{0,62}$/.test(dbName)&&db.pathname==="/"+dbName
    &&db.username==="pocket_we01_witness"&&!!db.password);
  return {origin,commit,policyId,accessSecret,db,dbName};
}
async function runWritingWitness(t,hosted,paper=false){
  const db=hosted?.db||new URL(process.env.POCKET_SYNC_DATABASE_URL);
  if(!hosted) assert.ok(["localhost","127.0.0.1"].includes(db.hostname)&&db.pathname==="/pocket_we01_research");
  const sql=new Pool({connectionString:db.href,...(hosted?{options:"-c default_transaction_read_only=on"}:{})});
  const server=hosted?null:https.createServer({cert:fs.readFileSync(process.env.POCKET_P382_CERT),key:fs.readFileSync(process.env.POCKET_P382_KEY)});
  let application,browser,prf;
  t.after(async()=>{prf?.output.fill(0);try{await browser?.close();}finally{
    if(server?.listening)await new Promise(resolve=>server.close(resolve));
    try{await application?.close();}finally{await sql.end();}
  }});
  const {rows:[version]}=await sql.query("SELECT version()");
  assert.match(version.version,/^PostgreSQL 18\./);
  let origin,policyId;
  if(hosted){
    origin=hosted.origin;policyId=hosted.policyId;
    const {rows:[identity]}=await sql.query("SELECT current_database() AS db, current_user AS role, current_setting('transaction_read_only') AS ro");
    assert.deepEqual(identity,{db:hosted.dbName,role:"pocket_we01_witness",ro:"on"});
    for(const name of ["pocket_sync_records","pocket_sync_heads","pocket_sync_objects"]){
      const {rows:[r]}=await sql.query("SELECT has_table_privilege(current_user,$1,'INSERT,UPDATE,DELETE,TRUNCATE') AS writable",[name]);
      assert.equal(r.writable,false);
      assert.equal((await sql.query("SELECT count(*)::int AS n FROM public."+name)).rows[0].n,0);
    }
  }else{
    server.listen(0,"127.0.0.1");await once(server,"listening");
    origin="https://localhost:"+server.address().port;
    policyId="we01-fictional-"+require("node:crypto").randomUUID();
    application=createSyncServerApplication({trustedOrigin:origin,rpId:"localhost",rpName:"WE01 fictional research",
      serviceRoot:SERVICE_ROOT,postgres:{connectionString:db.href},credentialAlgorithms:[-7],
      ceremonyLifetimeMs:300000,sessionLifetimeMs:2592000000,recoveryProofVerifier:createUnavailableRecoveryProofVerifier(),
      workingEditionPolicy:{schema:"pocket.working-edition.fictional-owner.v1",policyId,expiresAt:new Date(Date.now()+3600000).toISOString()}});
    await application.preflight();
    server.on("request",createProductionIntegrationHandler({application,browserRoot:ROOT,serviceRoot:SERVICE_ROOT}));
  }
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true,args:["--disable-dev-shm-usage"]});
  const a=await openBrowser(browser,origin,false,true,hosted);
  prf=await we01VisibleCreate(a);
  assert.equal(prf?.output.length,32);
  const initialRows=(await sql.query("SELECT record_key, record FROM public.pocket_sync_records WHERE collection='pockets'")).rows;
  assert.equal(initialRows.length,1);
  const pocket=initialRows[0].record_key;
  assert.equal(initialRows[0].record.workingEdition.policyId,policyId);
  assert.equal(initialRows[0].record.workingEdition.stage,"setup");
  assert.equal(initialRows[0].record.revision,1);
  const initialContent=await a.page.evaluate(async id=>{
    await PocketSyncDeviceStore.open();
    const record=await PocketSyncDeviceStore.readPocket(id);
    const bundle=await PocketSyncCrypto.openMasterKeyBundle(record.deviceEnvelope.record,
      record.deviceWrappingKey,record.deviceEnvelope.context,[]);
    const transport=PocketSyncRemoteClient.createBrowserJsonTransport({serviceRoot:"/pocket-sync/v1"});
    const remote=await PocketSyncRemoteClient.createContentService({transport}).downloadEncryptedRecord({
      apiVersion:1,operationId:crypto.randomUUID(),syncedPocketId:id,revision:1
    });
    const payload=await PocketSyncCrypto.openContent(remote.encryptedRecord,bundle.masterKey,record.content.context);
    const local=await PocketSyncCrypto.openContent(record.content.record,bundle.masterKey,record.content.context);
    const normalised=normaliseInput(payload);
    const empty=value=>Array.isArray(value)&&value.length===0;
    return {revision:remote.revision,localRevision:record.content.context.revision,
      same:JSON.stringify(payload)===JSON.stringify(local),
      schema:payload.schema,blank:empty(payload.mainThoughtTree)&&empty(payload.mainThoughtTreeTombstones)
        &&empty(payload.data?.mainThoughtTree)&&empty(payload.data?.mainThoughtTreeTombstones)
        &&empty(normalised.nodes)&&empty(normalised.tombstones)};
  },pocket);
  assert.deepEqual(initialContent,{revision:1,localRevision:1,same:true,schema:"portal.export.v1",blank:true});
  assert.deepEqual(await contents(a.page),[]);
  const input=a.page.locator("input.labelEdit:visible");
  let root, paperInitial;
  if(paper){
    const created=await runBlankPaperCapture(a,sql,pocket);
    root=created.root;paperInitial=created.canon;
  }else{
    await a.page.getByRole("button",{name:"Write a thought",exact:true}).click();
    await input.waitFor({state:"visible"});
    root=await input.getAttribute("data-edit-id");
    assert.ok(root);
    await typeAndCommit(a.page,root,"Call electrician.");
  }
  const rootRow=a.page.locator('.row[data-node-id='+JSON.stringify(root)+']');
  await rootRow.getByRole("button",{name:"Add child",exact:true}).click();
  await input.waitFor({state:"visible"});
  const child=await input.getAttribute("data-edit-id");
  assert.ok(child&&child!==root);
  await typeAndCommit(a.page,child,"Ask about downstairs lighting.");
  const first=await we01VisibleSave(a,sql,pocket);
  const canonA=await readRestrictedCanon(a.page,pocket);
  assert.equal(first.head.revision,paper ? 3 : 2);
  assert.deepEqual(canonA.head,first.head);
  if(paper){
    // Canon versions include the node's ordered child-sequence ref, not just
    // its payload. Child insertion must advance the parent version, never
    // replace its unit identity or modify its title/body.
    const prior=paperInitial.metadata.units.find(x=>x.nodeId===root);
    const parent=canonA.metadata.units.find(x=>x.nodeId===root);
    const added=canonA.metadata.units.find(x=>x.nodeId===child);
    const accepted=await readPaperCanon(a.page,pocket);
    const change=canonA.metadata.lastChange;
    const parentEffect=change.effects.find(x=>x.nodeId===root);
    const childEffect=change.effects.find(x=>x.nodeId===child);
    const sameNode=!!prior&&!!parent&&prior.nodeId===parent.nodeId;
    const sameUnit=!!prior&&!!parent&&prior.unitId===parent.unitId;
    const advanced=!!prior&&!!parent&&prior.versionId!==parent.versionId;
    const sameContent=JSON.stringify(accepted.nodes.find(x=>x.id===root))===JSON.stringify(paperInitial.nodes.find(x=>x.id===root));
    const linkedParent=!!parentEffect&&!!prior&&!!parent&&parentEffect.unitId===prior.unitId
      &&parentEffect.originalVersionId===prior.versionId&&parentEffect.acceptedVersionId===parent.versionId;
    const linkedChild=!!childEffect&&!!added&&childEffect.unitId===added.unitId
      &&childEffect.originalVersionId===null&&childEffect.acceptedVersionId===added.versionId;
    console.log("PAPER_STRUCTURE node="+sameNode+" unit="+sameUnit+" advanced="+advanced+
      " content="+sameContent+" parent="+linkedParent+" child="+linkedChild);
    assert.ok(prior&&parent&&added);
    assert.equal(parent.nodeId,prior.nodeId);
    assert.equal(parent.unitId,prior.unitId);
    assert.notEqual(parent.versionId,prior.versionId);
    assert.deepEqual(parent,{...prior,versionId:parent.versionId});
    assert.deepEqual(accepted.head,first.head);
    assert.deepEqual(accepted.metadata,canonA.metadata);
    assert.deepEqual(accepted.nodes.find(x=>x.id===root),paperInitial.nodes.find(x=>x.id===root));
    assert.deepEqual(accepted.nodes.find(x=>x.id===child),{id:child,parentId:root,label:"Ask about downstairs lighting.",text:""});
    assert.deepEqual(change.originalHead,paperInitial.head);
    assert.deepEqual(canonA.metadata.acceptedChanges,[...paperInitial.metadata.acceptedChanges,change.changeId]);
    assert.equal(change.effects.length,2);
    assert.deepEqual(parentEffect,{nodeId:root,unitId:prior.unitId,originalVersionId:prior.versionId,acceptedVersionId:parent.versionId});
    assert.deepEqual(childEffect,{nodeId:child,unitId:added.unitId,originalVersionId:null,acceptedVersionId:added.versionId});
  }
  assert.equal(canonA.metadata.units.length,2);
  assert.equal(canonA.nodes.length,2);
  const rootA=canonA.metadata.units.find(x=>x.nodeId===root);
  const childA=canonA.metadata.units.find(x=>x.nodeId===child);
  assert.ok(rootA.unitId!==root&&childA.unitId!==child&&rootA.unitId!==childA.unitId);
  assert.equal(canonA.nodes.find(x=>x.id===child).parentId,root);
  // Reverse-order prefixes must match actual rows, not a separate store.
  await we01Filter(a.page,"light down about ask",child);
  await we01Filter(a.page,"elec cal",root);
  await a.page.locator("#search").fill("");
  await rootRow.waitFor({state:"visible"});
  const b=await openBrowser(browser,origin,false,true,hosted);
  await b.page.setViewportSize({width:390,height:844});
  if(hosted){
    assert.deepEqual((await b.context.cookies(origin)).map(x=>x.name),["__Host-pocket-alpha-access"]);
    const status=await b.page.evaluate(async ({root,route})=>(await fetch(root+route,{method:"POST",
      headers:{"Content-Type":"application/json"},body:JSON.stringify({apiVersion:1,operationId:crypto.randomUUID(),
        accountIntent:"create-new-account",deviceId:crypto.randomUUID()})})).status,{root:SERVICE_ROOT,route:ROUTES.beginRegistration});
    assert.equal(status,409);
    assert.equal((await sql.query("SELECT count(*)::int AS n FROM public.pocket_sync_records WHERE collection='accounts'")).rows[0].n,1);
  }else assert.equal((await b.context.cookies(origin)).length,0);
  assert.equal(await deviceId(b.page,pocket),null);
  await we01VisibleOpen(b,a,prf);
  assert.deepEqual(await readRestrictedCanon(b.page,pocket),canonA);
  await we01Filter(b.page,"elec cal",root);
  await b.page.locator("#search").fill("");
  await b.page.locator('.row[data-node-id='+JSON.stringify(root)+']').getByRole("button",{name:"Edit thought",exact:true}).click();
  await typeAndCommit(b.page,root,"Email electrician.");
  const second=await we01VisibleSave(b,sql,pocket);
  const canonB=await readRestrictedCanon(b.page,pocket);
  const rootB=canonB.metadata.units.find(x=>x.nodeId===root);
  assert.deepEqual(canonB.head,second.head);
  assert.equal(second.head.revision,first.head.revision+1);
  assert.notEqual(first.sent.operationId,second.sent.operationId);
  assert.equal(rootB.unitId,rootA.unitId);
  assert.notEqual(rootB.versionId,rootA.versionId);
  assert.deepEqual(canonB.metadata.units.find(x=>x.nodeId===child),childA);
  await we01Filter(b.page,"elec ema",root);
  if(paper){
    // The old title remains actual Paper text; Filter searches body as well.
    await we01Filter(b.page,"cal",root);
    const accepted=await readPaperCanon(b.page,pocket);
    assert.deepEqual(accepted.head,second.head);
    assert.equal(accepted.nodes.find(x=>x.id===root).label,"Email electrician.");
    assert.equal(accepted.nodes.find(x=>x.id===root).text,paperInitial.nodes[0].text);
    await b.page.locator("#search").fill("notpresentfictionalprefix");
  }else await b.page.locator("#search").fill("cal");
  await b.page.locator('.row[data-node-id='+JSON.stringify(root)+']').waitFor({state:"hidden"});
  assert.equal(await b.page.locator('.row[data-node-id='+JSON.stringify(root)+']').count(),0);
  await b.page.locator("#search").fill("");
  const aFresh=await openBrowser(browser,origin,false,true,hosted);
  if(hosted) assert.deepEqual((await aFresh.context.cookies(origin)).map(x=>x.name),["__Host-pocket-alpha-access"]);
  else assert.equal((await aFresh.context.cookies(origin)).length,0);
  assert.equal(await deviceId(aFresh.page,pocket),null);
  await we01VisibleOpen(aFresh,b,prf);
  assert.deepEqual(await readRestrictedCanon(aFresh.page,pocket),canonB);
  await we01Filter(aFresh.page,"elec ema",root);
  assert.equal((await readRestrictedCanon(aFresh.page,pocket)).nodes.find(x=>x.id===root).label,"Email electrician.");
  if(paper)await runPaperWitness(browser,origin,aFresh,prf,sql,pocket,root,child,canonB);
}

async function readPaperCanon(page,pocket,includeCaptureTimes=false,includeCopyProvenance=false,includeSemantic=false) {
  // Independent accepted-content read, not the Save controller's cached state.
  return page.evaluate(async ({id,includeCaptureTimes,includeCopyProvenance,includeSemantic}) => {
    await PocketSyncDeviceStore.open();
    const record = await PocketSyncDeviceStore.readPocket(id);
    const bundle = await PocketSyncCrypto.openMasterKeyBundle(record.deviceEnvelope.record,
      record.deviceWrappingKey,record.deviceEnvelope.context,[],{semanticAuthority:true});
    const transport = PocketSyncRemoteClient.createBrowserJsonTransport({serviceRoot:"/pocket-sync/v1"});
    const service = PocketSyncRemoteClient.createObjectHeadService({transport});
    const opened = await PocketStarlingRemoteOpenShadow.createRemoteOpener({
      objectHeadService:service,operationIdFactory:()=>crypto.randomUUID()
    }).openRemote({masterKey:bundle.masterKey,context:{syncedPocketId:id},semanticAuthority:bundle.semanticAuthority});
    if (opened.outcome !== "opened") throw new Error("Independent Canon open failed");
    const result = await PocketStarlingMaterializeShadow.materializeAccepted(opened.session);
    const value = result.document?.dataExtras?.[PocketStarlingLogicalEditShadow.WE01_CANON_KEY];
    if (!result.ok || !PocketStarlingLogicalEditShadow.validEditionMetadata(value,id))
      throw new Error("Canonical provenance missing");
    const snapshot={head:opened.head,metadata:value,nodes:result.document.nodes.map(node=>({id:node.id,parentId:node.parentId,label:node.label,text:PocketNodeContent.readNode(node).text}))};
    if(includeCaptureTimes) snapshot.captureTimes=Object.fromEntries(result.document.nodes.map(n=>[n.id,n.paperCapturedAt||null]));
    if(includeCopyProvenance) {
      snapshot.copyProvenance=Object.fromEntries(result.document.nodes.map(n=>[n.id,n.paperCopiedFrom||null]));
      snapshot.versionTimes=Object.fromEntries(result.document.nodes.map(n=>[n.id,n.updatedAt||null]));
      snapshot.nodeKeys=Object.fromEntries(result.document.nodes.map(n=>[n.id,Object.keys(n).sort()]));
    }
    if(includeSemantic) {
      snapshot.connections=Object.fromEntries(result.document.nodes.map(n=>[n.id,n.paperConnectedTo||[]]));
      snapshot.orders=Object.fromEntries(result.document.nodes.map(n=>[n.id,n.order]));
    }
    return snapshot;
  },{id:pocket,includeCaptureTimes,includeCopyProvenance,includeSemantic});
}

async function paperIntegratedObservation(page,phase){
  let observation={mounted:false,active:false,writable:false,ready:false,focused:false};
  try{
    observation=await page.evaluate(()=>{
      const surface=document.getElementById("pocketIntegratedPaper"),field=document.getElementById("paperText");
      return {mounted:surface?.open===true,active:!!field&&document.activeElement===field,
        writable:!!field&&!field.readOnly,ready:window.PocketNodePopoutEditor?.isIntegratedPaperOpen?.()===true,
        focused:document.hasFocus()};
    });
  }catch(_error){}
  console.log("PAPER_INTEGRATED phase="+phase+" mounted="+observation.mounted+" active="+observation.active+
    " writable="+observation.writable+" ready="+observation.ready+" focused="+observation.focused);
}
async function runBlankPaperCapture(client,sql,pocket){
  const page=client.page;
  const entry=page.getByRole("button",{name:"Write on Paper",exact:true});
  const surface=page.getByRole("dialog",{name:"Paper writing surface",exact:true});
  const field=surface.getByRole("textbox",{name:"Paper",exact:true});
  const start=client.responses.length;
  await entry.click();
  await field.waitFor({state:"visible"});
  await page.waitForFunction(()=>document.activeElement?.id==="paperText");
  assert.equal(await field.inputValue(),"");
  assert.equal(await field.isEditable(),true);
  assert.equal(await surface.evaluate(node=>node.matches(":modal")),true);
  assert.deepEqual(await contents(page),[]);
  await page.keyboard.type("Discard this fictional draft.");
  assert.deepEqual(await contents(page),[]);
  await surface.getByRole("button",{name:"Close editor",exact:true}).click();
  await surface.getByRole("dialog",{name:"Unsaved changes"}).waitFor({state:"visible"});
  await surface.getByRole("button",{name:"Exit without saving",exact:true}).click();
  await surface.waitFor({state:"hidden"});
  assert.deepEqual(await contents(page),[]);
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);
  assert.equal(client.responses.slice(start).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  await entry.click();
  await field.waitFor({state:"visible"});
  await page.waitForFunction(()=>document.activeElement?.id==="paperText");
  await page.keyboard.type("Call electrician.");
  await field.press("Enter");
  await field.pressSequentially("A new Paper paragraph.");
  const expected="Call electrician.\nA new Paper paragraph.";
  assert.equal(await field.inputValue(),expected);
  assert.deepEqual(await contents(page),[]);
  const beforeSave=client.responses.length;
  await surface.getByRole("button",{name:"save",exact:true}).click();
  await surface.locator("#paperSaveState.saved").waitFor({state:"visible",timeout:45000});
  assert.equal(await surface.locator("#paperSaveState").textContent(),"saved");
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);
  const settlements=client.responses.slice(beforeSave).filter(x=>x.route===ROUTES.compareAndSetShadowHead&&x.response.request().postDataJSON().workingEdition==="settle");
  assert.equal(settlements.length,1);
  assert.equal(settlements[0].response.status(),200);
  const head=await observeRestrictedReceipt(sql,pocket,settlements[0].response.request().postDataJSON());
  assert.equal(head.revision,2);
  const canon=await readPaperCanon(page,pocket);
  assert.deepEqual(canon.head,head);
  assert.equal(canon.nodes.length,1);
  const root=canon.nodes[0].id;
  assert.ok(root);
  assert.equal(canon.nodes[0].label,"Call electrician.");
  assert.equal(canon.nodes[0].parentId,"root");
  assert.equal(canon.nodes[0].text,expected);
  assert.equal(canon.metadata.units.length,1);
  assert.ok(canon.metadata.units[0].unitId!==root);
  await surface.getByRole("button",{name:"Close editor",exact:true}).click();
  await surface.waitFor({state:"hidden"});
  await page.locator('.row[data-node-id='+JSON.stringify(root)+']').getByRole("button",{name:"Open Paper",exact:true}).waitFor({state:"visible"});
  return {root,canon};
}
async function runPaperWitness(browser,origin,client,prf,sql,pocket,root,child,before){
  const page=client.page;
  await page.locator("#search").fill("");
  const row=page.locator('.row[data-node-id='+JSON.stringify(root)+']');
  const pagesBefore=client.context.pages().length;
  await row.getByRole("button",{name:"Open Paper",exact:true}).click();
  const surface=page.getByRole("dialog",{name:"Paper writing surface",exact:true});
  const field=surface.getByRole("textbox",{name:"Paper",exact:true});
  try{
    await field.waitFor({state:"visible"});
    // Same initial-focus predicate, not a test-driven click or focus.
    await page.waitForFunction(()=>document.activeElement?.id==="paperText",null,{polling:100,timeout:30000});
    assert.equal(await field.isEditable(),true);
    assert.equal(await surface.getByRole("button",{name:"save",exact:true}).isEnabled(),true);
    assert.equal(await page.evaluate(()=>PocketNodePopoutEditor.isIntegratedPaperOpen()),true);
    assert.equal(await surface.evaluate(node=>node.matches(":modal")),true);
    assert.equal(client.context.pages().length,pagesBefore);
  }finally{await paperIntegratedObservation(page,"first");}
  // The initial blank-Paper capture must survive both fresh browser opens.
  assert.equal(await field.inputValue(),"Call electrician.\nA new Paper paragraph.");
  await field.press("Control+a");
  await field.press("Backspace");
  assert.equal(await field.inputValue(),"");
  assert.equal(await surface.locator("#titleInput").isVisible(),false);
  // Send keys to the active document, rather than a locator that focuses itself.
  await page.keyboard.type("First paragraph.");
  assert.equal(await field.inputValue(),"First paragraph.");
  await field.press("Enter");
  await field.pressSequentially("Second paragraph.");
  await field.press("Tab");
  assert.equal(await field.inputValue(),"First paragraph.\n  Second paragraph.");
  await field.press("Shift+Tab");
  assert.equal(await field.inputValue(),"First paragraph.\nSecond paragraph.");
  await field.press("Control+z");
  assert.equal(await field.inputValue(),"First paragraph.\n  Second paragraph.");
  await field.press("Control+Shift+z");
  assert.equal(await field.inputValue(),"First paragraph.\nSecond paragraph.");
  await field.press("Home");
  await field.press("Shift+End");
  // Native selected-text copying/pasting within the same Main document.
  await page.bringToFront();
  await field.press("Control+c");
  await field.press("Control+End");
  await field.press("Enter");
  await field.press("Control+v");
  assert.equal(await field.inputValue(),"First paragraph.\nSecond paragraph.\nSecond paragraph.");
  await field.press("Control+z");
  assert.equal(await field.inputValue(),"First paragraph.\nSecond paragraph.\n");
  await field.press("Control+Shift+z");
  const expected="First paragraph.\nSecond paragraph.\nSecond paragraph.";
  assert.equal(await field.inputValue(),expected);
  assert.equal(await page.evaluate(()=>PocketNodePopoutWindow.hasUnsavedChanges()),true);
  const start=client.responses.length;
  await surface.getByRole("button",{name:"save",exact:true}).click();
  await surface.locator("#paperSaveState.saved").waitFor({state:"visible",timeout:45000});
  assert.equal(await surface.locator("#paperSaveState").textContent(),"saved");
  assert.equal(await page.evaluate(()=>PocketNodePopoutWindow.hasUnsavedChanges()),false);
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);
  const settlements=client.responses.slice(start).filter(x=>x.route===ROUTES.compareAndSetShadowHead&&x.response.request().postDataJSON().workingEdition==="settle");
  assert.equal(settlements.length,1);
  assert.equal(settlements[0].response.status(),200);
  const head=await observeRestrictedReceipt(sql,pocket,settlements[0].response.request().postDataJSON());
  assert.equal(head.revision,before.head.revision+1);
  const after=await readPaperCanon(page,pocket);
  assert.deepEqual(after.head,head);
  assert.equal(after.nodes.find(x=>x.id===root).text,expected);
  assert.equal(after.nodes.find(x=>x.id===root).label,"Email electrician.");
  assert.equal(after.metadata.units.find(x=>x.nodeId===root).unitId,before.metadata.units.find(x=>x.nodeId===root).unitId);
  assert.notEqual(after.metadata.units.find(x=>x.nodeId===root).versionId,before.metadata.units.find(x=>x.nodeId===root).versionId);
  assert.deepEqual(after.metadata.units.find(x=>x.nodeId===child),before.metadata.units.find(x=>x.nodeId===child));
  await surface.getByRole("button",{name:"Close editor",exact:true}).click();
  await surface.waitFor({state:"hidden"});
  assert.equal(await page.evaluate(()=>PocketNodePopoutEditor.isIntegratedPaperOpen()),false);
  assert.equal(client.context.pages().length,pagesBefore);
  await row.getByRole("button",{name:"Open Paper",exact:true}).waitFor({state:"visible"});
  const fresh=await openBrowser(browser,origin,false,true,null);
  assert.equal((await fresh.context.cookies(origin)).length,0);
  assert.equal(await deviceId(fresh.page,pocket),null);
  await we01VisibleOpen(fresh,client,prf);
  assert.deepEqual(await readPaperCanon(fresh.page,pocket),after);
  const freshPages=fresh.context.pages().length;
  const freshRow=fresh.page.locator('.row[data-node-id='+JSON.stringify(root)+']');
  await freshRow.getByRole("button",{name:"Open Paper",exact:true}).click();
  const reopened=fresh.page.getByRole("dialog",{name:"Paper writing surface",exact:true});
  const text=reopened.getByRole("textbox",{name:"Paper",exact:true});
  try{
    await text.waitFor({state:"visible"});
    await fresh.page.waitForFunction(()=>document.activeElement?.id==="paperText",null,{polling:100,timeout:30000});
    assert.equal(await text.isEditable(),true);
    assert.equal(await fresh.page.evaluate(()=>PocketNodePopoutEditor.isIntegratedPaperOpen()),true);
    assert.equal(await reopened.evaluate(node=>node.matches(":modal")),true);
    assert.equal(fresh.context.pages().length,freshPages);
  }finally{await paperIntegratedObservation(fresh.page,"reopen");}
  assert.equal(await text.inputValue(),expected);
  await text.press("Control+End");
  await text.press("Enter");
  await text.pressSequentially("Continue writing.");
  assert.equal(await text.inputValue(),expected+"\nContinue writing.");
  assert.equal(await fresh.page.evaluate(()=>PocketNodePopoutWindow.hasUnsavedChanges()),true);
  await reopened.getByRole("button",{name:"Close editor",exact:true}).click();
  await reopened.getByRole("dialog",{name:"Unsaved changes"}).waitFor({state:"visible"});
  await reopened.getByRole("button",{name:"Go back to editing",exact:true}).click();
  assert.equal(await text.inputValue(),expected+"\nContinue writing.");
  await reopened.getByRole("button",{name:"Close editor",exact:true}).click();
  await reopened.getByRole("dialog",{name:"Unsaved changes"}).waitFor({state:"visible"});
  await reopened.getByRole("button",{name:"Exit without saving",exact:true}).click();
  await reopened.waitFor({state:"hidden"});
  assert.equal(await fresh.page.evaluate(()=>PocketNodePopoutWindow.hasUnsavedChanges()),false);
  assert.equal(fresh.context.pages().length,freshPages);
  await freshRow.getByRole("button",{name:"Open Paper",exact:true}).waitFor({state:"visible"});
  assert.deepEqual(await readPaperCanon(fresh.page,pocket),after);
  await runContinuousPaperCapture(browser,origin,fresh,prf,sql,pocket,after,root,child);
}

async function runContinuousPaperCapture(browser,origin,client,prf,sql,pocket,baseline,root,child){
  const page=client.page;
  const rootRow=page.locator('.row[data-node-id='+JSON.stringify(root)+']');
  const childRow=page.locator('.row[data-node-id='+JSON.stringify(child)+']');
  await page.locator("#search").fill("");
  const expand=rootRow.getByRole("button",{name:"Expand branch",exact:true});
  if(await expand.count()) await expand.click();
  await childRow.getByRole("button",{name:"Select branch",exact:true}).click();
  assert.equal(await page.evaluate(()=>state.selectedId),child);
  const entry=page.getByRole("button",{name:"Write on Paper",exact:true});
  const surface=page.getByRole("dialog",{name:"Paper writing surface",exact:true});
  const field=surface.getByRole("textbox",{name:"Paper",exact:true});
  const localBefore=await contents(page);
  const pagesBefore=client.context.pages().length;
  const start=client.responses.length;
  await entry.click();
  await field.waitFor({state:"visible"});
  await page.waitForFunction(()=>document.activeElement?.id==="paperText");
  assert.equal(await field.inputValue(),"");
  assert.equal(await field.isEditable(),true);
  assert.deepEqual(await contents(page),localBefore);
  await page.keyboard.type("Discard a populated Pocket draft.");
  assert.deepEqual(await contents(page),localBefore);
  await surface.getByRole("button",{name:"Close editor",exact:true}).click();
  await surface.getByRole("button",{name:"Exit without saving",exact:true}).click();
  await surface.waitFor({state:"hidden"});
  assert.deepEqual(await readPaperCanon(page,pocket),baseline);
  assert.equal(client.responses.slice(start).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);
  await entry.click();
  await field.waitFor({state:"visible"});
  await page.waitForFunction(()=>document.activeElement?.id==="paperText");
  await page.keyboard.type("Garden plan.");
  await field.press("Enter");
  await field.pressSequentially("Plant fictional herbs.");
  const firstText="Garden plan.\nPlant fictional herbs.";
  assert.equal(await field.inputValue(),firstText);
  assert.deepEqual(await contents(page),localBefore);

  async function proveNew(before,title,body,offset){
    const settlements=client.responses.slice(offset).filter(x=>x.route===ROUTES.compareAndSetShadowHead&&x.response.request().postDataJSON().workingEdition==="settle");
    assert.equal(settlements.length,1);
    assert.equal(settlements[0].response.status(),200);
    const head=await observeRestrictedReceipt(sql,pocket,settlements[0].response.request().postDataJSON());
    assert.equal(head.revision,before.head.revision+1);
    const accepted=await readPaperCanon(page,pocket);
    assert.deepEqual(accepted.head,head);
    assert.equal(accepted.nodes.length,before.nodes.length+1);
    assert.equal(accepted.metadata.units.length,before.metadata.units.length+1);
    for(const node of before.nodes) assert.deepEqual(accepted.nodes.find(x=>x.id===node.id),node);
    for(const unit of before.metadata.units) assert.deepEqual(accepted.metadata.units.find(x=>x.nodeId===unit.nodeId),unit);
    const added=accepted.nodes.find(x=>!before.nodes.some(n=>n.id===x.id));
    assert.ok(added);
    assert.deepEqual(added,{id:added.id,parentId:"root",label:title,text:body});
    const unit=accepted.metadata.units.find(x=>x.nodeId===added.id);
    assert.ok(unit&&unit.unitId!==added.id&&!before.metadata.units.some(x=>x.unitId===unit.unitId));
    assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);
    return {accepted,id:added.id};
  }

  const firstOffset=client.responses.length;
  await surface.getByRole("button",{name:"save & new",exact:true}).click();
  await page.waitForFunction(()=>document.activeElement?.id==="paperText"&&document.activeElement.value===""&&!document.activeElement.readOnly,null,{timeout:45000});
  assert.equal(await field.inputValue(),"");
  assert.equal(client.context.pages().length,pagesBefore);
  const first=await proveNew(baseline,"Garden plan.",firstText,firstOffset);
  await page.keyboard.type("Music notes.");
  await field.press("Enter");
  await field.pressSequentially("Practise fictional rhythms.");
  const secondText="Music notes.\nPractise fictional rhythms.";
  assert.equal(await field.inputValue(),secondText);
  const secondOffset=client.responses.length;
  await surface.getByRole("button",{name:"save",exact:true}).click();
  await surface.locator("#paperSaveState.saved").waitFor({state:"visible",timeout:45000});
  assert.equal(await surface.locator("#paperSaveState").textContent(),"saved");
  const second=await proveNew(first.accepted,"Music notes.",secondText,secondOffset);
  assert.notEqual(first.id,second.id);
  await surface.getByRole("button",{name:"Close editor",exact:true}).click();
  await surface.waitFor({state:"hidden"});
  await we01Filter(page,"fictional herbs",first.id);
  await we01Filter(page,"fictional rhythms",second.id);
  await page.locator("#search").fill("");
  const reopened=await openBrowser(browser,origin,false,true,null);
  assert.equal((await reopened.context.cookies(origin)).length,0);
  assert.equal(await deviceId(reopened.page,pocket),null);
  await we01VisibleOpen(reopened,client,prf);
  assert.deepEqual(await readPaperCanon(reopened.page,pocket),second.accepted);
  await we01Filter(reopened.page,"fictional herbs",first.id);
  await we01Filter(reopened.page,"fictional rhythms",second.id);
  assert.equal(await reopened.page.getByRole("button",{name:"Write on Paper",exact:true}).count(),1);
  await runPrimaryFilterTransition(browser,origin,reopened,prf,sql,pocket,second.accepted,first.id);
}

async function runPrimaryFilterTransition(browser,origin,client,prf,sql,pocket,before,existingId){
  const page=client.page;
  const entry=page.getByRole("button",{name:"Write on Paper",exact:true});
  const surface=page.getByRole("dialog",{name:"Paper writing surface",exact:true});
  const field=surface.getByRole("textbox",{name:"Paper",exact:true});
  const filter=surface.getByRole("button",{name:"Filter",exact:true});
  const search=page.locator("#search");
  await search.fill("");
  const initialLocal=await contents(page),start=client.responses.length;
  await entry.click();
  await page.waitForFunction(()=>document.activeElement?.id==="paperText");
  assert.equal(await field.inputValue(),"");
  await filter.click();
  await surface.waitFor({state:"hidden"});
  await page.waitForFunction(()=>document.activeElement?.id==="search");
  await we01Filter(page,"fictional herbs",existingId);
  await search.fill("");
  assert.deepEqual(await contents(page),initialLocal);

  await entry.click();
  await page.waitForFunction(()=>document.activeElement?.id==="paperText");
  await page.keyboard.type("Private fictional transition draft.");
  await filter.click();
  const decision=surface.getByRole("dialog",{name:"Unsaved changes",exact:true});
  await decision.waitFor({state:"visible"});
  assert.equal(await decision.getByRole("button",{name:"Save & close",exact:true}).isEnabled(),true);
  await decision.getByRole("button",{name:"Go back to editing",exact:true}).click();
  await page.waitForFunction(()=>document.activeElement?.id==="paperText");
  assert.equal(await field.inputValue(),"Private fictional transition draft.");
  assert.deepEqual(await contents(page),initialLocal);
  await filter.click();
  await decision.getByRole("button",{name:"Exit without saving",exact:true}).click();
  await surface.waitFor({state:"hidden"});
  await page.waitForFunction(()=>document.activeElement?.id==="search");
  assert.deepEqual(await readPaperCanon(page,pocket),before);
  assert.equal(client.responses.slice(start).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);

  await entry.click();
  await page.waitForFunction(()=>document.activeElement?.id==="paperText");
  await page.keyboard.type("Workspace notes.");
  await field.press("Enter");
  await field.pressSequentially("Fictional transition saved.");
  const body="Workspace notes.\nFictional transition saved.";
  assert.equal(await field.inputValue(),body);
  const offset=client.responses.length;
  await filter.click();
  await decision.waitFor({state:"visible"});
  await decision.getByRole("button",{name:"Save & close",exact:true}).click();
  await surface.waitFor({state:"hidden",timeout:45000});
  try {
  await page.waitForFunction(()=>document.activeElement?.id==="search");
    // Observe the actual browser after queued Tree animation-frame callbacks.
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(()=>document.activeElement?.id==="search"),true);
  } catch (error) {
    const focus=await page.evaluate(()=>{
      const active=document.activeElement;
      return {search:active?.id==="search",treeWrap:active===document.querySelector("#treeWrap"),
        row:!!active?.closest(".row"),paper:!!active?.closest("#paperText"),
        open:window.PocketNodePopoutEditor?.isIntegratedPaperOpen?.()===true};
    });
    console.log("PAPER_FILTER_FOCUS search="+focus.search+" treeWrap="+focus.treeWrap+" row="+focus.row+" paper="+focus.paper+" open="+focus.open);
    throw error;
  }
  const settlements=client.responses.slice(offset).filter(x=>x.route===ROUTES.compareAndSetShadowHead&&x.response.request().postDataJSON().workingEdition==="settle");
  assert.equal(settlements.length,1);
  assert.equal(settlements[0].response.status(),200);
  const head=await observeRestrictedReceipt(sql,pocket,settlements[0].response.request().postDataJSON());
  assert.equal(head.revision,before.head.revision+1);
  const after=await readPaperCanon(page,pocket);
  assert.deepEqual(after.head,head);
  assert.equal(after.nodes.length,before.nodes.length+1);
  assert.equal(after.metadata.units.length,before.metadata.units.length+1);
  for(const node of before.nodes) assert.deepEqual(after.nodes.find(x=>x.id===node.id),node);
  for(const unit of before.metadata.units) assert.deepEqual(after.metadata.units.find(x=>x.nodeId===unit.nodeId),unit);
  const added=after.nodes.find(x=>!before.nodes.some(n=>n.id===x.id));
  assert.ok(added);
  assert.deepEqual(added,{id:added.id,parentId:"root",label:"Workspace notes.",text:body});
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);
  await we01Filter(page,"transition saved",added.id);
  const fresh=await openBrowser(browser,origin,false,true,null);
  assert.equal((await fresh.context.cookies(origin)).length,0);
  assert.equal(await deviceId(fresh.page,pocket),null);
  await we01VisibleOpen(fresh,client,prf);
  assert.deepEqual(await readPaperCanon(fresh.page,pocket),after);
  await we01Filter(fresh.page,"transition saved",added.id);
  await runFindResumePaper(browser,origin,fresh,prf,sql,pocket,after,existingId);
}
async function runFindResumePaper(browser,origin,client,prf,sql,pocket,before,existingId){
  const page=client.page;
  const query="fictional herbs";
  const original=before.nodes.find(n=>n.id===existingId);
  const oldUnit=before.metadata.units.find(u=>u.nodeId===existingId);
  assert.ok(original&&oldUnit);
  await we01Filter(page,query,existingId);
  const row=page.locator('.row[data-node-id='+JSON.stringify(existingId)+']');
  const surface=page.getByRole("dialog",{name:"Paper writing surface",exact:true});
  const field=surface.getByRole("textbox",{name:"Paper",exact:true});
  const search=page.locator("#search");
  const pagesBefore=client.context.pages().length;
  const sourceIdentity=await page.evaluate(()=>capturePocketEditorSourceIdentity());
  let filterOrigin=false;
  const focusSearch=async()=>{
    try {
    await surface.waitFor({state:"hidden",timeout:45000});
    await page.waitForFunction(()=>document.activeElement?.id==="search");
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(()=>document.activeElement?.id==="search"),true);
    assert.equal(await search.inputValue(),query);
    } catch (error) {
      const observation=await page.evaluate(({sourceIdentity,query})=>{
        const active=document.activeElement;
        return {search:active?.id==="search",treeWrap:active?.id==="treeWrap",
          row:!!active?.closest(".row"),body:active===document.body,
          paper:!!active?.closest("#pocketIntegratedPaper"),
          open:window.PocketNodePopoutEditor?.isIntegratedPaperOpen?.()===true,
          query:document.getElementById("search")?.value===query,
          source:isPocketEditorSourceIdentityCurrent(sourceIdentity)&&canShowPocketTree()};
      },{sourceIdentity,query});
      console.log("PAPER_RESUME_FOCUS origin="+filterOrigin+" search="+observation.search+
        " treeWrap="+observation.treeWrap+" row="+observation.row+" body="+observation.body+
        " paper="+observation.paper+" open="+observation.open+" query="+observation.query+" source="+observation.source);
      throw error;
    }
  };
  const openResult=async(expected)=>{
    await row.getByRole("button",{name:"Open Paper",exact:true}).click();
    await page.waitForFunction(()=>document.activeElement?.id==="paperText"&&!document.activeElement.readOnly);
    assert.equal(await field.inputValue(),expected);
    assert.equal(await surface.evaluate(node=>node.matches(":modal")),true);
    assert.equal(client.context.pages().length,pagesBefore);
    filterOrigin=(await surface.getByRole("button",{name:"save & close",exact:true}).getAttribute("title"))==="Save and return to Filter";
    assert.equal(filterOrigin,true);
  };
  const noChangeStart=client.responses.length;
  await openResult(original.text);
  await field.press("Control+End");
  await field.press("Enter");
  await page.keyboard.type("Private fictional result draft.");
  await page.keyboard.press("Escape");
  const decision=surface.getByRole("dialog",{name:"Unsaved changes",exact:true});
  await decision.waitFor({state:"visible"});
  await decision.getByRole("button",{name:"Go back to editing",exact:true}).click();
  await page.waitForFunction(()=>document.activeElement?.id==="paperText");
  assert.equal(await field.inputValue(),original.text+"\nPrivate fictional result draft.");
  await page.keyboard.press("Escape");
  await decision.getByRole("button",{name:"Exit without saving",exact:true}).click();
  await focusSearch();
  assert.deepEqual(await readPaperCanon(page,pocket),before);
  assert.equal(client.responses.slice(noChangeStart).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);

  await openResult(original.text);
  await field.press("Control+End");
  await field.press("Enter");
  await page.keyboard.type("Fictional follow-up seedlings.");
  const expected=original.text+"\nFictional follow-up seedlings.";
  assert.equal(await field.inputValue(),expected);
  const offset=client.responses.length;
  await surface.getByRole("button",{name:"save & close",exact:true}).click();
  await focusSearch();
  const settlements=client.responses.slice(offset).filter(x=>x.route===ROUTES.compareAndSetShadowHead&&x.response.request().postDataJSON().workingEdition==="settle");
  assert.equal(settlements.length,1);
  assert.equal(settlements[0].response.status(),200);
  const head=await observeRestrictedReceipt(sql,pocket,settlements[0].response.request().postDataJSON());
  assert.equal(head.revision,before.head.revision+1);
  const after=await readPaperCanon(page,pocket);
  assert.deepEqual(after.head,head);
  assert.equal(after.nodes.length,before.nodes.length);
  assert.equal(after.metadata.units.length,before.metadata.units.length);
  assert.deepEqual(after.nodes.find(n=>n.id===existingId),{...original,text:expected});
  const newUnit=after.metadata.units.find(u=>u.nodeId===existingId);
  assert.equal(newUnit.unitId,oldUnit.unitId);
  assert.notEqual(newUnit.versionId,oldUnit.versionId);
  for(const n of before.nodes.filter(n=>n.id!==existingId)) assert.deepEqual(after.nodes.find(x=>x.id===n.id),n);
  for(const u of before.metadata.units.filter(u=>u.nodeId!==existingId)) assert.deepEqual(after.metadata.units.find(x=>x.nodeId===u.nodeId),u);
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);
  await we01Filter(page,"follow-up seedlings",existingId);
  const fresh=await openBrowser(browser,origin,false,true,null);
  assert.equal((await fresh.context.cookies(origin)).length,0);
  assert.equal(await deviceId(fresh.page,pocket),null);
  await we01VisibleOpen(fresh,client,prf);
  assert.deepEqual(await readPaperCanon(fresh.page,pocket),after);
  await we01Filter(fresh.page,"follow-up seedlings",existingId);
  const freshSurface=fresh.page.getByRole("dialog",{name:"Paper writing surface",exact:true});
  const freshField=freshSurface.getByRole("textbox",{name:"Paper",exact:true});
  const freshOffset=fresh.responses.length;
  await fresh.page.locator('.row[data-node-id='+JSON.stringify(existingId)+']').getByRole("button",{name:"Open Paper",exact:true}).click();
  await fresh.page.waitForFunction(()=>document.activeElement?.id==="paperText"&&!document.activeElement.readOnly);
  assert.equal(await freshField.inputValue(),expected);
  await freshSurface.getByRole("button",{name:"save & new",exact:true}).click();
  await fresh.page.waitForFunction(()=>document.activeElement?.id==="paperText"&&document.activeElement.value===""&&!document.activeElement.readOnly);
  assert.equal(await freshField.inputValue(),"");
  await freshSurface.getByRole("button",{name:"Filter",exact:true}).click();
  await freshSurface.waitFor({state:"hidden"});
  await fresh.page.waitForFunction(()=>document.activeElement?.id==="search");
  assert.deepEqual(await readPaperCanon(fresh.page,pocket),after);
  assert.equal(fresh.responses.slice(freshOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  assert.equal(await fresh.page.evaluate(()=>hasPocketUnsavedChanges()),false);
  // Deterministic debounce race: capture an unfiltered button, then dispatch a
  // real input event and activate that still-mounted button in the same task.
  // No test-side focus, persistence calls, or direct editor opening.
  const other=after.nodes.find(n=>n.id!==existingId&&n.label==="Music notes.");
  assert.ok(other);
  await fresh.page.locator("#search").fill("");
  await fresh.page.locator('.row[data-node-id='+JSON.stringify(other.id)+']').getByRole("button",{name:"Open Paper",exact:true}).waitFor({state:"visible"});
  const raceOffset=fresh.responses.length;
  const raceClick=async(nextQuery)=>{
    await fresh.page.evaluate(({id,nextQuery})=>{
      const search=document.getElementById("search");
      const row=Array.from(document.querySelectorAll(".row[data-node-id]")).find(r=>r.dataset.nodeId===id);
      const button=row?.querySelector("[data-paper-open]");
      if(!button||!button.isConnected||search.value!=="") throw Error("Expected mounted unfiltered result");
      search.value=nextQuery;
      search.dispatchEvent(new Event("input",{bubbles:true}));
      if(!button.isConnected) throw Error("Debounce window not established");
      button.click();
    },{id:existingId,nextQuery});
  };
  await raceClick("fictional rhythms");
  assert.equal(await freshSurface.isVisible(),false);
  assert.equal(await fresh.page.locator('.row[data-node-id='+JSON.stringify(existingId)+']').getByRole("button",{name:"Open Paper",exact:true}).count(),0);
  await fresh.page.locator("#search").fill("");
  await fresh.page.locator('.row[data-node-id='+JSON.stringify(existingId)+']').getByRole("button",{name:"Open Paper",exact:true}).waitFor({state:"visible"});
  await raceClick(query);
  await fresh.page.waitForFunction(()=>document.activeElement?.id==="paperText");
  assert.equal(await freshField.inputValue(),expected);
  assert.equal(await freshSurface.getByRole("button",{name:"save & close",exact:true}).getAttribute("title"),"Save and return to Filter");
  await fresh.page.keyboard.press("Escape");
  await freshSurface.waitFor({state:"hidden"});
  try {
  await fresh.page.waitForFunction(()=>document.activeElement?.id==="search");
  await fresh.page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await fresh.page.evaluate(()=>document.activeElement?.id==="search"),true);
  } catch (error) {
    const observation=await fresh.page.evaluate(query=>{
      const active=document.activeElement;
      return {search:active?.id==="search",treeWrap:active?.id==="treeWrap",
        row:!!active?.closest(".row"),body:active===document.body,
        paper:!!active?.closest("#pocketIntegratedPaper"),
        open:window.PocketNodePopoutEditor?.isIntegratedPaperOpen?.()===true,
        query:document.getElementById("search")?.value===query};
    },query);
    console.log("PAPER_RACE_FOCUS search="+observation.search+" treeWrap="+observation.treeWrap+
      " row="+observation.row+" body="+observation.body+" paper="+observation.paper+
      " open="+observation.open+" query="+observation.query);
    throw error;
  }
  assert.equal(await fresh.page.locator("#search").inputValue(),query);
  assert.deepEqual(await readPaperCanon(fresh.page,pocket),after);
  assert.equal(fresh.responses.slice(raceOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  assert.equal(await fresh.page.evaluate(()=>hasPocketUnsavedChanges()),false);
  // Fresh explicit Tree navigation must still work after the Paper handoff.
  await fresh.page.keyboard.press("Tab");
  await fresh.page.waitForFunction(()=>document.activeElement?.id==="treeWrap");
  assert.equal(await fresh.page.evaluate(()=>document.activeElement?.id==="treeWrap"),true);
  assert.equal(await fresh.page.locator("#search").inputValue(),query);
  assert.deepEqual(await readPaperCanon(fresh.page,pocket),after);
  assert.equal(fresh.responses.slice(raceOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  assert.equal(await fresh.page.evaluate(()=>hasPocketUnsavedChanges()),false);
  await runContextPaper(browser,origin,fresh,prf,sql,pocket,after,existingId);
}

async function runContextPaper(browser,origin,client,prf,sql,pocket,baseline,parentId){
  const page=client.page, search=page.locator("#search");
  const surface=page.getByRole("dialog",{name:"Paper writing surface",exact:true});
  const field=surface.getByRole("textbox",{name:"Paper",exact:true});
  const query="follow-up seedlings", missing="unmatched fictional context phrase";
  const parent=baseline.nodes.find(n=>n.id===parentId);
  assert.ok(parent);
  const parentRow=page.locator('.row[data-node-id='+JSON.stringify(parentId)+']');
  const action=parentRow.getByRole("button",{name:"Write in context",exact:true});
  await search.fill("");
  await action.waitFor({state:"visible"});
  const staleOffset=client.responses.length;
  await page.evaluate(({parentId,missing})=>{
    const row=Array.from(document.querySelectorAll(".row[data-node-id]")).find(r=>r.dataset.nodeId===parentId);
    const button=row?.querySelector("[data-paper-context]");
    const search=document.getElementById("search");
    if(!button||!button.isConnected||search.value!=="") throw Error("Expected current unfiltered context action");
    search.value=missing;
    search.dispatchEvent(new Event("input",{bubbles:true}));
    if(!button.isConnected) throw Error("Expected pending Filter render");
    button.click();
  },{parentId,missing});
  assert.equal(await surface.isVisible(),false);
  assert.equal(await action.count(),0);
  assert.deepEqual(await readPaperCanon(page,pocket),baseline);
  assert.equal(client.responses.slice(staleOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);

  async function proveNew(before,title,text,expectedParent,offset){
    const settlements=client.responses.slice(offset).filter(x=>x.route===ROUTES.compareAndSetShadowHead&&x.response.request().postDataJSON().workingEdition==="settle");
    assert.equal(settlements.length,1);
    assert.equal(settlements[0].response.status(),200);
    const head=await observeRestrictedReceipt(sql,pocket,settlements[0].response.request().postDataJSON());
    assert.equal(head.revision,before.head.revision+1);
    const accepted=await readPaperCanon(page,pocket);
    assert.deepEqual(accepted.head,head);
    assert.equal(accepted.nodes.length,before.nodes.length+1);
    assert.equal(accepted.metadata.units.length,before.metadata.units.length+1);
    const added=accepted.nodes.find(n=>!before.nodes.some(x=>x.id===n.id));
    assert.ok(added);
    assert.deepEqual(added,{id:added.id,parentId:expectedParent,label:title,text});
    const unit=accepted.metadata.units.find(x=>x.nodeId===added.id);
    assert.ok(unit&&unit.unitId!==added.id&&!before.metadata.units.some(x=>x.unitId===unit.unitId));
    for(const n of before.nodes) assert.deepEqual(accepted.nodes.find(x=>x.id===n.id),n);
    for(const u of before.metadata.units){
      const actual=accepted.metadata.units.find(x=>x.nodeId===u.nodeId);
      if(u.nodeId===expectedParent){
        assert.ok(actual);
        assert.notEqual(actual.versionId,u.versionId);
        assert.deepEqual(actual,{...u,versionId:actual.versionId});
        const effect=accepted.metadata.lastChange.effects.find(x=>x.nodeId===u.nodeId);
        assert.ok(effect&&effect.unitId===u.unitId&&effect.originalVersionId===u.versionId&&effect.acceptedVersionId===actual.versionId);
      }else assert.deepEqual(actual,u);
    }
    const effect=accepted.metadata.lastChange.effects.find(x=>x.nodeId===added.id);
    assert.ok(effect&&effect.unitId===unit.unitId&&effect.originalVersionId===null&&effect.acceptedVersionId===unit.versionId);
    assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);
    return {accepted,id:added.id};
  }
  // Search text alone does not place a thought, even with a previously selected row.
  await page.getByRole("button",{name:"Write on Paper",exact:true}).click();
  await page.waitForFunction(()=>document.activeElement?.id==="paperText"&&!document.activeElement.readOnly);
  assert.equal(await surface.locator(".paperThought").textContent(),"New thought");
  assert.equal(await field.inputValue(),"");
  const localBefore=await contents(page);
  const unrelated="Fictional independent capture.";
  await page.keyboard.type(unrelated);
  assert.deepEqual(await contents(page),localBefore);
  const unrelatedOffset=client.responses.length;
  await surface.getByRole("button",{name:"save & close",exact:true}).click();
  await surface.waitFor({state:"hidden",timeout:45000});
  const root=await proveNew(baseline,unrelated,unrelated,"root",unrelatedOffset);

  await we01Filter(page,query,parentId);
  const pagesBefore=client.context.pages().length;
  const openContext=async()=>{
    await action.click();
    await page.waitForFunction(()=>document.activeElement?.id==="paperText"&&!document.activeElement.readOnly);
    assert.equal(await surface.locator(".paperThought").textContent(),"New thought in "+parent.label);
    assert.equal(await field.inputValue(),"");
    assert.equal(await surface.evaluate(n=>n.matches(":modal")),true);
    assert.equal(client.context.pages().length,pagesBefore);
    assert.equal(await surface.getByRole("button",{name:"save & close",exact:true}).getAttribute("title"),"Save and return to Filter");
  };
  const focusSearch=async()=>{
    await surface.waitFor({state:"hidden",timeout:45000});
    await page.waitForFunction(()=>document.activeElement?.id==="search");
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(()=>document.activeElement?.id==="search"),true);
    assert.equal(await search.inputValue(),query);
  };
  const discardOffset=client.responses.length;
  const localContextBefore=await contents(page);
  await openContext();
  await page.keyboard.type("Private fictional contextual draft.");
  assert.deepEqual(await contents(page),localContextBefore);
  await page.keyboard.press("Escape");
  const decision=surface.getByRole("dialog",{name:"Unsaved changes",exact:true});
  await decision.getByRole("button",{name:"Go back to editing",exact:true}).click();
  assert.equal(await field.inputValue(),"Private fictional contextual draft.");
  await page.keyboard.press("Escape");
  await decision.getByRole("button",{name:"Exit without saving",exact:true}).click();
  await focusSearch();
  assert.deepEqual(await readPaperCanon(page,pocket),root.accepted);
  assert.equal(client.responses.slice(discardOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);

  await openContext();
  const title="Fictional watering note.",body=title+"\nWater the imaginary seedlings.";
  await page.keyboard.type(title);
  await field.press("Enter");
  await field.pressSequentially("Water the imaginary seedlings.");
  assert.equal(await field.inputValue(),body);
  assert.deepEqual(await contents(page),localContextBefore);
  const offset=client.responses.length;
  await surface.getByRole("button",{name:"save & new",exact:true}).click();
  await page.waitForFunction(()=>document.activeElement?.id==="paperText"&&document.activeElement.value===""&&!document.activeElement.readOnly,null,{timeout:45000});
  assert.equal(await surface.locator(".paperThought").textContent(),"New thought in "+parent.label);
  assert.equal(await field.inputValue(),"");
  const first=await proveNew(root.accepted,title,body,parentId,offset);
  const secondTitle="Fictional mulch note.";
  await page.keyboard.type(secondTitle);
  const secondOffset=client.responses.length;
  await surface.getByRole("button",{name:"save & close",exact:true}).click();
  await focusSearch();
  const second=await proveNew(first.accepted,secondTitle,secondTitle,parentId,secondOffset);
  assert.notEqual(first.id,second.id);
  await we01Filter(page,"imaginary seedlings",first.id);
  const fresh=await openBrowser(browser,origin,false,true,null);
  assert.equal((await fresh.context.cookies(origin)).length,0);
  assert.equal(await deviceId(fresh.page,pocket),null);
  await we01VisibleOpen(fresh,client,prf);
  assert.deepEqual(await readPaperCanon(fresh.page,pocket),second.accepted);
  await we01Filter(fresh.page,"imaginary seedlings",first.id);
  await we01Filter(fresh.page,"fictional mulch note",second.id);
  await runSavedPaperResume(fresh,prf,sql,pocket,second.accepted,second.id);
}

async function runSavedPaperResume(client,prf,sql,pocket,before,nodeId){
  const page=client.page, key="pocket.paper.navigation.v1";
  const surface=page.getByRole("dialog",{name:"Paper writing surface",exact:true});
  const field=surface.getByRole("textbox",{name:"Paper",exact:true});
  const previous=before.nodes.find(n=>n.id===nodeId);
  assert.ok(previous);
  // A different browser profile never inherits another device's hint.
  assert.equal(await page.evaluate(key=>localStorage.getItem(key),key),null);
  await page.locator('.row[data-node-id='+JSON.stringify(nodeId)+']')
    .getByRole("button",{name:"Open Paper",exact:true}).click();
  await page.waitForFunction(()=>document.activeElement?.id==="paperText");
  assert.equal(await field.inputValue(),previous.text);
  await field.press("Control+End");
  await field.press("Enter");
  await field.pressSequentially("Fictional saved position.");
  const text=previous.text+"\nFictional saved position.";
  await field.press("Home");
  await field.press("ArrowRight");
  const caret=await field.evaluate(n=>n.selectionEnd);
  assert.ok(caret>0&&caret<text.length);
  assert.equal(await field.inputValue(),text);
  assert.equal(await page.evaluate(key=>localStorage.getItem(key),key),null);
  const start=client.responses.length;
  await surface.getByRole("button",{name:"save",exact:true}).click();
  await surface.locator("#paperSaveState.saved").waitFor({state:"visible",timeout:45000});
  const calls=client.responses.slice(start).filter(x=>x.route===ROUTES.compareAndSetShadowHead);
  assert.equal(calls.length,1);
  assert.equal(calls[0].response.status(),200);
  const head=await observeRestrictedReceipt(sql,pocket,calls[0].response.request().postDataJSON());
  assert.equal(head.revision,before.head.revision+1);
  const accepted=await readPaperCanon(page,pocket);
  assert.deepEqual(accepted.head,head);
  assert.equal(accepted.nodes.length,before.nodes.length);
  assert.equal(accepted.metadata.units.length,before.metadata.units.length);
  assert.deepEqual(accepted.nodes.find(n=>n.id===nodeId),{...previous,text});
  const oldUnit=before.metadata.units.find(u=>u.nodeId===nodeId);
  const newUnit=accepted.metadata.units.find(u=>u.nodeId===nodeId);
  assert.equal(newUnit.unitId,oldUnit.unitId);
  assert.notEqual(newUnit.versionId,oldUnit.versionId);
  for(const n of before.nodes.filter(n=>n.id!==nodeId))assert.deepEqual(accepted.nodes.find(x=>x.id===n.id),n);
  for(const u of before.metadata.units.filter(u=>u.nodeId!==nodeId))assert.deepEqual(accepted.metadata.units.find(x=>x.nodeId===u.nodeId),u);
  const hint=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
  assert.deepEqual(Object.keys(hint).sort(),["caret","nodeId","pocketId","versionTime"]);
  assert.equal(hint.pocketId,pocket);
  assert.equal(hint.nodeId,nodeId);
  assert.equal(hint.caret,caret);
  assert.ok(Number.isSafeInteger(hint.versionTime));
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);
  // An unsaved draft cannot replace the last accepted navigation hint.
  await field.press("Control+End");
  await field.pressSequentially(" Private draft not retained.");
  assert.deepEqual(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key),hint);
  await page.keyboard.press("Escape");
  await surface.getByRole("button",{name:"Exit without saving",exact:true}).click();
  await surface.waitFor({state:"hidden"});

  async function reopen(){
    await page.reload();
    assert.equal(await page.evaluate(()=>canShowPocketTree()),false);
    assert.equal(await surface.count(),0);
    // Reuse the disposable virtual authenticator and same-device PRF fixture,
    // not a new profile or direct editor/authority invocation.
    await page.evaluate(({id,salt,output})=>{
      const native=navigator.credentials.get;
      navigator.credentials.get=async function(options){
        const credential=await native.call(this,options);
        const input=options.publicKey.extensions?.prf?.eval?.first;
        if(!input||credential?.getClientExtensionResults().prf?.results?.first)return credential;
        const requested=Array.from(new Uint8Array(input));
        if(credential?.id!==id||requested.length!==salt.length||!requested.every((v,i)=>v===salt[i]))
          throw Error("Disposable PRF transfer scope mismatch");
        Object.defineProperty(credential,"getClientExtensionResults",{value:()=>({prf:{results:{first:Uint8Array.from(output).buffer}}})});
        return credential;
      };
      window.__we01ResumeRestoreGet=()=>{navigator.credentials.get=native;output.fill(0);delete window.__we01ResumeRestoreGet;};
    },prf);
    try{
      await we01Door(page,"Open","#cmdOpenSyncedPocket",".vaultDialogPrimary");
      await page.locator(".vaultDialogOverlay:has(#syncSetupTitle)").getByRole("button",{name:"Open synced Pocket",exact:true}).click();
      await page.locator(".vaultDialogOverlay:has(#syncSetupTitle)").waitFor({state:"hidden"});
      await page.waitForFunction(()=>document.activeElement?.id==="paperText"&&!document.activeElement.readOnly,null,{timeout:30000});
    }finally{await page.evaluate(()=>window.__we01ResumeRestoreGet?.()).catch(()=>{});}
  }
  const reopenOffset=client.responses.length;
  const device=await deviceId(page,pocket);
  assert.ok(device);
  await reopen();
  assert.equal(await deviceId(page,pocket),device);
  assert.equal(await field.inputValue(),text);
  assert.deepEqual(await field.evaluate(n=>[n.selectionStart,n.selectionEnd]),[caret,caret]);
  assert.equal(await surface.evaluate(n=>n.matches(":modal")),true);
  assert.deepEqual(await readPaperCanon(page,pocket),accepted);
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);
  await surface.getByRole("button",{name:"save & new",exact:true}).click();
  await page.waitForFunction(()=>document.activeElement?.id==="paperText"&&document.activeElement.value==="");
  assert.equal(await surface.locator(".paperThought").textContent(),"New thought");
  await page.keyboard.type("Fictional unrelated draft.");
  await page.keyboard.press("Escape");
  await surface.getByRole("button",{name:"Exit without saving",exact:true}).click();
  await surface.waitFor({state:"hidden"});
  assert.deepEqual(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key),hint);
  assert.deepEqual(await readPaperCanon(page,pocket),accepted);
  assert.equal(client.responses.slice(reopenOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);

  // A forged unavailable-node hint cannot produce content or an operation.
  await page.evaluate(({key,hint})=>localStorage.setItem(key,JSON.stringify({...hint,nodeId:"missing-fictional-node"})),{key,hint});
  const missingOffset=client.responses.length;
  await reopen();
  assert.equal(await field.inputValue(),"");
  assert.equal(await surface.locator(".paperThought").textContent(),"New thought");
  assert.deepEqual(await readPaperCanon(page,pocket),accepted);
  assert.equal(client.responses.slice(missingOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);
  await surface.getByRole("button",{name:"Close editor",exact:true}).click();
  await surface.waitFor({state:"hidden"});
  // Even an actual current node id must not be restored through a foreign scope.
  await page.evaluate(({key,hint})=>localStorage.setItem(key,JSON.stringify({...hint,pocketId:"foreign-fictional-pocket"})),{key,hint});
  const foreignOffset=client.responses.length;
  await reopen();
  assert.equal(await field.inputValue(),"");
  assert.equal(await surface.locator(".paperThought").textContent(),"New thought");
  assert.deepEqual(await readPaperCanon(page,pocket),accepted);
  assert.equal(client.responses.slice(foreignOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);
  await runContinuousPaper(client,sql,pocket,accepted,reopen);
}

async function runContinuousPaper(client,sql,pocket,baseline,reopen){
  const page=client.page;
  const surface=page.getByRole("dialog",{name:"Paper writing surface",exact:true});
  const field=surface.getByRole("textbox",{name:"Paper",exact:true});
  const rows=surface.locator("[data-paper-history-id]");
  const more=surface.getByRole("button",{name:"Earlier thoughts",exact:true});
  const fresh=surface.getByRole("button",{name:"Write a new thought",exact:true});
  const before=await readPaperCanon(page,pocket,true);
  assert.deepEqual({head:before.head,metadata:before.metadata,nodes:before.nodes},baseline);
  const dated=Object.entries(before.captureTimes).filter(([,time])=>time!==null)
    .sort((a,b)=>Date.parse(a[1])-Date.parse(b[1])||a[0].localeCompare(b[0]));
  assert.ok(dated.length>=3);
  assert.ok(dated.every(([,time])=>new Date(time).toISOString()===time));
  assert.equal(await field.inputValue(),"");
  assert.equal(await field.evaluate(n=>document.activeElement===n),true);
  assert.deepEqual(await rows.evaluateAll(ns=>ns.map(n=>n.dataset.paperHistoryId)),dated.slice(-2).map(([id])=>id));
  assert.equal(await surface.locator(".paperDesk").evaluate(n=>getComputedStyle(n).overflowY),"auto");
  assert.equal(await surface.locator(".paperContinuousPage").evaluate(n=>getComputedStyle(n.closest("dialog")).backgroundColor),"rgb(255, 255, 255)");
  const offset=client.responses.length;
  const surfaceHandle=await surface.elementHandle();
  const fieldHandle=await field.elementHandle();
  await more.click();
  const all=await rows.evaluateAll(ns=>ns.map(n=>n.dataset.paperHistoryId));
  assert.ok(all.length>2);
  assert.deepEqual(all.filter(id=>before.captureTimes[id]),dated.slice(-10-2).map(([id])=>id));
  const oldest=all.find(id=>before.captureTimes[id]);
  assert.ok(oldest&&oldest!==dated.at(-1)[0]);
  const previous=before.nodes.find(n=>n.id===oldest);
  await rows.filter({hasText:previous.text||previous.label}).first().waitFor({state:"visible"});
  await surface.locator('[data-paper-history-id='+JSON.stringify(oldest)+']').click();
  assert.equal(await surfaceHandle.evaluate(n=>n===document.getElementById("pocketIntegratedPaper")),true);
  assert.equal(await fieldHandle.evaluate(n=>n===document.getElementById("paperText")),true);
  assert.equal(await field.evaluate(n=>document.activeElement===n),true);
  assert.equal(await field.evaluate(n=>n.dataset.paperCurrentId),oldest);
  assert.equal(await field.inputValue(),previous.text);
  assert.deepEqual(await surface.locator("[data-paper-history-id], #paperText").evaluateAll(ns=>ns.map(n=>n.dataset.paperHistoryId||n.dataset.paperCurrentId)),all);
  assert.deepEqual(await readPaperCanon(page,pocket,true),before);
  assert.equal(client.responses.slice(offset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  const retainedHistory=await rows.elementHandles();
  await field.press("Control+End");
  await field.press("Enter");
  await field.pressSequentially("Fictional continuous edit.");
  assert.ok(retainedHistory.length>0);
  for(const row of retainedHistory) assert.equal(await row.evaluate(n=>n.isConnected),true);
  assert.equal(await field.evaluate(n=>n.selectionStart===n.value.length&&n.selectionEnd===n.value.length),true);
  const stableBefore=await field.evaluate(n=>({start:n.selectionStart,end:n.selectionEnd,scroll:n.closest(".paperDesk").scrollTop}));
  await page.evaluate(()=>PocketNodePopoutEditor.refreshIntegratedPaperAuthority());
  assert.deepEqual(await field.evaluate(n=>({start:n.selectionStart,end:n.selectionEnd,scroll:n.closest(".paperDesk").scrollTop})),stableBefore);
  for(const row of retainedHistory) assert.equal(await row.evaluate(n=>n.isConnected),true);
  const revised=previous.text+"\nFictional continuous edit.";
  await fresh.click();
  assert.equal(await field.inputValue(),revised);
  assert.equal(await field.evaluate(n=>n.dataset.paperCurrentId),oldest);
  assert.deepEqual(await readPaperCanon(page,pocket,true),before);
  assert.equal(client.responses.slice(offset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  const saveOffset=client.responses.length;
  await surface.getByRole("button",{name:"save",exact:true}).click();
  await surface.locator("#paperSaveState.saved").waitFor({state:"visible",timeout:45000});
  const calls=client.responses.slice(saveOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead);
  assert.equal(calls.length,1);
  assert.equal(calls[0].response.status(),200);
  const head=await observeRestrictedReceipt(sql,pocket,calls[0].response.request().postDataJSON());
  const accepted=await readPaperCanon(page,pocket,true);
  assert.equal(head.revision,before.head.revision+1);
  assert.deepEqual(accepted.head,head);
  assert.deepEqual(accepted.captureTimes,before.captureTimes);
  assert.equal(accepted.nodes.length,before.nodes.length);
  assert.deepEqual(accepted.nodes.find(n=>n.id===oldest),{...previous,text:revised});
  const oldUnit=before.metadata.units.find(u=>u.nodeId===oldest);
  const newUnit=accepted.metadata.units.find(u=>u.nodeId===oldest);
  assert.equal(newUnit.unitId,oldUnit.unitId);
  assert.notEqual(newUnit.versionId,oldUnit.versionId);
  for(const n of before.nodes.filter(n=>n.id!==oldest)) assert.deepEqual(accepted.nodes.find(x=>x.id===n.id),n);
  for(const u of before.metadata.units.filter(u=>u.nodeId!==oldest)) assert.deepEqual(accepted.metadata.units.find(x=>x.nodeId===u.nodeId),u);
  assert.deepEqual(await surface.locator("[data-paper-history-id], #paperText").evaluateAll(ns=>ns.map(n=>n.dataset.paperHistoryId||n.dataset.paperCurrentId)),all);
  await fresh.click();
  assert.equal(await fieldHandle.evaluate(n=>n===document.getElementById("paperText")),true);
  assert.equal(await field.inputValue(),"");
  assert.equal(await field.evaluate(n=>document.activeElement===n),true);
  assert.deepEqual(await rows.evaluateAll(ns=>ns.map(n=>n.dataset.paperHistoryId)),all);
  await field.pressSequentially("Fictional uncommitted continuous draft.");
  const growthOffset=client.responses.length;
  const draftText=await field.inputValue();
  const shortHeight=await field.evaluate(n=>n.getBoundingClientRect().height);
  await field.fill(draftText+"\n"+Array.from({length:32},(_,i)=>"Fictional line "+i).join("\n"));
  assert.ok(await field.evaluate(n=>n.getBoundingClientRect().height)>shortHeight+100);
  assert.equal(await fieldHandle.evaluate(n=>n===document.getElementById("paperText")),true);
  await field.fill(draftText);
  assert.ok(await field.evaluate(n=>n.getBoundingClientRect().height)<shortHeight+4);
  assert.equal(await field.evaluate(n=>document.activeElement===n),true);
  assert.deepEqual(await readPaperCanon(page,pocket,true),accepted);
  assert.equal(client.responses.slice(growthOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  // Paper11: actual visible row lift/place/cancel with a dirty native draft.
  const spatialOffset=client.responses.length;
  const spatialRow=surface.locator(".paperSpatialRow").first();
  const square=spatialRow.getByRole("button",{name:"Lift thought",exact:true});
  await square.scrollIntoViewIfNeeded();
  const originalOrder=await rows.evaluateAll(ns=>ns.map(n=>n.dataset.paperHistoryId));
  const rowHandle=await spatialRow.elementHandle();
  const caretBefore=await field.evaluate(n=>({start:n.selectionStart,end:n.selectionEnd}));
  const box=await square.boundingBox();
  assert.ok(box&&box.width>0&&box.height>0);
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
  await page.mouse.down();
  assert.equal(await spatialRow.getAttribute("data-paper-lifted"),"true");
  await page.mouse.move(box.x+box.width/2+65,box.y+box.height/2,{steps:3});
  await page.mouse.up();
  assert.equal(await spatialRow.getAttribute("data-paper-placement"),"side");
  assert.equal(await spatialRow.getAttribute("data-paper-lifted"),null);
  assert.equal(await rowHandle.evaluate(n=>n.isConnected),true);
  assert.deepEqual(await field.evaluate(n=>({start:n.selectionStart,end:n.selectionEnd})),caretBefore);
  assert.equal(await field.evaluate(n=>document.activeElement===n),true);
  await page.evaluate(()=>PocketNodePopoutEditor.refreshIntegratedPaperAuthority());
  assert.equal(await spatialRow.getAttribute("data-paper-placement"),"side");
  assert.equal(await rowHandle.evaluate(n=>n.isConnected),true);
  await square.focus();
  await square.press("Enter");
  assert.equal(await spatialRow.getAttribute("data-paper-lifted"),"true");
  await square.press("ArrowLeft");
  await square.press("Escape");
  assert.equal(await spatialRow.getAttribute("data-paper-placement"),"side");
  assert.equal(await spatialRow.getAttribute("data-paper-lifted"),null);
  assert.equal(await surface.isVisible(),true);
  await square.press("Enter");
  await square.press("ArrowLeft");
  await square.press("Enter");
  assert.equal(await spatialRow.getAttribute("data-paper-placement"),"flow");
  assert.equal(await spatialRow.getAttribute("data-paper-lifted"),null);
  assert.deepEqual(await rows.evaluateAll(ns=>ns.map(n=>n.dataset.paperHistoryId)),originalOrder);
  assert.equal(await field.inputValue(),draftText);
  assert.deepEqual(await field.evaluate(n=>({start:n.selectionStart,end:n.selectionEnd})),caretBefore);
  assert.deepEqual(await readPaperCanon(page,pocket,true),accepted);
  assert.equal(client.responses.slice(spatialOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  // Paper12: durable local layout, not a canonical or semantic change.
  const layoutId=dated.at(-1)[0];
  const layoutRow=surface.locator(".paperSpatialRow").filter({has:page.locator('[data-paper-history-id='+JSON.stringify(layoutId)+']')});
  const layoutMode=layoutRow.getByRole("combobox",{name:"Placement mode"});
  const layoutSquare=layoutRow.getByRole("button",{name:"Lift thought",exact:true});
  const layoutThread=layoutRow.getByRole("button",{name:"Chronology thread"});
  await layoutMode.selectOption("snap");
  assert.equal(await layoutRow.getAttribute("data-paper-mode"),"snap");
  assert.equal(await layoutRow.getAttribute("data-paper-x"),"18");
  assert.match(await layoutRow.locator(".paperChronologyThread path").getAttribute("d"),/ C /);
  assert.equal(await layoutRow.locator(".paperChronologyThread").isVisible(),true);
  await layoutMode.selectOption("free");
  await layoutSquare.focus();
  await layoutSquare.press("Enter");
  await layoutSquare.press("ArrowRight");
  await layoutSquare.press("ArrowDown");
  await layoutSquare.press("Enter");
  assert.equal(await layoutRow.getAttribute("data-paper-mode"),"free");
  assert.equal(await layoutRow.getAttribute("data-paper-x"),"23");
  assert.equal(await layoutRow.getAttribute("data-paper-y"),"12");
  await layoutThread.click();
  assert.equal(await layoutRow.getAttribute("data-paper-thread"),"false");
  assert.equal(await layoutRow.locator(".paperChronologyThread").isVisible(),false);
  await layoutSquare.focus();
  await layoutSquare.press("Enter");
  await layoutSquare.press("ArrowDown");
  await layoutSquare.press("Escape");
  assert.equal(await layoutRow.getAttribute("data-paper-y"),"12");
  assert.deepEqual(await rows.evaluateAll(ns=>ns.map(n=>n.dataset.paperHistoryId)),originalOrder);
  assert.equal(await field.inputValue(),draftText);
  assert.deepEqual(await readPaperCanon(page,pocket,true),accepted);
  assert.equal(client.responses.slice(spatialOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  const storedLayout=await page.evaluate(()=>JSON.parse(localStorage.getItem("pocket.paper.layout.v1")));
  assert.deepEqual(Object.keys(storedLayout).sort(),["pocketId","rows"]);
  assert.deepEqual(storedLayout.rows.find(([id])=>id===layoutId)[1],{mode:"free",x:23,y:12,thread:false});
  const switchOffset=client.responses.length;
  await rows.first().click();
  assert.equal(await field.inputValue(),"Fictional uncommitted continuous draft.");
  assert.equal(await field.evaluate(n=>n.dataset.paperCurrentId),"");
  assert.deepEqual(await readPaperCanon(page,pocket,true),accepted);
  assert.equal(client.responses.slice(switchOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  await surface.getByRole("button",{name:"Close editor",exact:true}).click();
  await surface.getByRole("button",{name:"Exit without saving",exact:true}).click();
  await surface.waitFor({state:"hidden"});
  assert.equal(await page.evaluate(()=>canShowPocketTree()),true);
  assert.deepEqual(await readPaperCanon(page,pocket,true),accepted);
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);
  const reopenOffset=client.responses.length;
  await reopen();
  assert.equal(await field.inputValue(),revised);
  assert.equal(await field.evaluate(n=>n.dataset.paperCurrentId),oldest);
  assert.ok(await surface.locator(".paperHistory[aria-label=\"Later thoughts\"] [data-paper-history-id]").count()<=2);
  const later=surface.getByRole("button",{name:"Later thoughts",exact:true});
  if(await later.isVisible()) {
    const shown=await surface.locator(".paperHistory[aria-label=\"Later thoughts\"] [data-paper-history-id]").count();
    await later.click();
    const expanded=await surface.locator(".paperHistory[aria-label=\"Later thoughts\"] [data-paper-history-id]").count();
    assert.ok(expanded>shown&&expanded<=shown+10);
    assert.equal(await field.inputValue(),revised);
  }
  for(let i=0;i<12 && await layoutRow.count()===0 && await later.isVisible();i++) await later.click();
  assert.equal(await layoutRow.count(),1);
  assert.equal(await layoutRow.getAttribute("data-paper-mode"),"free");
  assert.equal(await layoutRow.getAttribute("data-paper-x"),"23");
  assert.equal(await layoutRow.getAttribute("data-paper-y"),"12");
  assert.equal(await layoutRow.getAttribute("data-paper-thread"),"false");
  assert.equal(await layoutRow.locator(".paperChronologyThread").isVisible(),false);
  await layoutThread.click();
  assert.equal(await layoutRow.locator(".paperChronologyThread").isVisible(),true);
  await layoutMode.selectOption("flow");
  assert.equal(await layoutRow.getAttribute("data-paper-placement"),"flow");
  assert.equal(await layoutRow.getAttribute("data-paper-x"),"0");
  assert.equal(await layoutRow.getAttribute("data-paper-y"),"0");
  assert.deepEqual(await readPaperCanon(page,pocket,true),accepted);
  assert.equal(client.responses.slice(reopenOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);
  // Paper13: deliberate beside capture keeps one native draft and a distinct root thought.
  const anchorId=layoutId;
  const anchorRow=surface.locator(".paperSpatialRow").filter({has:page.locator('[data-paper-history-id='+JSON.stringify(anchorId)+']')});
  const besideButton=anchorRow.getByRole("button",{name:"Write beside this thought",exact:true});
  const returnFlow=surface.getByRole("button",{name:"Return to Flow",exact:true});
  const pairPage=surface.locator(".paperContinuousPage");
  const besideOffset=client.responses.length;
  const priorHint=await page.evaluate(()=>localStorage.getItem("pocket.paper.layout.v1"));
  await besideButton.click();
  assert.equal(await field.inputValue(),"");
  assert.equal(await field.evaluate(n=>document.activeElement===n),true);
  assert.equal(await pairPage.getAttribute("data-paper-beside"),"true");
  assert.equal(await anchorRow.getAttribute("data-paper-pair-slot"),"anchor");
  assert.equal(await field.getAttribute("data-paper-pair-slot"),"writing");
  assert.equal(await page.evaluate(()=>localStorage.getItem("pocket.paper.layout.v1")),priorHint);
  await field.fill("Fictional beside draft to cancel.");
  await anchorRow.getByRole("button",{name:"Write beside this thought",exact:true}).click();
  assert.equal(await field.inputValue(),"Fictional beside draft to cancel.");
  await returnFlow.click();
  assert.equal(await pairPage.getAttribute("data-paper-beside"),null);
  assert.equal(await field.inputValue(),"Fictional beside draft to cancel.");
  assert.deepEqual(await readPaperCanon(page,pocket,true),accepted);
  assert.equal(client.responses.slice(besideOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  await surface.getByRole("button",{name:"Close editor",exact:true}).click();
  await surface.getByRole("button",{name:"Exit without saving",exact:true}).click();
  await surface.waitFor({state:"hidden"});
  await reopen();
  for(let i=0;i<12 && await anchorRow.count()===0 && await later.isVisible();i++) await later.click();
  await besideButton.click();
  const besideText="Fictional new beside thought.";
  await field.fill(besideText);
  const newOffset=client.responses.length;
  await surface.getByRole("button",{name:"save",exact:true}).click();
  await surface.locator("#paperSaveState.saved").waitFor({state:"visible",timeout:45000});
  const newCalls=client.responses.slice(newOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead);
  assert.equal(newCalls.length,1);
  assert.equal(newCalls[0].response.status(),200);
  const newHead=await observeRestrictedReceipt(sql,pocket,newCalls[0].response.request().postDataJSON());
  const nextCanon=await readPaperCanon(page,pocket,true);
  const newId=await field.getAttribute("data-paper-current-id");
  assert.ok(newId && newId!==anchorId && !accepted.nodes.some(n=>n.id===newId));
  assert.deepEqual(nextCanon.head,newHead);
  assert.equal(newHead.revision,accepted.head.revision+1);
  assert.equal(nextCanon.nodes.length,accepted.nodes.length+1);
  assert.equal(nextCanon.nodes.find(n=>n.id===newId).parentId,"root");
  assert.equal(nextCanon.nodes.find(n=>n.id===newId).text,besideText);
  assert.ok(Date.parse(nextCanon.captureTimes[newId])>=Math.max(...Object.values(accepted.captureTimes).filter(Boolean).map(Date.parse)));
  for(const node of accepted.nodes) assert.deepEqual(nextCanon.nodes.find(n=>n.id===node.id),node);
  for(const [id,time] of Object.entries(accepted.captureTimes)) assert.equal(nextCanon.captureTimes[id],time);
  for(const unit of accepted.metadata.units) assert.deepEqual(nextCanon.metadata.units.find(u=>u.nodeId===unit.nodeId),unit);
  assert.equal(nextCanon.metadata.units.length,accepted.metadata.units.length+1);
  assert.equal(await pairPage.getAttribute("data-paper-beside"),"true");
  assert.deepEqual(await page.evaluate(id=>JSON.parse(localStorage.getItem("pocket.paper.layout.v1")).rows.find(([key])=>key===id)[1],newId),{mode:"snap",x:18,y:0,thread:false,beside:anchorId});
  const restoredOffset=client.responses.length;
  await surface.getByRole("button",{name:"Close editor",exact:true}).click();
  await surface.waitFor({state:"hidden"});
  await reopen();
  assert.equal(await field.inputValue(),besideText);
  assert.equal(await field.getAttribute("data-paper-current-id"),newId);
  assert.equal(await pairPage.getAttribute("data-paper-beside"),"true");
  assert.equal(await anchorRow.getAttribute("data-paper-pair-slot"),"anchor");
  const pairGeometry=await page.evaluate(()=>{
    const a=document.querySelector('[data-paper-pair-slot="anchor"]').getBoundingClientRect();
    const b=document.querySelector("#paperText").getBoundingClientRect();
    return {wide:innerWidth>=720,left:a.right,right:b.left,top:a.top,writingTop:b.top};
  });
  if(pairGeometry.wide) {
    assert.ok(pairGeometry.right>=pairGeometry.left);
    assert.ok(Math.abs(pairGeometry.top-pairGeometry.writingTop)<2);
  }
  await returnFlow.click();
  assert.equal(await pairPage.getAttribute("data-paper-beside"),null);
  assert.equal(await field.inputValue(),besideText);
  assert.deepEqual(await readPaperCanon(page,pocket,true),nextCanon);
  assert.equal(client.responses.slice(restoredOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);
  // Paper14: deliberate modifier-drag and accessible lift. Drop is only a private copy draft.
  const copyBaseline=await readPaperCanon(page,pocket,true,true);
  for(let i=0;i<12 && await anchorRow.count()===0 && await more.isVisible();i++) await more.click();
  const copyOriginal=copyBaseline.nodes.find(n=>n.id===anchorId);
  assert.ok(copyOriginal?.text.trim());
  const copySquare=anchorRow.getByRole("button",{name:"Lift thought",exact:true});
  const copyButton=anchorRow.getByRole("button",{name:"Copy thought",exact:true});
  const copyOffset=client.responses.length;
  const copyLayoutBefore=await page.evaluate(()=>localStorage.getItem("pocket.paper.layout.v1"));
  await copyButton.click();
  assert.equal(await anchorRow.getAttribute("data-paper-copy-lift"),"true");
  await copySquare.press("ArrowDown");
  await copySquare.press("Escape");
  assert.equal(await anchorRow.getAttribute("data-paper-copy-lift"),null);
  assert.equal(await field.inputValue(),besideText);
  assert.deepEqual(await readPaperCanon(page,pocket,true,true),copyBaseline);
  await copySquare.scrollIntoViewIfNeeded();
  const copyBox=await copySquare.boundingBox();
  assert.ok(copyBox&&copyBox.width>0&&copyBox.height>0);
  await page.mouse.move(copyBox.x+copyBox.width/2,copyBox.y+copyBox.height/2);
  await page.keyboard.down("Control");
  try {
    await page.mouse.down();
    assert.equal(await anchorRow.getAttribute("data-paper-copy-lift"),"true");
    await page.mouse.move(copyBox.x+copyBox.width/2+65,copyBox.y+copyBox.height/2,{steps:3});
    await page.mouse.up();
  } finally { await page.keyboard.up("Control"); }
  assert.equal(await field.inputValue(),copyOriginal.text);
  assert.equal(await field.getAttribute("data-paper-current-id"),"");
  assert.equal(await field.getAttribute("data-paper-copy-placement"),"snap");
  assert.equal(await field.evaluate(n=>document.activeElement===n),true);
  assert.equal(await anchorRow.getAttribute("data-paper-placement"),"flow");
  assert.equal(await page.evaluate(()=>localStorage.getItem("pocket.paper.layout.v1")),copyLayoutBefore);
  assert.deepEqual(await readPaperCanon(page,pocket,true,true),copyBaseline);
  await copyButton.click();
  assert.equal(await field.inputValue(),copyOriginal.text);
  assert.equal(await anchorRow.getAttribute("data-paper-copy-lift"),null);
  assert.equal(client.responses.slice(copyOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  await surface.getByRole("button",{name:"Close editor",exact:true}).click();
  await surface.getByRole("button",{name:"Exit without saving",exact:true}).click();
  await surface.waitFor({state:"hidden"});
  await reopen();
  assert.equal(await field.inputValue(),besideText);
  assert.deepEqual(await readPaperCanon(page,pocket,true,true),copyBaseline);
  assert.equal(await page.evaluate(()=>localStorage.getItem("pocket.paper.layout.v1")),copyLayoutBefore);
  for(let i=0;i<12 && await anchorRow.count()===0 && await more.isVisible();i++) await more.click();
  await copyButton.click();
  await copySquare.press("ArrowDown");
  await copySquare.press("Enter");
  assert.equal(await field.inputValue(),copyOriginal.text);
  assert.equal(await field.getAttribute("data-paper-current-id"),"");
  const persistCopyOffset=client.responses.length;
  await surface.getByRole("button",{name:"save",exact:true}).click();
  await surface.locator("#paperSaveState.saved").waitFor({state:"visible",timeout:45000});
  const copyCalls=client.responses.slice(persistCopyOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead);
  assert.equal(copyCalls.length,1);
  assert.equal(copyCalls[0].response.status(),200);
  const copyHead=await observeRestrictedReceipt(sql,pocket,copyCalls[0].response.request().postDataJSON());
  const copied=await readPaperCanon(page,pocket,true,true);
  const copyId=await field.getAttribute("data-paper-current-id");
  assert.ok(copyId && !copyBaseline.nodes.some(n=>n.id===copyId));
  assert.equal(copied.nodes.length,copyBaseline.nodes.length+1);
  assert.deepEqual(copied.nodes.find(n=>n.id===copyId),{id:copyId,parentId:"root",label:copyOriginal.label,text:copyOriginal.text});
  assert.deepEqual(copied.copyProvenance[copyId],{nodeId:anchorId,versionTime:copyBaseline.versionTimes[anchorId]});
  assert.ok(Date.parse(copied.captureTimes[copyId])>=Math.max(...Object.values(copyBaseline.captureTimes).filter(Boolean).map(Date.parse)));
  assert.deepEqual(copied.head,copyHead);
  assert.equal(copyHead.revision,copyBaseline.head.revision+1);
  for(const node of copyBaseline.nodes) assert.deepEqual(copied.nodes.find(n=>n.id===node.id),node);
  for(const [id,time] of Object.entries(copyBaseline.captureTimes)) assert.equal(copied.captureTimes[id],time);
  for(const [id,provenance] of Object.entries(copyBaseline.copyProvenance)) assert.deepEqual(copied.copyProvenance[id],provenance);
  for(const unit of copyBaseline.metadata.units) assert.deepEqual(copied.metadata.units.find(u=>u.nodeId===unit.nodeId),unit);
  assert.equal(copied.metadata.units.length,copyBaseline.metadata.units.length+1);
  assert.deepEqual(copied.nodeKeys[copyId].filter(k=>k!=="paperCopiedFrom"),copyBaseline.nodeKeys[newId]);
  assert.deepEqual(await page.evaluate(id=>JSON.parse(localStorage.getItem("pocket.paper.layout.v1")).rows.find(([key])=>key===id)[1],copyId),{mode:"snap",x:18,y:32,thread:true});
  const copyReopenOffset=client.responses.length;
  await surface.getByRole("button",{name:"Close editor",exact:true}).click();
  await surface.waitFor({state:"hidden"});
  await reopen();
  assert.equal(await field.getAttribute("data-paper-current-id"),copyId);
  assert.equal(await field.inputValue(),copyOriginal.text);
  assert.equal(await field.getAttribute("data-paper-copy-placement"),"snap");
  assert.equal(await field.evaluate(n=>n.style.getPropertyValue("--paper-copy-y")),"32px");
  await returnFlow.click();
  assert.equal(await field.getAttribute("data-paper-copy-placement"),null);
  assert.deepEqual(await readPaperCanon(page,pocket,true,true),copied);
  assert.equal(client.responses.slice(copyReopenOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);

  // Paper15: one common displacement for selected lawful history rows, no Canon change.
  const groupBaseline=await readPaperCanon(page,pocket,true,true);
  const groupOffset=client.responses.length;
  for(let i=0;i<12 && await anchorRow.count()===0 && await more.isVisible();i++) await more.click();
  const groupSecond=surface.locator(".paperSpatialRow").filter({has:page.locator('[data-paper-history-id='+JSON.stringify(newId)+']')});
  assert.equal(await groupSecond.count(),1);
  await anchorRow.getByRole("combobox",{name:"Placement mode"}).selectOption("flow");
  await groupSecond.getByRole("combobox",{name:"Placement mode"}).selectOption("snap");
  const selectA=anchorRow.getByRole("button",{name:"Select thought",exact:true});
  const selectB=groupSecond.getByRole("button",{name:"Select thought",exact:true});
  const liftA=anchorRow.getByRole("button",{name:"Lift thought",exact:true});
  const groupLayoutBefore=await page.evaluate(()=>localStorage.getItem("pocket.paper.layout.v1"));
  await selectA.click();
  await selectB.click();
  assert.equal(await selectA.getAttribute("aria-pressed"),"true");
  assert.equal(await selectB.getAttribute("aria-pressed"),"true");
  await selectB.click();
  assert.equal(await selectB.getAttribute("aria-pressed"),"false");
  await selectB.press("Space");
  assert.equal(await selectB.getAttribute("aria-pressed"),"true");
  assert.equal(await page.evaluate(()=>localStorage.getItem("pocket.paper.layout.v1")),groupLayoutBefore);
  await liftA.press("Enter");
  assert.equal(await anchorRow.getAttribute("data-paper-group-lift"),"true");
  assert.equal(await groupSecond.getAttribute("data-paper-group-lift"),"true");
  await liftA.press("ArrowRight");
  const previewA=await anchorRow.evaluate(n=>n.style.getPropertyValue("--paper-lift-x"));
  const previewB=await groupSecond.evaluate(n=>n.style.getPropertyValue("--paper-lift-x"));
  assert.ok(parseFloat(previewA)>0);
  assert.equal(previewA,previewB);
  await liftA.press("Escape");
  assert.equal(await anchorRow.getAttribute("data-paper-group-lift"),null);
  assert.equal(await groupSecond.getAttribute("data-paper-group-lift"),null);
  assert.equal(await page.evaluate(()=>localStorage.getItem("pocket.paper.layout.v1")),groupLayoutBefore);
  await copyButton.click();
  assert.equal(await anchorRow.getAttribute("data-paper-copy-lift"),null);
  assert.equal(await field.inputValue(),copyOriginal.text);
  await liftA.scrollIntoViewIfNeeded();
  const groupBox=await liftA.boundingBox();
  assert.ok(groupBox&&groupBox.width>0&&groupBox.height>0);
  await page.mouse.move(groupBox.x+groupBox.width/2,groupBox.y+groupBox.height/2);
  await page.mouse.down();
  assert.equal(await groupSecond.getAttribute("data-paper-group-lift"),"true");
  await page.mouse.move(groupBox.x+groupBox.width/2+65,groupBox.y+groupBox.height/2,{steps:3});
  await page.mouse.up();
  assert.equal(await anchorRow.getAttribute("data-paper-x"),"18");
  assert.equal(await groupSecond.getAttribute("data-paper-x"),"36");
  const groupPlaced=await page.evaluate(()=>localStorage.getItem("pocket.paper.layout.v1"));
  await liftA.press("Enter");
  await liftA.press("ArrowRight");
  await liftA.press("Enter");
  assert.equal(await page.evaluate(()=>localStorage.getItem("pocket.paper.layout.v1")),groupPlaced);
  const groupDraft=copyOriginal.text+"\nFictional uncommitted group draft.";
  await field.fill(groupDraft);
  await liftA.press("Enter");
  await liftA.press("ArrowDown");
  await liftA.press("Enter");
  assert.equal(await field.inputValue(),groupDraft);
  assert.equal(await anchorRow.getAttribute("data-paper-y"),"32");
  assert.equal(await groupSecond.getAttribute("data-paper-y"),"32");
  assert.equal(await anchorRow.getAttribute("data-paper-x"),"18");
  assert.equal(await groupSecond.getAttribute("data-paper-x"),"36");
  assert.deepEqual(await readPaperCanon(page,pocket,true,true),groupBaseline);
  assert.equal(client.responses.slice(groupOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  await surface.getByRole("button",{name:"Close editor",exact:true}).click();
  await surface.getByRole("button",{name:"Exit without saving",exact:true}).click();
  await surface.waitFor({state:"hidden"});
  await reopen();
  for(let i=0;i<12 && await anchorRow.count()===0 && await more.isVisible();i++) await more.click();
  assert.equal(await field.inputValue(),copyOriginal.text);
  assert.equal(await selectA.getAttribute("aria-pressed"),"false");
  assert.equal(await selectB.getAttribute("aria-pressed"),"false");
  assert.equal(await anchorRow.getAttribute("data-paper-x"),"18");
  assert.equal(await groupSecond.getAttribute("data-paper-x"),"36");
  assert.equal(await anchorRow.getAttribute("data-paper-y"),"32");
  assert.equal(await groupSecond.getAttribute("data-paper-y"),"32");
  assert.deepEqual(await readPaperCanon(page,pocket,true,true),groupBaseline);
  assert.equal(client.responses.slice(groupOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);

  // Paper16: explicit semantic commands, one accepted group, no inferred meaning.
  const semanticBefore=await readPaperCanon(page,pocket,true,true,true);
  const semanticOffset=client.responses.length;
  const semanticLayout=await page.evaluate(()=>localStorage.getItem("pocket.paper.layout.v1"));
  const subordinate=surface.getByRole("button",{name:"Subordinate selected to current thought",exact:true});
  const connect=surface.getByRole("button",{name:"Connect selected to current thought",exact:true});
  assert.equal(await field.getAttribute("data-paper-current-id"),copyId);
  assert.notEqual(semanticBefore.nodes.find(n=>n.id===anchorId).parentId,newId);
  assert.notEqual(semanticBefore.nodes.find(n=>n.id===newId).parentId,anchorId);
  await selectA.click(); await selectB.click();
  assert.equal(await subordinate.isVisible(),true);
  page.once("dialog",d=>d.dismiss());
  await subordinate.click();
  assert.deepEqual(await readPaperCanon(page,pocket,true,true,true),semanticBefore);
  assert.equal(client.responses.slice(semanticOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  const semanticDraft=copyOriginal.text+"\nFictional dirty semantic draft.";
  await field.fill(semanticDraft);
  await subordinate.click();
  assert.equal(await field.inputValue(),semanticDraft);
  assert.match(await surface.locator("#paperSaveState").textContent(),/Organisation refused/);
  assert.deepEqual(await readPaperCanon(page,pocket,true,true,true),semanticBefore);
  await surface.getByRole("button",{name:"Close editor",exact:true}).click();
  await surface.getByRole("button",{name:"Exit without saving",exact:true}).click();
  await surface.waitFor({state:"hidden"});
  await reopen();
  for(let i=0;i<12 && await anchorRow.count()===0 && await more.isVisible();i++) await more.click();
  await selectA.click(); await selectB.click();
  page.once("dialog",d=>d.accept());
  await subordinate.click();
  await surface.locator("#paperSaveState.saved").waitFor({state:"visible",timeout:45000});
  const moveCalls=client.responses.slice(semanticOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead);
  assert.equal(moveCalls.length,1);
  assert.equal(moveCalls[0].response.status(),200);
  const movedHead=await observeRestrictedReceipt(sql,pocket,moveCalls[0].response.request().postDataJSON());
  const moved=await readPaperCanon(page,pocket,true,true,true);
  assert.deepEqual(moved.head,movedHead);
  assert.equal(movedHead.revision,semanticBefore.head.revision+1);
  assert.deepEqual(moved.nodes.map(n=>n.id).sort(),semanticBefore.nodes.map(n=>n.id).sort());
  const chosenIds=new Set([anchorId,newId]);
  for(const node of semanticBefore.nodes) {
    assert.deepEqual(moved.nodes.find(n=>n.id===node.id),chosenIds.has(node.id)?{...node,parentId:copyId}:node);
  }
  assert.deepEqual(moved.captureTimes,semanticBefore.captureTimes);
  assert.deepEqual(moved.copyProvenance,semanticBefore.copyProvenance);
  assert.deepEqual(moved.versionTimes,semanticBefore.versionTimes);
  assert.deepEqual(moved.connections,semanticBefore.connections);
  const changedUnits=new Set([anchorId,newId,copyId,...semanticBefore.nodes.filter(n=>chosenIds.has(n.id)).map(n=>n.parentId).filter(id=>id!=="root")]);
  assert.deepEqual(moved.metadata.lastChange.effects.map(x=>x.nodeId).sort(),[...changedUnits].sort());
  for(const prior of semanticBefore.metadata.units) {
    const current=moved.metadata.units.find(u=>u.nodeId===prior.nodeId);
    assert.equal(current.unitId,prior.unitId);
    if(changedUnits.has(prior.nodeId)) assert.notEqual(current.versionId,prior.versionId);
    else assert.deepEqual(current,prior);
  }
  assert.equal(await page.evaluate(()=>localStorage.getItem("pocket.paper.layout.v1")),semanticLayout);
  assert.equal(await field.inputValue(),copyOriginal.text);
  for(let i=0;i<12 && await anchorRow.count()===0 && await more.isVisible();i++) await more.click();
  await selectA.click(); await selectB.click();
  const connectOffset=client.responses.length;
  page.once("dialog",d=>d.accept());
  await connect.click();
  await surface.locator("#paperSaveState.saved").waitFor({state:"visible",timeout:45000});
  const connectionCalls=client.responses.slice(connectOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead);
  assert.equal(connectionCalls.length,1);
  assert.equal(connectionCalls[0].response.status(),200);
  const connectedHead=await observeRestrictedReceipt(sql,pocket,connectionCalls[0].response.request().postDataJSON());
  const connected=await readPaperCanon(page,pocket,true,true,true);
  assert.deepEqual(connected.head,connectedHead);
  assert.equal(connectedHead.revision,moved.head.revision+1);
  assert.deepEqual(connected.nodes,moved.nodes);
  assert.deepEqual(connected.orders,moved.orders);
  assert.deepEqual(connected.captureTimes,moved.captureTimes);
  assert.deepEqual(connected.copyProvenance,moved.copyProvenance);
  assert.deepEqual(connected.versionTimes,moved.versionTimes);
  for(const [id,links] of Object.entries(moved.connections)) {
    assert.deepEqual(connected.connections[id],chosenIds.has(id)?[...links,copyId]:links);
  }
  assert.deepEqual(connected.metadata.lastChange.effects.map(x=>x.nodeId).sort(),[anchorId,newId].sort());
  for(const prior of moved.metadata.units) {
    const current=connected.metadata.units.find(u=>u.nodeId===prior.nodeId);
    assert.equal(current.unitId,prior.unitId);
    if(chosenIds.has(prior.nodeId)) assert.notEqual(current.versionId,prior.versionId);
    else assert.deepEqual(current,prior);
  }
  assert.equal(await page.evaluate(()=>localStorage.getItem("pocket.paper.layout.v1")),semanticLayout);
  const semanticReopenOffset=client.responses.length;
  await surface.getByRole("button",{name:"Close editor",exact:true}).click();
  await surface.waitFor({state:"hidden"});
  await reopen();
  for(let i=0;i<12 && await anchorRow.count()===0 && await more.isVisible();i++) await more.click();
  assert.deepEqual(await readPaperCanon(page,pocket,true,true,true),connected);
  assert.match(await anchorRow.locator(".paperConnectionSummary").textContent(),/Connected to:/);
  await anchorRow.locator(".paperHistoryEntry").click();
  const copyRow=surface.locator(".paperSpatialRow").filter({has:page.locator('[data-paper-history-id='+JSON.stringify(copyId)+']')});
  for(let i=0;i<12 && await copyRow.count()===0 && await later.isVisible();i++) await later.click();
  await copyRow.getByRole("button",{name:"Select thought",exact:true}).click();
  await subordinate.click();
  assert.match(await surface.locator("#paperSaveState").textContent(),/Organisation refused/);
  await connect.click();
  assert.match(await surface.locator("#paperSaveState").textContent(),/Organisation refused/);
  assert.deepEqual(await readPaperCanon(page,pocket,true,true,true),connected);
  assert.equal(client.responses.slice(semanticReopenOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);

  // Independent core preparation negatives, never published. A rejected
  // second group member cannot make the first member authoritative.
  const rejected=await page.evaluate(async({id,source,target,other})=>{
    await PocketSyncDeviceStore.open();
    const record=await PocketSyncDeviceStore.readPocket(id);
    const bundle=await PocketSyncCrypto.openMasterKeyBundle(record.deviceEnvelope.record,
      record.deviceWrappingKey,record.deviceEnvelope.context,[],{semanticAuthority:true});
    const service=PocketSyncRemoteClient.createObjectHeadService({transport:
      PocketSyncRemoteClient.createBrowserJsonTransport({serviceRoot:"/pocket-sync/v1"})});
    const opened=await PocketStarlingRemoteOpenShadow.createRemoteOpener({objectHeadService:service,
      operationIdFactory:()=>crypto.randomUUID()}).openRemote({masterKey:bundle.masterKey,
      context:{syncedPocketId:id},semanticAuthority:bundle.semanticAuthority});
    if(opened.outcome!=="opened") throw new Error("Independent semantic rejection base unavailable");
    const accepted=await PocketStarlingMaterializeShadow.materializeAccepted(opened.session);
    if(!accepted.ok) throw new Error("Independent semantic rejection Canon unavailable");
    const document=accepted.document, core=PocketStarlingLogicalEditShadow;
    const dataExtras={...document.dataExtras}; delete dataExtras[core.WE01_CANON_KEY];
    const projection={source:{schema:document.schema,writtenAt:document.writtenAt},
      tombstones:document.tombstones,rootExtras:document.rootExtras,dataExtras};
    const editor=await PocketStarlingRemoteEditShadow.createEditor({opened:{outcome:"opened",head:opened.head,session:opened.session},
      masterKey:bundle.masterKey,context:{syncedPocketId:id},semanticAuthority:bundle.semanticAuthority});
    const sourceNode=document.nodes.find(n=>n.id===source);
    const ordinary={type:"move",input:{nodeId:source,fromIndex:sourceNode.order,newParentId:other,toIndex:0}};
    const cycle={type:"paper-subordinate",input:{nodeId:target,fromIndex:0,newParentId:source,toIndex:0}};
    const linkCycle={type:"paper-connect",input:{nodeId:target,targetId:source}};
    const unknown={type:"paper-connect",input:{nodeId:"fictional-missing-paper16",targetId:other}};
    const validFirst={type:"paper-connect",input:{nodeId:source,targetId:other}};
    const raw={...sourceNode}; delete raw.id; delete raw.parentId; delete raw.order; delete raw.paperConnectedTo;
    const dropLink={type:"payload",input:{nodeId:source,payload:raw}};
    const outcome=[];
    for(const operations of [[ordinary],[cycle],[linkCycle],[validFirst,unknown],[dropLink]]) {
      const result=await editor.prepareWorkingSet(operations,projection,{changeId:core.reserveWorkingEditionChange()});
      outcome.push({ok:result.ok===true,outcome:result.outcome||null,reason:result.reason||null});
    }
    return outcome;
  },{id:pocket,source:anchorId,target:copyId,other:newId});
  assert.equal(rejected.length,5);
  assert.ok(rejected.every(x=>!x.ok && x.outcome===null && x.reason==="working-edition-operation-not-admitted"));
  assert.deepEqual(await readPaperCanon(page,pocket,true,true,true),connected);
  assert.equal(client.responses.slice(semanticReopenOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,0);

  // Normal text editing continues to preserve accepted link metadata.
  const semanticEditOffset=client.responses.length;
  const editedText=(await field.inputValue())+"\nFictional connected thought edit.";
  await field.fill(editedText);
  await surface.getByRole("button",{name:"save",exact:true}).click();
  await surface.locator("#paperSaveState.saved").waitFor({state:"visible",timeout:45000});
  const edited=await readPaperCanon(page,pocket,true,true,true);
  assert.equal(edited.nodes.find(n=>n.id===anchorId).text,editedText);
  assert.deepEqual(edited.connections,connected.connections);
  assert.deepEqual(edited.captureTimes,connected.captureTimes);
  assert.deepEqual(edited.copyProvenance,connected.copyProvenance);
  assert.deepEqual(edited.orders,connected.orders);
  assert.equal(edited.head.revision,connected.head.revision+1);
  assert.equal(client.responses.slice(semanticEditOffset).filter(x=>x.route===ROUTES.compareAndSetShadowHead).length,1);
  assert.equal(await page.evaluate(()=>hasPocketUnsavedChanges()),false);
}

test("Pocket Paper: native document editing and protected persistent reopen",{timeout:330000},t=>runWritingWitness(t,null,true));

test("WE01 hosted policy: isolated configuration and native atomic enrolment",{timeout:60000},async t=>{
  const {createProductionServerConfig}=require("../../../sync-service/pocket-sync-server-config.js");
  const {createServiceCore}=require("../../../sync-service/pocket-sync-service-core.js");
  const {createPostgresStore}=require("../../../sync-service/pocket-sync-postgres-store.js");
  const {createObjectHeadPostgresStore}=require("../../../sync-service/pocket-sync-object-head-postgres-store.js");
  const crypto=require("node:crypto");
  const id=()=>crypto.randomBytes(32).toString("base64url");
  const origin="https://pocket-we01-fictional-test.onrender.com",host=new URL(origin).hostname;
  const expiresAt=new Date(Date.now()+3600000).toISOString();
  const owner=id(),policyId="we01-hosted-"+crypto.randomUUID();
  const env={PORT:"10000",POCKET_SYNC_TRUSTED_ORIGIN:origin,POCKET_SYNC_RP_ID:host,
    POCKET_SYNC_DATABASE_URL:"postgresql://pocket_we01_hosted_user:fictional-only@dpg-fictionaltest-a/pocket_we01_hosted",
    POCKET_ALPHA_ACCESS_SECRET:id(),POCKET_WE01_HOSTED_FICTIONAL:"1",POCKET_WE01_HOSTED_POLICY_ID:policyId,
    POCKET_WE01_HOSTED_EXPIRES_AT:expiresAt,POCKET_WE01_HOSTED_OWNER_ACCOUNT_ID:owner,
    POCKET_WE01_HOSTED_DB_HOST:"dpg-fictionaltest-a",POCKET_WE01_HOSTED_DB_NAME:"pocket_we01_hosted",RENDER_EXTERNAL_URL:origin,RENDER_GIT_COMMIT:"a".repeat(40)};
  const cfg=createProductionServerConfig({environment:env});
  assert.equal(cfg.hostedFictional.host,host);
  assert.equal(cfg.runtime.workingEditionPolicy.hostedOwnerAccountId,owner);
  const assignedName="pocket_we01_hosted_uwxq";
  const assigned={...env,POCKET_WE01_HOSTED_DB_NAME:assignedName,
    POCKET_SYNC_DATABASE_URL:"postgresql://pocket_we01_hosted_user:fictional-only@dpg-fictionaltest-a/"+assignedName};
  const assignedConfig=createProductionServerConfig({environment:assigned});
  assert.equal(assignedConfig.hostedFictional.host,host);
  assert.equal(assignedConfig.runtime.workingEditionPolicy.hostedOwnerAccountId,owner);
  assert.equal(new URL(assignedConfig.runtime.postgres.connectionString).pathname,"/"+assignedName);
  assert.throws(()=>createProductionServerConfig({environment:{...assigned,POCKET_WE01_HOSTED_DB_NAME:"pocket_we01_hosted"}}),
    e=>e.code==="sync-server-config-invalid");
  const invalid=[
    {POCKET_WE01_HOSTED_DB_NAME:undefined},{POCKET_WE01_HOSTED_DB_NAME:""},
    {POCKET_WE01_HOSTED_DB_NAME:"pocket_we01_hosted_uwxq"},
    {POCKET_WE01_HOSTED_DB_NAME:"../pocket_we01_hosted"},
    {POCKET_WE01_HOSTED_DB_NAME:"pocket%5fwe01_hosted"},
    {POCKET_SYNC_DATABASE_URL:"postgresql://pocket_we01_hosted_user:fictional-only@dpg-fictionaltest-a/pocket_we01_hosted_uwxq"},
    {POCKET_SYNC_DATABASE_URL:"postgresql://wrong_user:fictional-only@dpg-fictionaltest-a/pocket_we01_hosted"},
    {POCKET_WE01_HOSTED_FICTIONAL:"0"},{POCKET_WE01_HOSTED_FICTIONAL:undefined},
    {POCKET_SYNC_RP_ID:"pocket.murrayhenderson.com.au",POCKET_SYNC_TRUSTED_ORIGIN:"https://pocket.murrayhenderson.com.au"},
    {RENDER_EXTERNAL_URL:"https://pocket-iqxe.onrender.com"},
    {POCKET_SYNC_DATABASE_URL:"postgresql://pocket_we01_hosted_user:fictional-only@dpg-da4nb8jtqb8s738ckppg-a/pocket_we01_hosted",
      POCKET_WE01_HOSTED_DB_HOST:"dpg-da4nb8jtqb8s738ckppg-a"},
    {POCKET_WE01_HOSTED_DB_HOST:"dpg-other-a"},{POCKET_PROJECT_DOCS_MCP_ROOT:"/forbidden"},
    {POCKET_WE01_HOSTED_EXPIRES_AT:new Date(Date.now()-1000).toISOString()},
    {POCKET_WE01_HOSTED_EXPIRES_AT:new Date(Date.now()+3*3600000).toISOString()},
    {POCKET_WE01_HOSTED_OWNER_ACCOUNT_ID:"invalid"},{RENDER_GIT_COMMIT:"unknown"}
  ];
  for(const change of invalid)assert.throws(()=>createProductionServerConfig({environment:{...env,...change}}),
    e=>e.code==="sync-server-config-invalid");
  const legacyEnv={PORT:"10000",POCKET_SYNC_TRUSTED_ORIGIN:"https://pocket.murrayhenderson.com.au",
    POCKET_SYNC_RP_ID:"pocket.murrayhenderson.com.au",POCKET_ALPHA_ACCESS_SECRET:id(),
    POCKET_SYNC_DATABASE_URL:"postgresql://fictional:fictional@localhost/fictional"};
  assert.equal(createProductionServerConfig({environment:legacyEnv}).hostedFictional,undefined);
  assert.throws(()=>createProductionServerConfig({environment:{...legacyEnv,RENDER_EXTERNAL_URL:origin}}));
  assert.throws(()=>createProductionServerConfig({environment:{...legacyEnv,POCKET_WE01_HOSTED_DB_NAME:"pocket_we01_hosted"}}),
    e=>e.code==="sync-server-config-invalid");
  // Real disposable PostgreSQL transaction/unique-key witness; the controlled verifier
  // is used only in this test to synchronise two competing finish calls.
  const db=new URL(process.env.POCKET_SYNC_DATABASE_URL);
  assert.ok(["localhost","127.0.0.1"].includes(db.hostname)&&db.pathname==="/pocket_we01_research");
  const sql=new Pool({connectionString:db.href});
  t.after(()=>sql.end());
  assert.match((await sql.query("SELECT version()")).rows[0].version,/^PostgreSQL 18\./);
  assert.equal((await sql.query("SELECT count(*)::int AS n FROM public.pocket_sync_records")).rows[0].n,0);
  let now=Date.now(),arrived=0,release;
  const barrier=new Promise(resolve=>{release=resolve;});
  const verifier=Object.freeze({
    async verifyRegistration(input){
      if(++arrived===2)release();
      if(arrived<=2)await barrier;
      return {credentialId:input.credential.id,publicKey:crypto.randomBytes(64).toString("base64url"),
        publicKeyAlgorithm:-7,signCount:0,transports:["internal"],backupEligible:true,backedUp:false};
    },
    async verifyAuthentication(){throw Error("not part of the controlled verifier test");}
  });
  const base={store:createPostgresStore({pool:sql}),objectHeadStore:createObjectHeadPostgresStore({pool:sql}),
    webAuthnVerifier:verifier,recoveryProofVerifier:Object.freeze({async verifyRecoveryProof(){throw Error("not used");}}),
    randomBytes:n=>new Uint8Array(crypto.randomBytes(n)),now:()=>now,trustedOrigin:origin,rpId:host,rpName:"Fictional",
    credentialAlgorithms:[-7],ceremonyLifetimeMs:300000,sessionLifetimeMs:3600000};
  const core=createServiceCore({...base,workingEditionPolicy:cfg.runtime.workingEditionPolicy});
  const call=(body,sessionId=null)=>({context:{method:"POST",origin,fetchSite:"same-origin",contentType:"application/json",sessionId},body});
  const begin=(service,intent="create-new-account")=>service.beginRegistration(call({apiVersion:1,
    operationId:crypto.randomUUID(),accountIntent:intent,deviceId:crypto.randomUUID()}));
  const start=async(service,intent="create-new-account")=>{
    const body={apiVersion:1,operationId:crypto.randomUUID(),accountIntent:intent,deviceId:crypto.randomUUID()};
    const result=await service.beginRegistration(call(body));
    return {operationId:body.operationId,deviceId:body.deviceId,ceremonyId:result.body.ceremonyId};
  };
  const finish=(service,start)=>{
    const credentialId=id(),b64=n=>crypto.randomBytes(n).toString("base64url");
    return service.finishRegistration(call({apiVersion:1,...start,credential:{id:credentialId,rawId:credentialId,
      response:{clientDataJSON:b64(17),attestationObject:b64(24),authenticatorData:b64(19),
        transports:["internal"],publicKey:b64(23),publicKeyAlgorithm:-7},
      authenticatorAttachment:"platform",clientExtensionResults:{prf:{enabled:true}},type:"public-key"}}));
  };
  await assert.rejects(begin(core,"create-or-add-credential"),e=>e.code==="service-authorisation-failed");
  const left=await start(core),right=await start(core);
  const results=await Promise.allSettled([finish(core,left),finish(core,right)]);
  assert.equal(arrived,2);
  const accepted=results.filter(r=>r.status==="fulfilled"),denied=results.filter(r=>r.status==="rejected");
  assert.equal(accepted.length,1);assert.equal(denied.length,1);
  assert.ok(["service-random-collision","service-transaction-conflict"].includes(denied[0].reason.code));
  assert.equal(accepted[0].value.body.accountId,owner);
  const account=await sql.query("SELECT record_key, record FROM public.pocket_sync_records WHERE collection='accounts'");
  assert.equal(account.rows.length,1);assert.equal(account.rows[0].record_key,owner);
  assert.equal(account.rows[0].record.workingEditionPolicyId,policyId);
  for(const collection of ["credentials","sessions"]){
    assert.equal((await sql.query("SELECT count(*)::int AS n FROM public.pocket_sync_records WHERE collection=$1",[collection])).rows[0].n,1);
  }
  await assert.rejects(begin(core),e=>e.code==="service-random-collision");
  const read={apiVersion:1,operationId:crypto.randomUUID(),syncedPocketId:crypto.randomUUID()};
  assert.equal((await core.readRevision(call(read,accepted[0].value.session.sessionId))).body.revision,0);
  // Deliberately introduce a separate fictional legacy account in this disposable
  // negative-control database only; its otherwise valid session cannot adopt hosted scope.
  const legacy=createServiceCore(base);
  const other=await finish(legacy,await start(legacy));
  assert.notEqual(other.body.accountId,owner);
  await assert.rejects(core.readRevision(call(read,other.session.sessionId)),e=>e.code==="service-authorisation-failed");
  now=Date.parse(expiresAt);
  await assert.rejects(core.readRevision(call(read,accepted[0].value.session.sessionId)),e=>e.code==="service-authorisation-failed");
});
