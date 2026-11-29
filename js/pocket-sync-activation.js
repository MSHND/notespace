/* Synced Pocket local activation orchestration.

This module is intentionally unloaded. It joins the reviewed sync contracts
without adding UI, a live synced owner, background work, or deployment state.
*/

(function initialisePocketSyncActivation(global) {
  "use strict";

  const POLICY = Object.freeze({
    version: 1,
    allowedSourceOwners: Object.freeze(["json", "vault"]),
    initialRemoteRevision: 0,
    finalRemoteRevision: 1,
    masterKeyBits: 256,
    recoveryRootBits: 256,
    recoveryVersion: 1,
    explicitResumeOnly: true,
    recoveryCopyRequired: true,
    deviceFirstPersistence: true,
    ownerAdoptionLast: true,
  });
  const FACTORY_FIELDS = Object.freeze([
    "securityContract", "crypto", "deviceStore", "accountClient", "contentService",
    "envelopeService", "recoveryService", "randomBytes", "now",
  ]);
  const DEPENDENCY_FIELDS = Object.freeze([
    "captureSourceSession", "isSourceSessionCurrent", "hasUnsavedSourceChanges",
    "saveLocalSource", "freezePayload", "prepareRecoveryCopyDestination",
    "buildRecoveryPackage", "writeRecoveryCopy", "adoptSyncedOwner",
  ]);
  const OWNERLESS_ACTIVATE_DEPENDENCY_FIELDS = Object.freeze([
    "captureTarget", "isTargetReplaceable",
  ]);
  const OWNERLESS_RESUME_DEPENDENCY_FIELDS = Object.freeze([
    "captureTarget", "isTargetReplaceable", "withExistingAccountReady",
    "buildRecoveryPackage", "prepareRecoveryCopyDestination", "writeRecoveryCopy",
    "adoptSyncedOwner",
  ]);
  const IDENTIFIER_FIELDS = Object.freeze([
    "deviceEnvelopeId", "prfEnvelopeId", "recoveryEnvelopeId",
    "registrationOperationId", "contentOperationId", "contentLogicalChangeId",
    "deviceEnvelopeOperationId", "deviceEnvelopeLogicalChangeId",
    "prfEnvelopeOperationId", "prfEnvelopeLogicalChangeId",
    "recoveryOperationId", "recoveryLogicalChangeId",
  ]);
  const DRAFT_FIELDS = Object.freeze([
    "kind", "schemaVersion", "activationId", "stage", "sourceOwnerKind",
    "sourceContinuityId", "syncedPocketId", "deviceId", "ids", "content",
    "deviceEnvelope", "prfEnvelope", "prfStatus", "recoveryEnvelope",
    "recoveryVerifier", "recoveryAuthorisation", "recoveryRoot", "recoveryPackage",
    "registrationContinuation", "account", "confirmedRemoteRevision",
    "keySetVersion", "recoveryVersion", "accountLocator", "pendingOperation",
    "sourceSaved", "recoveryCopyStored", "adopted", "createdAt", "updatedAt",
  ]);
  const STAGES = Object.freeze({
    "source-ready": 0,
    "local-material-ready": 1,
    "device-staged": 2,
    "account-registered": 3,
    "content-committed": 4,
    "device-envelope-committed": 5,
    "prf-envelope-committed": 6,
    "prf-envelope-skipped": 6,
    "recovery-initialised": 7,
    "recovery-copy-pending": 8,
    "ready-for-adoption": 9,
    adopted: 10,
  });
  const PENDING_OPERATIONS = Object.freeze([
    null,
    "account-registration",
    "account-registration-finish",
    "content-upload",
    "content-conflict",
    "device-envelope",
    "device-envelope-conflict",
    "prf-envelope",
    "prf-envelope-conflict",
    "recovery-initialisation",
    "recovery-conflict",
  ]);
  const BASE64URL = /^[A-Za-z0-9_-]+$/;

  function activationError(code) {
    const error = new Error(`Pocket Sync activation ${code}.`);
    error.code = code;
    return error;
  }

  function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function exactObject(value, fields, code) {
    if (!isObject(value)
        || Object.keys(value).length !== fields.length
        || !fields.every((field) => Object.prototype.hasOwnProperty.call(value, field))) {
      throw activationError(code);
    }
    return value;
  }

  function identifier(value, code = "activation-input-invalid") {
    if (typeof value !== "string"
        || value.length < 1
        || value.length > 160
        || value !== value.trim()) {
      throw activationError(code);
    }
    return value;
  }

  function deepFreeze(value) {
    if (Array.isArray(value)) return Object.freeze(value.map(deepFreeze));
    if (isObject(value)) {
      const copy = {};
      Object.keys(value).forEach((field) => { copy[field] = deepFreeze(value[field]); });
      return Object.freeze(copy);
    }
    return value;
  }

  function jsonClone(value) {
    try {
      return JSON.parse(JSON.stringify(value));
    } catch (_error) {
      throw activationError("activation-state-invalid");
    }
  }

  function safeFailure(reason, extra) {
    return deepFreeze(Object.assign({
      ok: false,
      reason,
      adopted: false,
      sourceOwnerPreserved: true,
    }, extra || {}));
  }

  function ownerlessFailure(reason, extra) {
    return deepFreeze(Object.assign({ ok: false, reason }, extra || {}));
  }

  function ownerlessStagedResult(draft) {
    return deepFreeze({
      ok: true,
      reason: "ownerless-local-staged",
      activationId: draft.activationId,
      accountPath: draft.accountPath,
      syncedPocketId: draft.syncedPocketId,
      deviceId: draft.deviceId,
      stage: "device-staged",
      locallyDurable: true,
    });
  }

  function ownerlessAccountReadyResult(draft) {
    return deepFreeze({
      ok: true,
      reason: "ownerless-account-ready",
      activationId: draft.activationId,
      accountPath: draft.accountPath,
      syncedPocketId: draft.syncedPocketId,
      deviceId: draft.deviceId,
      stage: "account-ready",
      locallyDurable: true,
    });
  }

  function ownerlessContentCommittedResult(draft) {
    return deepFreeze({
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

  function ownerlessDeviceEnvelopeCommittedResult(draft) {
    return deepFreeze({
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

  function ownerlessPrfEnvelopeCommittedResult(draft) {
    return deepFreeze({
      ok: true,
      reason: "ownerless-prf-envelope-committed",
      activationId: draft.activationId,
      accountPath: draft.accountPath,
      syncedPocketId: draft.syncedPocketId,
      deviceId: draft.deviceId,
      stage: "prf-envelope-committed",
      locallyDurable: true,
      remotelyCommitted: true,
      confirmedRemoteRevision: 1,
      keySetVersion: 2,
    });
  }

  function ownerlessPrfEnvelopeSkippedResult(draft) {
    return deepFreeze({
      ok: true,
      reason: "ownerless-prf-envelope-skipped",
      activationId: draft.activationId,
      accountPath: draft.accountPath,
      syncedPocketId: draft.syncedPocketId,
      deviceId: draft.deviceId,
      stage: "prf-envelope-skipped",
      locallyDurable: true,
      remotelyCommitted: true,
      confirmedRemoteRevision: 1,
      keySetVersion: 1,
    });
  }

  function ownerlessRecoveryInitialisedResult(draft) {
    return deepFreeze({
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

  function ownerlessRecoveryCopyPendingResult(draft) {
    return deepFreeze({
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

  function ownerlessReadyForAdoptionResult(draft) {
    return deepFreeze({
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

  function ownerlessActivatedResult(draft) {
    return deepFreeze({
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

  function byteLength(value) {
    if (typeof value !== "string"
        || value.length === 0
        || value.length % 4 === 1
        || !BASE64URL.test(value)) return -1;
    try {
      const normalised = value.replace(/-/g, "+").replace(/_/g, "/");
      const binary = global.atob(normalised.padEnd(Math.ceil(normalised.length / 4) * 4, "="));
      let canonical = "";
      for (let index = 0; index < binary.length; index += 1) canonical += binary[index];
      const encoded = global.btoa(canonical)
        .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
      return encoded === value ? binary.length : -1;
    } catch (_error) {
      return -1;
    }
  }

  function decodeBase64Url(value, expectedBytes) {
    if (byteLength(value) !== expectedBytes) throw activationError("activation-state-invalid");
    const normalised = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = global.atob(normalised.padEnd(Math.ceil(normalised.length / 4) * 4, "="));
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  }

  function canonicalTime(value) {
    return typeof value === "string"
      && value === value.trim()
      && value.length > 0
      && value.length <= 80
      && Number.isFinite(Date.parse(value));
  }

  function requireMethods(value, names, code) {
    if (!isObject(value) || names.some((name) => typeof value[name] !== "function")) {
      throw activationError(code);
    }
    return value;
  }

  function validateFactory(input) {
    const config = exactObject(input, FACTORY_FIELDS, "activation-factory-invalid");
    requireMethods(config.securityContract, [
      "validateActivationReadiness", "buildRecoveryPackage",
      "validateOpaqueEncryptedRecord", "validateOpaqueMasterKeyEnvelopeRecord",
    ], "activation-security-contract-invalid");
    requireMethods(config.crypto, [
      "encodeBase64Url", "generateDeviceWrappingKey", "createDerivedWrappingKey",
      "createRecoveryAuthorisationKeyPair", "createMasterKeyBundle",
      "openMasterKeyBundle", "sealContent", "openContent", "validateContentRecord",
      "validateMasterKeyEnvelope",
    ], "activation-crypto-invalid");
    requireMethods(config.deviceStore, [
      "open", "readPocket", "readActivation", "createPocket", "replacePocket",
      "reservePocketEncryptionUsage",
    ], "activation-device-store-invalid");
    requireMethods(config.accountClient, [
      "registerPasskey", "finishRegistration", "authenticatePasskey",
    ], "activation-account-client-invalid");
    requireMethods(config.contentService, ["conditionalUpload"], "activation-content-service-invalid");
    requireMethods(config.envelopeService, ["addEnvelope"], "activation-envelope-service-invalid");
    requireMethods(config.recoveryService, ["initialiseRecovery"], "activation-recovery-service-invalid");
    if (typeof config.randomBytes !== "function" || typeof config.now !== "function") {
      throw activationError("activation-factory-invalid");
    }
    return config;
  }

  function validateDependencies(input) {
    const dependencies = exactObject(input, DEPENDENCY_FIELDS, "activation-dependencies-invalid");
    if (DEPENDENCY_FIELDS.some((field) => typeof dependencies[field] !== "function")) {
      throw activationError("activation-dependencies-invalid");
    }
    return dependencies;
  }

  function validateOwnerlessActivateDependencies(input) {
    const dependencies = exactObject(
      input,
      OWNERLESS_ACTIVATE_DEPENDENCY_FIELDS,
      "ownerless-activation-dependencies-invalid"
    );
    if (OWNERLESS_ACTIVATE_DEPENDENCY_FIELDS
      .some((field) => typeof dependencies[field] !== "function")) {
      throw activationError("ownerless-activation-dependencies-invalid");
    }
    return dependencies;
  }

  function validateOwnerlessResumeDependencies(input) {
    const dependencies = exactObject(
      input,
      OWNERLESS_RESUME_DEPENDENCY_FIELDS,
      "ownerless-resume-dependencies-invalid"
    );
    if (OWNERLESS_RESUME_DEPENDENCY_FIELDS
      .some((field) => typeof dependencies[field] !== "function")) {
      throw activationError("ownerless-resume-dependencies-invalid");
    }
    return dependencies;
  }

  function validateActivateOptions(input) {
    const value = exactObject(input, ["syncedPocketId", "deviceId"], "activation-input-invalid");
    return Object.freeze({
      syncedPocketId: identifier(value.syncedPocketId),
      deviceId: identifier(value.deviceId),
    });
  }

  function isExplicitOwnerlessOptions(input) {
    return isObject(input)
      && Object.prototype.hasOwnProperty.call(input, "activationMode");
  }

  function validateOwnerlessActivateOptions(input) {
    const fields = ["activationMode", "accountPath", "syncedPocketId", "deviceId"];
    const hasInitialDocument = isObject(input) && Object.hasOwn(input, "initialDocument");
    if (hasInitialDocument) fields.push("initialDocument");
    const value = exactObject(input, fields, "ownerless-activation-input-invalid");
    if (value.activationMode !== "ownerless-first-create"
        || !["existing-unbound", "new-account"].includes(value.accountPath)
        || (hasInitialDocument && (value.accountPath !== "new-account" || value.initialDocument !== "blank"))) {
      throw activationError("ownerless-activation-input-invalid");
    }
    return Object.freeze({
      activationMode: value.activationMode,
      accountPath: value.accountPath,
      syncedPocketId: identifier(value.syncedPocketId, "ownerless-activation-input-invalid"),
      deviceId: identifier(value.deviceId, "ownerless-activation-input-invalid"),
      ...(hasInitialDocument ? { initialDocument: "blank" } : {}),
    });
  }

  function validateOwnerlessResumeOptions(input) {
    const value = exactObject(input, [
      "activationMode", "activationId",
    ], "ownerless-resume-input-invalid");
    if (value.activationMode !== "ownerless-first-create") {
      throw activationError("ownerless-resume-input-invalid");
    }
    return Object.freeze({
      activationMode: value.activationMode,
      activationId: identifier(value.activationId, "ownerless-resume-input-invalid"),
    });
  }

  function validateResumeOptions(input) {
    const value = exactObject(input, ["activationId"], "activation-input-invalid");
    return Object.freeze({ activationId: identifier(value.activationId) });
  }

  function sourceContinuity(session) {
    if (!isObject(session) || !POLICY.allowedSourceOwners.includes(session.ownerKind)) {
      throw activationError("unsupported-source-owner");
    }
    const candidate = session.continuityId ?? session.sessionId ?? session.id;
    if ((typeof candidate !== "string" && !Number.isSafeInteger(candidate))
        || String(candidate).trim().length === 0
        || String(candidate).length > 160) {
      throw activationError("source-session-invalid");
    }
    return Object.freeze({
      ownerKind: session.ownerKind,
      continuityId: `${session.ownerKind}:${String(candidate)}`,
    });
  }

  function validateTimestamp(now) {
    let milliseconds;
    try { milliseconds = now(); } catch (_error) { throw activationError("activation-clock-invalid"); }
    if (!Number.isFinite(milliseconds)) throw activationError("activation-clock-invalid");
    return new Date(milliseconds).toISOString();
  }

  function freshBytes(randomBytes, length) {
    let value;
    try { value = randomBytes(length); } catch (_error) { throw activationError("local-crypto-failed"); }
    if (!(value instanceof Uint8Array) || value.byteLength !== length) {
      throw activationError("local-crypto-failed");
    }
    return new Uint8Array(value);
  }

  function freshId(config) {
    const bytes = freshBytes(config.randomBytes, 32);
    try { return config.crypto.encodeBase64Url(bytes); } finally { bytes.fill(0); }
  }

  function validateEnvelope(input, kind, config) {
    const fields = [
      "envelopeId", "envelopeKind", "envelopeVersion", "deviceId", "credentialId",
      "kdf", "kdfSalt", "derivationVersion", "encryptedEnvelope",
    ];
    const value = exactObject(input, fields, "activation-state-invalid");
    identifier(value.envelopeId, "activation-state-invalid");
    if (value.envelopeKind !== kind || !Number.isSafeInteger(value.envelopeVersion)
        || value.envelopeVersion < 1) throw activationError("activation-state-invalid");
    const opaque = config.securityContract.validateOpaqueMasterKeyEnvelopeRecord(
      value.encryptedEnvelope
    );
    if (!opaque || opaque.ok !== true) throw activationError("activation-state-invalid");
    if (kind === "device") {
      identifier(value.deviceId, "activation-state-invalid");
      if (value.credentialId !== null || value.kdf !== "none"
          || value.kdfSalt !== null || value.derivationVersion !== null) {
        throw activationError("activation-state-invalid");
      }
    } else {
      if (value.deviceId !== null || value.kdf !== "HKDF-SHA-256"
          || byteLength(value.kdfSalt) !== 32 || value.derivationVersion !== 1) {
        throw activationError("activation-state-invalid");
      }
      if (kind === "passkey-prf") identifier(value.credentialId, "activation-state-invalid");
      else if (value.credentialId !== null) throw activationError("activation-state-invalid");
    }
    return value;
  }

  function validateRecoveryVerifier(input) {
    const value = exactObject(input, ["version", "algorithm", "publicKeyFormat", "publicKey"],
      "activation-state-invalid");
    if (value.version !== 1 || value.algorithm !== "Ed25519" || value.publicKeyFormat !== "spki"
        || byteLength(value.publicKey) < 32 || byteLength(value.publicKey) > 4096) {
      throw activationError("activation-state-invalid");
    }
    return value;
  }

  function validateRecoveryAuthorisation(input) {
    const value = exactObject(input, ["version", "algorithm", "privateKeyFormat", "privateKey"],
      "activation-state-invalid");
    if (value.version !== 1 || value.algorithm !== "Ed25519" || value.privateKeyFormat !== "pkcs8"
        || byteLength(value.privateKey) < 32 || byteLength(value.privateKey) > 4096) {
      throw activationError("activation-state-invalid");
    }
    return value;
  }

  function validateStoredPackage(input, config) {
    if (input === null) return null;
    const value = exactObject(input, [
      "kind", "localOnly", "remoteUploadAllowed", "packageVersion", "accountLocator",
      "syncedPocketId", "rootMaterial", "rootBits", "recoveryAuthorisation", "checksum", "instructions",
    ], "activation-state-invalid");
    const checked = config.securityContract.buildRecoveryPackage({
      packageVersion: value.packageVersion,
      accountLocator: value.accountLocator,
      syncedPocketId: value.syncedPocketId,
      rootMaterial: value.rootMaterial,
      rootBits: value.rootBits,
      recoveryAuthorisation: value.recoveryAuthorisation,
      checksum: value.checksum,
      instructions: value.instructions,
    });
    if (!checked || checked.ok !== true
        || value.kind !== "pocket-recovery-package"
        || value.localOnly !== true
        || value.remoteUploadAllowed !== false) {
      throw activationError("activation-state-invalid");
    }
    return checked.value;
  }

  function stageAtLeast(draft, stage) {
    return STAGES[draft.stage] >= STAGES[stage];
  }

  function validateDraft(input, config) {
    const draft = exactObject(input, DRAFT_FIELDS, "activation-state-invalid");
    if (draft.kind !== "pocket.sync.activation-draft"
        || draft.schemaVersion !== 1
        || !Object.prototype.hasOwnProperty.call(STAGES, draft.stage)
        || !POLICY.allowedSourceOwners.includes(draft.sourceOwnerKind)
        || !PENDING_OPERATIONS.includes(draft.pendingOperation)
        || typeof draft.sourceSaved !== "boolean"
        || typeof draft.recoveryCopyStored !== "boolean"
        || typeof draft.adopted !== "boolean"
        || !canonicalTime(draft.createdAt)
        || !canonicalTime(draft.updatedAt)) throw activationError("activation-state-invalid");
    for (const value of [draft.activationId, draft.sourceContinuityId,
      draft.syncedPocketId, draft.deviceId]) identifier(value, "activation-state-invalid");
    const ids = exactObject(draft.ids, IDENTIFIER_FIELDS, "activation-state-invalid");
    IDENTIFIER_FIELDS.forEach((field) => identifier(ids[field], "activation-state-invalid"));
    const content = exactObject(draft.content, ["context", "record"], "activation-state-invalid");
    try {
      const context = config.crypto.validateContentContext(content.context);
      config.crypto.validateContentRecord(content.record);
      if (context.syncedPocketId !== draft.syncedPocketId || context.revision !== 1) {
        throw activationError("activation-state-invalid");
      }
    } catch (_error) { throw activationError("activation-state-invalid"); }
    validateEnvelope(draft.deviceEnvelope, "device", config);
    validateEnvelope(draft.recoveryEnvelope, "recovery", config);
    validateRecoveryVerifier(draft.recoveryVerifier);
    if (draft.recoveryAuthorisation !== null) validateRecoveryAuthorisation(draft.recoveryAuthorisation);
    if (!Number.isSafeInteger(draft.confirmedRemoteRevision)
        || ![0, 1].includes(draft.confirmedRemoteRevision)
        || !Number.isSafeInteger(draft.keySetVersion) || draft.keySetVersion < 0
        || ![0, 1].includes(draft.recoveryVersion)) {
      throw activationError("activation-state-invalid");
    }
    if (!["pending", "available", "skipped"].includes(draft.prfStatus)) {
      throw activationError("activation-state-invalid");
    }
    if (draft.prfEnvelope !== null) validateEnvelope(draft.prfEnvelope, "passkey-prf", config);
    if (draft.prfStatus === "available" && draft.prfEnvelope === null) {
      throw activationError("activation-state-invalid");
    }
    if (draft.prfStatus !== "available" && draft.prfEnvelope !== null) {
      throw activationError("activation-state-invalid");
    }
    if (draft.recoveryRoot !== null && byteLength(draft.recoveryRoot) !== 32) {
      throw activationError("activation-state-invalid");
    }
    if (stageAtLeast(draft, "ready-for-adoption") !== true
        && draft.recoveryAuthorisation === null) throw activationError("activation-state-invalid");
    const recoveryPackage = validateStoredPackage(draft.recoveryPackage, config);
    if (draft.registrationContinuation !== null) {
      const continuation = exactObject(draft.registrationContinuation, [
        "apiVersion", "operationId", "ceremonyId", "deviceId", "prfEvaluationInput", "credential",
      ], "activation-state-invalid");
      if (continuation.apiVersion !== 1
          || continuation.operationId !== ids.registrationOperationId
          || continuation.deviceId !== draft.deviceId
          || byteLength(continuation.prfEvaluationInput) !== 32
          || !isObject(continuation.credential)) throw activationError("activation-state-invalid");
      identifier(continuation.ceremonyId, "activation-state-invalid");
      identifier(continuation.credential.id, "activation-state-invalid");
    }
    if (draft.account !== null) {
      const account = exactObject(draft.account, [
        "accountId", "credentialId", "credentialVersion", "accountPolicyVersion",
        "prfEvaluationInput",
      ], "activation-state-invalid");
      identifier(account.accountId, "activation-state-invalid");
      identifier(account.credentialId, "activation-state-invalid");
      if (!Number.isSafeInteger(account.credentialVersion) || account.credentialVersion < 1
          || !Number.isSafeInteger(account.accountPolicyVersion) || account.accountPolicyVersion < 1
          || byteLength(account.prfEvaluationInput) !== 32) {
        throw activationError("activation-state-invalid");
      }
    }
    if (stageAtLeast(draft, "account-registered") && draft.account === null) {
      throw activationError("activation-state-invalid");
    }
    if (stageAtLeast(draft, "content-committed") !== (draft.confirmedRemoteRevision === 1)) {
      throw activationError("activation-state-invalid");
    }
    if (stageAtLeast(draft, "device-envelope-committed") && draft.keySetVersion < 1) {
      throw activationError("activation-state-invalid");
    }
    if (stageAtLeast(draft, "recovery-initialised")) {
      if (draft.recoveryVersion !== 1 || draft.accountLocator === null
          || draft.keySetVersion < 2) throw activationError("activation-state-invalid");
      identifier(draft.accountLocator, "activation-state-invalid");
    } else if (draft.recoveryVersion !== 0 || draft.accountLocator !== null) {
      throw activationError("activation-state-invalid");
    }
    if (draft.stage === "recovery-copy-pending" && recoveryPackage === null) {
      throw activationError("activation-state-invalid");
    }
    if (stageAtLeast(draft, "ready-for-adoption")) {
      if (!draft.recoveryCopyStored || draft.recoveryRoot !== null || recoveryPackage !== null) {
        throw activationError("activation-state-invalid");
      }
    } else if (draft.recoveryRoot === null) {
      throw activationError("activation-state-invalid");
    }
    if ((draft.stage === "adopted") !== draft.adopted) {
      throw activationError("activation-state-invalid");
    }
    return deepFreeze(jsonClone(draft));
  }

  function validateStrandedClassifierFactory(input) {
    const config = exactObject(input, ["securityContract", "crypto"], "activation-classifier-invalid");
    requireMethods(config.securityContract, [
      "buildRecoveryPackage", "validateOpaqueEncryptedRecord", "validateOpaqueMasterKeyEnvelopeRecord",
    ], "activation-classifier-invalid");
    requireMethods(config.crypto, ["validateContentContext", "validateContentRecord"], "activation-classifier-invalid");
    return config;
  }

  function isExactStrandedDraft(draft, expected) {
    return isObject(expected) && Object.keys(expected).length === 2
      && Object.prototype.hasOwnProperty.call(expected, "syncedPocketId")
      && Object.prototype.hasOwnProperty.call(expected, "deviceId")
      && identifier(expected.syncedPocketId, "activation-state-invalid") === draft.syncedPocketId
      && identifier(expected.deviceId, "activation-state-invalid") === draft.deviceId
      && draft.stage === "device-staged" && draft.pendingOperation === "account-registration"
      && POLICY.allowedSourceOwners.includes(draft.sourceOwnerKind) && draft.sourceSaved === true
      && draft.recoveryCopyStored === false && draft.adopted === false
      && draft.confirmedRemoteRevision === 0 && draft.keySetVersion === 0
      && draft.recoveryVersion === 0 && draft.account === null
      && draft.registrationContinuation === null && draft.accountLocator === null
      && draft.prfStatus === "pending" && draft.prfEnvelope === null;
  }

  function createStrandedActivationClassifier(input) {
    const config = validateStrandedClassifierFactory(input);
    function classify(draft, expected) {
      try { return isExactStrandedDraft(validateDraft(draft, config), expected) ? "exact-stranded" : "other-valid"; }
      catch (_error) { return "invalid"; }
    }
    return Object.freeze({ classify });
  }

  function validateDestination(result) {
    if (!result || result.ok !== true || !("destination" in result)) return null;
    return result.destination;
  }

  function successWrite(result) {
    return result === true || (result && result.ok === true);
  }

  function remoteAttemptKind(draft, operation) {
    return draft.pendingOperation === operation ? "idempotent-retry" : "new-change";
  }

  function envelopeInput(context, record, metadata) {
    return deepFreeze({
      envelopeId: context.envelopeId,
      envelopeKind: context.envelopeKind,
      envelopeVersion: context.envelopeVersion,
      deviceId: context.envelopeKind === "device" ? metadata.deviceId : null,
      credentialId: context.envelopeKind === "passkey-prf" ? metadata.credentialId : null,
      kdf: metadata.kdf,
      kdfSalt: metadata.kdfSalt ?? null,
      derivationVersion: metadata.derivationVersion ?? null,
      encryptedEnvelope: record,
    });
  }

  function cloneRecord(record, changes) {
    return {
      kind: record.kind,
      schemaVersion: record.schemaVersion,
      storeRevision: record.storeRevision,
      syncedPocketId: record.syncedPocketId,
      deviceId: record.deviceId,
      deviceWrappingKey: record.deviceWrappingKey,
      deviceEnvelope: record.deviceEnvelope,
      content: record.content,
      remote: changes?.remote || record.remote,
      usage: changes?.usage || record.usage,
      activationDraft: record.activationDraft,
      recoveryDraft: record.recoveryDraft,
      additionalDeviceDraft: record.additionalDeviceDraft,
    };
  }

  function createActivationOrchestrator(configuration) {
    const config = validateFactory(configuration);
    const deviceFormat = config.deviceStore.FORMAT || global.PocketSyncDeviceStore?.FORMAT;
    if (!deviceFormat
        || deviceFormat.recordKind !== "pocket.sync.device-state"
        || !Number.isSafeInteger(deviceFormat.recordSchemaVersion)
        || deviceFormat.recordSchemaVersion < 1) {
      throw activationError("activation-device-store-invalid");
    }

    function createExecution(dependencies) {
      return {
        dependencies,
        sourceSession: null,
        currentGuard: null,
        currentFailureCode: "source-session-changed",
        draftContract: (input) => validateDraft(input, config),
        destination: null,
        record: null,
        draft: null,
      };
    }

    function bindSourceCurrentGuard(execution, sourceSession) {
      execution.sourceSession = sourceSession;
      execution.currentFailureCode = "source-session-changed";
      execution.currentGuard = () => execution.dependencies.isSourceSessionCurrent(sourceSession);
      return execution;
    }

    function bindOwnerlessCurrentGuard(execution) {
      execution.currentFailureCode = "ownerless-target-stale";
      execution.currentGuard = () => {
        const target = execution.dependencies.captureTarget();
        return isObject(target)
          && target.ownerKind === "none"
          && execution.dependencies.isTargetReplaceable(target) === true;
      };
      return execution;
    }

    async function ensureCurrent(execution) {
      let current;
      try {
        current = typeof execution.currentGuard === "function"
          ? execution.currentGuard()
          : false;
      } catch (_error) { current = false; }
      if (current !== true) throw activationError(execution.currentFailureCode);
    }

    async function checked(execution, promise) {
      const value = await promise;
      await ensureCurrent(execution);
      return value;
    }

    async function reserveDeviceWrappingKeyUsage(execution, increment) {
      const current = execution.record;
      if (!current) throw activationError("activation-state-invalid");
      const reserved = await checked(execution, config.deviceStore.reservePocketEncryptionUsage(
        current.syncedPocketId,
        current.storeRevision,
        current.usage,
        { masterKeyContentEncryptions: 0, deviceWrappingKeyEncryptions: increment }
      ));
      execution.record = reserved;
      return reserved;
    }

    async function persistDraft(execution, nextDraftInput, changes) {
      const current = execution.record;
      const nextRevision = current ? current.storeRevision + 1 : 1;
      const nextDraft = execution.draftContract(Object.assign({}, nextDraftInput, {
        updatedAt: validateTimestamp(config.now),
      }));
      const draftContext = {
        syncedPocketId: nextDraft.syncedPocketId,
        revision: nextRevision,
        contentType: config.crypto.FORMAT.contentType,
      };
      const deviceKey = current ? current.deviceWrappingKey : execution.deviceWrappingKey;
      if (current) await reserveDeviceWrappingKeyUsage(execution, 1);
      const reserved = execution.record;
      const encryptedDraft = await checked(
        execution,
        config.crypto.sealContent(nextDraft, deviceKey, draftContext)
      );
      const usage = changes?.usage
        ? Object.assign({}, reserved ? reserved.usage : execution.initialUsage, {
          masterKeyGeneration: changes.usage.masterKeyGeneration,
          masterKeyContentEncryptions: changes.usage.masterKeyContentEncryptions,
          masterKeyContentEncryptionLimit: changes.usage.masterKeyContentEncryptionLimit,
        })
        : (reserved ? reserved.usage : execution.initialUsage);
      let nextRecord;
      if (current) {
        nextRecord = cloneRecord(reserved, { remote: changes?.remote, usage });
        nextRecord.storeRevision = nextRevision;
      } else {
        nextRecord = execution.initialRecord;
      }
      nextRecord.activationDraft = { context: draftContext, record: encryptedDraft };
      nextRecord.usage = usage;
      nextRecord.schemaVersion = deviceFormat.recordSchemaVersion;
      const stored = current
        ? await checked(execution, config.deviceStore.replacePocket(
          nextDraft.syncedPocketId,
          reserved.storeRevision,
          nextRecord
        ))
        : await checked(execution, config.deviceStore.createPocket(nextRecord));
      execution.record = stored;
      execution.draft = nextDraft;
      return nextDraft;
    }

    async function persistAdoptedDraft(execution) {
      const current = execution.record;
      if (!current || execution.draft.stage !== "ready-for-adoption"
          || execution.draft.adopted !== false) {
        throw activationError("activation-state-invalid");
      }
      let adoptedDraft;
      if (execution.draft.schemaVersion === 2
          && execution.draft.activationMode === "ownerless-first-create") {
        const ownerless = global.PocketSyncOwnerlessActivationDraft;
        if (!isObject(ownerless) || typeof ownerless.buildAdopted !== "function") {
          throw activationError("ownerless-activation-state-invalid");
        }
        try {
          adoptedDraft = ownerless.buildAdopted(
            { draft: execution.draft },
            ownerlessContractConfig()
          );
        } catch (_error) {
          throw activationError("ownerless-activation-state-invalid");
        }
      } else {
        adoptedDraft = Object.assign({}, jsonClone(execution.draft), {
          stage: "adopted",
          adopted: true,
        });
      }
      const nextRevision = current.storeRevision + 1;
      const nextDraft = execution.draftContract(Object.assign({}, jsonClone(adoptedDraft), {
        updatedAt: validateTimestamp(config.now),
      }));
      const draftContext = {
        syncedPocketId: nextDraft.syncedPocketId,
        revision: nextRevision,
        contentType: config.crypto.FORMAT.contentType,
      };
      const reserved = await config.deviceStore.reservePocketEncryptionUsage(
        current.syncedPocketId, current.storeRevision, current.usage,
        { masterKeyContentEncryptions: 0, deviceWrappingKeyEncryptions: 1 }
      );
      execution.record = reserved;
      const encryptedDraft = await config.crypto.sealContent(
        nextDraft,
        reserved.deviceWrappingKey,
        draftContext
      );
      const usage = reserved.usage;
      const nextRecord = cloneRecord(reserved, { usage });
      nextRecord.storeRevision = nextRevision;
      nextRecord.activationDraft = { context: draftContext, record: encryptedDraft };
      nextRecord.usage = usage;
      nextRecord.schemaVersion = deviceFormat.recordSchemaVersion;
      const stored = await config.deviceStore.replacePocket(
        nextDraft.syncedPocketId,
        reserved.storeRevision,
        nextRecord
      );
      execution.record = stored;
      execution.draft = nextDraft;
      return nextDraft;
    }

    function changedDraft(draft, changes) {
      return Object.assign({}, jsonClone(draft), changes);
    }

    async function buildPasskeyPrfEnvelope(execution, credentialIdInput, prf) {
      const credentialId = identifier(credentialIdInput, "activation-state-invalid");
      if (!isObject(prf) || !["available", "unavailable"].includes(prf.status)) {
        throw activationError("activation-state-invalid");
      }
      if (prf.status === "unavailable") {
        if (Object.prototype.hasOwnProperty.call(prf, "outputBytes")) {
          throw activationError("activation-state-invalid");
        }
        return Object.freeze({ prfEnvelope: null, prfStatus: "skipped" });
      }
      const output = prf.outputBytes;
      if (!(output instanceof Uint8Array) || output.byteLength !== 32) {
        throw activationError("activation-state-invalid");
      }
      const context = {
        syncedPocketId: execution.draft.syncedPocketId,
        envelopeId: execution.draft.ids.prfEnvelopeId,
        envelopeKind: "passkey-prf",
        envelopeVersion: 1,
      };
      const derived = await checked(
        execution,
        config.crypto.createDerivedWrappingKey(output, context)
      );
      const bundle = await checked(
        execution,
        config.crypto.openMasterKeyBundle(
          execution.record.deviceEnvelope.record,
          execution.record.deviceWrappingKey,
          execution.record.deviceEnvelope.context,
          [{ context, wrappingKey: derived.key }]
        )
      );
      return Object.freeze({
        prfEnvelope: envelopeInput(context, bundle.envelopes[0].record, {
          credentialId,
          kdf: derived.kdf,
          kdfSalt: derived.kdfSalt,
          derivationVersion: derived.derivationVersion,
        }),
        prfStatus: "available",
      });
    }

    async function preparePrfEnvelope(execution, credentialReady) {
      const continuation = jsonClone(credentialReady.continuation);
      const output = credentialReady.prf?.outputBytes;
      try {
        const prepared = await buildPasskeyPrfEnvelope(
          execution,
          continuation.credential.id,
          credentialReady.prf
        );
        await persistDraft(execution, changedDraft(execution.draft, {
          registrationContinuation: continuation,
          prfEnvelope: prepared.prfEnvelope,
          prfStatus: prepared.prfStatus,
          pendingOperation: "account-registration-finish",
        }));
      } finally {
        if (output instanceof Uint8Array) output.fill(0);
      }
    }

    function accountState(result) {
      if (!result || result.ok !== true || result.accountAuthenticated !== true
          || result.contentUnlocked !== false) throw activationError("account-registration-failed");
      return {
        accountId: identifier(result.accountId, "account-registration-failed"),
        credentialId: identifier(result.credentialId, "account-registration-failed"),
        credentialVersion: result.credentialVersion,
        accountPolicyVersion: result.accountPolicyVersion,
        prfEvaluationInput: result.prf?.evaluationInput,
      };
    }

    async function completeAccount(execution) {
      if (stageAtLeast(execution.draft, "account-registered")) return null;
      let result;
      try {
        if (execution.draft.registrationContinuation) {
          result = await checked(
            execution,
            config.accountClient.finishRegistration(execution.draft.registrationContinuation)
          );
        } else {
          if (execution.draft.pendingOperation !== "account-registration") {
            await persistDraft(execution, changedDraft(execution.draft, {
              pendingOperation: "account-registration",
            }));
          }
          result = await checked(execution, config.accountClient.registerPasskey({
            apiVersion: 1,
            operationId: execution.draft.ids.registrationOperationId,
            accountIntent: "create-or-add-credential",
            deviceId: execution.draft.deviceId,
          }, (ready) => preparePrfEnvelope(execution, ready)));
        }
      } catch (error) {
        if (error?.code === "source-session-changed") throw error;
        return safeFailure("account-registration-failed", {
          activationId: execution.draft.activationId,
          locallyDurable: true,
          resumable: execution.draft.registrationContinuation !== null,
        });
      }
      const account = accountState(result);
      if (execution.draft.registrationContinuation
          && account.prfEvaluationInput !== execution.draft.registrationContinuation.prfEvaluationInput) {
        throw activationError("activation-state-invalid");
      }
      await persistDraft(execution, changedDraft(execution.draft, {
        account,
        stage: "account-registered",
        pendingOperation: null,
      }));
      return null;
    }

    function ownerlessContractConfig() {
      return {
        securityContract: config.securityContract,
        crypto: config.crypto,
      };
    }

    function validateExistingOwnerlessAccountReady(input) {
      const ready = exactObject(input, [
        "accountPath", "accountId", "credentialId", "credentialVersion",
        "accountPolicyVersion", "prf",
      ], "ownerless-account-ready-failed");
      if (ready.accountPath !== "existing-unbound"
          || !Number.isSafeInteger(ready.credentialVersion) || ready.credentialVersion < 1
          || !Number.isSafeInteger(ready.accountPolicyVersion) || ready.accountPolicyVersion < 1) {
        throw activationError("ownerless-account-ready-failed");
      }
      identifier(ready.accountId, "ownerless-account-ready-failed");
      identifier(ready.credentialId, "ownerless-account-ready-failed");
      if (!isObject(ready.prf)
          || !["available", "unavailable"].includes(ready.prf.status)
          || byteLength(ready.prf.evaluationInput) !== 32) {
        throw activationError("ownerless-account-ready-failed");
      }
      if (ready.prf.status === "available") {
        exactObject(ready.prf, [
          "status", "evaluationInput", "outputBytes",
        ], "ownerless-account-ready-failed");
        if (!(ready.prf.outputBytes instanceof Uint8Array)
            || ready.prf.outputBytes.byteLength !== 32) {
          throw activationError("ownerless-account-ready-failed");
        }
      } else {
        exactObject(ready.prf, [
          "status", "evaluationInput",
        ], "ownerless-account-ready-failed");
      }
      return ready;
    }

    function ownerlessAccountIdentity(input, code = "ownerless-account-ready-failed") {
      if (!isObject(input)
          || !Number.isSafeInteger(input.credentialVersion) || input.credentialVersion < 1
          || !Number.isSafeInteger(input.accountPolicyVersion) || input.accountPolicyVersion < 1
          || byteLength(input.prfEvaluationInput) !== 32) {
        throw activationError(code);
      }
      return {
        accountId: identifier(input.accountId, code),
        credentialId: identifier(input.credentialId, code),
        credentialVersion: input.credentialVersion,
        accountPolicyVersion: input.accountPolicyVersion,
        prfEvaluationInput: input.prfEvaluationInput,
      };
    }

    async function prepareOwnerlessNewAccountCredential(execution, ownerless, credentialReady) {
      if (!isObject(credentialReady) || !isObject(credentialReady.continuation)
          || !isObject(credentialReady.prf)
          || credentialReady.prf.evaluationInput
            !== credentialReady.continuation.prfEvaluationInput
          || byteLength(credentialReady.prf.evaluationInput) !== 32) {
        throw activationError("ownerless-account-ready-failed");
      }
      const continuation = jsonClone(credentialReady.continuation);
      const output = credentialReady.prf.outputBytes;
      try {
        const prepared = await buildPasskeyPrfEnvelope(
          execution,
          continuation.credential?.id,
          credentialReady.prf
        );
        const nextDraft = ownerless.buildRegistrationPending({
          draft: execution.draft,
          registrationContinuation: continuation,
          prfEnvelope: prepared.prfEnvelope,
          prfStatus: prepared.prfStatus,
        }, ownerlessContractConfig());
        await persistDraft(execution, nextDraft);
      } finally {
        if (output instanceof Uint8Array) output.fill(0);
      }
    }

    async function completeExistingOwnerlessAccount(execution, ownerless) {
      let callbackCalls = 0;
      let prepared = null;
      try {
        await checked(execution, execution.dependencies.withExistingAccountReady(async (input) => {
          callbackCalls += 1;
          if (callbackCalls !== 1) throw activationError("ownerless-account-ready-failed");
          await ensureCurrent(execution);
          const ready = validateExistingOwnerlessAccountReady(input);
          const prf = await buildPasskeyPrfEnvelope(
            execution,
            ready.credentialId,
            ready.prf
          );
          await ensureCurrent(execution);
          prepared = {
            account: ownerlessAccountIdentity({
              accountId: ready.accountId,
              credentialId: ready.credentialId,
              credentialVersion: ready.credentialVersion,
              accountPolicyVersion: ready.accountPolicyVersion,
              prfEvaluationInput: ready.prf.evaluationInput,
            }),
            prfEnvelope: prf.prfEnvelope,
            prfStatus: prf.prfStatus,
          };
        }));
      } catch (error) {
        if (error?.code === "ownerless-target-stale") throw error;
        return ownerlessFailure("ownerless-account-ready-failed", {
          activationId: execution.draft.activationId,
          locallyDurable: true,
        });
      }
      if (callbackCalls !== 1 || prepared === null) {
        return ownerlessFailure("ownerless-account-ready-failed", {
          activationId: execution.draft.activationId,
          locallyDurable: true,
        });
      }
      const nextDraft = ownerless.buildAccountReady({
        draft: execution.draft,
        account: prepared.account,
        prfEnvelope: prepared.prfEnvelope,
        prfStatus: prepared.prfStatus,
      }, ownerlessContractConfig());
      await persistDraft(execution, nextDraft);
      return ownerlessAccountReadyResult(execution.draft);
    }

    async function completeNewOwnerlessAccount(execution, ownerless) {
      let result;
      try {
        if (execution.draft.registrationContinuation !== null) {
          result = await checked(
            execution,
            config.accountClient.finishRegistration(execution.draft.registrationContinuation)
          );
        } else {
          if (execution.draft.pendingOperation !== "account-registration") {
            const started = ownerless.buildRegistrationStarted({
              draft: execution.draft,
            }, ownerlessContractConfig());
            await persistDraft(execution, started);
          }
          result = await checked(execution, config.accountClient.registerPasskey({
            apiVersion: 1,
            operationId: execution.draft.ids.registrationOperationId,
            accountIntent: "create-new-account",
            deviceId: execution.draft.deviceId,
          }, (ready) => prepareOwnerlessNewAccountCredential(execution, ownerless, ready)));
        }
      } catch (error) {
        if (error?.code === "ownerless-target-stale") throw error;
        return ownerlessFailure("ownerless-account-ready-failed", {
          activationId: execution.draft.activationId,
          locallyDurable: true,
          resumable: execution.draft.registrationContinuation !== null,
        });
      }

      if (execution.draft.registrationContinuation === null
          || execution.draft.pendingOperation !== "account-registration-finish") {
        return ownerlessFailure("ownerless-account-ready-failed", {
          activationId: execution.draft.activationId,
          locallyDurable: true,
          resumable: false,
        });
      }
      let account;
      try {
        const state = accountState(result);
        account = ownerlessAccountIdentity(state);
        if (account.prfEvaluationInput !== execution.draft.registrationContinuation.prfEvaluationInput
            || account.credentialId !== execution.draft.registrationContinuation.credential.id) {
          throw activationError("ownerless-account-ready-failed");
        }
      } catch (_error) {
        return ownerlessFailure("ownerless-account-ready-failed", {
          activationId: execution.draft.activationId,
          locallyDurable: true,
          resumable: true,
        });
      }

      const nextDraft = ownerless.buildAccountReady({
        draft: execution.draft,
        account,
        prfEnvelope: execution.draft.prfEnvelope,
        prfStatus: execution.draft.prfStatus,
      }, ownerlessContractConfig());
      await persistDraft(execution, nextDraft);
      return ownerlessAccountReadyResult(execution.draft);
    }

    function ownerlessContentTransitionOwner(execution) {
      if (execution.draft?.schemaVersion !== 2
          || execution.draft?.activationMode !== "ownerless-first-create") return null;
      const ownerless = global.PocketSyncOwnerlessActivationDraft;
      if (!isObject(ownerless)
          || typeof ownerless.buildContentUploadPending !== "function"
          || typeof ownerless.buildContentConflict !== "function"
          || typeof ownerless.buildContentCommitted !== "function") {
        throw activationError("ownerless-activation-state-invalid");
      }
      return ownerless;
    }

    function contentUploadPendingDraft(execution) {
      const ownerless = ownerlessContentTransitionOwner(execution);
      return ownerless
        ? ownerless.buildContentUploadPending(
          { draft: execution.draft },
          ownerlessContractConfig()
        )
        : changedDraft(execution.draft, { pendingOperation: "content-upload" });
    }

    function contentConflictDraft(execution) {
      const ownerless = ownerlessContentTransitionOwner(execution);
      return ownerless
        ? ownerless.buildContentConflict(
          { draft: execution.draft },
          ownerlessContractConfig()
        )
        : changedDraft(execution.draft, { pendingOperation: "content-conflict" });
    }

    function contentCommittedDraft(execution) {
      const ownerless = ownerlessContentTransitionOwner(execution);
      return ownerless
        ? ownerless.buildContentCommitted(
          { draft: execution.draft },
          ownerlessContractConfig()
        )
        : changedDraft(execution.draft, {
          stage: "content-committed",
          confirmedRemoteRevision: 1,
          pendingOperation: null,
        });
    }

    function contentFailure(execution, reason, extra) {
      return ownerlessContentTransitionOwner(execution)
        ? ownerlessFailure(reason, extra)
        : safeFailure(reason, extra);
    }

    // A new account alone does not establish an empty document. Authenticate
    // the exact staged ciphertext that will be sent, including on resume.
    // This client-side source marker is not a grant of service authority.
    async function authenticatedEmptyOwnerlessSource(execution) {
      if (execution.draft.schemaVersion !== 2
          || execution.draft.activationMode !== "ownerless-first-create"
          || execution.draft.accountPath !== "new-account"
          || typeof config.contentService.conditionalUploadNewEmptyOwnerless !== "function") return false;
      const device = execution.record;
      const content = execution.draft.content;
      const bundle = await checked(execution, config.crypto.openMasterKeyBundle(
        device.deviceEnvelope.record, device.deviceWrappingKey, device.deviceEnvelope.context, []
      ));
      const payload = await checked(execution, config.crypto.openContent(
        content.record, bundle.masterKey, content.context
      ));
      try {
        exactObject(payload, ["schema", "exportedAt", "writtenAt", "mainThoughtTree", "mainThoughtTreeTombstones", "data"],
          "ownerless-activation-state-invalid");
        exactObject(payload.data, ["mainThoughtTree", "mainThoughtTreeTombstones"], "ownerless-activation-state-invalid");
        const empty = value => Array.isArray(value) && value.length === 0;
        return payload.schema === "portal.export.v1" && canonicalTime(payload.writtenAt)
          && payload.exportedAt === payload.writtenAt
          && empty(payload.mainThoughtTree) && empty(payload.mainThoughtTreeTombstones)
          && empty(payload.data.mainThoughtTree) && empty(payload.data.mainThoughtTreeTombstones);
      } catch (_error) { return false; }
    }

    async function commitContent(execution) {
      if (stageAtLeast(execution.draft, "content-committed")) return null;
      if (execution.draft.pendingOperation === "content-conflict") {
        return contentFailure(execution, "initial-remote-conflict", {
          activationId: execution.draft.activationId, locallyDurable: true,
          remotelyCommitted: false, conflict: true, resumable: false,
        });
      }
      const attemptKind = remoteAttemptKind(execution.draft, "content-upload");
      if (execution.draft.pendingOperation !== "content-upload" || attemptKind === "idempotent-retry") {
        const pending = Object.assign({}, execution.record.remote.pending, { attemptKind });
        await persistDraft(execution, contentUploadPendingDraft(execution), {
          remote: Object.assign({}, execution.record.remote, { pending, conflict: null }),
        });
      }
      let response;
      try {
        const newEmpty = await authenticatedEmptyOwnerlessSource(execution);
        const upload = newEmpty
          ? config.contentService.conditionalUploadNewEmptyOwnerless : config.contentService.conditionalUpload;
        response = await checked(execution, upload.call(config.contentService, {
          apiVersion: 1,
          syncedPocketId: execution.draft.syncedPocketId,
          expectedRevision: 0,
          operationId: execution.draft.ids.contentOperationId,
          logicalChangeId: execution.draft.ids.contentLogicalChangeId,
          attemptKind,
          encryptedRecord: execution.draft.content.record,
        }));
      } catch (error) {
        if (error?.code === execution.currentFailureCode) throw error;
        return contentFailure(execution, "initial-remote-unavailable", {
          activationId: execution.draft.activationId, locallyDurable: true,
          remotelyCommitted: false, resumable: true,
        });
      }
      if (response.conflict === true) {
        const remote = Object.assign({}, execution.record.remote, {
          conflict: {
            actualRevision: response.actualRevision,
            operationId: execution.draft.ids.contentOperationId,
          },
        });
        await persistDraft(execution, contentConflictDraft(execution), { remote });
        return contentFailure(execution, "initial-remote-conflict", {
          activationId: execution.draft.activationId, locallyDurable: true,
          remotelyCommitted: false, conflict: true, resumable: false,
        });
      }
      if (response.status !== "committed" || response.revision !== 1) {
        throw activationError("activation-state-invalid");
      }
      await persistDraft(execution, contentCommittedDraft(execution), {
        remote: { confirmedRevision: 1, pending: null, conflict: null },
      });
      return null;
    }

    function ownerlessEnvelopeTransitionOwner(execution) {
      if (execution.draft?.schemaVersion !== 2
          || execution.draft?.activationMode !== "ownerless-first-create") return null;
      const ownerless = global.PocketSyncOwnerlessActivationDraft;
      if (!isObject(ownerless)
          || typeof ownerless.buildDeviceEnvelopePending !== "function"
          || typeof ownerless.buildDeviceEnvelopeConflict !== "function"
          || typeof ownerless.buildDeviceEnvelopeCommitted !== "function"
          || typeof ownerless.buildPrfEnvelopePending !== "function"
          || typeof ownerless.buildPrfEnvelopeConflict !== "function"
          || typeof ownerless.buildPrfEnvelopeCommitted !== "function"
          || typeof ownerless.buildPrfEnvelopeSkipped !== "function") {
        throw activationError("ownerless-activation-state-invalid");
      }
      return ownerless;
    }

    function envelopePendingDraft(execution, isDevice, operation) {
      const ownerless = ownerlessEnvelopeTransitionOwner(execution);
      if (!ownerless) return changedDraft(execution.draft, { pendingOperation: operation });
      return isDevice
        ? ownerless.buildDeviceEnvelopePending(
          { draft: execution.draft },
          ownerlessContractConfig()
        )
        : ownerless.buildPrfEnvelopePending(
          { draft: execution.draft },
          ownerlessContractConfig()
        );
    }

    function envelopeConflictDraft(execution, isDevice, conflictOperation) {
      const ownerless = ownerlessEnvelopeTransitionOwner(execution);
      if (!ownerless) {
        return changedDraft(execution.draft, { pendingOperation: conflictOperation });
      }
      return isDevice
        ? ownerless.buildDeviceEnvelopeConflict(
          { draft: execution.draft },
          ownerlessContractConfig()
        )
        : ownerless.buildPrfEnvelopeConflict(
          { draft: execution.draft },
          ownerlessContractConfig()
        );
    }

    function envelopeCommittedDraft(execution, isDevice, committedStage, keySetVersion) {
      const ownerless = ownerlessEnvelopeTransitionOwner(execution);
      if (!ownerless) {
        return changedDraft(execution.draft, {
          stage: committedStage,
          keySetVersion,
          pendingOperation: null,
        });
      }
      return isDevice
        ? ownerless.buildDeviceEnvelopeCommitted(
          { draft: execution.draft, keySetVersion },
          ownerlessContractConfig()
        )
        : ownerless.buildPrfEnvelopeCommitted(
          { draft: execution.draft, keySetVersion },
          ownerlessContractConfig()
        );
    }

    function envelopeFailure(execution, _isDevice, reason, extra) {
      return ownerlessEnvelopeTransitionOwner(execution)
        ? ownerlessFailure(reason, extra)
        : safeFailure(reason, extra);
    }

    async function addEnvelope(execution, kind) {
      const isDevice = kind === "device";
      const operation = isDevice ? "device-envelope" : "prf-envelope";
      const conflictOperation = `${operation}-conflict`;
      const committedStage = isDevice ? "device-envelope-committed" : "prf-envelope-committed";
      if (stageAtLeast(execution.draft, committedStage)) return null;
      if (execution.draft.pendingOperation === conflictOperation) {
        return envelopeFailure(execution, isDevice, `${operation}-failed`, {
          activationId: execution.draft.activationId, locallyDurable: true,
          remotelyCommitted: true, conflict: true, resumable: false,
        });
      }
      const attemptKind = remoteAttemptKind(execution.draft, operation);
      if (execution.draft.pendingOperation !== operation || attemptKind === "idempotent-retry") {
        await persistDraft(execution, envelopePendingDraft(execution, isDevice, operation));
      }
      const ids = execution.draft.ids;
      const envelope = isDevice ? execution.draft.deviceEnvelope : execution.draft.prfEnvelope;
      let response;
      try {
        response = await checked(execution, config.envelopeService.addEnvelope({
          apiVersion: 1,
          operationId: isDevice ? ids.deviceEnvelopeOperationId : ids.prfEnvelopeOperationId,
          logicalChangeId: isDevice
            ? ids.deviceEnvelopeLogicalChangeId : ids.prfEnvelopeLogicalChangeId,
          attemptKind,
          syncedPocketId: execution.draft.syncedPocketId,
          expectedKeySetVersion: execution.draft.keySetVersion,
          envelope,
        }));
      } catch (error) {
        if (error?.code === execution.currentFailureCode) throw error;
        return envelopeFailure(execution, isDevice, `${operation}-failed`, {
          activationId: execution.draft.activationId, locallyDurable: true,
          remotelyCommitted: true, resumable: true,
        });
      }
      if (response.conflict === true) {
        await persistDraft(
          execution,
          envelopeConflictDraft(execution, isDevice, conflictOperation)
        );
        return envelopeFailure(execution, isDevice, `${operation}-failed`, {
          activationId: execution.draft.activationId, locallyDurable: true,
          remotelyCommitted: true, conflict: true, resumable: false,
        });
      }
      if (response.status !== "committed"
          || response.keySetVersion !== execution.draft.keySetVersion + 1) {
        throw activationError("activation-state-invalid");
      }
      if (isDevice && (response.masterKeyGeneration !== 1
          || response.masterKeyContentEncryptionLimit !== 2 ** 20)) {
        throw activationError("activation-state-invalid");
      }
      await persistDraft(
        execution,
        envelopeCommittedDraft(
          execution,
          isDevice,
          committedStage,
          response.keySetVersion
        ),
        isDevice ? { usage: Object.assign({}, execution.record.usage, {
          masterKeyGeneration: response.masterKeyGeneration,
          masterKeyContentEncryptionLimit: response.masterKeyContentEncryptionLimit,
        }) } : undefined
      );
      return null;
    }

    function ownerlessRecoveryTransitionOwner(execution) {
      if (execution.draft?.schemaVersion !== 2
          || execution.draft?.activationMode !== "ownerless-first-create") return null;
      const ownerless = global.PocketSyncOwnerlessActivationDraft;
      if (!isObject(ownerless)
          || typeof ownerless.buildRecoveryInitialisationPending !== "function"
          || typeof ownerless.buildRecoveryConflict !== "function"
          || typeof ownerless.buildRecoveryInitialised !== "function"
          || typeof ownerless.buildRecoveryCopyPending !== "function") {
        throw activationError("ownerless-activation-state-invalid");
      }
      return ownerless;
    }

    function recoveryPendingDraft(execution) {
      const ownerless = ownerlessRecoveryTransitionOwner(execution);
      return ownerless
        ? ownerless.buildRecoveryInitialisationPending(
          { draft: execution.draft },
          ownerlessContractConfig()
        )
        : changedDraft(execution.draft, { pendingOperation: "recovery-initialisation" });
    }

    function recoveryConflictDraft(execution) {
      const ownerless = ownerlessRecoveryTransitionOwner(execution);
      return ownerless
        ? ownerless.buildRecoveryConflict(
          { draft: execution.draft },
          ownerlessContractConfig()
        )
        : changedDraft(execution.draft, { pendingOperation: "recovery-conflict" });
    }

    function recoveryInitialisedDraft(execution, keySetVersion, accountLocator) {
      const ownerless = ownerlessRecoveryTransitionOwner(execution);
      return ownerless
        ? ownerless.buildRecoveryInitialised(
          { draft: execution.draft, keySetVersion, accountLocator },
          ownerlessContractConfig()
        )
        : changedDraft(execution.draft, {
          stage: "recovery-initialised",
          keySetVersion,
          recoveryVersion: 1,
          accountLocator,
          pendingOperation: null,
        });
    }

    function recoveryFailure(execution, reason, extra) {
      return ownerlessRecoveryTransitionOwner(execution)
        ? ownerlessFailure(reason, extra)
        : safeFailure(reason, extra);
    }

    async function initialiseRecovery(execution) {
      if (stageAtLeast(execution.draft, "recovery-initialised")) return null;
      if (execution.draft.pendingOperation === "recovery-conflict") {
        return recoveryFailure(execution, "recovery-initialisation-failed", {
          activationId: execution.draft.activationId, locallyDurable: true,
          remotelyCommitted: true, conflict: true, resumable: false,
        });
      }
      const attemptKind = remoteAttemptKind(execution.draft, "recovery-initialisation");
      if (execution.draft.pendingOperation !== "recovery-initialisation"
          || attemptKind === "idempotent-retry") {
        await persistDraft(execution, recoveryPendingDraft(execution));
      }
      let response;
      try {
        response = await checked(execution, config.recoveryService.initialiseRecovery({
          apiVersion: 1,
          operationId: execution.draft.ids.recoveryOperationId,
          logicalChangeId: execution.draft.ids.recoveryLogicalChangeId,
          attemptKind,
          syncedPocketId: execution.draft.syncedPocketId,
          expectedKeySetVersion: execution.draft.keySetVersion,
          recoveryVerifier: execution.draft.recoveryVerifier,
          recoveryEnvelope: execution.draft.recoveryEnvelope,
        }));
      } catch (error) {
        if (error?.code === execution.currentFailureCode) throw error;
        return recoveryFailure(execution, "recovery-initialisation-failed", {
          activationId: execution.draft.activationId, locallyDurable: true,
          remotelyCommitted: true, resumable: true,
        });
      }
      if (response.conflict === true) {
        await persistDraft(execution, recoveryConflictDraft(execution));
        return recoveryFailure(execution, "recovery-initialisation-failed", {
          activationId: execution.draft.activationId, locallyDurable: true,
          remotelyCommitted: true, conflict: true, resumable: false,
        });
      }
      if (response.status !== "committed"
          || response.recoveryVersion !== 1
          || response.recoveryCopyRequired !== true
          || response.keySetVersion !== execution.draft.keySetVersion + 1) {
        throw activationError("activation-state-invalid");
      }
      const accountLocator = identifier(response.accountLocator, "activation-state-invalid");
      await persistDraft(
        execution,
        recoveryInitialisedDraft(execution, response.keySetVersion, accountLocator)
      );
      return null;
    }

    function ownerlessRecoveryCopyTransitionOwner(execution) {
      if (execution.draft?.schemaVersion !== 2
          || execution.draft?.activationMode !== "ownerless-first-create") return null;
      const ownerless = global.PocketSyncOwnerlessActivationDraft;
      if (!isObject(ownerless)
          || typeof ownerless.buildRecoveryCopyPending !== "function"
          || typeof ownerless.buildReadyForAdoption !== "function") {
        throw activationError("ownerless-activation-state-invalid");
      }
      return ownerless;
    }

    function recoveryCopyPreparationFailure(execution) {
      const extra = {
        activationId: execution.draft.activationId,
        locallyDurable: true,
        remotelyCommitted: true,
        resumable: true,
        recoveryCopyRequired: true,
      };
      return ownerlessRecoveryCopyTransitionOwner(execution)
        ? ownerlessFailure("ownerless-recovery-copy-preparation-failed", extra)
        : safeFailure("recovery-copy-write-failed", extra);
    }

    async function preparePackage(execution) {
      if (stageAtLeast(execution.draft, "recovery-copy-pending")) return null;
      const rootMaterial = execution.draft.recoveryRoot;
      let built;
      try {
        built = await checked(execution, execution.dependencies.buildRecoveryPackage({
          packageVersion: 2,
          accountLocator: execution.draft.accountLocator,
          syncedPocketId: execution.draft.syncedPocketId,
          rootMaterial,
          rootBits: 256,
          recoveryAuthorisation: execution.draft.recoveryAuthorisation,
          instructions: [config.securityContract.RECOVERY_COPY.body],
        }));
      } catch (error) {
        if (error?.code === execution.currentFailureCode) throw error;
        return recoveryCopyPreparationFailure(execution);
      }
      const candidate = built && built.ok === true && built.value ? built.value : built;
      const ownerless = ownerlessRecoveryCopyTransitionOwner(execution);
      if (ownerless) {
        let pendingDraft;
        try {
          pendingDraft = ownerless.buildRecoveryCopyPending(
            { draft: execution.draft, recoveryPackage: candidate },
            ownerlessContractConfig()
          );
        } catch (_error) {
          return recoveryCopyPreparationFailure(execution);
        }
        await persistDraft(execution, pendingDraft);
        return null;
      }
      const recoveryPackage = validateStoredPackage(candidate, config);
      await persistDraft(execution, changedDraft(execution.draft, {
        stage: "recovery-copy-pending",
        recoveryPackage,
      }));
      return null;
    }

    function recoveryCopyWriteFailure(execution) {
      const extra = {
        activationId: execution.draft.activationId,
        locallyDurable: true,
        remotelyCommitted: true,
        resumable: true,
        recoveryCopyRequired: true,
      };
      return ownerlessRecoveryCopyTransitionOwner(execution)
        ? ownerlessFailure("ownerless-recovery-copy-not-stored", extra)
        : safeFailure("recovery-copy-not-stored", extra);
    }

    async function writePackage(execution) {
      if (execution.draft.recoveryCopyStored) return null;
      const ownerless = ownerlessRecoveryCopyTransitionOwner(execution);
      let ownerlessReadyDraft = null;
      if (ownerless) {
        try {
          ownerlessReadyDraft = ownerless.buildReadyForAdoption(
            { draft: execution.draft },
            ownerlessContractConfig()
          );
        } catch (_error) {
          throw activationError("ownerless-activation-state-invalid");
        }
      }
      if (!execution.destination) {
        let prepared;
        try {
          prepared = await checked(
            execution,
            execution.dependencies.prepareRecoveryCopyDestination()
          );
        } catch (error) {
          if (error?.code === execution.currentFailureCode) throw error;
          prepared = null;
        }
        execution.destination = validateDestination(prepared);
      }
      if (!execution.destination) return recoveryCopyWriteFailure(execution);

      let result;
      try {
        result = await checked(execution, execution.dependencies.writeRecoveryCopy({
          destination: execution.destination,
          recoveryPackage: execution.draft.recoveryPackage,
        }));
      } catch (error) {
        if (error?.code === execution.currentFailureCode) throw error;
        result = null;
      }
      if (!successWrite(result)) return recoveryCopyWriteFailure(execution);

      if (ownerless) {
        await persistDraft(execution, ownerlessReadyDraft);
        return null;
      }
      await persistDraft(execution, changedDraft(execution.draft, {
        stage: "ready-for-adoption",
        recoveryCopyStored: true,
        recoveryRoot: null,
        recoveryAuthorisation: null,
        recoveryPackage: null,
        registrationContinuation: null,
        pendingOperation: null,
      }));
      return null;
    }

    async function adopt(execution) {
      const ownerlessMode = execution.draft.schemaVersion === 2
        && execution.draft.activationMode === "ownerless-first-create";
      if (execution.draft.stage === "adopted") {
        return ownerlessMode
          ? ownerlessActivatedResult(execution.draft)
          : successResult(execution.draft);
      }
      if (execution.draft.stage !== "ready-for-adoption") {
        throw activationError(ownerlessMode
          ? "ownerless-activation-state-invalid"
          : "activation-state-invalid");
      }

      let readinessInput;
      let readiness;
      if (ownerlessMode) {
        if (typeof config.securityContract.validateOwnerlessActivationReadiness !== "function") {
          throw activationError("ownerless-activation-state-invalid");
        }
        readinessInput = deepFreeze({
          activationPhase: "pre-adoption",
          targetCurrentOrReplaceable: true,
          canonicalPayloadPreparedLocally: true,
          masterKeyCreatedLocally: true,
          deviceRecordDurable: true,
          accountIdentityAuthenticatedAndPinned: true,
          accountEligibleForFirstCreation: true,
          initialRemoteCommitSucceeded: true,
          recoveryEnvelopeExists: true,
          recoveryCopyStored: true,
          syncedOwnerAdopted: false,
        });
        readiness = config.securityContract.validateOwnerlessActivationReadiness(readinessInput);
      } else {
        readiness = config.securityContract.validateActivationReadiness({
          activationPhase: "pre-adoption",
          sourceSaved: execution.draft.sourceSaved,
          sourceSessionCurrent: true,
          masterKeyCreatedLocally: true,
          deviceRecordDurable: true,
          initialRemoteCommitSucceeded: execution.draft.confirmedRemoteRevision === 1,
          accountCredentialRegistered: execution.draft.account !== null,
          recoveryEnvelopeExists: execution.draft.recoveryVersion === 1,
          recoveryCopyStored: execution.draft.recoveryCopyStored,
          syncedOwnerAdopted: false,
        });
      }
      if (!readiness || readiness.ok !== true || readiness.ready !== true) {
        throw activationError(ownerlessMode
          ? "ownerless-activation-state-invalid"
          : "activation-state-invalid");
      }

      const owner = deepFreeze(Object.assign({
        ownerKind: "synced",
        activationId: execution.draft.activationId,
        syncedPocketId: execution.draft.syncedPocketId,
        deviceId: execution.draft.deviceId,
        confirmedRemoteRevision: 1,
        syncPending: false,
      }, ownerlessMode ? { ownerlessReadiness: readinessInput } : {}));

      // Ownership currentness is checked immediately before the one owner-changing call.
      await ensureCurrent(execution);
      let adopted;
      try { adopted = await execution.dependencies.adoptSyncedOwner(owner); }
      catch (_error) { adopted = null; }
      const accepted = adopted === true || (isObject(adopted)
        && Object.keys(adopted).length === 1 && adopted.ok === true);
      if (!accepted) {
        return ownerlessMode
          ? ownerlessFailure("ownerless-adoption-failed", {
            activationId: execution.draft.activationId,
            adopted: false,
            locallyDurable: true,
            remotelyCommitted: true,
            recoveryCopyStored: true,
            recoveryCopyRequired: false,
            resumable: true,
          })
          : safeFailure("owner-adoption-failed", {
            activationId: execution.draft.activationId, locallyDurable: true,
            remotelyCommitted: true, resumable: true, recoveryCopyRequired: false,
          });
      }

      // Deliberately no currentness check after successful adoption: the old target is retired.
      try {
        await persistAdoptedDraft(execution);
      } catch (_error) {
        return ownerlessMode
          ? ownerlessFailure("ownerless-adoption-finalisation-failed", {
            activationId: execution.draft.activationId,
            adopted: true,
            locallyDurable: true,
            remotelyCommitted: true,
            recoveryCopyStored: true,
            resumable: false,
          })
          : safeFailure("owner-adoption-finalisation-failed", {
            activationId: execution.draft.activationId,
            adopted: true,
            sourceOwnerPreserved: false,
            locallyDurable: true,
            remotelyCommitted: true,
            recoveryCopyStored: true,
            resumable: false,
          });
      }
      return ownerlessMode
        ? ownerlessActivatedResult(execution.draft)
        : successResult(execution.draft, owner);
    }

    function successResult(draft, ownerInput) {
      const owner = ownerInput || deepFreeze({
        ownerKind: "synced",
        activationId: draft.activationId,
        syncedPocketId: draft.syncedPocketId,
        deviceId: draft.deviceId,
        confirmedRemoteRevision: 1,
        syncPending: false,
      });
      return deepFreeze({
        ok: true,
        reason: "activated",
        activationId: draft.activationId,
        adopted: true,
        sourceOwnerPreserved: false,
        locallyDurable: true,
        remotelyCommitted: true,
        recoveryCopyStored: true,
        syncPending: false,
        confirmedRemoteRevision: 1,
        keySetVersion: draft.keySetVersion,
        recoveryVersion: 1,
        owner,
      });
    }

    async function continueActivation(execution) {
      const steps = [
        completeAccount,
        commitContent,
        (value) => addEnvelope(value, "device"),
      ];
      for (const step of steps) {
        const result = await step(execution);
        if (result) return result;
      }
      if (!stageAtLeast(execution.draft, "prf-envelope-committed")) {
        if (execution.draft.prfStatus === "available") {
          const result = await addEnvelope(execution, "passkey-prf");
          if (result) return result;
        } else if (execution.draft.prfStatus === "skipped") {
          await persistDraft(execution, changedDraft(execution.draft, {
            stage: "prf-envelope-skipped",
            pendingOperation: null,
          }));
        } else {
          throw activationError("activation-state-invalid");
        }
      }
      const recovery = await initialiseRecovery(execution);
      if (recovery) return recovery;
      const packaged = await preparePackage(execution);
      if (packaged) return packaged;
      const written = await writePackage(execution);
      if (written) return written;
      return adopt(execution);
    }

    function buildV1InitialDraft(input) {
      return {
        kind: "pocket.sync.activation-draft",
        schemaVersion: 1,
        activationId: input.activationId,
        stage: "device-staged",
        sourceOwnerKind: input.continuity.ownerKind,
        sourceContinuityId: input.continuity.continuityId,
        syncedPocketId: input.options.syncedPocketId,
        deviceId: input.options.deviceId,
        ids: input.ids,
        content: input.content,
        deviceEnvelope: input.deviceEnvelope,
        prfEnvelope: null,
        prfStatus: "pending",
        recoveryEnvelope: input.recoveryEnvelope,
        recoveryVerifier: input.recoveryVerifier,
        recoveryAuthorisation: input.recoveryAuthorisation,
        recoveryRoot: input.recoveryRoot,
        recoveryPackage: null,
        registrationContinuation: null,
        account: null,
        confirmedRemoteRevision: 0,
        keySetVersion: 0,
        recoveryVersion: 0,
        accountLocator: null,
        pendingOperation: null,
        sourceSaved: true,
        recoveryCopyStored: false,
        adopted: false,
        createdAt: input.createdAt,
        updatedAt: input.createdAt,
      };
    }

    async function constructLocalMaterial(execution, input) {
      const activationId = freshId(config);
      const ids = {};
      IDENTIFIER_FIELDS.forEach((field) => { ids[field] = freshId(config); });
      const recoveryRootBytes = freshBytes(config.randomBytes, 32);
      const createdAt = validateTimestamp(config.now);
      try {
        execution.deviceWrappingKey = await checked(
          execution,
          config.crypto.generateDeviceWrappingKey()
        );
        const recoveryContext = {
          syncedPocketId: input.options.syncedPocketId,
          envelopeId: ids.recoveryEnvelopeId,
          envelopeKind: "recovery",
          envelopeVersion: 1,
        };
        const recoveryDerived = await checked(
          execution,
          config.crypto.createDerivedWrappingKey(recoveryRootBytes, recoveryContext)
        );
        const authorisation = await checked(
          execution,
          config.crypto.createRecoveryAuthorisationKeyPair()
        );
        execution.recoveryAuthorisation = authorisation.recoveryAuthorisation;
        const deviceContext = {
          syncedPocketId: input.options.syncedPocketId,
          envelopeId: ids.deviceEnvelopeId,
          envelopeKind: "device",
          envelopeVersion: 1,
        };
        const bundle = await checked(execution, config.crypto.createMasterKeyBundle([
          { context: deviceContext, wrappingKey: execution.deviceWrappingKey },
          { context: recoveryContext, wrappingKey: recoveryDerived.key },
        ]));
        const contentContext = {
          syncedPocketId: input.options.syncedPocketId,
          revision: 1,
          contentType: config.crypto.FORMAT.contentType,
        };
        const contentRecord = await checked(
          execution,
          config.crypto.sealContent(input.payload, bundle.masterKey, contentContext)
        );
        const deviceEnvelope = envelopeInput(deviceContext, bundle.envelopes[0].record, {
          deviceId: input.options.deviceId,
          kdf: "none",
        });
        const recoveryEnvelope = envelopeInput(recoveryContext, bundle.envelopes[1].record, {
          kdf: recoveryDerived.kdf,
          kdfSalt: recoveryDerived.kdfSalt,
          derivationVersion: recoveryDerived.derivationVersion,
        });
        const draft = input.draftBuilder({
          activationId,
          ids,
          continuity: input.continuity,
          options: input.options,
          content: { context: contentContext, record: contentRecord },
          deviceEnvelope,
          recoveryEnvelope,
          recoveryVerifier: authorisation.recoveryVerifier,
          recoveryAuthorisation: execution.recoveryAuthorisation,
          recoveryRoot: config.crypto.encodeBase64Url(recoveryRootBytes),
          createdAt,
        });
        execution.initialUsage = {
          masterKeyGeneration: 1,
          masterKeyContentEncryptions: 1,
          masterKeyContentEncryptionLimit: 1,
          deviceWrappingKeyEncryptions: 2,
        };
        execution.initialRecord = {
          kind: deviceFormat.recordKind,
          schemaVersion: deviceFormat.recordSchemaVersion,
          storeRevision: 1,
          syncedPocketId: input.options.syncedPocketId,
          deviceId: input.options.deviceId,
          deviceWrappingKey: execution.deviceWrappingKey,
          deviceEnvelope: {
            context: deviceContext,
            metadata: {
              contractVersion: 1,
              syncedPocketId: input.options.syncedPocketId,
              envelopeId: ids.deviceEnvelopeId,
              kind: "device",
              version: 1,
              deviceId: input.options.deviceId,
              createdAt,
              kdf: "none",
            },
            record: bundle.envelopes[0].record,
          },
          content: { context: contentContext, record: contentRecord },
          remote: {
            confirmedRevision: 0,
            pending: {
              expectedRevision: 0,
              operationId: ids.contentOperationId,
              logicalChangeId: ids.contentLogicalChangeId,
              attemptKind: "new-change",
            },
            conflict: null,
          },
          usage: execution.initialUsage,
          activationDraft: null,
          recoveryDraft: null,
          additionalDeviceDraft: null,
        };
        await checked(execution, config.deviceStore.open());
        if (await checked(
          execution,
          config.deviceStore.readPocket(input.options.syncedPocketId)
        ) !== null) {
          return safeFailure("device-staging-failed");
        }
        await persistDraft(execution, draft);
        return null;
      } finally {
        recoveryRootBytes.fill(0);
      }
    }

    async function activateOwnerless(dependenciesInput, optionsInput) {
      let dependencies;
      let options;
      try {
        dependencies = validateOwnerlessActivateDependencies(dependenciesInput);
        options = validateOwnerlessActivateOptions(optionsInput);
      } catch (_error) {
        return ownerlessFailure("invalid-ownerless-activation-input");
      }

      const ownerless = global.PocketSyncOwnerlessActivationDraft;
      if (!isObject(ownerless)
          || typeof ownerless.validate !== "function"
          || typeof ownerless.buildInitialDraft !== "function") {
        return ownerlessFailure("ownerless-contract-unavailable");
      }
      const firstUse = global.PocketFirstUseDocument;
      if (!isObject(firstUse) || typeof firstUse.buildFreshPayload !== "function") {
        return ownerlessFailure("ownerless-first-use-unavailable");
      }

      const execution = bindOwnerlessCurrentGuard(createExecution(dependencies));
      execution.draftContract = (input) => ownerless.validate(input, {
        securityContract: config.securityContract,
        crypto: config.crypto,
      });

      try {
        await ensureCurrent(execution);
        let payload;
        try {
          payload = options.initialDocument === "blank"
            ? firstUse.buildFreshPayload(validateTimestamp(config.now), "blank")
            : firstUse.buildFreshPayload(validateTimestamp(config.now));
        } catch (_error) {
          return ownerlessFailure("ownerless-first-use-failed");
        }
        await ensureCurrent(execution);

        const staged = await constructLocalMaterial(execution, {
          payload,
          options,
          continuity: null,
          draftBuilder: (input) => ownerless.buildInitialDraft({
            accountPath: options.accountPath,
            activationId: input.activationId,
            syncedPocketId: options.syncedPocketId,
            deviceId: options.deviceId,
            ids: input.ids,
            content: input.content,
            deviceEnvelope: input.deviceEnvelope,
            recoveryEnvelope: input.recoveryEnvelope,
            recoveryVerifier: input.recoveryVerifier,
            recoveryAuthorisation: input.recoveryAuthorisation,
            recoveryRoot: input.recoveryRoot,
            createdAt: input.createdAt,
          }, {
            securityContract: config.securityContract,
            crypto: config.crypto,
          }),
        });
        if (staged) return ownerlessFailure(staged.reason || "ownerless-local-staging-failed");
        return ownerlessStagedResult(execution.draft);
      } catch (error) {
        if (error?.code === "ownerless-target-stale") {
          return ownerlessFailure("ownerless-target-stale", {
            activationId: execution.draft?.activationId,
          });
        }
        return ownerlessFailure(
          error?.code === "ownerless-activation-state-invalid"
            || error?.code === "ownerless-activation-builder-invalid"
            ? "ownerless-activation-state-invalid"
            : "ownerless-local-staging-failed",
          { activationId: execution.draft?.activationId }
        );
      }
    }

    async function activate(dependenciesInput, optionsInput) {
      if (isExplicitOwnerlessOptions(optionsInput)) {
        return activateOwnerless(dependenciesInput, optionsInput);
      }
      let dependencies;
      let options;
      try {
        dependencies = validateDependencies(dependenciesInput);
        options = validateActivateOptions(optionsInput);
      } catch (_error) {
        return safeFailure("invalid-activation-input");
      }
      let sourceSession;
      let continuity;
      try {
        sourceSession = dependencies.captureSourceSession();
        continuity = sourceContinuity(sourceSession);
      } catch (error) {
        return safeFailure(error?.code === "unsupported-source-owner"
          ? "unsupported-source-owner" : "invalid-activation-input");
      }
      const execution = bindSourceCurrentGuard(createExecution(dependencies), sourceSession);
      try {
        await ensureCurrent(execution);
        let dirty;
        try { dirty = dependencies.hasUnsavedSourceChanges(sourceSession); }
        catch (_error) { return safeFailure("source-save-failed"); }
        if (dirty === true) {
          const saved = await checked(execution, dependencies.saveLocalSource(sourceSession));
          if (!saved || saved.ok !== true) {
            return safeFailure(saved && saved.cancelled === true
              ? "source-save-cancelled" : "source-save-failed");
          }
        } else if (dirty !== false) {
          return safeFailure("source-save-failed");
        }
        const payload = await checked(execution, dependencies.freezePayload(sourceSession));
        const prepared = await checked(execution, dependencies.prepareRecoveryCopyDestination());
        execution.destination = validateDestination(prepared);
        if (!execution.destination) {
          return safeFailure("recovery-copy-destination-deferred", {
            resumable: false, remotelyCommitted: false, locallyDurable: false,
          });
        }
        const staged = await constructLocalMaterial(execution, {
          payload,
          options,
          continuity,
          draftBuilder: buildV1InitialDraft,
        });
        if (staged) return staged;
        return await continueActivation(execution);
      } catch (error) {
        if (error?.code === "source-session-changed") return safeFailure("source-session-changed", {
          activationId: execution.draft?.activationId,
          locallyDurable: execution.record !== null,
          resumable: execution.record !== null,
        });
        return safeFailure(error?.code === "activation-state-invalid"
          ? "activation-state-invalid" : "local-crypto-failed", {
          activationId: execution.draft?.activationId,
          locallyDurable: execution.record !== null,
          resumable: execution.record !== null,
        });
      }
    }

    async function resumeOwnerless(dependenciesInput, optionsInput) {
      let dependencies;
      let options;
      try {
        dependencies = validateOwnerlessResumeDependencies(dependenciesInput);
        options = validateOwnerlessResumeOptions(optionsInput);
      } catch (_error) {
        return ownerlessFailure("invalid-ownerless-resume-input");
      }

      const ownerless = global.PocketSyncOwnerlessActivationDraft;
      if (!isObject(ownerless)
          || typeof ownerless.validate !== "function"
          || typeof ownerless.buildRegistrationStarted !== "function"
          || typeof ownerless.buildRegistrationPending !== "function"
          || typeof ownerless.buildAccountReady !== "function"
          || typeof ownerless.buildContentUploadPending !== "function"
          || typeof ownerless.buildContentConflict !== "function"
          || typeof ownerless.buildContentCommitted !== "function"
          || typeof ownerless.buildDeviceEnvelopePending !== "function"
          || typeof ownerless.buildDeviceEnvelopeConflict !== "function"
          || typeof ownerless.buildDeviceEnvelopeCommitted !== "function"
          || typeof ownerless.buildPrfEnvelopePending !== "function"
          || typeof ownerless.buildPrfEnvelopeConflict !== "function"
          || typeof ownerless.buildPrfEnvelopeCommitted !== "function"
          || typeof ownerless.buildPrfEnvelopeSkipped !== "function"
          || typeof ownerless.buildRecoveryInitialisationPending !== "function"
          || typeof ownerless.buildRecoveryConflict !== "function"
          || typeof ownerless.buildRecoveryInitialised !== "function"
          || typeof ownerless.buildRecoveryCopyPending !== "function"
          || typeof ownerless.buildReadyForAdoption !== "function"
          || typeof ownerless.buildAdopted !== "function"
          || typeof ownerless.classifyAdopted !== "function") {
        return ownerlessFailure("ownerless-contract-unavailable");
      }

      const execution = bindOwnerlessCurrentGuard(createExecution(dependencies));
      execution.draftContract = (input) => ownerless.validate(
        input,
        ownerlessContractConfig()
      );

      try {
        // Read and validate durable truth first so an exact adopted replay never
        // consults the now-retired ownerless target.
        await config.deviceStore.open();
        const found = await config.deviceStore.readActivation(options.activationId);
        if (!found) return ownerlessFailure("ownerless-activation-state-invalid");
        execution.record = found.record;
        execution.draft = execution.draftContract(found.draft);
        if (execution.draft.activationId !== options.activationId
            || execution.draft.schemaVersion !== 2
            || execution.draft.activationMode !== "ownerless-first-create") {
          return ownerlessFailure("ownerless-activation-state-invalid", {
            activationId: options.activationId,
          });
        }

        if (execution.draft.stage === "adopted") {
          let completed;
          try {
            completed = ownerless.classifyAdopted(
              execution.draft,
              ownerlessContractConfig()
            );
          } catch (_error) {
            completed = null;
          }
          const exactRemote = execution.record?.remote?.confirmedRevision === 1
            && execution.record?.remote?.pending === null
            && execution.record?.remote?.conflict === null;
          const exactUsage = execution.record?.usage?.masterKeyGeneration === 1
            && execution.record?.usage?.masterKeyContentEncryptionLimit === 2 ** 20;
          const exactKeySet = execution.draft.prfStatus === "available"
            ? execution.draft.prfEnvelope !== null && execution.draft.keySetVersion === 3
            : execution.draft.prfStatus === "skipped"
              && execution.draft.prfEnvelope === null
              && execution.draft.keySetVersion === 2;
          if (!completed
              || completed.activationId !== options.activationId
              || completed.syncedPocketId !== execution.draft.syncedPocketId
              || completed.deviceId !== execution.draft.deviceId
              || !exactRemote
              || !exactUsage
              || !exactKeySet
              || execution.draft.account === null
              || execution.draft.confirmedRemoteRevision !== 1
              || execution.draft.recoveryVersion !== 1
              || execution.draft.accountLocator === null
              || execution.draft.accountLocator === execution.draft.account.accountId
              || execution.draft.registrationContinuation !== null
              || execution.draft.pendingOperation !== null
              || execution.draft.recoveryCopyStored !== true
              || execution.draft.recoveryRoot !== null
              || execution.draft.recoveryAuthorisation !== null
              || execution.draft.recoveryPackage !== null
              || execution.draft.adopted !== true) {
            return ownerlessFailure("ownerless-activation-state-invalid", {
              activationId: options.activationId,
            });
          }
          return ownerlessActivatedResult(execution.draft);
        }

        await ensureCurrent(execution);

        if (execution.draft.stage === "device-staged") {
          if (execution.draft.account !== null) {
            return ownerlessFailure("ownerless-activation-state-invalid", {
              activationId: options.activationId,
            });
          }
          if (execution.draft.accountPath === "existing-unbound") {
            if (execution.draft.registrationContinuation !== null
                || execution.draft.pendingOperation !== null
                || execution.draft.prfStatus !== "pending"
                || execution.draft.prfEnvelope !== null) {
              return ownerlessFailure("ownerless-activation-state-invalid", {
                activationId: options.activationId,
              });
            }
          } else if (execution.draft.accountPath === "new-account") {
            const hasContinuation = execution.draft.registrationContinuation !== null;
            const validFresh = !hasContinuation
              && [null, "account-registration"].includes(execution.draft.pendingOperation)
              && execution.draft.prfStatus === "pending"
              && execution.draft.prfEnvelope === null;
            const validPendingFinish = hasContinuation
              && execution.draft.pendingOperation === "account-registration-finish"
              && ["available", "skipped"].includes(execution.draft.prfStatus);
            if (!validFresh && !validPendingFinish) {
              return ownerlessFailure("ownerless-activation-state-invalid", {
                activationId: options.activationId,
              });
            }
          } else {
            return ownerlessFailure("ownerless-activation-state-invalid", {
              activationId: options.activationId,
            });
          }

          await ensureCurrent(execution);
          if (execution.draft.accountPath === "existing-unbound") {
            return await completeExistingOwnerlessAccount(execution, ownerless);
          }
          return await completeNewOwnerlessAccount(execution, ownerless);
        }

        if (execution.draft.stage === "ready-for-adoption") {
          const exactRemote = execution.record?.remote?.confirmedRevision === 1
            && execution.record?.remote?.pending === null
            && execution.record?.remote?.conflict === null;
          const exactUsage = execution.record?.usage?.masterKeyGeneration === 1
            && execution.record?.usage?.masterKeyContentEncryptionLimit === 2 ** 20;
          const exactKeySet = execution.draft.prfStatus === "available"
            ? execution.draft.prfEnvelope !== null && execution.draft.keySetVersion === 3
            : execution.draft.prfStatus === "skipped"
              && execution.draft.prfEnvelope === null
              && execution.draft.keySetVersion === 2;
          if (!exactRemote
              || !exactUsage
              || !exactKeySet
              || execution.draft.account === null
              || execution.draft.confirmedRemoteRevision !== 1
              || execution.draft.recoveryVersion !== 1
              || execution.draft.accountLocator === null
              || execution.draft.accountLocator === execution.draft.account.accountId
              || execution.draft.registrationContinuation !== null
              || execution.draft.pendingOperation !== null
              || execution.draft.recoveryCopyStored !== true
              || execution.draft.recoveryRoot !== null
              || execution.draft.recoveryAuthorisation !== null
              || execution.draft.recoveryPackage !== null
              || execution.draft.adopted !== false) {
            return ownerlessFailure("ownerless-activation-state-invalid", {
              activationId: options.activationId,
            });
          }
          return await adopt(execution);
        }

        const exactPostAccountBoundary = execution.draft.account !== null
          && execution.draft.registrationContinuation === null
          && ["available", "skipped"].includes(execution.draft.prfStatus)
          && execution.draft.recoveryCopyStored === false
          && execution.draft.adopted === false;
        if (!exactPostAccountBoundary) {
          return ownerlessFailure("ownerless-activation-state-invalid", {
            activationId: options.activationId,
          });
        }

        if (execution.draft.stage === "account-ready") {
          if (execution.draft.confirmedRemoteRevision !== 0
              || execution.draft.keySetVersion !== 0
              || execution.draft.recoveryVersion !== 0
              || execution.draft.accountLocator !== null
              || ![null, "content-upload", "content-conflict"]
                .includes(execution.draft.pendingOperation)) {
            return ownerlessFailure("ownerless-activation-state-invalid", {
              activationId: options.activationId,
            });
          }
          await ensureCurrent(execution);
          const contentResult = await commitContent(execution);
          if (contentResult) return contentResult;
          return ownerlessContentCommittedResult(execution.draft);
        }

        const remoteContentWitnessExact = execution.record?.remote?.confirmedRevision === 1
          && execution.record?.remote?.pending === null
          && execution.record?.remote?.conflict === null;
        if (execution.draft.stage === "content-committed") {
          if (execution.draft.confirmedRemoteRevision !== 1
              || execution.draft.keySetVersion !== 0
              || execution.draft.recoveryVersion !== 0
              || execution.draft.accountLocator !== null
              || ![null, "device-envelope", "device-envelope-conflict"]
                .includes(execution.draft.pendingOperation)
              || !remoteContentWitnessExact) {
            return ownerlessFailure("ownerless-activation-state-invalid", {
              activationId: options.activationId,
            });
          }
          await ensureCurrent(execution);
          const envelopeResult = await addEnvelope(execution, "device");
          if (envelopeResult) return envelopeResult;
          return ownerlessDeviceEnvelopeCommittedResult(execution.draft);
        }

        const deviceUsageWitnessExact =
          execution.record?.usage?.masterKeyGeneration === 1
          && execution.record?.usage?.masterKeyContentEncryptionLimit === 2 ** 20;

        if (execution.draft.stage === "device-envelope-committed") {
          const validPending = execution.draft.prfStatus === "available"
            ? [null, "prf-envelope", "prf-envelope-conflict"]
              .includes(execution.draft.pendingOperation)
            : execution.draft.prfStatus === "skipped"
              && execution.draft.pendingOperation === null;
          if (execution.draft.confirmedRemoteRevision !== 1
              || execution.draft.keySetVersion !== 1
              || execution.draft.recoveryVersion !== 0
              || execution.draft.accountLocator !== null
              || !validPending
              || !remoteContentWitnessExact
              || !deviceUsageWitnessExact) {
            return ownerlessFailure("ownerless-activation-state-invalid", {
              activationId: options.activationId,
            });
          }

          if (execution.draft.prfStatus === "available") {
            await ensureCurrent(execution);
            const prfResult = await addEnvelope(execution, "passkey-prf");
            if (prfResult) return prfResult;
            return ownerlessPrfEnvelopeCommittedResult(execution.draft);
          }

          const skipped = ownerless.buildPrfEnvelopeSkipped(
            { draft: execution.draft },
            ownerlessContractConfig()
          );
          await persistDraft(execution, skipped);
          return ownerlessPrfEnvelopeSkippedResult(execution.draft);
        }

        if (execution.draft.stage === "prf-envelope-committed"
            || execution.draft.stage === "prf-envelope-skipped") {
          const available = execution.draft.stage === "prf-envelope-committed";
          const exactPrfTerminal = available
            ? execution.draft.prfStatus === "available"
              && execution.draft.prfEnvelope !== null
              && execution.draft.keySetVersion === 2
            : execution.draft.prfStatus === "skipped"
              && execution.draft.prfEnvelope === null
              && execution.draft.keySetVersion === 1;
          if (!exactPrfTerminal
              || execution.draft.confirmedRemoteRevision !== 1
              || execution.draft.recoveryVersion !== 0
              || execution.draft.accountLocator !== null
              || ![null, "recovery-initialisation", "recovery-conflict"]
                .includes(execution.draft.pendingOperation)
              || !remoteContentWitnessExact
              || !deviceUsageWitnessExact) {
            return ownerlessFailure("ownerless-activation-state-invalid", {
              activationId: options.activationId,
            });
          }
          await ensureCurrent(execution);
          const recoveryResult = await initialiseRecovery(execution);
          if (recoveryResult) return recoveryResult;
          return ownerlessRecoveryInitialisedResult(execution.draft);
        }

        if (execution.draft.stage === "recovery-initialised") {
          const exactRecoveryKeySet = execution.draft.prfStatus === "available"
            ? execution.draft.prfEnvelope !== null && execution.draft.keySetVersion === 3
            : execution.draft.prfStatus === "skipped"
              && execution.draft.prfEnvelope === null
              && execution.draft.keySetVersion === 2;
          if (!exactRecoveryKeySet
              || execution.draft.confirmedRemoteRevision !== 1
              || execution.draft.recoveryVersion !== 1
              || execution.draft.accountLocator === null
              || execution.draft.accountLocator === execution.draft.account?.accountId
              || execution.draft.pendingOperation !== null
              || !remoteContentWitnessExact
              || !deviceUsageWitnessExact) {
            return ownerlessFailure("ownerless-activation-state-invalid", {
              activationId: options.activationId,
            });
          }
          const packageResult = await preparePackage(execution);
          if (packageResult) return packageResult;
          return ownerlessRecoveryCopyPendingResult(execution.draft);
        }

        if (execution.draft.stage === "recovery-copy-pending") {
          const exactRecoveryKeySet = execution.draft.prfStatus === "available"
            ? execution.draft.prfEnvelope !== null && execution.draft.keySetVersion === 3
            : execution.draft.prfStatus === "skipped"
              && execution.draft.prfEnvelope === null
              && execution.draft.keySetVersion === 2;
          if (!exactRecoveryKeySet
              || execution.draft.confirmedRemoteRevision !== 1
              || execution.draft.recoveryVersion !== 1
              || execution.draft.accountLocator === null
              || execution.draft.accountLocator === execution.draft.account?.accountId
              || execution.draft.pendingOperation !== null
              || !remoteContentWitnessExact
              || !deviceUsageWitnessExact) {
            return ownerlessFailure("ownerless-activation-state-invalid", {
              activationId: options.activationId,
            });
          }
          const written = await writePackage(execution);
          if (written) return written;
          return ownerlessReadyForAdoptionResult(execution.draft);
        }

        return ownerlessFailure("ownerless-activation-state-invalid", {
          activationId: options.activationId,
        });
      } catch (error) {
        if (error?.code === "ownerless-target-stale") {
          return ownerlessFailure("ownerless-target-stale", {
            activationId: execution.draft?.activationId || options.activationId,
            locallyDurable: execution.record !== null,
          });
        }
        return ownerlessFailure(
          error?.code === "ownerless-account-ready-failed"
            ? "ownerless-account-ready-failed"
            : "ownerless-activation-state-invalid",
          {
            activationId: execution.draft?.activationId || options.activationId,
            locallyDurable: execution.record !== null,
          }
        );
      }
    }

    async function resume(dependenciesInput, optionsInput) {
      if (isExplicitOwnerlessOptions(optionsInput)) {
        return resumeOwnerless(dependenciesInput, optionsInput);
      }
      let dependencies;
      let options;
      try {
        dependencies = validateDependencies(dependenciesInput);
        options = validateResumeOptions(optionsInput);
      } catch (_error) {
        return safeFailure("invalid-activation-input");
      }
      const execution = createExecution(dependencies);
      try {
        await config.deviceStore.open();
        const found = await config.deviceStore.readActivation(options.activationId);
        if (!found) return safeFailure("activation-state-invalid");
        execution.record = found.record;
        execution.draft = execution.draftContract(found.draft);
        if (execution.draft.activationId !== options.activationId) {
          return safeFailure("activation-state-invalid");
        }
        if (execution.draft.stage === "adopted") return successResult(execution.draft);
        let continuity;
        try {
          const sourceSession = dependencies.captureSourceSession();
          continuity = sourceContinuity(sourceSession);
          bindSourceCurrentGuard(execution, sourceSession);
        } catch (error) {
          return safeFailure(error?.code === "unsupported-source-owner"
            ? "unsupported-source-owner" : "invalid-activation-input");
        }
        await ensureCurrent(execution);
        if (execution.draft.activationId !== options.activationId
            || execution.draft.sourceOwnerKind !== continuity.ownerKind
            || execution.draft.sourceContinuityId !== continuity.continuityId) {
          return safeFailure("source-session-changed", {
            activationId: options.activationId,
            locallyDurable: true,
            resumable: true,
          });
        }
        await ensureCurrent(execution);
        return await continueActivation(execution);
      } catch (error) {
        if (error?.code === "source-session-changed") return safeFailure("source-session-changed", {
          activationId: options.activationId, locallyDurable: true, resumable: true,
        });
        return safeFailure("activation-state-invalid", {
          activationId: options.activationId, locallyDurable: true, resumable: false,
        });
      }
    }

    return Object.freeze({ activate, resume });
  }

  global.PocketSyncActivation = Object.freeze({ POLICY, createActivationOrchestrator, createStrandedActivationClassifier });
})(typeof window !== "undefined" ? window : globalThis);
