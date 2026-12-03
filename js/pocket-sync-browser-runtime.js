/* Dormant browser composition for an explicitly invoked Sync activation. */

(function initialisePocketSyncBrowserRuntime(global) {
  "use strict";

  function recoveryPreviewOrigin() {
    const location = global.location;
    return location?.protocol === "https:" && (location.hostname === "localhost"
      || (location.origin === "https://pocket-we01-fictional-recovery.onrender.com"
        && global.document?.documentElement?.dataset?.pocketFictionalRecovery === "true"));
  }


  const SERVICE_FIELDS = Object.freeze([
    "accountService", "contentService", "envelopeService", "recoveryService",
  ]);
  const OWNERLESS_DRAFT_METHODS = Object.freeze([
    "validate", "buildInitialDraft", "buildRegistrationStarted", "buildRegistrationPending",
    "buildAccountReady", "buildContentUploadPending", "buildContentConflict",
    "buildContentCommitted", "buildDeviceEnvelopePending", "buildDeviceEnvelopeConflict",
    "buildDeviceEnvelopeCommitted", "buildPrfEnvelopePending", "buildPrfEnvelopeConflict",
    "buildPrfEnvelopeCommitted", "buildPrfEnvelopeSkipped",
    "buildRecoveryInitialisationPending", "buildRecoveryConflict",
    "buildRecoveryInitialised", "buildRecoveryCopyPending", "buildReadyForAdoption",
    "buildAdopted", "classifyAdopted",
  ]);
  const RECOVERY_FILENAME = "Pocket Recovery Copy.json";
  const BEGIN_ATTENTION_REASONS = Object.freeze({
    "begin-attention-expired": "recovery-begin-expired",
    "begin-attention-not-found": "recovery-begin-not-found",
    "begin-attention-rejected": "recovery-begin-rejected",
    "begin-attention-generic-rejected": "recovery-begin-rejected",
    "begin-attention-request-rejected": "recovery-begin-request-rejected",
    "begin-attention-authentication-rejected": "recovery-begin-authentication-rejected",
    "begin-attention-authorisation-rejected": "recovery-begin-authorisation-rejected",
    "begin-attention-conflict": "recovery-begin-conflict",
    "begin-attention-response-invalid": "recovery-begin-response-invalid",
    "begin-attention-service-state-invalid": "recovery-begin-service-state-invalid",
    "begin-attention-storage-failed": "recovery-begin-storage-failed",
    "begin-attention-server-contract-invalid": "recovery-begin-server-contract-invalid",
    "begin-attention-server-internal": "recovery-begin-server-internal",
    "begin-attention-http-shell-rejected": "recovery-begin-http-shell-rejected",
    "begin-attention-redirect-rejected": "recovery-begin-redirect-rejected",
    "begin-attention-unclassified-rejected": "recovery-begin-rejected",
  });

  function runNativeFilePicker(task) {
    const owner = global.PocketNativeFilePickerActivity;
    if (owner && typeof owner.run === "function") return owner.run(task);
    return task();
  }

  function frozen(value) {
    return Object.freeze(value);
  }

  function requireMethods(value, methods, code) {
    if (!value || typeof value !== "object" || methods.some((method) => typeof value[method] !== "function")) {
      throw new Error(`Pocket Sync browser runtime ${code}.`);
    }
    return value;
  }

  function safeFailure(reason) {
    return frozen({ ok: false, reason, adopted: false, sourceOwnerPreserved: true });
  }

  function ownerlessStartFailure(reason, extra = null) {
    return frozen(Object.assign({ ok: false, reason }, extra || {}));
  }

  function isLegacyRestartableDraft(draft, ownerKind) {
    return ownerKind === "none"
      && draft?.stage === "begin-pending"
      && ["begin-attention-rejected", "begin-attention-generic-rejected"].includes(draft.pendingOperation)
      && draft.beginResponse === null
      && draft.finishRequest === null
      && draft.finishResponse === null
      && draft.confirmedRemoteRevision === 0
      && draft.content === null
      && draft.deviceEnvelope === null
      && draft.replacementRecoveryRoot === null
      && draft.replacementRecoveryVerifier === null
      && draft.replacementRecoveryAuthorisation === null
      && draft.replacementRecoveryEnvelope === null
      && draft.replacementAccountLocator === null
      && draft.replacementRecoveryPackage === null
      && draft.account === null
      && draft.keySetVersion === 0
      && draft.recoveryVersion === 0
      && draft.deviceGrant === null
      && draft.replacementRecoveryCopyStored === false;
  }

  function browserEnvironment(value) {
    if (value === undefined) return global;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Pocket Sync browser runtime environment-invalid.");
    }
    return value;
  }

  function sourceSession() {
    const captured = typeof global.capturePocketFileSaveSession === "function"
      ? global.capturePocketFileSaveSession() : null;
    if (!captured || !["json", "vault"].includes(captured.ownerKind)
        || !Number.isSafeInteger(captured.id)) return null;
    const fingerprint = global.PocketDeviceChanges?.fingerprintDocument;
    if (typeof fingerprint !== "function" || typeof global.buildPocketPayload !== "function") return null;
    let contentContinuityId;
    try { contentContinuityId = fingerprint(global.buildPocketPayload(new Date(0).toISOString())); }
    catch (_error) { return null; }
    if (typeof contentContinuityId !== "string" || contentContinuityId.length < 1) return null;
    return frozen({
      ownerKind: captured.ownerKind,
      id: captured.id,
      vaultSessionId: typeof captured.vaultSessionId === "string" ? captured.vaultSessionId : "",
      continuityId: `${captured.id}:${contentContinuityId}`,
    });
  }

  function sourceSessionCurrent(snapshot) {
    const current = sourceSession();
    return !!current && !!snapshot
      && current.ownerKind === snapshot.ownerKind
      && current.id === snapshot.id
      && current.vaultSessionId === snapshot.vaultSessionId
      && current.continuityId === snapshot.continuityId;
  }

  function sourceSessionIdentityCurrent(snapshot) {
    const current = sourceSession();
    return !!current && !!snapshot
      && current.ownerKind === snapshot.ownerKind
      && current.id === snapshot.id
      && current.vaultSessionId === snapshot.vaultSessionId;
  }

  function sourceIsDirty(snapshot) {
    if (!sourceSessionCurrent(snapshot)) throw new Error("Pocket Sync browser runtime source-session-changed.");
    if (typeof global.hasPocketUnsavedChanges !== "function") {
      throw new Error("Pocket Sync browser runtime dirty-state-unavailable.");
    }
    return global.hasPocketUnsavedChanges() === true;
  }

  function prepareEditorDrafts(snapshot) {
    // Activation freezes from the tree, so live editor drafts must join that truth first.
    if (!sourceSessionCurrent(snapshot)) return "source-session-changed";
    if (global.hasUnsavedDetailsEditorChanges?.() === true) {
      if (typeof global.saveDetailsEditor !== "function") return "editor-draft-commit-failed";
      try { global.saveDetailsEditor(); } catch (_error) { return "editor-draft-commit-failed"; }
      if (!sourceSessionIdentityCurrent(snapshot)) return "source-session-changed";
      if (global.hasUnsavedDetailsEditorChanges?.() === true) return "editor-draft-commit-failed";
    }
    if (global.hasUnsavedInlineTitleDraft?.() === true) {
      if (typeof global.captureActiveInlineEditForOwnerSwitch !== "function"
          || typeof global.commitActiveInlineEditForOwnerSwitch !== "function") {
        return "editor-draft-commit-failed";
      }
      let captured;
      let committed;
      try {
        captured = global.captureActiveInlineEditForOwnerSwitch();
        committed = global.commitActiveInlineEditForOwnerSwitch(captured, {
          isCurrent: () => sourceSessionIdentityCurrent(snapshot),
        });
      } catch (_error) {
        return "editor-draft-commit-failed";
      }
      if (!sourceSessionIdentityCurrent(snapshot)) return "source-session-changed";
      if (!captured?.ok || !committed?.ok || global.hasUnsavedInlineTitleDraft?.() === true) {
        return "editor-draft-commit-failed";
      }
    }
    return "";
  }

  function browserRandom(environment) {
    return (length) => {
      const crypto = environment.crypto || global.crypto;
      if (!crypto || typeof crypto.getRandomValues !== "function") {
        throw new Error("Pocket Sync browser runtime secure-random-unavailable.");
      }
      const bytes = new Uint8Array(length);
      crypto.getRandomValues(bytes);
      return bytes;
    };
  }

  // The previous picker consumes its user activation. Ask again through an
  // actual click instead of invoking a second native picker after async work.
  function recoveryStep(label, body, action) {
    return new Promise((resolve) => {
      const document = global.document;
      const dialog = document?.createElement("dialog");
      if (!dialog || typeof dialog.showModal !== "function" || !document.body) {
        resolve(null);
        return;
      }
      const heading = document.createElement("h2");
      heading.id = "pocketPersonalRecoveryStepTitle";
      dialog.id = "pocketPersonalRecoveryStep";
      heading.textContent = label;
      dialog.setAttribute("aria-labelledby", heading.id);
      const description = document.createElement("p");
      description.textContent = body;
      const proceed = document.createElement("button");
      proceed.type = "button";
      proceed.textContent = label;
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "Cancel";
      cancel.autofocus = true;
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        dialog.remove();
        resolve(value);
      };
      cancel.addEventListener("click", () => finish(null));
      dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        finish(null);
      });
      proceed.addEventListener("click", () => {
        proceed.disabled = true;
        cancel.disabled = true;
        try { Promise.resolve(action()).then(finish, () => finish(null)); }
        catch (_error) { finish(null); }
      }, { once: true });
      dialog.append(heading, description, proceed, cancel);
      document.body.append(dialog);
      try { dialog.showModal(); } catch (_error) { finish(null); }
    });
  }

  function recoveryPicker(environment) {
    return async () => {
      const select = environment.showSaveFilePicker || global.showSaveFilePicker;
      if (typeof select !== "function") {
        const document = environment.document || global.document;
        const Blob = environment.Blob || global.Blob;
        const URL = environment.URL || global.URL;
        if (!document?.createElement || !document.body?.appendChild
            || typeof Blob !== "function" || typeof URL?.createObjectURL !== "function"
            || typeof URL.revokeObjectURL !== "function") return frozen({ ok: false });
        return frozen({ ok: true, destination: frozen({ kind: "browser-download" }) });
      }
      try {
        const destination = await runNativeFilePicker(() => select.call(environment, {
          suggestedName: RECOVERY_FILENAME,
          types: [{
            description: "Pocket recovery copy",
            accept: { "application/json": [".json"] },
          }],
        }));
        return destination ? frozen({ ok: true, destination }) : frozen({ ok: false });
      } catch (_error) {
        return frozen({ ok: false });
      }
    };
  }

  function recoveryPackagePicker(environment) {
    return async () => {
      const select = environment.showOpenFilePicker || global.showOpenFilePicker;
      if (typeof select !== "function") {
        const document = environment.document || global.document;
        if (!document?.createElement || !document.body?.appendChild) return null;
        return new Promise((resolve) => {
          const input = document.createElement("input");
          let settled = false;
          const finish = (value) => {
            if (settled) return;
            settled = true;
            try { input.value = ""; input.remove?.(); } catch (_error) {}
            resolve(value);
          };
          input.type = "file";
          input.accept = ".json,application/json";
          input.multiple = false;
          input.hidden = true;
          input.addEventListener?.("cancel", () => finish(null), { once: true });
          input.addEventListener?.("change", async () => {
            const file = input.files?.length === 1 ? input.files[0] : null;
            if (!file || (file.type !== "application/json" && !file.name?.toLowerCase().endsWith(".json"))
                || typeof file.text !== "function") return finish(null);
            try { return finish(JSON.parse(await file.text())); }
            catch (_error) { return finish(null); }
          }, { once: true });
          document.body.appendChild(input);
          try { input.click(); } catch (_error) { finish(null); }
        });
      }
      try {
        const handles = await runNativeFilePicker(() => select.call(environment, {
          multiple: false,
          types: [{
            description: "Pocket recovery copy",
            accept: { "application/json": [".json"] },
          }],
        }));
        if (!Array.isArray(handles) || handles.length !== 1
            || !handles[0] || typeof handles[0].getFile !== "function") return null;
        const file = await handles[0].getFile();
        if (!file || typeof file.text !== "function") return null;
        return JSON.parse(await file.text());
      } catch (_error) {
        return null;
      }
    };
  }

  function writeRecoveryCopy(environment) {
    return async (input) => {
      if (!input || !input.destination || !input.recoveryPackage) return frozen({ ok: false });
      if (input.destination.kind === "browser-download") {
        const document = environment.document || global.document;
        const Blob = environment.Blob || global.Blob;
        const URL = environment.URL || global.URL;
        if (!document?.createElement || !document.body?.appendChild || typeof Blob !== "function"
            || typeof URL?.createObjectURL !== "function" || typeof URL.revokeObjectURL !== "function") {
          return frozen({ ok: false });
        }
        let link;
        let objectUrl;
        let deferredCleanup = false;
        try {
          const blob = new Blob([`${JSON.stringify(input.recoveryPackage, null, 2)}\n`], {
            type: "application/json",
          });
          objectUrl = URL.createObjectURL(blob);
          link = document.createElement("a");
          link.href = objectUrl;
          link.download = RECOVERY_FILENAME;
          link.hidden = true;
          document.body.appendChild(link);
          if (typeof link.click !== "function") throw new Error("recovery-download-unavailable");
          link.click();
          const schedule = environment.setTimeout || global.setTimeout;
          if (typeof schedule !== "function") throw new Error("recovery-download-cleanup-unavailable");
          schedule(() => {
            try { link?.remove?.(); } catch (_removeError) {}
            try { if (objectUrl) URL.revokeObjectURL(objectUrl); } catch (_revokeError) {}
          }, 1000);
          deferredCleanup = true;
          return frozen({ ok: true });
        } catch (_error) {
          return frozen({ ok: false });
        } finally {
          if (!deferredCleanup) {
            try { link?.remove?.(); } catch (_removeError) {}
            try { if (objectUrl) URL.revokeObjectURL(objectUrl); } catch (_revokeError) {}
          }
        }
      }
      if (typeof input.destination.createWritable !== "function") return frozen({ ok: false });
      let writable;
      try {
        writable = await input.destination.createWritable();
        if (!writable || typeof writable.write !== "function" || typeof writable.close !== "function") {
          throw new Error("recovery-writer-invalid");
        }
        await writable.write(`${JSON.stringify(input.recoveryPackage, null, 2)}\n`);
        await writable.close();
        return frozen({ ok: true });
      } catch (_error) {
        try { await writable?.abort?.(); } catch (_abortError) {}
        return frozen({ ok: false });
      }
    };
  }

  function freezePocketPayload(snapshot, now) {
    let frozenPayload = null;
    return async () => {
      if (!sourceSessionCurrent(snapshot)) {
        const error = new Error("Pocket Sync browser runtime source-session-changed.");
        error.code = "source-session-changed";
        throw error;
      }
      if (frozenPayload === null) {
        if (typeof global.buildPocketPayload !== "function") {
          throw new Error("Pocket Sync browser runtime payload-unavailable.");
        }
        frozenPayload = global.buildPocketPayload(new Date(now()).toISOString());
      }
      if (!sourceSessionCurrent(snapshot)) {
        const error = new Error("Pocket Sync browser runtime source-session-changed.");
        error.code = "source-session-changed";
        throw error;
      }
      return frozenPayload;
    };
  }

  async function buildRecoveryPackage(security, crypto, environment, input) {
    const browserCrypto = environment.crypto || global.crypto;
    const Encoder = environment.TextEncoder || global.TextEncoder;
    if (!browserCrypto?.subtle || typeof browserCrypto.subtle.digest !== "function"
        || typeof Encoder !== "function") throw new Error("recovery-checksum-unavailable");
    const checksumInput = JSON.stringify({
      packageVersion: input.packageVersion,
      accountLocator: input.accountLocator,
      syncedPocketId: input.syncedPocketId,
      rootMaterial: input.rootMaterial,
      rootBits: input.rootBits,
      instructions: input.instructions,
    });
    const digest = new Uint8Array(await browserCrypto.subtle.digest(
      "SHA-256",
      new Encoder().encode(checksumInput)
    ));
    return security.buildRecoveryPackage(Object.assign({}, input, {
      checksum: crypto.encodeBase64Url(digest),
    }));
  }

  function createRuntime(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)
        || Object.keys(input).some((field) => ![...SERVICE_FIELDS, "discoveryService",
          "persistenceAuthorityService", "objectHeadService", "environment", "progressiveOpenObserverFactory", "localBackupRecoveryFactory"].includes(field))
        || SERVICE_FIELDS.some((field) => !Object.prototype.hasOwnProperty.call(input, field))) {
      throw new Error("Pocket Sync browser runtime configuration-invalid.");
    }
    if (Object.prototype.hasOwnProperty.call(input, "progressiveOpenObserverFactory")
        && typeof input.progressiveOpenObserverFactory !== "function") {
      throw new Error("Pocket Sync browser runtime progressive-observer-invalid.");
    }
    const localRecovery = Object.hasOwn(input, "localBackupRecoveryFactory");
    if (localRecovery && (typeof input.localBackupRecoveryFactory !== "function"
        || !recoveryPreviewOrigin())) {
      throw new Error("Pocket Sync local recovery configuration-invalid.");
    }
    const config = input;
    const environment = browserEnvironment(config.environment);
    requireMethods(config.accountService, ["beginRegistration", "finishRegistration", "beginAuthentication", "finishAuthentication"], "account-service-invalid");
    requireMethods(config.contentService, ["conditionalUpload"], "content-service-invalid");
    requireMethods(config.envelopeService, ["addEnvelope"], "envelope-service-invalid");
    requireMethods(config.recoveryService, ["initialiseRecovery"], "recovery-service-invalid");
    const authorityPair = Number(Object.prototype.hasOwnProperty.call(config, "persistenceAuthorityService"))
      + Number(Object.prototype.hasOwnProperty.call(config, "objectHeadService"));
    if (![0, 2].includes(authorityPair)) throw new Error("Pocket Sync browser runtime configuration-invalid.");
    if (authorityPair === 2) {
      requireMethods(config.persistenceAuthorityService, ["read"], "persistence-authority-service-invalid");
      requireMethods(config.objectHeadService, ["readShadowHead", "getOpaqueObject"], "object-head-service-invalid");
    }
    const security = global.PocketSyncSecurityContract;
    const crypto = global.PocketSyncCrypto;
    const storeApi = global.PocketSyncDeviceStore;
    const accountApi = global.PocketSyncAccountClient;
    const activationApi = global.PocketSyncActivation;
    const firstCreateApi = global.PocketSyncFirstCreate;
    const ownerlessDraftApi = global.PocketSyncOwnerlessActivationDraft;
    const additionalApi = global.PocketSyncAdditionalDevice;
    const recoveryApi = global.PocketSyncEmergencyRecovery;
    const ownerApi = global.PocketSyncOwnerController;
    const bridgeApi = global.PocketSyncActivationOwnerBridge;
    const boundary = global.PocketOwnerSaveBoundary;
    requireMethods(security, ["buildRecoveryPackage"], "foundation-unavailable");
    requireMethods(crypto, ["encodeBase64Url", "openMasterKeyBundle", "openContent"], "foundation-unavailable");
    requireMethods(storeApi, ["createIndexedDbDriver", "createStore"], "foundation-unavailable");
    requireMethods(accountApi, ["createClient", "createBrowserWebAuthnAdapter"], "foundation-unavailable");
    requireMethods(activationApi, ["createActivationOrchestrator", "createStrandedActivationClassifier"], "foundation-unavailable");
    requireMethods(recoveryApi, ["createRecoveryOrchestrator"], "foundation-unavailable");
    requireMethods(ownerApi, ["createSyncedOwnerController"], "foundation-unavailable");
    requireMethods(bridgeApi, ["createActivationOwnerBridge"], "foundation-unavailable");
    requireMethods(boundary, ["installSyncedOwnerForSave"], "foundation-unavailable");

    const now = typeof environment.now === "function" ? environment.now : Date.now;
    let ownerlessAuthenticatedWitness = null;
    let activeExistingOpen = null;

    function freshRuntimeIdentifier() {
      const bytes = browserRandom(environment)(32);
      try { return crypto.encodeBase64Url(bytes); }
      finally { bytes.fill(0); }
    }

    const deviceStore = storeApi.createStore(storeApi.createIndexedDbDriver(environment.indexedDB || global.indexedDB));
    const accountClient = accountApi.createClient({
      accountService: config.accountService,
      webAuthn: accountApi.createBrowserWebAuthnAdapter(environment),
      now,
    });
    const syncedOwnerController = ownerApi.createSyncedOwnerController({
      crypto,
      deviceStore,
      contentService: config.contentService,
      randomBytes: browserRandom(environment),
    });
    const ownerBridge = bridgeApi.createActivationOwnerBridge({
      syncedOwnerController,
      ownerSaveBoundary: boundary,
    });
    const orchestrator = activationApi.createActivationOrchestrator({
      securityContract: security,
      crypto,
      deviceStore,
      accountClient,
      contentService: config.contentService,
      envelopeService: config.envelopeService,
      recoveryService: config.recoveryService,
      randomBytes: browserRandom(environment),
      now,
    });
    const strandedActivationClassifier = activationApi.createStrandedActivationClassifier({
      securityContract: security,
      crypto,
    });
    const recoveryWebAuthn = accountApi.createBrowserWebAuthnAdapter(environment);
    const recoveryOrchestrator = recoveryApi.createRecoveryOrchestrator({
      securityContract: security,
      crypto,
      deviceStore,
      accountContract: accountApi,
      contentService: config.contentService,
      envelopeService: config.envelopeService,
      recoveryService: config.recoveryService,
      webAuthn: Object.freeze({ createCredential: recoveryWebAuthn.createCredential }),
      ...(localRecovery ? {
        localBackupRecovery: config.localBackupRecoveryFactory(async () => (
          await recoveryStep("Use backup passkey",
            "Use the backup passkey you kept separately. The new passkey cannot approve its own recovery.",
            () => true)
        ) === true),
      } : {}),
      randomBytes: browserRandom(environment),
      now,
    });

    function additionalTarget() {
      const session = typeof global.capturePocketFileSaveSession === "function"
        ? global.capturePocketFileSaveSession() : null;
      if (!session || !["none", "detached", "json", "vault"].includes(session.ownerKind)) return null;
      return frozen({ ownerKind: session.ownerKind, continuityId: String(session.id) });
    }

    function additionalTargetCurrent(expected = null) {
      const target = additionalTarget();
      return !!target && (expected === null || (target.ownerKind === expected.ownerKind
        && (target.ownerKind === "none" || [target.continuityId, `${target.ownerKind}:${target.continuityId}`]
          .includes(expected.continuityId))));
    }

    function hasDirtyStandalonePe() {
      try { return global.PocketNodePopoutWindow?.hasUnsavedChanges?.() === true; }
      catch (_error) { return true; }
    }

    function additionalTargetReplaceable(expected = null, discardTarget = null) {
      const target = additionalTarget();
      if (!target || (expected !== null && (target.ownerKind !== expected.ownerKind
          || (target.ownerKind !== "none"
            && ![target.continuityId, `${target.ownerKind}:${target.continuityId}`]
              .includes(expected.continuityId))))) return false;
      if (target.ownerKind === "none") return true;
      if (["json", "vault"].includes(target.ownerKind) && hasDirtyStandalonePe()) return false;
      try {
        if (global.hasUnsavedDetailsEditorChanges?.() === true
            || global.hasUnsavedInlineTitleDraft?.() === true) return false;
      } catch (_error) { return false; }
      if (discardTarget && ["json", "vault"].includes(target.ownerKind)
          && additionalTargetCurrent(discardTarget)) return true;
      try {
        return typeof global.hasPocketUnsavedChanges === "function"
          && global.hasPocketUnsavedChanges() === false;
      } catch (_error) { return false; }
    }

    function ownerlessTargetEligible() {
      let target;
      try { target = additionalTarget(); } catch (_error) { return false; }
      if (!target || target.ownerKind !== "none") return false;
      try { return additionalTargetReplaceable(target) === true; }
      catch (_error) { return false; }
    }

    function installedSyncedOwnerState() {
      try {
        if (typeof boundary.hasSyncedOwner !== "function"
            || boundary.hasSyncedOwner() !== true
            || typeof syncedOwnerController.getSyncedOwnerState !== "function") return null;
        const state = syncedOwnerController.getSyncedOwnerState();
        if (!state
            || !validRuntimeIdentifier(state.syncedPocketId)
            || state.confirmedRemoteRevision !== 1
            || state.pending !== false) return null;
        return state;
      } catch (_error) {
        return null;
      }
    }

    let selectedRecoveryFile = null;
    async function readPersonalRecoveryFile() {
      selectedRecoveryFile = null;
      if (typeof global.showOpenFilePicker !== "function") return null;
      try {
        const handles = await runNativeFilePicker(() => global.showOpenFilePicker({
          multiple: false,
          types: [{ description: "Pocket recovery copy",
            accept: { "application/json": [".json"] } }],
        }));
        if (handles?.length !== 1 || typeof handles[0]?.isSameEntry !== "function") return null;
        const value = JSON.parse(await (await handles[0].getFile()).text());
        selectedRecoveryFile = handles[0];
        return value;
      } catch (_error) { return null; }
    }

    async function choosePersonalReplacementFile() {
      if (typeof global.showSaveFilePicker !== "function") return frozen({ ok: false });
      const destination = await recoveryStep("Choose replacement file",
        "Choose a new file for the replacement recovery copy. Keep your old file until Pocket confirms the replacement.",
        () => runNativeFilePicker(() => global.showSaveFilePicker({
          suggestedName: "Pocket Replacement Recovery Copy.json",
          types: [{ description: "Pocket recovery copy",
            accept: { "application/json": [".json"] } }],
        })));
      if (!destination || typeof destination.createWritable !== "function"
          || typeof destination.getFile !== "function") return frozen({ ok: false });
      try {
        if (selectedRecoveryFile && await selectedRecoveryFile.isSameEntry(destination)) {
          return frozen({ ok: false });
        }
      } catch (_error) { return frozen({ ok: false }); }
      return frozen({ ok: true, destination });
    }

    async function writePersonalReplacementFile(input) {
      const result = await writeRecoveryCopy(environment)(input);
      if (!result?.ok) return result;
      try {
        const observed = await (await input.destination.getFile()).text();
        return frozen({ ok: observed === `${JSON.stringify(input.recoveryPackage, null, 2)}\n` });
      } catch (_error) { return frozen({ ok: false }); }
    }

    function recoveryDependencies() {
      return frozen({
        captureRecoveryTarget: additionalTarget,
        isRecoveryTargetCurrent: (expected) => additionalTargetCurrent(expected)
          && additionalTargetReplaceable(expected),
        readRecoveryPackage: localRecovery ? readPersonalRecoveryFile : recoveryPackagePicker(environment),
        prepareReplacementRecoveryCopyDestination: localRecovery ? choosePersonalReplacementFile : recoveryPicker(environment),
        buildRecoveryPackage: (input) => buildRecoveryPackage(security, crypto, environment, input),
        writeReplacementRecoveryCopy: localRecovery ? writePersonalReplacementFile : writeRecoveryCopy(environment),
        validateRecoveredPayload: (payload) => global.isPocketPayloadShape?.(payload) === true,
      });
    }

    async function adoptRecoveredPocket(result) {
      const found = await deviceStore.readRecoveryAttempt(result.recoveryAttemptId);
      const target = additionalTarget();
      if (!found?.record || !found?.draft || !target
          || found.draft.targetOwnerKind !== target.ownerKind
          || (target.ownerKind !== "none"
            && found.draft.targetContinuityId !== `${target.ownerKind}:${target.continuityId}`)
          || !additionalTargetReplaceable(target)) return safeFailure("recovery-target-stale");
      const bundle = await crypto.openMasterKeyBundle(
        found.record.deviceEnvelope.record,
        found.record.deviceWrappingKey,
        found.record.deviceEnvelope.context,
        [],
        localRecovery ? { semanticAuthority: true } : undefined
      );
      if (authorityPair === 2) {
        let authority = null;
        try {
          const operationId = crypto.encodeBase64Url(browserRandom(environment)(32));
          authority = (await config.persistenceAuthorityService.read({ apiVersion: 1,
            operationId, syncedPocketId: found.record.syncedPocketId }))?.authority || null;
        } catch (_error) { return safeFailure("recovery-authority-attention"); }
        if (localRecovery && authority?.currentMode === "starling") {
          const { record, draft } = found;
          const currentTarget = () => additionalTargetReplaceable(target)
            && !boundary.hasSyncedOwner?.();
          if (target.ownerKind !== "none" || draft.localBackupMode !== true
              || draft.stage !== "ready-for-adoption" || draft.replacementRecoveryCopyStored !== true
              || !record.recoveryDraft || !currentTarget()) {
            return safeFailure("recovery-target-stale");
          }
          const current = await additionalApi?.readLocalRecoveredStarling?.({
            crypto, randomBytes: browserRandom(environment), contentService: config.contentService,
            persistenceAuthorityService: config.persistenceAuthorityService,
            objectHeadService: config.objectHeadService,
          }, {
            syncedPocketId: record.syncedPocketId, masterKey: bundle.masterKey,
            semanticAuthority: bundle.semanticAuthority, rollbackRevision: record.remote.confirmedRevision,
          }, {
            isTargetCurrent: currentTarget,
            validatePayload: (payload) => global.isPocketPayloadShape?.(payload) === true,
          });
          if (!current || !currentTarget()) return safeFailure("recovery-starling-authority-attention");
          // File custody and the registered device envelope are complete. Finalise
          // the journal by CAS. If the target moves or head advances afterwards,
          // normal authenticated Open can use this exact durable device record.
          await deviceStore.replacePocket(record.syncedPocketId, record.storeRevision, {
            ...record, storeRevision: record.storeRevision + 1, recoveryDraft: null,
          });
          if (!currentTarget()) return safeFailure("recovery-target-stale");
          return adoptAdditionalDevice({
            target: { ownerKind: target.ownerKind, continuityId: `${target.ownerKind}:${target.continuityId}` },
            syncedPocketId: record.syncedPocketId, masterKey: bundle.masterKey,
            payload: current.payload, workingEditionHead: current.head,
          });
        }
        if (!authority || authority.currentMode !== "whole-record" || authority.transition !== null
            || authority.rollbackRevision !== null || authority.adoptionHead !== null) {
          return safeFailure("recovery-starling-authority-attention");
        }
      }
      const payload = await crypto.openContent(
        found.record.content.record,
        bundle.masterKey,
        found.record.content.context
      );
      if (global.isPocketPayloadShape?.(payload) !== true
          || typeof global.normaliseInput !== "function"
          || typeof global.commitPreparedPocketDocument !== "function") {
        return safeFailure("recovered-content-invalid");
      }
      const norm = global.normaliseInput(payload);
      // The controller makes the final old-target check before the document
      // commit gives that document a new detached session identity.
      const adopted = await syncedOwnerController.adoptReadyRecovery(result, frozen({
        captureRecoveryTarget: additionalTarget,
        isRecoveryTargetCurrent: (expected) => additionalTargetCurrent(expected)
          && additionalTargetReplaceable(expected),
      }));
      if (!adopted?.ok) return safeFailure(adopted?.reason || "recovery-adoption-failed");
      const committed = global.commitPreparedPocketDocument(norm, {
        schema: norm.schema || "portal.export.v1", fileName: "Synced Pocket",
        writtenAt: norm.writtenAt || "",
      }, { ownerKind: "detached", displayName: "Synced Pocket", forceNewSession: true,
        detachedDeviceChanges: true, storagePrivate: "synced",
        canContinue: () => additionalTargetReplaceable(target) });
      if (!committed?.ok) {
        try { syncedOwnerController.releaseSyncedOwner(); } catch (_error) {}
        return safeFailure("recovery-target-stale");
      }
      if (boundary.installSyncedOwnerForSave(syncedOwnerController) !== true) {
        try { syncedOwnerController.releaseSyncedOwner(); } catch (_error) {}
        return frozen({ ok: false, partialState: "visible-payload-committed-detached" });
      }
      return frozen({ ok: true });
    }

    async function adoptAdditionalDevice(input, discardTarget = null, jsonSafetyToken = null) {
      const captured = additionalTarget();
      if (!captured || typeof global.normaliseInput !== "function"
          || typeof global.commitPreparedPocketDocument !== "function"
          || input?.target?.ownerKind !== captured.ownerKind
          || input.target.continuityId !== `${captured.ownerKind}:${captured.continuityId}`
          || global.isPocketPayloadShape?.(input.payload) !== true) return frozen({ ok: false });
      let eligible;
      try { eligible = await syncedOwnerController.canAdoptSyncedOwner({
        syncedPocketId: input.syncedPocketId, masterKey: input.masterKey,
      }); } catch (_error) { eligible = null; }
      if (!eligible?.ok || boundary.hasSyncedOwner?.() === true) return frozen({ ok: false });
      const norm = global.normaliseInput(input.payload);
      const localRollback = ["json", "vault"].includes(captured.ownerKind)
        && typeof global.capturePocketDocumentStateForAdoption === "function"
        && typeof global.capturePocketFileOwnerForAdoption === "function"
        ? {
          document: global.capturePocketDocumentStateForAdoption(),
          owner: global.capturePocketFileOwnerForAdoption(),
        }
        : null;
      const restoreLocalTarget = () => {
        if (!localRollback) return false;
        try {
          global.restorePocketDocumentStateAfterFailedAdoption?.(localRollback.document);
          global.restorePocketFileOwnerAfterFailedAdoption?.(localRollback.owner);
          global.refreshMeta?.();
          global.renderTree?.();
          global.refocusTreeNavigation?.(global.state?.selectedId || "");
          return true;
        } catch (_error) { return false; }
      };
      const commitOpenedPayload = () => global.commitPreparedPocketDocument(norm, {
        schema: norm.schema || "portal.export.v1", fileName: "Synced Pocket",
        writtenAt: norm.writtenAt || "",
      }, { ownerKind: "detached", displayName: "Synced Pocket", forceNewSession: true,
        detachedDeviceChanges: true, storagePrivate: "synced",
        ...(discardTarget?.ownerKind === "json" ? {
          loadedStateOptions: { skipLocalSafetyCheck: true },
        } : {}),
        canContinue: () => additionalTargetReplaceable(input.target, discardTarget) });
      if (!localRollback && input.workingEditionHead) {
        const adopted = await syncedOwnerController.adoptSyncedOwner({
          syncedPocketId:input.syncedPocketId,masterKey:input.masterKey,workingEditionHead:input.workingEditionHead,
        });
        if (!adopted?.ok) return frozen({ok:false});
        const committed = commitOpenedPayload();
        if (!committed?.ok || boundary.installSyncedOwnerForSave(syncedOwnerController) !== true) {
          try { syncedOwnerController.releaseSyncedOwner(); } catch (_error) {}
          return frozen({ok:false, ...(committed?.ok ? {partialState:"visible-payload-committed-detached"} : {})});
        }
        return frozen({ok:true});
      }
      if (!localRollback) {
        const committed = commitOpenedPayload();
        if (!committed?.ok) {
          if (!additionalTargetCurrent(input.target)) return frozen({ ok: false, reason: "additional-device-target-stale" });
          if (!additionalTargetReplaceable(input.target, discardTarget)) return frozen({ ok: false, reason: "additional-device-target-dirty" });
          return frozen({ ok: false });
        }
        const adopted = await syncedOwnerController.adoptSyncedOwner({
          syncedPocketId: input.syncedPocketId, masterKey: input.masterKey,
        });
        if (!adopted?.ok || boundary.installSyncedOwnerForSave(syncedOwnerController) !== true) {
          try { syncedOwnerController.releaseSyncedOwner(); } catch (_error) {}
          return frozen({ ok: false, partialState: "visible-payload-committed-detached" });
        }
        return frozen({ ok: true });
      }
      const adopted = await syncedOwnerController.adoptSyncedOwner({
        syncedPocketId: input.syncedPocketId, masterKey: input.masterKey,
        ...(input.workingEditionHead ? {workingEditionHead:input.workingEditionHead} : {}),
      });
      if (!adopted?.ok) return frozen({ ok: false });
      const committed = commitOpenedPayload();
      if (!committed?.ok) {
        try { syncedOwnerController.releaseSyncedOwner(); } catch (_error) {}
        if (!additionalTargetCurrent(input.target)) return frozen({ ok: false, reason: "additional-device-target-stale" });
        if (!additionalTargetReplaceable(input.target, discardTarget)) return frozen({ ok: false, reason: "additional-device-target-dirty" });
        return frozen({ ok: false });
      }
      if (boundary.installSyncedOwnerForSave(syncedOwnerController) !== true) {
        try { syncedOwnerController.releaseSyncedOwner(); } catch (_error) {}
        restoreLocalTarget();
        return frozen({ ok: false, partialState: "visible-payload-committed-detached" });
      }
      try { await global.retireJsonSafetyForSyncedDiscard?.(jsonSafetyToken); } catch (_error) {}
      return frozen({ ok: true });
    }

    function dependenciesFor(snapshot) {
      return frozen({
        captureSourceSession: sourceSession,
        isSourceSessionCurrent: sourceSessionCurrent,
        hasUnsavedSourceChanges: sourceIsDirty,
        async saveLocalSource(session) {
          if (!sourceSessionCurrent(session) || typeof global.exportTree !== "function") {
            return frozen({ ok: false });
          }
          const saved = await global.exportTree({ returnDetails: true, downloadFallback: false });
          return saved && saved.ok === true ? frozen({ ok: true }) : frozen({
            ok: false,
            cancelled: saved?.reason === "cancelled",
          });
        },
        freezePayload: freezePocketPayload(snapshot, now),
        prepareRecoveryCopyDestination: recoveryPicker(environment),
        buildRecoveryPackage: (input) => buildRecoveryPackage(security, crypto, environment, input),
        writeRecoveryCopy: writeRecoveryCopy(environment),
        adoptSyncedOwner: ownerBridge.adoptSyncedOwner,
      });
    }

    function ownerlessActivateDependencies() {
      return frozen({
        captureTarget: additionalTarget,
        isTargetReplaceable: additionalTargetReplaceable,
      });
    }

    function ownerlessResumeDependencies(withExistingAccountReady) {
      return frozen({
        captureTarget: additionalTarget,
        isTargetReplaceable: additionalTargetReplaceable,
        withExistingAccountReady,
        buildRecoveryPackage: (input) => buildRecoveryPackage(security, crypto, environment, input),
        prepareRecoveryCopyDestination: recoveryPicker(environment),
        writeRecoveryCopy: writeRecoveryCopy(environment),
        adoptSyncedOwner: ownerBridge.adoptSyncedOwner,
      });
    }

    function ownerlessRecoveryPackageDependencies() {
      const downstreamForbidden = async () => {
        throw new Error("ownerless-recovery-copy-downstream-forbidden");
      };
      return frozen({
        captureTarget: additionalTarget,
        isTargetReplaceable: additionalTargetReplaceable,
        withExistingAccountReady: downstreamForbidden,
        buildRecoveryPackage: (input) => buildRecoveryPackage(security, crypto, environment, input),
        prepareRecoveryCopyDestination: downstreamForbidden,
        writeRecoveryCopy: downstreamForbidden,
        adoptSyncedOwner: downstreamForbidden,
      });
    }

    function ownerlessRecoveryWriteDependencies() {
      const forbidden = async () => {
        throw new Error("ownerless-recovery-write-outside-slice-forbidden");
      };
      return frozen({
        captureTarget: additionalTarget,
        isTargetReplaceable: additionalTargetReplaceable,
        withExistingAccountReady: forbidden,
        buildRecoveryPackage: forbidden,
        prepareRecoveryCopyDestination: recoveryPicker(environment),
        writeRecoveryCopy: writeRecoveryCopy(environment),
        adoptSyncedOwner: forbidden,
      });
    }

    function ownerlessFinalAdoptionDependencies() {
      const forbidden = async () => {
        throw new Error("ownerless-final-adoption-outside-slice-forbidden");
      };
      return frozen({
        captureTarget: additionalTarget,
        isTargetReplaceable: additionalTargetReplaceable,
        withExistingAccountReady: forbidden,
        buildRecoveryPackage: forbidden,
        prepareRecoveryCopyDestination: forbidden,
        writeRecoveryCopy: forbidden,
        adoptSyncedOwner: ownerBridge.adoptSyncedOwner,
      });
    }

    function exactKeys(value, fields) {
      return !!value && typeof value === "object" && !Array.isArray(value)
        && Object.keys(value).length === fields.length
        && fields.every((field) => Object.prototype.hasOwnProperty.call(value, field));
    }

    function validRuntimeIdentifier(value) {
      return typeof value === "string" && value.length > 0
        && value.length <= 160 && value === value.trim();
    }

    function seedOwnerlessAuthenticatedWitness(activationId, accountId) {
      if (!validRuntimeIdentifier(activationId) || !validRuntimeIdentifier(accountId)) {
        throw new Error("ownerless-authenticated-witness-invalid");
      }
      ownerlessAuthenticatedWitness = frozen({ activationId, accountId });
      return true;
    }

    function hasOwnerlessAuthenticatedWitness(activationId, accountId) {
      return !!ownerlessAuthenticatedWitness
        && ownerlessAuthenticatedWitness.activationId === activationId
        && ownerlessAuthenticatedWitness.accountId === accountId;
    }

    function ownerlessContractConfig() {
      return { securityContract: security, crypto };
    }

    async function readExactOwnerlessAttempt(activationId) {
      let found;
      let draft;
      try {
        await deviceStore.open();
        found = await deviceStore.readActivation(activationId);
        if (!found || !found.record || !found.draft) return null;
        draft = ownerlessDraftApi.validate(found.draft, ownerlessContractConfig());
      } catch (_error) {
        return null;
      }
      if (draft.activationId !== activationId
          || draft.schemaVersion !== 2
          || draft.activationMode !== "ownerless-first-create") return null;
      return { record: found.record, draft };
    }

    function exactOwnerlessStaged(result, accountPath, syncedPocketId, deviceId) {
      return exactKeys(result, [
        "ok", "reason", "activationId", "accountPath", "syncedPocketId",
        "deviceId", "stage", "locallyDurable",
      ])
        && result.ok === true
        && result.reason === "ownerless-local-staged"
        && validRuntimeIdentifier(result.activationId)
        && result.accountPath === accountPath
        && result.syncedPocketId === syncedPocketId
        && result.deviceId === deviceId
        && result.stage === "device-staged"
        && result.locallyDurable === true;
    }

    function exactOwnerlessAccountReady(result, accountPath, syncedPocketId, deviceId) {
      return exactKeys(result, [
        "ok", "reason", "activationId", "accountPath", "syncedPocketId",
        "deviceId", "stage", "locallyDurable",
      ])
        && result.ok === true
        && result.reason === "ownerless-account-ready"
        && validRuntimeIdentifier(result.activationId)
        && result.accountPath === accountPath
        && result.syncedPocketId === syncedPocketId
        && result.deviceId === deviceId
        && result.stage === "account-ready"
        && result.locallyDurable === true;
    }

    async function stageOwnerlessStart(accountPath, syncedPocketId, deviceId, blank = false) {
      let staged;
      try {
        staged = await orchestrator.activate(ownerlessActivateDependencies(), {
          activationMode: "ownerless-first-create",
          accountPath,
          syncedPocketId,
          deviceId,
          ...(blank ? { initialDocument: "blank" } : {}),
        });
      } catch (_error) {
        return ownerlessStartFailure("ownerless-local-staging-failed");
      }
      if (exactOwnerlessStaged(staged, accountPath, syncedPocketId, deviceId)) return staged;
      if (staged && staged.ok === false && typeof staged.reason === "string") return staged;
      return ownerlessStartFailure("ownerless-local-staging-failed", {
        ...(validRuntimeIdentifier(staged?.activationId) ? { activationId: staged.activationId } : {}),
      });
    }

    async function resumeOwnerlessToAccountReady(
      staged, accountPath, syncedPocketId, deviceId, withExistingAccountReady
    ) {
      let resumed;
      try {
        resumed = await orchestrator.resume(
          ownerlessResumeDependencies(withExistingAccountReady),
          {
            activationMode: "ownerless-first-create",
            activationId: staged.activationId,
          }
        );
      } catch (_error) {
        return ownerlessStartFailure("ownerless-account-ready-failed", {
          activationId: staged.activationId,
        });
      }
      if (exactOwnerlessAccountReady(resumed, accountPath, syncedPocketId, deviceId)) return resumed;
      if (resumed && resumed.ok === false && typeof resumed.reason === "string") return resumed;
      return ownerlessStartFailure("ownerless-account-ready-failed", {
        activationId: staged.activationId,
      });
    }

    async function startOwnerlessFirstCreate(input) {
      const blank = exactKeys(input, ["accountPath", "initialDocument"])
        && input.accountPath === "new-account" && input.initialDocument === "blank";
      if ((!exactKeys(input, ["accountPath"]) && !blank)
          || !["existing-unbound", "new-account"].includes(input.accountPath)) {
        return ownerlessStartFailure("invalid-ownerless-first-create-input");
      }

      try {
        requireMethods(firstCreateApi, ["createConductor"], "ownerless-foundation-unavailable");
        requireMethods(ownerlessDraftApi, OWNERLESS_DRAFT_METHODS, "ownerless-foundation-unavailable");
        requireMethods(deviceStore, ["open", "findOwnerlessActivation"], "ownerless-foundation-unavailable");
        requireMethods(config.discoveryService, ["readSyncedPocket"], "ownerless-foundation-unavailable");
        requireMethods(orchestrator, ["activate", "resume"], "ownerless-foundation-unavailable");
      } catch (_error) {
        return ownerlessStartFailure("ownerless-foundation-unavailable");
      }

      if (!ownerlessTargetEligible()) {
        return ownerlessStartFailure("ownerless-target-stale");
      }

      let discovered;
      try {
        await deviceStore.open();
        discovered = await deviceStore.findOwnerlessActivation();
      } catch (_error) {
        return ownerlessStartFailure("ownerless-discovery-needs-attention");
      }
      if (exactKeys(discovered, ["state"]) && discovered.state === "none") {
        // Continue below.
      } else if (exactKeys(discovered, ["state", "activationId"])
          && discovered.state === "match"
          && validRuntimeIdentifier(discovered.activationId)) {
        return ownerlessStartFailure("ownerless-attempt-exists", {
          activationId: discovered.activationId,
        });
      } else {
        return ownerlessStartFailure("ownerless-discovery-needs-attention");
      }

      let syncedPocketId;
      let deviceId;
      try {
        syncedPocketId = freshRuntimeIdentifier();
        deviceId = freshRuntimeIdentifier();
      } catch (_error) {
        return ownerlessStartFailure("ownerless-local-staging-failed");
      }

      if (input.accountPath === "existing-unbound") {
        let conductor;
        try {
          conductor = firstCreateApi.createConductor({
            accountClient,
            discoveryService: config.discoveryService,
            createOperationId: freshRuntimeIdentifier,
          });
        } catch (_error) {
          return ownerlessStartFailure("ownerless-foundation-unavailable");
        }

        let ownerlessOutcome = null;
        let privateReadyEntered = false;
        let preflight;
        try {
          preflight = await conductor.prepareExistingAccount(async (ready) => {
            if (privateReadyEntered) throw new Error("ownerless-private-ready-reentered");
            privateReadyEntered = true;
            if (!ownerlessTargetEligible()) {
              ownerlessOutcome = ownerlessStartFailure("ownerless-target-stale");
              throw new Error("ownerless-target-stale");
            }

            const staged = await stageOwnerlessStart(
              "existing-unbound", syncedPocketId, deviceId
            );
            if (!exactOwnerlessStaged(staged, "existing-unbound", syncedPocketId, deviceId)) {
              ownerlessOutcome = staged;
              throw new Error("ownerless-local-staging-failed");
            }

            let bridgeCalls = 0;
            const resumed = await resumeOwnerlessToAccountReady(
              staged,
              "existing-unbound",
              syncedPocketId,
              deviceId,
              async (consumer) => {
                bridgeCalls += 1;
                if (bridgeCalls !== 1 || typeof consumer !== "function") {
                  throw new Error("ownerless-private-ready-bridge-invalid");
                }
                return consumer(ready);
              }
            );
            ownerlessOutcome = resumed;
            if (!exactOwnerlessAccountReady(
              resumed, "existing-unbound", syncedPocketId, deviceId
            ) || resumed.activationId !== staged.activationId || bridgeCalls !== 1) {
              throw new Error("ownerless-account-ready-failed");
            }
            const pinned = await readExactOwnerlessAttempt(staged.activationId);
            if (!pinned || pinned.draft.stage !== "account-ready"
                || pinned.draft.account?.accountId !== ready.accountId) {
              throw new Error("ownerless-account-ready-failed");
            }
            seedOwnerlessAuthenticatedWitness(staged.activationId, ready.accountId);
          });
        } catch (_error) {
          return ownerlessOutcome || ownerlessStartFailure("first-create-authentication-failed");
        }

        if (preflight?.ok === true
            && preflight.status === "existing-pocket"
            && validRuntimeIdentifier(preflight.syncedPocketId)) {
          return frozen({
            ok: true,
            status: "existing-pocket",
            syncedPocketId: preflight.syncedPocketId,
          });
        }
        if (ownerlessOutcome !== null) return ownerlessOutcome;
        if (preflight?.ok === false && typeof preflight.reason === "string") {
          return ownerlessStartFailure(preflight.reason);
        }
        return ownerlessStartFailure("first-create-authentication-failed");
      }

      const staged = await stageOwnerlessStart("new-account", syncedPocketId, deviceId, blank);
      if (!exactOwnerlessStaged(staged, "new-account", syncedPocketId, deviceId)) {
        return staged;
      }
      const resumed = await resumeOwnerlessToAccountReady(
        staged,
        "new-account",
        syncedPocketId,
        deviceId,
        async () => {
          throw new Error("existing-account-ready-bridge-forbidden");
        }
      );
      if (!exactOwnerlessAccountReady(resumed, "new-account", syncedPocketId, deviceId)
          || resumed.activationId !== staged.activationId) {
        return resumed;
      }
      const pinnedNewAccount = await readExactOwnerlessAttempt(staged.activationId);
      if (!pinnedNewAccount || pinnedNewAccount.draft.stage !== "account-ready"
          || !validRuntimeIdentifier(pinnedNewAccount.draft.account?.accountId)) {
        return ownerlessStartFailure("ownerless-account-ready-failed", {
          activationId: staged.activationId,
        });
      }
      seedOwnerlessAuthenticatedWitness(
        staged.activationId,
        pinnedNewAccount.draft.account.accountId
      );

      if (!ownerlessTargetEligible()) {
        return ownerlessStartFailure("ownerless-target-stale", {
          activationId: staged.activationId,
        });
      }
      let binding;
      try {
        const operationId = freshRuntimeIdentifier();
        binding = await config.discoveryService.readSyncedPocket({
          apiVersion: 1,
          operationId,
        });
        if (!ownerlessTargetEligible()) {
          return ownerlessStartFailure("ownerless-target-stale", {
            activationId: staged.activationId,
          });
        }
        if (!exactKeys(binding, [
          "apiVersion", "ok", "operationId", "status", "syncedPocketId",
        ])
            || binding.apiVersion !== 1
            || binding.ok !== true
            || binding.operationId !== operationId
            || binding.status !== "not-configured"
            || binding.syncedPocketId !== null) {
          return ownerlessStartFailure("ownerless-account-binding-attention", {
            activationId: staged.activationId,
          });
        }
      } catch (_error) {
        return ownerlessStartFailure("ownerless-account-binding-attention", {
          activationId: staged.activationId,
        });
      }
      return resumed;
    }


    function ownerlessContinuationFailure(reason, activationId, extra = null) {
      return ownerlessStartFailure(reason, Object.assign({
        activationId,
        locallyDurable: true,
      }, extra || {}));
    }

    function exactContentCommittedState(attempt) {
      const draft = attempt?.draft;
      const record = attempt?.record;
      return !!draft && !!record
        && draft.stage === "content-committed"
        && draft.confirmedRemoteRevision === 1
        && draft.keySetVersion === 0
        && draft.recoveryVersion === 0
        && draft.accountLocator === null
        && draft.registrationContinuation === null
        && [null, "device-envelope", "device-envelope-conflict"].includes(draft.pendingOperation)
        && draft.recoveryCopyStored === false
        && draft.adopted === false
        && validRuntimeIdentifier(draft.account?.accountId)
        && record.remote?.confirmedRevision === 1
        && record.remote?.pending === null
        && record.remote?.conflict === null;
    }

    function contentCommittedReplay(draft) {
      return frozen({
        ok: true,
        reason: "ownerless-content-committed",
        activationId: draft.activationId,
        accountPath: draft.accountPath,
        syncedPocketId: draft.syncedPocketId,
        deviceId: draft.deviceId,
        stage: "content-committed",
        locallyDurable: true,
        remotelyCommitted: true,
        confirmedRemoteRevision: 1,
      });
    }

    function exactOwnerlessContentCommitted(result, draft) {
      return exactKeys(result, [
        "ok", "reason", "activationId", "accountPath", "syncedPocketId",
        "deviceId", "stage", "locallyDurable", "remotelyCommitted",
        "confirmedRemoteRevision",
      ])
        && result.ok === true
        && result.reason === "ownerless-content-committed"
        && result.activationId === draft.activationId
        && result.accountPath === draft.accountPath
        && result.syncedPocketId === draft.syncedPocketId
        && result.deviceId === draft.deviceId
        && result.stage === "content-committed"
        && result.locallyDurable === true
        && result.remotelyCommitted === true
        && result.confirmedRemoteRevision === 1;
    }

    function exactDeviceEnvelopeCommittedState(attempt) {
      const draft = attempt?.draft;
      const record = attempt?.record;
      const exactPrfBoundary = draft?.prfStatus === "available"
        ? draft.prfEnvelope !== null
          && [null, "prf-envelope", "prf-envelope-conflict"].includes(draft.pendingOperation)
        : draft?.prfStatus === "skipped"
          && draft.prfEnvelope === null
          && draft.pendingOperation === null;
      return !!draft && !!record
        && draft.stage === "device-envelope-committed"
        && draft.confirmedRemoteRevision === 1
        && draft.keySetVersion === 1
        && draft.recoveryVersion === 0
        && draft.accountLocator === null
        && draft.registrationContinuation === null
        && exactPrfBoundary
        && draft.recoveryCopyStored === false
        && draft.adopted === false
        && validRuntimeIdentifier(draft.account?.accountId)
        && record.remote?.confirmedRevision === 1
        && record.remote?.pending === null
        && record.remote?.conflict === null
        && record.usage?.masterKeyGeneration === 1
        && record.usage?.masterKeyContentEncryptionLimit === 2 ** 20;
    }

    function deviceEnvelopeCommittedReplay(draft) {
      return frozen({
        ok: true,
        reason: "ownerless-device-envelope-committed",
        activationId: draft.activationId,
        accountPath: draft.accountPath,
        syncedPocketId: draft.syncedPocketId,
        deviceId: draft.deviceId,
        stage: "device-envelope-committed",
        locallyDurable: true,
        remotelyCommitted: true,
        confirmedRemoteRevision: 1,
        keySetVersion: 1,
      });
    }

    function exactOwnerlessDeviceEnvelopeCommitted(result, draft) {
      return exactKeys(result, [
        "ok", "reason", "activationId", "accountPath", "syncedPocketId",
        "deviceId", "stage", "locallyDurable", "remotelyCommitted",
        "confirmedRemoteRevision", "keySetVersion",
      ])
        && result.ok === true
        && result.reason === "ownerless-device-envelope-committed"
        && result.activationId === draft.activationId
        && result.accountPath === draft.accountPath
        && result.syncedPocketId === draft.syncedPocketId
        && result.deviceId === draft.deviceId
        && result.stage === "device-envelope-committed"
        && result.locallyDurable === true
        && result.remotelyCommitted === true
        && result.confirmedRemoteRevision === 1
        && result.keySetVersion === 1;
    }

    function exactRecoveryInputState(attempt) {
      const draft = attempt?.draft;
      const record = attempt?.record;
      const exactPrfTerminal = draft?.stage === "prf-envelope-committed"
        ? draft.prfStatus === "available"
          && draft.prfEnvelope !== null
          && draft.keySetVersion === 2
        : draft?.stage === "prf-envelope-skipped"
          && draft.prfStatus === "skipped"
          && draft.prfEnvelope === null
          && draft.keySetVersion === 1;
      return !!draft && !!record
        && exactPrfTerminal
        && draft.confirmedRemoteRevision === 1
        && draft.recoveryVersion === 0
        && draft.accountLocator === null
        && draft.registrationContinuation === null
        && [null, "recovery-initialisation", "recovery-conflict"]
          .includes(draft.pendingOperation)
        && draft.recoveryPackage === null
        && draft.recoveryCopyStored === false
        && draft.recoveryRoot !== null
        && draft.recoveryAuthorisation !== null
        && draft.adopted === false
        && validRuntimeIdentifier(draft.account?.accountId)
        && record.remote?.confirmedRevision === 1
        && record.remote?.pending === null
        && record.remote?.conflict === null
        && record.usage?.masterKeyGeneration === 1
        && record.usage?.masterKeyContentEncryptionLimit === 2 ** 20;
    }

    function exactRecoveryInitialisedState(attempt) {
      const draft = attempt?.draft;
      const record = attempt?.record;
      const exactKeySet = draft?.prfStatus === "available"
        ? draft.prfEnvelope !== null && draft.keySetVersion === 3
        : draft?.prfStatus === "skipped"
          && draft.prfEnvelope === null && draft.keySetVersion === 2;
      return !!draft && !!record
        && draft.stage === "recovery-initialised"
        && exactKeySet
        && draft.confirmedRemoteRevision === 1
        && draft.recoveryVersion === 1
        && validRuntimeIdentifier(draft.account?.accountId)
        && validRuntimeIdentifier(draft.accountLocator)
        && draft.accountLocator !== draft.account.accountId
        && draft.registrationContinuation === null
        && draft.pendingOperation === null
        && draft.recoveryPackage === null
        && draft.recoveryCopyStored === false
        && draft.recoveryRoot !== null
        && draft.recoveryAuthorisation !== null
        && draft.recoveryVerifier !== null
        && draft.recoveryEnvelope !== null
        && draft.adopted === false
        && record.remote?.confirmedRevision === 1
        && record.remote?.pending === null
        && record.remote?.conflict === null
        && record.usage?.masterKeyGeneration === 1
        && record.usage?.masterKeyContentEncryptionLimit === 2 ** 20;
    }

    function exactRecoveryCopyPendingState(attempt) {
      const draft = attempt?.draft;
      const record = attempt?.record;
      const exactKeySet = draft?.prfStatus === "available"
        ? draft.prfEnvelope !== null && draft.keySetVersion === 3
        : draft?.prfStatus === "skipped"
          && draft.prfEnvelope === null && draft.keySetVersion === 2;
      // readExactOwnerlessAttempt has already run the canonical ownerless draft
      // validator, which owns exact recovery-package structure and binding.
      return !!draft && !!record
        && draft.stage === "recovery-copy-pending"
        && exactKeySet
        && draft.confirmedRemoteRevision === 1
        && draft.recoveryVersion === 1
        && validRuntimeIdentifier(draft.account?.accountId)
        && validRuntimeIdentifier(draft.accountLocator)
        && draft.accountLocator !== draft.account.accountId
        && draft.registrationContinuation === null
        && draft.pendingOperation === null
        && draft.recoveryPackage !== null
        && draft.recoveryCopyStored === false
        && draft.recoveryRoot !== null
        && draft.recoveryAuthorisation !== null
        && draft.recoveryVerifier !== null
        && draft.recoveryEnvelope !== null
        && draft.adopted === false
        && record.remote?.confirmedRevision === 1
        && record.remote?.pending === null
        && record.remote?.conflict === null
        && record.usage?.masterKeyGeneration === 1
        && record.usage?.masterKeyContentEncryptionLimit === 2 ** 20;
    }

    function exactReadyForAdoptionState(attempt) {
      const draft = attempt?.draft;
      const record = attempt?.record;
      const exactKeySet = draft?.prfStatus === "available"
        ? draft.prfEnvelope !== null && draft.keySetVersion === 3
        : draft?.prfStatus === "skipped"
          && draft.prfEnvelope === null && draft.keySetVersion === 2;
      return !!draft && !!record
        && draft.stage === "ready-for-adoption"
        && exactKeySet
        && draft.confirmedRemoteRevision === 1
        && draft.recoveryVersion === 1
        && validRuntimeIdentifier(draft.account?.accountId)
        && validRuntimeIdentifier(draft.accountLocator)
        && draft.accountLocator !== draft.account.accountId
        && draft.registrationContinuation === null
        && draft.pendingOperation === null
        && draft.recoveryPackage === null
        && draft.recoveryCopyStored === true
        && draft.recoveryRoot === null
        && draft.recoveryAuthorisation === null
        && draft.recoveryVerifier !== null
        && draft.recoveryEnvelope !== null
        && draft.adopted === false
        && record.remote?.confirmedRevision === 1
        && record.remote?.pending === null
        && record.remote?.conflict === null
        && record.usage?.masterKeyGeneration === 1
        && record.usage?.masterKeyContentEncryptionLimit === 2 ** 20;
    }

    function exactAdoptedState(attempt) {
      const draft = attempt?.draft;
      const record = attempt?.record;
      const exactKeySet = draft?.prfStatus === "available"
        ? draft.prfEnvelope !== null && draft.keySetVersion === 3
        : draft?.prfStatus === "skipped"
          && draft.prfEnvelope === null && draft.keySetVersion === 2;
      return !!draft && !!record
        && draft.stage === "adopted"
        && exactKeySet
        && draft.confirmedRemoteRevision === 1
        && draft.recoveryVersion === 1
        && validRuntimeIdentifier(draft.account?.accountId)
        && validRuntimeIdentifier(draft.accountLocator)
        && draft.accountLocator !== draft.account.accountId
        && draft.registrationContinuation === null
        && draft.pendingOperation === null
        && draft.recoveryPackage === null
        && draft.recoveryCopyStored === true
        && draft.recoveryRoot === null
        && draft.recoveryAuthorisation === null
        && draft.recoveryVerifier !== null
        && draft.recoveryEnvelope !== null
        && draft.adopted === true
        && record.remote?.confirmedRevision === 1
        && record.remote?.pending === null
        && record.remote?.conflict === null
        && record.usage?.masterKeyGeneration === 1
        && record.usage?.masterKeyContentEncryptionLimit === 2 ** 20;
    }

    function recoveryInitialisedReplay(draft) {
      return frozen({
        ok: true,
        reason: "ownerless-recovery-initialised",
        activationId: draft.activationId,
        accountPath: draft.accountPath,
        syncedPocketId: draft.syncedPocketId,
        deviceId: draft.deviceId,
        stage: "recovery-initialised",
        locallyDurable: true,
        remotelyCommitted: true,
        confirmedRemoteRevision: 1,
        keySetVersion: draft.keySetVersion,
        recoveryVersion: 1,
        recoveryCopyRequired: true,
      });
    }

    function recoveryCopyPendingReplay(draft) {
      return frozen({
        ok: true,
        reason: "ownerless-recovery-copy-pending",
        activationId: draft.activationId,
        accountPath: draft.accountPath,
        syncedPocketId: draft.syncedPocketId,
        deviceId: draft.deviceId,
        stage: "recovery-copy-pending",
        locallyDurable: true,
        remotelyCommitted: true,
        confirmedRemoteRevision: 1,
        keySetVersion: draft.keySetVersion,
        recoveryVersion: 1,
        recoveryCopyRequired: true,
      });
    }

    function readyForAdoptionReplay(draft) {
      return frozen({
        ok: true,
        reason: "ownerless-ready-for-adoption",
        activationId: draft.activationId,
        accountPath: draft.accountPath,
        syncedPocketId: draft.syncedPocketId,
        deviceId: draft.deviceId,
        stage: "ready-for-adoption",
        locallyDurable: true,
        remotelyCommitted: true,
        confirmedRemoteRevision: 1,
        keySetVersion: draft.keySetVersion,
        recoveryVersion: 1,
        recoveryCopyRequired: false,
        recoveryCopyStored: true,
        adopted: false,
      });
    }

    function ownerlessActivatedReplay(draft) {
      return frozen({
        ok: true,
        reason: "ownerless-activated",
        activationId: draft.activationId,
        accountPath: draft.accountPath,
        syncedPocketId: draft.syncedPocketId,
        deviceId: draft.deviceId,
        stage: "adopted",
        locallyDurable: true,
        remotelyCommitted: true,
        confirmedRemoteRevision: 1,
        keySetVersion: draft.keySetVersion,
        recoveryVersion: 1,
        recoveryCopyStored: true,
        adopted: true,
      });
    }

    function ownerlessAdoptionFinalisationFailureReplay(draft) {
      return frozen({
        ok: false,
        reason: "ownerless-adoption-finalisation-failed",
        activationId: draft.activationId,
        adopted: true,
        locallyDurable: true,
        remotelyCommitted: true,
        recoveryCopyStored: true,
        resumable: false,
      });
    }

    function exactOwnerlessRecoveryInitialised(result, draft) {
      const expectedKeySetVersion = draft.prfStatus === "available" ? 3 : 2;
      return exactKeys(result, [
        "ok", "reason", "activationId", "accountPath", "syncedPocketId",
        "deviceId", "stage", "locallyDurable", "remotelyCommitted",
        "confirmedRemoteRevision", "keySetVersion", "recoveryVersion",
        "recoveryCopyRequired",
      ])
        && result.ok === true
        && result.reason === "ownerless-recovery-initialised"
        && result.activationId === draft.activationId
        && result.accountPath === draft.accountPath
        && result.syncedPocketId === draft.syncedPocketId
        && result.deviceId === draft.deviceId
        && result.stage === "recovery-initialised"
        && result.locallyDurable === true
        && result.remotelyCommitted === true
        && result.confirmedRemoteRevision === 1
        && result.keySetVersion === expectedKeySetVersion
        && result.recoveryVersion === 1
        && result.recoveryCopyRequired === true;
    }

    function exactOwnerlessActivated(result, draft) {
      const expectedKeySetVersion = draft.prfStatus === "available" ? 3 : 2;
      return exactKeys(result, [
        "ok", "reason", "activationId", "accountPath", "syncedPocketId",
        "deviceId", "stage", "locallyDurable", "remotelyCommitted",
        "confirmedRemoteRevision", "keySetVersion", "recoveryVersion",
        "recoveryCopyStored", "adopted",
      ])
        && result.ok === true
        && result.reason === "ownerless-activated"
        && result.activationId === draft.activationId
        && result.accountPath === draft.accountPath
        && result.syncedPocketId === draft.syncedPocketId
        && result.deviceId === draft.deviceId
        && result.stage === "adopted"
        && result.locallyDurable === true
        && result.remotelyCommitted === true
        && result.confirmedRemoteRevision === 1
        && result.keySetVersion === expectedKeySetVersion
        && result.recoveryVersion === 1
        && result.recoveryCopyStored === true
        && result.adopted === true;
    }

    function exactOwnerlessReadyForAdoption(result, draft) {
      const expectedKeySetVersion = draft.prfStatus === "available" ? 3 : 2;
      return exactKeys(result, [
        "ok", "reason", "activationId", "accountPath", "syncedPocketId",
        "deviceId", "stage", "locallyDurable", "remotelyCommitted",
        "confirmedRemoteRevision", "keySetVersion", "recoveryVersion",
        "recoveryCopyRequired", "recoveryCopyStored", "adopted",
      ])
        && result.ok === true
        && result.reason === "ownerless-ready-for-adoption"
        && result.activationId === draft.activationId
        && result.accountPath === draft.accountPath
        && result.syncedPocketId === draft.syncedPocketId
        && result.deviceId === draft.deviceId
        && result.stage === "ready-for-adoption"
        && result.locallyDurable === true
        && result.remotelyCommitted === true
        && result.confirmedRemoteRevision === 1
        && result.keySetVersion === expectedKeySetVersion
        && result.recoveryVersion === 1
        && result.recoveryCopyRequired === false
        && result.recoveryCopyStored === true
        && result.adopted === false;
    }

    function exactOwnerlessRecoveryCopyPending(result, draft) {
      const expectedKeySetVersion = draft.prfStatus === "available" ? 3 : 2;
      return exactKeys(result, [
        "ok", "reason", "activationId", "accountPath", "syncedPocketId",
        "deviceId", "stage", "locallyDurable", "remotelyCommitted",
        "confirmedRemoteRevision", "keySetVersion", "recoveryVersion",
        "recoveryCopyRequired",
      ])
        && result.ok === true
        && result.reason === "ownerless-recovery-copy-pending"
        && result.activationId === draft.activationId
        && result.accountPath === draft.accountPath
        && result.syncedPocketId === draft.syncedPocketId
        && result.deviceId === draft.deviceId
        && result.stage === "recovery-copy-pending"
        && result.locallyDurable === true
        && result.remotelyCommitted === true
        && result.confirmedRemoteRevision === 1
        && result.keySetVersion === expectedKeySetVersion
        && result.recoveryVersion === 1
        && result.recoveryCopyRequired === true;
    }

    function exactOwnerlessPrfTerminal(result, draft) {
      const available = draft.prfStatus === "available";
      return exactKeys(result, [
        "ok", "reason", "activationId", "accountPath", "syncedPocketId",
        "deviceId", "stage", "locallyDurable", "remotelyCommitted",
        "confirmedRemoteRevision", "keySetVersion",
      ])
        && result.ok === true
        && result.reason === (available
          ? "ownerless-prf-envelope-committed"
          : "ownerless-prf-envelope-skipped")
        && result.activationId === draft.activationId
        && result.accountPath === draft.accountPath
        && result.syncedPocketId === draft.syncedPocketId
        && result.deviceId === draft.deviceId
        && result.stage === (available
          ? "prf-envelope-committed"
          : "prf-envelope-skipped")
        && result.locallyDurable === true
        && result.remotelyCommitted === true
        && result.confirmedRemoteRevision === 1
        && result.keySetVersion === (available ? 2 : 1);
    }

    async function ownerlessBindingPreflight(draft) {
      if (!ownerlessTargetEligible()) {
        return ownerlessContinuationFailure(
          "ownerless-target-stale", draft.activationId
        );
      }
      let operationId;
      let binding;
      try {
        operationId = freshRuntimeIdentifier();
        binding = await config.discoveryService.readSyncedPocket({
          apiVersion: 1,
          operationId,
        });
      } catch (_error) {
        return ownerlessContinuationFailure(
          "ownerless-account-binding-attention",
          draft.activationId,
          { resumable: true }
        );
      }
      if (!ownerlessTargetEligible()) {
        return ownerlessContinuationFailure(
          "ownerless-target-stale", draft.activationId
        );
      }
      if (!exactKeys(binding, [
        "apiVersion", "ok", "operationId", "status", "syncedPocketId",
      ])
          || binding.apiVersion !== 1
          || binding.ok !== true
          || binding.operationId !== operationId
          || !["ready", "not-configured"].includes(binding.status)) {
        return ownerlessContinuationFailure(
          "ownerless-account-binding-attention",
          draft.activationId,
          { resumable: true }
        );
      }
      if (binding.status === "not-configured") {
        return binding.syncedPocketId === null
          ? frozen({ ok: true })
          : ownerlessContinuationFailure(
            "ownerless-account-binding-attention",
            draft.activationId,
            { resumable: true }
          );
      }
      if (!validRuntimeIdentifier(binding.syncedPocketId)) {
        return ownerlessContinuationFailure(
          "ownerless-account-binding-attention",
          draft.activationId,
          { resumable: true }
        );
      }
      if (binding.syncedPocketId !== draft.syncedPocketId) {
        return ownerlessContinuationFailure(
          "ownerless-account-binding-attention",
          draft.activationId,
          { resumable: false }
        );
      }
      if (draft.pendingOperation !== "content-upload") {
        return ownerlessContinuationFailure(
          "ownerless-account-binding-attention",
          draft.activationId,
          { resumable: false }
        );
      }
      return frozen({ ok: true });
    }

    async function continueOwnerlessContentWithCurrentAccount(attempt) {
      const draft = attempt.draft;
      const binding = await ownerlessBindingPreflight(draft);
      if (!binding?.ok) return binding;
      if (!ownerlessTargetEligible()) {
        return ownerlessContinuationFailure(
          "ownerless-target-stale", draft.activationId
        );
      }
      let resumed;
      try {
        resumed = await orchestrator.resume(
          ownerlessResumeDependencies(async () => {
            throw new Error("existing-account-ready-bridge-forbidden");
          }),
          {
            activationMode: "ownerless-first-create",
            activationId: draft.activationId,
          }
        );
      } catch (_error) {
        return ownerlessContinuationFailure(
          "ownerless-activation-state-invalid", draft.activationId
        );
      }
      if (exactOwnerlessContentCommitted(resumed, draft)) return resumed;
      if (resumed && resumed.ok === false && typeof resumed.reason === "string") return resumed;
      return ownerlessContinuationFailure(
        "ownerless-activation-state-invalid", draft.activationId
      );
    }

    async function continueOwnerlessDeviceEnvelopeWithCurrentAccount(attempt) {
      const draft = attempt.draft;
      if (!ownerlessTargetEligible()) {
        return ownerlessContinuationFailure(
          "ownerless-target-stale", draft.activationId
        );
      }
      let resumed;
      try {
        resumed = await orchestrator.resume(
          ownerlessResumeDependencies(async () => {
            throw new Error("existing-account-ready-bridge-forbidden");
          }),
          {
            activationMode: "ownerless-first-create",
            activationId: draft.activationId,
          }
        );
      } catch (_error) {
        return ownerlessContinuationFailure(
          "ownerless-activation-state-invalid", draft.activationId
        );
      }
      if (exactOwnerlessDeviceEnvelopeCommitted(resumed, draft)) {
        const committed = await readExactOwnerlessAttempt(draft.activationId);
        return committed && exactDeviceEnvelopeCommittedState(committed)
          ? resumed
          : ownerlessContinuationFailure(
            "ownerless-activation-state-invalid", draft.activationId,
            { resumable: false }
          );
      }
      if (resumed && resumed.ok === false && typeof resumed.reason === "string") return resumed;
      return ownerlessContinuationFailure(
        "ownerless-activation-state-invalid", draft.activationId
      );
    }

    async function continueOwnerlessPrfTerminal(attempt) {
      const draft = attempt.draft;
      if (!ownerlessTargetEligible()) {
        return ownerlessContinuationFailure(
          "ownerless-target-stale", draft.activationId
        );
      }
      let resumed;
      try {
        resumed = await orchestrator.resume(
          ownerlessResumeDependencies(async () => {
            throw new Error("existing-account-ready-bridge-forbidden");
          }),
          {
            activationMode: "ownerless-first-create",
            activationId: draft.activationId,
          }
        );
      } catch (_error) {
        return ownerlessContinuationFailure(
          "ownerless-activation-state-invalid", draft.activationId
        );
      }
      if (exactOwnerlessPrfTerminal(resumed, draft)) {
        const terminal = await readExactOwnerlessAttempt(draft.activationId);
        return terminal && exactRecoveryInputState(terminal)
          ? resumed
          : ownerlessContinuationFailure(
            "ownerless-activation-state-invalid", draft.activationId,
            { resumable: false }
          );
      }
      if (resumed && resumed.ok === false && typeof resumed.reason === "string") return resumed;
      return ownerlessContinuationFailure(
        "ownerless-activation-state-invalid", draft.activationId
      );
    }

    async function continueOwnerlessRecoveryInitialisation(attempt) {
      const draft = attempt.draft;
      if (!ownerlessTargetEligible()) {
        return ownerlessContinuationFailure(
          "ownerless-target-stale", draft.activationId
        );
      }
      let resumed;
      try {
        resumed = await orchestrator.resume(
          ownerlessResumeDependencies(async () => {
            throw new Error("existing-account-ready-bridge-forbidden");
          }),
          {
            activationMode: "ownerless-first-create",
            activationId: draft.activationId,
          }
        );
      } catch (_error) {
        return ownerlessContinuationFailure(
          "ownerless-activation-state-invalid", draft.activationId
        );
      }
      if (exactOwnerlessRecoveryInitialised(resumed, draft)) {
        const terminal = await readExactOwnerlessAttempt(draft.activationId);
        return terminal && exactRecoveryInitialisedState(terminal)
          ? resumed
          : ownerlessContinuationFailure(
            "ownerless-activation-state-invalid", draft.activationId,
            { resumable: false }
          );
      }
      if (resumed && resumed.ok === false && typeof resumed.reason === "string") return resumed;
      return ownerlessContinuationFailure(
        "ownerless-activation-state-invalid", draft.activationId
      );
    }

    async function continueOwnerlessFinalAdoption(attempt) {
      const draft = attempt.draft;
      if (!ownerlessTargetEligible()) {
        return ownerlessContinuationFailure(
          "ownerless-target-stale", draft.activationId
        );
      }
      let resumed;
      try {
        resumed = await orchestrator.resume(
          ownerlessFinalAdoptionDependencies(),
          {
            activationMode: "ownerless-first-create",
            activationId: draft.activationId,
          }
        );
      } catch (_error) {
        return ownerlessContinuationFailure(
          "ownerless-activation-state-invalid", draft.activationId
        );
      }
      if (exactOwnerlessActivated(resumed, draft)) {
        const adopted = await readExactOwnerlessAttempt(draft.activationId);
        return adopted && exactAdoptedState(adopted)
          ? resumed
          : ownerlessContinuationFailure(
            "ownerless-activation-state-invalid", draft.activationId,
            { resumable: false }
          );
      }
      if (resumed && resumed.ok === false && typeof resumed.reason === "string") return resumed;
      return ownerlessContinuationFailure(
        "ownerless-activation-state-invalid", draft.activationId
      );
    }

    async function installedOwnerlessTerminalReplay(activationId) {
      const owner = installedSyncedOwnerState();
      if (!owner) return null;
      const attempt = await readExactOwnerlessAttempt(activationId);
      if (!attempt || attempt.draft.syncedPocketId !== owner.syncedPocketId) return null;
      if (exactAdoptedState(attempt)) return ownerlessActivatedReplay(attempt.draft);
      if (exactReadyForAdoptionState(attempt)) {
        return ownerlessAdoptionFinalisationFailureReplay(attempt.draft);
      }
      return ownerlessContinuationFailure(
        "ownerless-activation-state-invalid", activationId,
        { resumable: false }
      );
    }

    async function continueOwnerlessRecoveryCopyWrite(attempt) {
      const draft = attempt.draft;
      if (!ownerlessTargetEligible()) {
        return ownerlessContinuationFailure(
          "ownerless-target-stale", draft.activationId
        );
      }
      let resumed;
      try {
        resumed = await orchestrator.resume(
          ownerlessRecoveryWriteDependencies(),
          {
            activationMode: "ownerless-first-create",
            activationId: draft.activationId,
          }
        );
      } catch (_error) {
        return ownerlessContinuationFailure(
          "ownerless-activation-state-invalid", draft.activationId
        );
      }
      if (exactOwnerlessReadyForAdoption(resumed, draft)) {
        const ready = await readExactOwnerlessAttempt(draft.activationId);
        return ready && exactReadyForAdoptionState(ready)
          ? resumed
          : ownerlessContinuationFailure(
            "ownerless-activation-state-invalid", draft.activationId,
            { resumable: false }
          );
      }
      if (resumed && resumed.ok === false && typeof resumed.reason === "string") return resumed;
      return ownerlessContinuationFailure(
        "ownerless-activation-state-invalid", draft.activationId
      );
    }

    async function continueOwnerlessRecoveryCopyPreparation(attempt) {
      const draft = attempt.draft;
      if (!ownerlessTargetEligible()) {
        return ownerlessContinuationFailure(
          "ownerless-target-stale", draft.activationId
        );
      }
      let resumed;
      try {
        resumed = await orchestrator.resume(
          ownerlessRecoveryPackageDependencies(),
          {
            activationMode: "ownerless-first-create",
            activationId: draft.activationId,
          }
        );
      } catch (_error) {
        return ownerlessContinuationFailure(
          "ownerless-activation-state-invalid", draft.activationId
        );
      }
      if (exactOwnerlessRecoveryCopyPending(resumed, draft)) {
        const pending = await readExactOwnerlessAttempt(draft.activationId);
        return pending && exactRecoveryCopyPendingState(pending)
          ? resumed
          : ownerlessContinuationFailure(
            "ownerless-activation-state-invalid", draft.activationId,
            { resumable: false }
          );
      }
      if (resumed && resumed.ok === false && typeof resumed.reason === "string") return resumed;
      return ownerlessContinuationFailure(
        "ownerless-activation-state-invalid", draft.activationId
      );
    }

    async function continueOwnerlessDeviceStaged(attempt) {
      const draft = attempt.draft;
      if (draft.accountPath === "existing-unbound") {
        let conductor;
        try {
          conductor = firstCreateApi.createConductor({
            accountClient,
            discoveryService: config.discoveryService,
            createOperationId: freshRuntimeIdentifier,
          });
        } catch (_error) {
          return ownerlessContinuationFailure(
            "ownerless-foundation-unavailable", draft.activationId
          );
        }

        let ownerlessOutcome = null;
        let privateReadyEntered = false;
        let preflight;
        try {
          preflight = await conductor.prepareExistingAccount(async (ready) => {
            if (privateReadyEntered) throw new Error("ownerless-private-ready-reentered");
            privateReadyEntered = true;
            if (!ownerlessTargetEligible()) {
              ownerlessOutcome = ownerlessContinuationFailure(
                "ownerless-target-stale", draft.activationId
              );
              throw new Error("ownerless-target-stale");
            }
            let bridgeCalls = 0;
            const resumed = await orchestrator.resume(
              ownerlessResumeDependencies(async (consumer) => {
                bridgeCalls += 1;
                if (bridgeCalls !== 1 || typeof consumer !== "function") {
                  throw new Error("ownerless-private-ready-bridge-invalid");
                }
                return consumer(ready);
              }),
              {
                activationMode: "ownerless-first-create",
                activationId: draft.activationId,
              }
            );
            ownerlessOutcome = resumed;
            if (!exactOwnerlessAccountReady(
              resumed, draft.accountPath, draft.syncedPocketId, draft.deviceId
            ) || resumed.activationId !== draft.activationId || bridgeCalls !== 1) {
              throw new Error("ownerless-account-ready-failed");
            }
            const pinned = await readExactOwnerlessAttempt(draft.activationId);
            if (!pinned || pinned.draft.stage !== "account-ready"
                || pinned.draft.account?.accountId !== ready.accountId) {
              throw new Error("ownerless-account-ready-failed");
            }
            seedOwnerlessAuthenticatedWitness(draft.activationId, ready.accountId);
          });
        } catch (_error) {
          return ownerlessOutcome || ownerlessContinuationFailure(
            "first-create-authentication-failed", draft.activationId
          );
        }

        if (preflight?.ok === true && preflight.status === "existing-pocket") {
          return ownerlessContinuationFailure(
            "ownerless-existing-account-bound-attention",
            draft.activationId,
            { resumable: false }
          );
        }
        if (ownerlessOutcome !== null) return ownerlessOutcome;
        if (preflight?.ok === false && typeof preflight.reason === "string") {
          return ownerlessContinuationFailure(preflight.reason, draft.activationId);
        }
        return ownerlessContinuationFailure(
          "first-create-authentication-failed", draft.activationId
        );
      }

      if (draft.accountPath !== "new-account") {
        return ownerlessContinuationFailure(
          "ownerless-activation-state-invalid", draft.activationId
        );
      }

      let resumed;
      try {
        resumed = await orchestrator.resume(
          ownerlessResumeDependencies(async () => {
            throw new Error("existing-account-ready-bridge-forbidden");
          }),
          {
            activationMode: "ownerless-first-create",
            activationId: draft.activationId,
          }
        );
      } catch (_error) {
        return ownerlessContinuationFailure(
          "ownerless-account-ready-failed", draft.activationId
        );
      }
      if (!exactOwnerlessAccountReady(
        resumed, draft.accountPath, draft.syncedPocketId, draft.deviceId
      ) || resumed.activationId !== draft.activationId) {
        return resumed && resumed.ok === false
          ? resumed
          : ownerlessContinuationFailure(
            "ownerless-account-ready-failed", draft.activationId
          );
      }

      const pinned = await readExactOwnerlessAttempt(draft.activationId);
      if (!pinned || pinned.draft.stage !== "account-ready"
          || !validRuntimeIdentifier(pinned.draft.account?.accountId)) {
        return ownerlessContinuationFailure(
          "ownerless-account-ready-failed", draft.activationId
        );
      }
      seedOwnerlessAuthenticatedWitness(
        draft.activationId,
        pinned.draft.account.accountId
      );

      const binding = await ownerlessBindingPreflight(pinned.draft);
      if (!binding?.ok) return binding;
      return resumed;
    }

    async function continueOwnerlessFirstCreate(input) {
      if (!exactKeys(input, ["activationId"])
          || !validRuntimeIdentifier(input.activationId)) {
        return ownerlessStartFailure(
          "invalid-ownerless-first-create-continuation-input"
        );
      }

      try {
        requireMethods(firstCreateApi, ["createConductor"], "ownerless-foundation-unavailable");
        requireMethods(ownerlessDraftApi, OWNERLESS_DRAFT_METHODS, "ownerless-foundation-unavailable");
        requireMethods(deviceStore, ["open", "readActivation"], "ownerless-foundation-unavailable");
        requireMethods(config.discoveryService, ["readSyncedPocket"], "ownerless-foundation-unavailable");
        requireMethods(accountClient, ["authenticatePasskey"], "ownerless-foundation-unavailable");
        requireMethods(orchestrator, ["resume"], "ownerless-foundation-unavailable");
      } catch (_error) {
        return ownerlessStartFailure("ownerless-foundation-unavailable");
      }

      const installedReplay = await installedOwnerlessTerminalReplay(input.activationId);
      if (installedReplay) return installedReplay;

      if (!ownerlessTargetEligible()) {
        return ownerlessStartFailure("ownerless-target-stale");
      }

      const attempt = await readExactOwnerlessAttempt(input.activationId);
      if (!attempt) {
        return ownerlessContinuationFailure(
          "ownerless-activation-state-invalid", input.activationId,
          { resumable: false }
        );
      }

      const draft = attempt.draft;
      if (draft.stage === "ready-for-adoption") {
        return exactReadyForAdoptionState(attempt)
          ? continueOwnerlessFinalAdoption(attempt)
          : ownerlessContinuationFailure(
            "ownerless-activation-state-invalid", draft.activationId,
            { resumable: false }
          );
      }

      if (draft.stage === "recovery-copy-pending") {
        return exactRecoveryCopyPendingState(attempt)
          ? continueOwnerlessRecoveryCopyWrite(attempt)
          : ownerlessContinuationFailure(
            "ownerless-activation-state-invalid", draft.activationId,
            { resumable: false }
          );
      }

      if (draft.stage === "recovery-initialised") {
        return exactRecoveryInitialisedState(attempt)
          ? continueOwnerlessRecoveryCopyPreparation(attempt)
          : ownerlessContinuationFailure(
            "ownerless-activation-state-invalid", draft.activationId,
            { resumable: false }
          );
      }

      if (draft.stage === "prf-envelope-committed"
          || draft.stage === "prf-envelope-skipped") {
        return exactRecoveryInputState(attempt)
          ? continueOwnerlessRecoveryInitialisation(attempt)
          : ownerlessContinuationFailure(
            "ownerless-activation-state-invalid", draft.activationId,
            { resumable: false }
          );
      }

      if (draft.stage === "device-envelope-committed") {
        if (!exactDeviceEnvelopeCommittedState(attempt)) {
          return ownerlessContinuationFailure(
            "ownerless-activation-state-invalid", draft.activationId,
            { resumable: false }
          );
        }

        if (draft.prfStatus === "skipped") {
          return continueOwnerlessPrfTerminal(attempt);
        }

        const pinnedAccountId = draft.account.accountId;
        if (hasOwnerlessAuthenticatedWitness(draft.activationId, pinnedAccountId)) {
          return continueOwnerlessPrfTerminal(attempt);
        }

        let continuationOutcome = null;
        try {
          await accountClient.authenticatePasskey({
            apiVersion: 1,
            operationId: freshRuntimeIdentifier(),
            accountLocator: pinnedAccountId,
          }, async (authenticated) => {
            if (!authenticated || authenticated.ok !== true
                || authenticated.accountAuthenticated !== true
                || authenticated.contentUnlocked !== false
                || authenticated.bootstrap === true
                || authenticated.accountId !== pinnedAccountId) {
              continuationOutcome = ownerlessContinuationFailure(
                "ownerless-account-mismatch-attention",
                draft.activationId,
                { resumable: false }
              );
              return;
            }
            if (!ownerlessTargetEligible()) {
              continuationOutcome = ownerlessContinuationFailure(
                "ownerless-target-stale", draft.activationId
              );
              return;
            }
            seedOwnerlessAuthenticatedWitness(draft.activationId, pinnedAccountId);
            continuationOutcome = await continueOwnerlessPrfTerminal(attempt);
          });
        } catch (_error) {
          return ownerlessContinuationFailure(
            "ownerless-account-authentication-failed",
            draft.activationId,
            { resumable: true }
          );
        }

        return continuationOutcome || ownerlessContinuationFailure(
          "ownerless-account-authentication-failed",
          draft.activationId,
          { resumable: true }
        );
      }

      if (draft.stage === "content-committed") {
        if (!exactContentCommittedState(attempt)) {
          return ownerlessContinuationFailure(
            "ownerless-activation-state-invalid", draft.activationId,
            { resumable: false }
          );
        }
        const pinnedAccountId = draft.account.accountId;
        if (hasOwnerlessAuthenticatedWitness(draft.activationId, pinnedAccountId)) {
          return continueOwnerlessDeviceEnvelopeWithCurrentAccount(attempt);
        }

        let continuationOutcome = null;
        try {
          await accountClient.authenticatePasskey({
            apiVersion: 1,
            operationId: freshRuntimeIdentifier(),
            accountLocator: pinnedAccountId,
          }, async (authenticated) => {
            if (!authenticated || authenticated.ok !== true
                || authenticated.accountAuthenticated !== true
                || authenticated.contentUnlocked !== false
                || authenticated.bootstrap === true
                || authenticated.accountId !== pinnedAccountId) {
              continuationOutcome = ownerlessContinuationFailure(
                "ownerless-account-mismatch-attention",
                draft.activationId,
                { resumable: false }
              );
              return;
            }
            if (!ownerlessTargetEligible()) {
              continuationOutcome = ownerlessContinuationFailure(
                "ownerless-target-stale", draft.activationId
              );
              return;
            }
            seedOwnerlessAuthenticatedWitness(draft.activationId, pinnedAccountId);
            continuationOutcome = await continueOwnerlessDeviceEnvelopeWithCurrentAccount(attempt);
          });
        } catch (_error) {
          return ownerlessContinuationFailure(
            "ownerless-account-authentication-failed",
            draft.activationId,
            { resumable: true }
          );
        }

        return continuationOutcome || ownerlessContinuationFailure(
          "ownerless-account-authentication-failed",
          draft.activationId,
          { resumable: true }
        );
      }

      if (draft.stage === "device-staged") {
        return continueOwnerlessDeviceStaged(attempt);
      }

      if (draft.stage !== "account-ready") {
        return ownerlessContinuationFailure(
          "ownerless-activation-stage-not-admitted", draft.activationId,
          { resumable: false }
        );
      }

      if (!draft.account || !validRuntimeIdentifier(draft.account.accountId)
          || draft.confirmedRemoteRevision !== 0
          || draft.keySetVersion !== 0
          || draft.recoveryVersion !== 0
          || draft.accountLocator !== null
          || ![null, "content-upload", "content-conflict"].includes(draft.pendingOperation)
          || draft.registrationContinuation !== null
          || draft.recoveryCopyStored !== false
          || draft.adopted !== false) {
        return ownerlessContinuationFailure(
          "ownerless-activation-state-invalid", draft.activationId,
          { resumable: false }
        );
      }

      const pinnedAccountId = draft.account.accountId;
      if (hasOwnerlessAuthenticatedWitness(draft.activationId, pinnedAccountId)) {
        return continueOwnerlessContentWithCurrentAccount(attempt);
      }

      let continuationOutcome = null;
      try {
        await accountClient.authenticatePasskey({
          apiVersion: 1,
          operationId: freshRuntimeIdentifier(),
          accountLocator: pinnedAccountId,
        }, async (authenticated) => {
          if (!authenticated || authenticated.ok !== true
              || authenticated.accountAuthenticated !== true
              || authenticated.contentUnlocked !== false
              || authenticated.bootstrap === true
              || authenticated.accountId !== pinnedAccountId) {
            continuationOutcome = ownerlessContinuationFailure(
              "ownerless-account-mismatch-attention",
              draft.activationId,
              { resumable: false }
            );
            return;
          }
          if (!ownerlessTargetEligible()) {
            continuationOutcome = ownerlessContinuationFailure(
              "ownerless-target-stale", draft.activationId
            );
            return;
          }
          seedOwnerlessAuthenticatedWitness(draft.activationId, pinnedAccountId);
          continuationOutcome = await continueOwnerlessContentWithCurrentAccount(attempt);
        });
      } catch (_error) {
        return ownerlessContinuationFailure(
          "ownerless-account-authentication-failed",
          draft.activationId,
          { resumable: true }
        );
      }

      return continuationOutcome || ownerlessContinuationFailure(
        "ownerless-account-authentication-failed",
        draft.activationId,
        { resumable: true }
      );
    }

    async function activate() {
      const snapshot = sourceSession();
      if (!snapshot) return safeFailure("unsupported-source-owner");
      const draftResult = prepareEditorDrafts(snapshot);
      if (draftResult) return safeFailure(draftResult);
      const frozenSource = sourceSession();
      if (!frozenSource || frozenSource.ownerKind !== snapshot.ownerKind
          || frozenSource.id !== snapshot.id || frozenSource.vaultSessionId !== snapshot.vaultSessionId) {
        return safeFailure("source-session-changed");
      }
      const random = browserRandom(environment);
      const syncedPocketId = crypto.encodeBase64Url(random(32));
      const deviceId = crypto.encodeBase64Url(random(32));
      return orchestrator.activate(dependenciesFor(frozenSource), { syncedPocketId, deviceId });
    }

    async function resume(input) {
      if (!input || typeof input !== "object" || Array.isArray(input)
          || Object.keys(input).length !== 1 || typeof input.activationId !== "string") {
        return safeFailure("invalid-activation-input");
      }
      const snapshot = sourceSession();
      if (!snapshot) return safeFailure("unsupported-source-owner");
      try {
        if (global.hasPocketUnsavedChanges?.() === true) return safeFailure("source-has-unsaved-changes");
      } catch (_error) {
        return safeFailure("source-has-unsaved-changes");
      }
      return orchestrator.resume(dependenciesFor(snapshot), { activationId: input.activationId });
    }

    async function openExisting(input = {}) {
      if (!additionalApi || typeof additionalApi.createAdditionalDeviceOpener !== "function") {
        return safeFailure("additional-device-unavailable");
      }
      try { requireMethods(config.discoveryService, ["readSyncedPocket"], "discovery-service-invalid"); }
      catch (_error) { return safeFailure("additional-device-unavailable"); }
      if (!input || typeof input !== "object" || Array.isArray(input)
          || Object.keys(input).some((field) => !["discardTarget", "accountSelection"].includes(field))
          || (input.accountSelection !== undefined
            && input.accountSelection !== "choose-another")) {
        return safeFailure("additional-device-target-dirty");
      }
      // Busy refusal does not acquire, supersede or retire the owning flight.
      if (activeExistingOpen) return safeFailure("additional-device-open-busy");
      const requestedDiscard = input.discardTarget || null;
      const discardTarget = requestedDiscard
        && ["json", "vault"].includes(requestedDiscard.ownerKind)
        && typeof requestedDiscard.continuityId === "string"
        && additionalTargetCurrent(requestedDiscard)
        ? frozen({ ownerKind: requestedDiscard.ownerKind, continuityId: requestedDiscard.continuityId })
        : null;
      if (requestedDiscard && !discardTarget) return safeFailure("additional-device-target-dirty");
      if (discardTarget) {
        try {
          if (global.hasPocketUnsavedChanges?.() !== true) return safeFailure("additional-device-target-dirty");
        } catch (_error) { return safeFailure("additional-device-target-dirty"); }
      }
      if (!additionalTargetReplaceable(null, discardTarget)) return safeFailure("additional-device-target-dirty");

      const originalTarget = additionalTarget();
      if (!originalTarget || !additionalTargetReplaceable(originalTarget, discardTarget)) {
        return safeFailure("additional-device-target-dirty");
      }
      const lease = { retired: false };
      activeExistingOpen = lease; // Synchronous acquisition before any await.
      const isAttemptCurrent = () => !lease.retired && activeExistingOpen === lease
        && additionalTargetCurrent(originalTarget)
        && additionalTargetReplaceable(originalTarget, discardTarget);
      let observer = null;
      try {
        if (config.progressiveOpenObserverFactory) {
          try {
            observer = config.progressiveOpenObserverFactory(frozen({ isAttemptCurrent }));
          } catch (_error) {
            return safeFailure("additional-device-observer-invalid");
          }
          if (observer && typeof observer.then === "function") {
            // Factories are synchronous. Consume a rejected thenable without
            // accepting it as a private observer or starting authentication.
            Promise.resolve(observer).catch(() => {});
            return safeFailure("additional-device-observer-invalid");
          }
          if (!observer || typeof observer.onScopedStarlingReader !== "function"
              || typeof observer.retire !== "function") {
            return safeFailure("additional-device-observer-invalid");
          }
        }
        if (!isAttemptCurrent()) return safeFailure("additional-device-target-stale");

        const additionalDevice = additionalApi.createAdditionalDeviceOpener({
          crypto, deviceStore, accountClient,
          strandedActivationClassifier,
          discoveryService: config.discoveryService,
          contentService: config.contentService,
          envelopeService: config.envelopeService,
          ...(authorityPair === 2 ? {
            persistenceAuthorityService: config.persistenceAuthorityService,
            objectHeadService: config.objectHeadService,
          } : {}),
          randomBytes: browserRandom(environment), now,
        });
        const jsonSafetyToken = discardTarget?.ownerKind === "json"
          ? await global.captureJsonSafetyForSyncedDiscard?.() || null
          : null;
        try {
          if (!isAttemptCurrent()) return safeFailure("additional-device-target-stale");
          return await additionalDevice.openExisting({
            captureTarget: additionalTarget,
            isTargetCurrent: additionalTargetCurrent,
            validatePayload: (payload) => global.isPocketPayloadShape?.(payload) === true,
            ...(observer ? {
              onScopedStarlingReader: async (reader, source, isCurrent) => {
                if (!isAttemptCurrent()) throw new Error("opening-attempt-stale");
                await observer.onScopedStarlingReader(reader, source, isCurrent);
                if (!isAttemptCurrent()) throw new Error("opening-attempt-stale");
              },
            } : {}),
            adoptOpenedPocket: (opened) => {
              // Do not check the old target AFTER successful adoption: the
              // authoritative adopter legitimately replaces its identity.
              if (!isAttemptCurrent()) {
                return frozen({ ok: false, reason: "additional-device-target-stale" });
              }
              return adoptAdditionalDevice(opened, discardTarget, jsonSafetyToken);
            },
          }, input.accountSelection === "choose-another"
            ? { accountSelection: "choose-another" }
            : {});
        } finally {
          global.releaseJsonSafetyForSyncedDiscard?.(jsonSafetyToken);
        }
      } finally {
        // A terminal attempt becomes ineligible before retiring private
        // observers; only its own lease can be released.
        lease.retired = true;
        if (observer) {
          try {
            const result = observer.retire();
            if (result && typeof result.then === "function") {
              Promise.resolve(result).catch(() => {});
            }
          } catch (_error) {}
        }
        if (activeExistingOpen === lease) activeExistingOpen = null;
      }
    }

    async function recoverExisting() {
      if (localRecovery && additionalTarget()?.ownerKind !== "none")
        return safeFailure("unsupported-recovery-target");
      if (!additionalTargetReplaceable()) return safeFailure("recovery-target-dirty");
      const deviceId = crypto.encodeBase64Url(browserRandom(environment)(32));
      const recovered = await recoveryOrchestrator.recover(recoveryDependencies(), { deviceId });
      if (!recovered?.ok || recovered.readyForAdoption !== true) return recovered;
      try { return adoptRecoveredPocket(recovered); }
      catch (_error) { return safeFailure("recovery-adoption-failed"); }
    }

    async function resumeRecovery(input) {
      if (localRecovery && additionalTarget()?.ownerKind !== "none")
        return safeFailure("unsupported-recovery-target");
      if (!input || typeof input !== "object" || Array.isArray(input)
          || Object.keys(input).length !== 1 || typeof input.recoveryAttemptId !== "string") {
        return safeFailure("invalid-recovery-input");
      }
      if (!additionalTargetReplaceable()) return safeFailure("recovery-target-dirty");
      const recovered = await recoveryOrchestrator.resume(recoveryDependencies(), {
        recoveryAttemptId: input.recoveryAttemptId,
      });
      if (!recovered?.ok || recovered.readyForAdoption !== true) return recovered;
      try { return adoptRecoveredPocket(recovered); }
      catch (_error) { return safeFailure("recovery-adoption-failed"); }
    }

    async function restartLegacyRecovery(input) {
      if (!input || typeof input !== "object" || Array.isArray(input)
          || Object.keys(input).length !== 1 || typeof input.recoveryAttemptId !== "string") {
        return safeFailure("invalid-recovery-input");
      }
      const target = additionalTarget();
      if (!target || target.ownerKind !== "none" || !additionalTargetReplaceable(target)) {
        return safeFailure("recovery-target-dirty");
      }
      return recoveryOrchestrator.restartLegacyBeginAttention(recoveryDependencies(), {
        recoveryAttemptId: input.recoveryAttemptId,
      });
    }

    async function findRecoveryAttempt() {
      const target = additionalTarget();
      if (!target || !additionalTargetReplaceable(target)) {
        return safeFailure("recovery-discovery-needs-attention");
      }
      try {
        await deviceStore.open();
        const found = await deviceStore.findRecoveryAttempt({
          targetOwnerKind: target.ownerKind,
          targetContinuityId: `${target.ownerKind}:${target.continuityId}`,
        });
        if (found?.state === "none") return frozen({ ok: true });
        if (found?.state === "match" && typeof found.recoveryAttemptId === "string") {
          const attempt = await deviceStore.readRecoveryAttempt(found.recoveryAttemptId);
          const reason = attempt?.draft?.stage === "begin-pending"
            ? BEGIN_ATTENTION_REASONS[attempt.draft.pendingOperation] || null : null;
          if (reason) return frozen({ ok: false, reason, adopted: false,
            sourceOwnerPreserved: true, locallyDurable: true, resumable: false,
            recoveryAttemptId: found.recoveryAttemptId,
            restartable: isLegacyRestartableDraft(attempt.draft, target.ownerKind) });
          if (!attempt?.record || !attempt?.draft) throw new Error("recovery-attempt-missing");
          return frozen({ ok: true, recoveryAttemptId: found.recoveryAttemptId });
        }
      } catch (_error) {}
      return safeFailure("recovery-discovery-needs-attention");
    }

    async function admitAcceptedDeleteRestore(input) {
      const session = global.capturePocketFileSaveSession?.();
      if (!session || session.ownerKind !== "synced"
          || typeof syncedOwnerController.admitAcceptedDeleteRestore !== "function") {
        return frozen({ ok: false, reason: "restore-owner-unavailable" });
      }
      try { return await syncedOwnerController.admitAcceptedDeleteRestore(input); }
      catch (_error) { return frozen({ ok: false, reason: "restore-owner-unavailable" }); }
    }

    return frozen({ activate, resume, openExisting, recoverExisting, resumeRecovery,
      restartLegacyRecovery, findRecoveryAttempt, admitAcceptedDeleteRestore,
      startOwnerlessFirstCreate, continueOwnerlessFirstCreate });
  }

  global.PocketSyncBrowserRuntime = frozen({ createRuntime });
})(typeof window !== "undefined" ? window : globalThis);
