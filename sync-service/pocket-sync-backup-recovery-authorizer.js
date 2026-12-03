"use strict";

const { createHash } = require("node:crypto");

function denied() {
  const error = new Error("Pocket backup recovery approval unavailable.");
  error.code = "service-recovery-unavailable";
  error.status = 404;
  return error;
}

function canonical(value, maximum = 1024) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)
      || value.length > Math.ceil(maximum * 4 / 3)) throw denied();
  const decoded = Buffer.from(value, "base64url");
  if (!decoded.length || decoded.length > maximum || decoded.toString("base64url") !== value) {
    throw denied();
  }
  return value;
}

function token32(value) {
  canonical(value, 32);
  if (Buffer.from(value, "base64url").length !== 32) throw denied();
  return value;
}

function version(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value >= Number.MAX_SAFE_INTEGER) throw denied();
  return value;
}

function counter(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) throw denied();
  return value;
}

function clock(value) {
  if (!Number.isSafeInteger(value) || value <= 0) throw denied();
  return value;
}

function policyId(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw denied();
  return value;
}

// Internal only. Snapshot fields must come from the verified deployment, enrolled
// owner binding and trusted storage, never from JSON supplied by the browser.
// Both factors are verified here. The caller validates the replacement registration
// and must re-read current state inside the eventual storage transaction.
function createBackupRecoveryAuthorizer({ webAuthnVerifier, recoveryProofVerifier, trustedOrigin, rpId, now }) {
  const origin = new URL(trustedOrigin);
  if (origin.origin !== trustedOrigin || origin.protocol !== "https:" || origin.hostname !== rpId
      || typeof webAuthnVerifier?.verifyAuthentication !== "function"
      || typeof recoveryProofVerifier?.verifyRecoveryProof !== "function" || typeof now !== "function") {
    throw denied();
  }
  const approvals = new WeakMap();

  function scope(snapshot, at) {
    const { binding, account, pocket, ceremony, keySet, backup, replacement } = snapshot;
    const owner = token32(binding.accountId);
    const pocketId = token32(binding.syncedPocketId);
    const policy = policyId(binding.policyId);
    const backupId = canonical(binding.backupCredentialId);
    const lostId = canonical(binding.lostCredentialId);
    const replacementId = canonical(replacement.credentialId);
    const replacementDigest = token32(replacement.credentialDigest);
    if (binding.posture !== "ACTIVE" || binding.recoveryAllowed !== true
        || account.accountId !== owner || account.syncedPocketId !== pocketId
        || account.workingEditionPolicyId !== policy
        || pocket.accountId !== owner || pocket.syncedPocketId !== pocketId
        || pocket.workingEdition?.policyId !== policy || pocket.workingEdition.stage !== "active"
        || pocket.workingEdition.rights?.view !== true || pocket.workingEdition.rights?.commit !== true
        || ceremony.accountId !== owner || ceremony.syncedPocketId !== pocketId
        || ceremony.finishDigest !== null
        || keySet.accountId !== owner || keySet.syncedPocketId !== pocketId
        || keySet.recoveryStatus !== "ready" || keySet.recoveryVersion !== ceremony.recoveryVersion
        || keySet.keySetVersion !== ceremony.keySetVersion
        || backup.accountId !== owner || backup.credentialId !== backupId
        || backup.status !== "active" || backup.backupEligible !== false || backup.backedUp !== false
        || !Array.isArray(account.credentialIds) || !account.credentialIds.includes(lostId)
        || account.credentialIds.includes(backupId) || account.credentialIds.includes(replacementId)
        || new Set([backupId, lostId, replacementId]).size !== 3) throw denied();

    const issuedAt = clock(snapshot.approvalIssuedAt);
    const deadline = Math.min(issuedAt + 120000, Date.parse(ceremony.expiresAt),
      Date.parse(binding.expiresAt), Date.parse(pocket.workingEdition.expiresAt));
    if (!Number.isSafeInteger(deadline) || at < issuedAt || at >= deadline) throw denied();

    // A different origin, owner, active binding, backup, lost credential,
    // replacement, operation or recovery/keyset version changes the challenge.
    const fields = [
      "pocket.sync.backup-recovery-approval.v1", trustedOrigin, rpId, owner, pocketId, policy,
      version(binding.version), version(account.storeVersion), version(pocket.storeVersion),
      canonical(ceremony.operationId), token32(ceremony.recoveryCeremonyId), token32(ceremony.challenge),
      canonical(ceremony.deviceId), version(ceremony.storeVersion), version(keySet.storeVersion),
      version(ceremony.recoveryVersion), version(ceremony.keySetVersion), backupId,
      version(backup.storeVersion), counter(backup.signCount), lostId, replacementId,
      replacementDigest, issuedAt, deadline,
    ];
    const challenge = createHash("sha256").update(JSON.stringify(fields), "utf8").digest("base64url");
    return { challenge, deadline, backupId, lostId, replacementId };
  }

  function options(snapshot) {
    const at = clock(now());
    const { challenge, deadline } = scope(snapshot, at);
    // No allowed-credential list or PRF request: this is deliberate approval,
    // not a sign-in, decrypt grant, or disclosure of the backup credential ID.
    return Object.freeze({ challenge, rpId, timeout: deadline - at, userVerification: "required" });
  }

  async function verify(snapshot, assertion, recoveryCopyProof) {
    const requestOptions = options(snapshot);
    const expected = scope(snapshot, clock(now()));
    if (requestOptions.challenge !== expected.challenge || assertion?.id !== expected.backupId
        || assertion.rawId !== expected.backupId || assertion.type !== "public-key") throw denied();
    const storedCredential = Object.freeze({
      ...snapshot.backup, transports: Object.freeze(snapshot.backup.transports.slice()),
    });
    let result;
    try {
      const ceremony = snapshot.ceremony;
      const copy = await recoveryProofVerifier.verifyRecoveryProof({
        storedVerifier: snapshot.keySet.recoveryVerifier, proof: recoveryCopyProof,
        recoveryCeremonyId: ceremony.recoveryCeremonyId, operationId: ceremony.operationId,
        challenge: ceremony.challenge, syncedPocketId: ceremony.syncedPocketId, deviceId: ceremony.deviceId,
        recoveryVersion: ceremony.recoveryVersion, keySetVersion: ceremony.keySetVersion,
        expiresAt: ceremony.expiresAt, credentialDigest: snapshot.replacement.credentialDigest,
      });
      if (copy?.verified !== true || scope(snapshot, clock(now())).challenge !== expected.challenge) throw denied();
      result = await webAuthnVerifier.verifyAuthentication({
        trustedOrigin, rpId, challenge: expected.challenge,
        publicKeyRequestOptions: requestOptions, credential: assertion, storedCredential,
      });
    } catch (_error) {
      throw denied();
    }
    if (result?.credentialId !== expected.backupId || result.backedUp !== false
        || (storedCredential.signCount > 0 && counter(result.signCount) <= storedCredential.signCount)
        || clock(now()) >= expected.deadline) throw denied();
    const handle = Object.freeze({});
    approvals.set(handle, Object.freeze({ ...expected, signCount: counter(result.signCount) }));
    return handle;
  }

  function projectCommit(handle, current) {
    const approved = approvals.get(handle);
    if (!approved) throw denied();
    // Caller must re-read under the owner/Pocket lock in the write transaction.
    // This handle is not a persistent permit. The pending ceremony CAS and all
    // related changes must commit together; completion must never be a new effect.
    const matching = scope(current, clock(now()));
    if (matching.challenge !== approved.challenge) throw denied();
    approvals.delete(handle);
    const account = Object.freeze({
      ...current.account, storeVersion: version(current.account.storeVersion) + 1,
      credentialIds: Object.freeze([
        ...current.account.credentialIds.filter((id) => id !== matching.lostId), matching.replacementId,
      ]),
    });
    const backup = approved.signCount === current.backup.signCount ? null : Object.freeze({
      ...current.backup, storeVersion: version(current.backup.storeVersion) + 1,
      signCount: approved.signCount,
    });
    return Object.freeze({ account, backup, retiredCredentialId: matching.lostId });
  }

  return Object.freeze({ options, verify, projectCommit });
}

module.exports = Object.freeze({ createBackupRecoveryAuthorizer });
