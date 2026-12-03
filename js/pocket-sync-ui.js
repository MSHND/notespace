/* Minimal, injected Sync doorway. It owns no Sync state or transport. */
(function initialisePocketSyncUi(global) {
  "use strict";
  let refreshInstalled = () => {};
  let canOpenExistingInstalled = () => false;
  let canCreateNewInstalled = () => false;
  let beginCreateNewInstalled = () => false;
  let installedDialogOpen = () => false;
  const RECOVERY_COPY = Object.freeze({
    "recovery-required": "A recovery copy is needed to open this synced Pocket on this device.",
    "recovery-package-invalid": "Recovery copy could not be used. Your current Pocket is unchanged.",
    "recovery-begin-unavailable": "Pocket could not start recovery with the synced service.",
    "recovery-begin-expired": "The saved recovery request expired and needs attention.",
    "recovery-begin-not-found": "This Recovery Copy is not available for this synced Pocket.",
    "recovery-begin-rejected": "Pocket could not start recovery with this synced Pocket.",
    "recovery-begin-request-rejected": "Pocket could not accept this recovery request.",
    "recovery-begin-authentication-rejected": "Pocket could not authenticate this recovery request.",
    "recovery-begin-authorisation-rejected": "Pocket could not authorise this recovery request.",
    "recovery-begin-conflict": "This recovery request conflicts with existing recovery state.",
    "recovery-begin-response-invalid": "Pocket could not safely confirm the recovery request.",
    "recovery-begin-service-state-invalid": "The synced recovery service is not ready for this request.",
    "recovery-begin-storage-failed": "The synced recovery service could not safely access recovery storage.",
    "recovery-begin-server-contract-invalid": "The synced recovery service returned an invalid recovery result.",
    "recovery-begin-server-internal": "The synced recovery service had an internal recovery failure.",
    "recovery-begin-http-shell-rejected": "The synced recovery service rejected this recovery request at its HTTP boundary.",
    "recovery-begin-redirect-rejected": "Pocket rejected a redirected recovery request.",
    "recovery-begin-failed": "Recovery could not be started with this synced Pocket.",
    "recovery-ceremony-expired": "The recovery passkey request expired. Start recovery again.",
    "recovery-credential-cancelled": "Creating this device’s recovery passkey was cancelled.",
    "recovery-credential-failed": "Pocket could not create this device’s recovery passkey.",
    "recovery-proof-failed": "Pocket could not finish this device’s recovery passkey.",
    "recovery-finish-unavailable": "Pocket could not finish this device’s recovery passkey with the synced service.",
    "recovery-finish-failed": "This device’s recovery passkey could not be accepted.",
    "remote-content-unavailable": "Pocket could not read the synced content for recovery.",
    "remote-content-changed": "The synced content changed while recovery was reading it.",
    "recovered-content-invalid": "The recovered synced content could not be validated.",
    "recovery-envelope-open-failed": "Pocket could not open the recovery authority for this device.",
    "device-envelope-failed": "Pocket could not add this device’s secure access.",
    "device-envelope-conflict": "This device’s secure access could not be added safely.",
    "recovery-rotation-failed": "Pocket could not rotate Recovery authority.",
    "recovery-rotation-conflict": "Recovery authority changed and could not be rotated safely.",
    "replacement-recovery-copy-not-stored": "Save the replacement recovery copy, then continue recovery.",
    "device-finalisation-failed": "Pocket could not finalise recovery on this device.",
    "recovery-adoption-failed": "Pocket could not finalise recovery on this device.",
    "recovery-target-stale": "The current Pocket changed before recovery could be finalised.",
    "recovery-target-changed": "The current Pocket changed before recovery could continue.",
    "recovery-target-dirty": "Pocket has changes that need attention before recovery can continue.",
    "recovery-state-invalid": "Recovery could not continue safely.",
    "replacement-copy-destination-deferred": "Choose where to save the replacement recovery copy to begin recovery.",
    "device-staging-failed": "Pocket could not prepare recovery safely on this device.",
    "invalid-recovery-input": "Recovery could not be started safely.",
    "unsupported-recovery-target": "Recovery is not available for the current Pocket.",
    "recovery-discovery-needs-attention": "Recovery on this device needs attention before it can continue.",
  });

  function owner() {
    try { return global.capturePocketFileSaveSession?.() || null; } catch (_error) { return null; }
  }

  function message(result) {
    const reason = result?.reason;
    if (result?.adopted === true && result?.sourceOwnerPreserved === false) {
      return "Sync setup hit a finalisation problem, but Synced Pocket is now the owner.";
    }
    if (Object.prototype.hasOwnProperty.call(RECOVERY_COPY, reason)) {
      const copy = RECOVERY_COPY[reason];
      return result?.resumable === true && reason !== "recovery-required"
        ? `${copy} Continue recovery will retry this same recovery attempt.` : copy;
    }
    if (["additional-device-target-dirty", "source-has-unsaved-changes"].includes(reason)) {
      return "Pocket has changes that need attention before Sync can continue.";
    }
    if (["editor-draft-active", "save-failed", "save-unavailable", "source-still-dirty"].includes(reason)) {
      return "Pocket could not confirm local changes were saved. Synced Pocket was not opened.";
    }
    if (reason === "source-session-changed") return "This Pocket changed while setup was running. Nothing was switched.";
    if (result?.sourceOwnerPreserved !== true) {
      return "Sync setup could not finish. Check Storage & Sync before continuing.";
    }
    if (["recovery-copy-destination-deferred", "source-save-cancelled"].includes(reason)) return "Setup was cancelled. Your current Pocket is unchanged.";
    return "Sync setup could not finish. Your current Pocket is unchanged.";
  }

  function install(integration) {
    if (!integration || ["activate", "resume", "openExisting"].some((name) => typeof integration[name] !== "function")) return false;
    const ownerlessCapable = typeof integration.startOwnerlessFirstCreate === "function"
      && typeof integration.continueOwnerlessFirstCreate === "function";
    if (!global.document || global.PocketSyncUiInstalled) return false;
    const document = global.document;
    // Same page-lifetime presentation decision as Main; this is not a grant.
    // The existing server policy independently admits creation.
    const fictionalPreview = global.workingEditionPaperPreview?.() === true;
    const button = document.getElementById("cmdSync");
    const topbarButton = document.getElementById("btnOpenSynced");
    if (!(button instanceof global.HTMLButtonElement) || !(topbarButton instanceof global.HTMLButtonElement)) return false;
    global.PocketSyncUiInstalled = true;
    let busy = false;
    let discovering = false;
    let discoveryVersion = 0;
    let continuation = null;
    let ownerlessActivationId = null;
    let restartEligible = false;
    let returnFocus = null;
    let switchTarget = null;
    let openExistingInput = null;

    const overlay = document.createElement("div");
    overlay.className = "vaultDialogOverlay";
    overlay.hidden = true;
    overlay.innerHTML = '<section class="vaultDialogCard" role="dialog" aria-modal="true" aria-labelledby="syncSetupTitle" aria-describedby="syncSetupBody syncSetupStatus">'
      + '<header class="vaultDialogHeader"><h2 id="syncSetupTitle"></h2><p id="syncSetupBody"></p></header>'
      + '<p id="syncSetupStatus" class="vaultDialogError" role="status" aria-live="polite"></p>'
      + '<pre id="syncOpenDiagnostic" class="vaultDialogOpenDiagnostic" hidden aria-label="Open diagnostic"></pre>'
      + '<div class="vaultDialogActions"><button class="vaultDialogPrimary" type="button"></button><button class="vaultDialogCreateAccount" type="button">Create new account</button><button class="vaultDialogRecovery" type="button">Use recovery copy…</button><button class="vaultDialogChooseAccount" type="button" hidden>Choose another account</button><button class="vaultDialogRestart" type="button">Restart recovery</button><button class="vaultDialogSecondary" type="button">Cancel</button></div>'
      + '</section>';
    document.body.appendChild(overlay);
    // One visibility owner: all other event owners only ask this question.
    installedDialogOpen = () => overlay.hidden === false;
    const title = overlay.querySelector("h2");
    const body = overlay.querySelector("#syncSetupBody");
    const status = overlay.querySelector("#syncSetupStatus");
    const openDiagnostic = overlay.querySelector("#syncOpenDiagnostic");
    const primary = overlay.querySelector(".vaultDialogPrimary");
    const createAccount = overlay.querySelector(".vaultDialogCreateAccount");
    const recovery = overlay.querySelector(".vaultDialogRecovery");
    const chooseAccount = overlay.querySelector(".vaultDialogChooseAccount");
    const restart = overlay.querySelector(".vaultDialogRestart");
    const cancel = overlay.querySelector(".vaultDialogSecondary");
    const dialogCard = overlay.querySelector(".vaultDialogCard");
    if (dialogCard) dialogCard.tabIndex = -1;

    function enabledDialogControls() {
      return [primary, createAccount, recovery, chooseAccount, restart, cancel]
        .filter(control => control && control.hidden !== true && control.disabled !== true);
    }
    function focusDialogFallback() {
      if (overlay.hidden || !dialogCard) return;
      const targets = enabledDialogControls();
      // A disabled focused button is not a safe focus owner during busy Open.
      const active = document.activeElement;
      if (targets.includes(active)) return;
      (targets[0] || dialogCard).focus?.({ preventScroll: true });
    }
    function keepDialogTab(event) {
      if (overlay.hidden || event.key !== "Tab") return;
      const targets = enabledDialogControls();
      const active = document.activeElement;
      if (targets.length === 0) {
        event.preventDefault();
        dialogCard?.focus?.({ preventScroll: true });
        return;
      }
      const index = targets.indexOf(active);
      if (index < 0 || (event.shiftKey === true && index === 0)
          || (event.shiftKey !== true && index === targets.length - 1)) {
        event.preventDefault();
        targets[event.shiftKey === true ? targets.length - 1 : 0]
          .focus?.({ preventScroll: true });
      }
      // Native Tab handles interior transitions without a second focus owner.
    }
    let incomingPreview = null;
    // This host exists ONLY for an explicitly opted-in integration.
    // It is UI-owned: the integration may project, but only exact visual
    // generation tokens can reveal or remove the current rows.
    if (typeof integration.registerIncomingPreviewHost === "function") {
      const card = overlay.querySelector(".vaultDialogCard");
      const actions = overlay.querySelector(".vaultDialogActions");
      if (card && actions && typeof card.insertBefore === "function") {
        const region = document.createElement("div");
        region.className = "vaultDialogIncomingPreview";
        region.hidden = true;
        region.setAttribute("aria-label", "Incoming synced Pocket preview");
        const heading = document.createElement("h3");
        heading.textContent = "Your Pocket is coming in";
        const explanation = document.createElement("p");
        explanation.textContent = "This is a read-only glimpse. Some branches have not arrived yet.";
        const mount = document.createElement("ul");
        mount.className = "vaultDialogIncomingTree";
        mount.setAttribute("aria-label", "Read-only incoming Pocket outline");
        region.appendChild(heading);
        region.appendChild(explanation);
        region.appendChild(mount);
        card.insertBefore(region, actions);
        let generation = null;
        function empty() {
          region.hidden = true;
          while (mount.firstChild) mount.removeChild(mount.firstChild);
          mount.removeAttribute("data-pocket-scope");
          mount.removeAttribute("data-accepted-seal-ref");
        }
        const host = Object.freeze({
          mount,
          begin() {
            generation = Object.freeze({});
            empty();
            return generation;
          },
          reveal(owned) {
            if (!owned || generation !== owned || mount.firstChild === null) return false;
            region.hidden = false;
            return true;
          },
          clear(owned) {
            if (!owned || generation !== owned) return false;
            generation = null;
            empty();
            return true;
          },
        });
        if (integration.registerIncomingPreviewHost(host) === true) {
          incomingPreview = {
            region, mount, host,
            // Settled/idle UI cleanup; visual tokens do not cancel Open.
            clearIdle() { generation = null; empty(); },
          };
        } else {
          region.remove();
        }
      }
    }

    function eligibleActivation(session) { return !!session && ["json", "vault"].includes(session.ownerKind); }
    function eligibleOpen(session) {
      if (!session || !["none", "detached", "json", "vault"].includes(session.ownerKind)) return false;
      if (session.ownerKind === "none") return true;
      if (["json", "vault"].includes(session.ownerKind)) return true;
      try { return global.hasPocketUnsavedChanges?.() === false; } catch (_error) { return false; }
    }
    canOpenExistingInstalled = () => eligibleOpen(owner());
    function eligibleCreate(session) {
      return ownerlessCapable && session?.ownerKind === "none";
    }
    canCreateNewInstalled = () => eligibleCreate(owner()) && !busy && !discovering && overlay.hidden;
    function dirtyLocal(session) {
      if (!session || !["json", "vault"].includes(session.ownerKind)) return false;
      try { return global.hasPocketUnsavedChanges?.() === true; } catch (_error) { return true; }
    }
    function dirtyStandalonePe() {
      try { return global.PocketNodePopoutWindow?.hasUnsavedChanges?.() === true; }
      catch (_error) { return true; }
    }
    function hasRecovery() {
      return typeof integration.recoverExisting === "function"
        && typeof integration.resumeRecovery === "function";
    }
    function clearOpenDiagnostic() {
      if (!openDiagnostic) return;
      openDiagnostic.hidden = true;
      openDiagnostic.textContent = "";
    }
    function showOpenDiagnostic() {
      clearOpenDiagnostic();
      let enabled = false;
      try { enabled = global.location?.hash === "#pocket-open-diagnostic"; }
      catch (_error) { enabled = false; }
      if (!enabled || typeof integration.getLatestOpenDiagnostic !== "function") return;
      let diagnostic;
      try { diagnostic = integration.getLatestOpenDiagnostic(); }
      catch (_error) { return; }
      if (!diagnostic || typeof diagnostic !== "object") return;
      let rendered;
      try { rendered = JSON.stringify(diagnostic, null, 2); }
      catch (_error) { return; }
      if (typeof rendered !== "string" || rendered.length === 0) return;
      openDiagnostic.textContent = rendered;
      openDiagnostic.hidden = false;
    }
    function refresh() {
      const session = owner();
      const synced = session?.ownerKind === "synced";
      const canOpen = eligibleOpen(session);
      const canActivate = eligibleActivation(session);
      button.hidden = !(canActivate || canOpen) || synced;
      button.disabled = button.hidden || busy || discovering;
      topbarButton.hidden = !canOpen || synced;
      topbarButton.disabled = topbarButton.hidden || busy || discovering;
      const label = button.querySelector("span");
      if (label) label.textContent = canActivate ? "Turn on Sync…" : "Open synced Pocket…";
      const hint = button.querySelector(".commandHint");
      if (hint) hint.textContent = canActivate ? "encrypted copy" : "open another device";
      const source = document.getElementById("activeDocumentSource");
      if (synced && source instanceof global.HTMLElement) {
        source.textContent = "Synced Pocket";
        source.hidden = false;
      }
    }
    function close() {
      if (busy) return false;
      discoveryVersion += 1;
      discovering = false;
      overlay.hidden = true;
      // The runtime observer owns active-attempt cleanup; idle close is
      // only a visual safety clear, never a network cancellation.
      incomingPreview?.clearIdle();
      continuation = null;
      ownerlessActivationId = null;
      restartEligible = false;
      switchTarget = null;
      openExistingInput = null;
      if (chooseAccount) chooseAccount.hidden = true;
      clearOpenDiagnostic();
      returnFocus?.focus?.({ preventScroll: true });
      return true;
    }
    function show(mode) {
      if (global.isPocketVaultRecoveryFlowOpen?.() === true
          || global.isPocketFilePermissionPromptOpen?.() === true
          || global.isPocketDeviceChangesDecisionOpen?.() === true
          || global.PocketVaultBrowserIo?.isDialogOpen?.() === true) return false;
      clearOpenDiagnostic();
      if (overlay.hidden) {
        const paletteClosed = global.closeCommandPalette?.({ restoreFocus: false }) === true;
        returnFocus = paletteClosed ? (document.getElementById("btnMore") || topbarButton) : document.activeElement;
      }
      overlay.hidden = false;
      status.textContent = "";
      primary.hidden = false;
      createAccount.hidden = true;
      if (chooseAccount) chooseAccount.hidden = true;
      restart.hidden = true;
      if (mode === "ownerless-create") {
        title.textContent = "New Synced Pocket";
        body.textContent = "Use an existing Pocket account, or create a new one.";
        primary.textContent = "Use existing account";
        createAccount.hidden = false;
        createAccount.textContent = fictionalPreview ? "Create blank fictional Pocket" : "Create new account";
        if (fictionalPreview) {
          body.textContent = "Fictional testing only. Create a blank Pocket with a new account; never enter personal information.";
          primary.hidden = true;
        }
      } else if (mode === "ownerless-continue") {
        title.textContent = "Continue Synced Pocket setup";
        body.textContent = "Setup is saved on this device. Continue when you're ready.";
        primary.textContent = "Continue setup";
      } else if (mode === "ownerless-attention") {
        title.textContent = "Synced Pocket setup needs attention";
        body.textContent = "Setup could not continue safely. Close this window and try again when you're ready.";
        primary.hidden = true;
      } else if (mode === "open") {
        title.textContent = "Open synced Pocket";
        body.textContent = "Open the encrypted Pocket already linked to your passkey on this device.";
        primary.textContent = "Open synced Pocket";
      } else if (mode === "switch") {
        title.textContent = "Save local changes?";
        body.textContent = "Save these local changes before opening Synced Pocket, discard them only if the switch succeeds, or cancel.";
        primary.textContent = "Save and open Synced Pocket";
      } else if (mode === "pe-blocked") {
        title.textContent = "Open editor changes";
        body.textContent = "Save or close open editor windows before opening Synced Pocket.";
        primary.hidden = true;
      } else if (mode === "local-activation-attention") {
        title.textContent = "Sync setup needs attention";
        body.textContent = "An unfinished Sync setup is saved on this device. Pocket has not replaced it.";
        primary.hidden = true;
      } else if (mode === "recovery") {
        title.textContent = "Use recovery copy";
        body.textContent = integration.localBackupRecovery === true
          ? "Choose your recovery copy and where to save its replacement. Then create a new passkey and approve it with your separate backup passkey."
          : "Pocket will ask for your saved Recovery Copy, create a passkey for this device, then ask where to save the replacement Recovery Copy.";
        primary.textContent = "Use recovery copy";
      } else if (mode === "recovery-continue") {
        title.textContent = "Continue recovery";
        body.textContent = "Continue the recovery already in progress for this Pocket.";
        primary.textContent = "Continue recovery";
      } else if (mode === "recovery-attention") {
        title.textContent = "Recovery needs attention";
        body.textContent = "Recovery on this device needs attention before it can continue.";
        primary.hidden = true;
        restart.hidden = !(restartEligible === true
          && typeof integration.restartLegacyRecovery === "function"
          && typeof continuation === "string");
      } else if (mode === "recovery-discovery") {
        title.textContent = "Checking Recovery";
        body.textContent = "Checking whether this device has a recovery already in progress.";
        primary.hidden = true;
      } else if (mode === "continue") {
        title.textContent = "Continue Sync setup";
        body.textContent = "Continue the setup already in progress for this Pocket.";
        primary.textContent = "Continue setup";
      } else {
        title.textContent = "Turn on Sync";
        body.textContent = "Pocket will keep an encrypted synced copy so you can open it on other devices. Setup uses a passkey and asks you to save a recovery copy. Your current Pocket is saved before ownership changes.";
        primary.textContent = "Turn on Sync";
      }
      primary.dataset.mode = mode;
      recovery.hidden = mode === "switch" ? false : mode !== "open" || !hasRecovery();
      recovery.textContent = mode === "switch" ? "Discard and open Synced Pocket" : "Use recovery copy…";
      cancel.hidden = false;
      global.requestAnimationFrame?.(() => {
        if (overlay.hidden || document.getElementById("pocketPersonalRecoveryStep")?.open) return;
        const preferred = primary.hidden ? cancel : primary;
        if (preferred.hidden || preferred.disabled) focusDialogFallback();
        else preferred.focus({ preventScroll: true });
      });
      return true;
    }

    const OWNERLESS_CONTINUE_STAGES = Object.freeze([
      "account-ready",
      "content-committed",
      "device-envelope-committed",
      "prf-envelope-committed",
      "prf-envelope-skipped",
      "recovery-initialised",
      "recovery-copy-pending",
      "ready-for-adoption",
    ]);
    function validOwnerlessIdentifier(value) {
      return typeof value === "string" && value.trim().length > 0;
    }
    // Fixed categories only; never expose account identifiers or raw errors.
    const setupReasons = new Set(["ownerless-account-ready","ownerless-activated","ownerless-attempt-exists","ownerless-first-create-unavailable","ownerless-foundation-unavailable","ownerless-target-stale","ownerless-local-staging-failed","ownerless-first-use-failed","ownerless-account-ready-failed","ownerless-account-binding-attention","ownerless-activation-state-invalid","first-create-authentication-failed","ownerless-content-committed","ownerless-device-envelope-committed","ownerless-prf-envelope-committed","ownerless-prf-envelope-skipped","ownerless-recovery-initialised","ownerless-recovery-copy-pending","ownerless-ready-for-adoption"]);
    function noteSetup(result) {
      if (!fictionalPreview) return;
      overlay.dataset.we01SetupResult = result?.ok === true ? "ok" : "denied";
      overlay.dataset.we01SetupReason = setupReasons.has(result?.reason) ? result.reason : "other";
      overlay.dataset.we01SetupStage = OWNERLESS_CONTINUE_STAGES.includes(result?.stage) || result?.stage === "adopted" ? result.stage : "other";
    }
    function setOwnerlessBusy(value) {
      busy = value === true;
      if (busy && fictionalPreview) {
        overlay.dataset.we01SetupResult = "pending";
        overlay.dataset.we01SetupReason = "other";
        overlay.dataset.we01SetupStage = "other";
      }
      primary.disabled = busy;
      createAccount.disabled = busy;
      recovery.disabled = busy;
      if (chooseAccount) chooseAccount.disabled = busy;
      cancel.disabled = busy;
      restart.disabled = busy;
      if (busy) focusDialogFallback();
    }
    function transitionOwnerless(mode) {
      if (show(mode)) return true;
      // Another protected dialog owns interaction. Never leave the previous
      // Create/Continue action active. Durable runtime custody is unchanged.
      ownerlessActivationId = null;
      overlay.hidden = true;
      if (fictionalPreview) overlay.dataset.we01SetupResult = "blocked";
      return false;
    }
    function setupFailureCopy(result) {
      switch (result?.reason) {
        case "ownerless-target-stale": return "The current Pocket changed before setup could continue.";
        case "ownerless-account-ready-failed":
        case "first-create-authentication-failed": return "Pocket could not confirm account setup. The writing surface has not opened.";
        case "ownerless-account-binding-attention": return "Pocket could not confirm that this account is available for a new Pocket.";
        case "ownerless-foundation-unavailable":
        case "ownerless-first-create-unavailable": return "Pocket could not access setup. Close this window before trying again.";
        default: return "Synced Pocket setup needs attention before it can continue.";
      }
    }
    function ownerlessAttention(copy) {
      ownerlessActivationId = null;
      if (transitionOwnerless("ownerless-attention")) status.textContent = copy || "Synced Pocket setup needs attention before it can continue.";
    }
    function ownerlessContinue(activationId, copy = "") {
      ownerlessActivationId = activationId;
      if (transitionOwnerless("ownerless-continue")) status.textContent = copy;
    }
    function handleOwnerlessStartResult(result) {
      if (result?.ok === true
          && result.status === "existing-pocket"
          && validOwnerlessIdentifier(result.syncedPocketId)) {
        ownerlessAttention("This account already has a Synced Pocket. Use Open to open it.");
        return;
      }
      if (result?.ok === false
          && result.reason === "ownerless-attempt-exists"
          && validOwnerlessIdentifier(result.activationId)) {
        ownerlessContinue(result.activationId);
        return;
      }
      if (result?.ok === true
          && result.reason === "ownerless-account-ready"
          && result.stage === "account-ready"
          && result.locallyDurable === true
          && validOwnerlessIdentifier(result.activationId)) {
        ownerlessContinue(result.activationId);
        return;
      }
      if (result?.ok === false
          && result.locallyDurable === true
          && result.resumable === true
          && validOwnerlessIdentifier(result.activationId)) {
        ownerlessContinue(result.activationId);
        return;
      }
      ownerlessAttention(setupFailureCopy(result));
    }
    // Presentation only, invoked after successful authorised adoption/open.
    // Never open Paper from a render, a pending attempt, or a denied result.
    function openPrimaryPaperWorkspace() {
      if (!fictionalPreview || busy || discovering || !overlay.hidden
          || owner()?.ownerKind !== "synced" || global.canShowPocketTree?.() !== true
          || global.canModifyPocket?.() !== true) return false;
      try { return global.PocketNodePopoutEditor?.openLastSavedPaper?.() === true; }
      catch (_error) { return false; }
    }
    function handleOwnerlessContinueResult(result, activationId) {
      const sameActivation = validOwnerlessIdentifier(result?.activationId)
        && result.activationId === activationId;
      if (result?.ok === true
          && result.reason === "ownerless-activated"
          && result.stage === "adopted"
          && result.adopted === true
          && sameActivation
          && validOwnerlessIdentifier(result.syncedPocketId)) {
        ownerlessActivationId = null;
        overlay.hidden = true;
        // Adoption installs the authorised owner but does not mount Main.
        // Reconcile shell visibility and render through the existing gates.
        global.refreshMeta();
        global.renderTree();
        refresh();
        if (global.canShowPocketTree?.() === true && !openPrimaryPaperWorkspace()) {
          const paper = document.querySelector("#treeRoot.we01PaperPreview .we01BlankPaper .emptyStateAction");
          if (paper instanceof global.HTMLElement) paper.focus({ preventScroll: true });
          else global.refocusTreeNavigation?.();
        }
        return;
      }
      if (result?.ok === true
          && result.locallyDurable === true
          && result.adopted !== true
          && sameActivation
          && OWNERLESS_CONTINUE_STAGES.includes(result.stage)) {
        ownerlessContinue(activationId);
        return;
      }
      if (result?.ok === false && result.resumable === true && sameActivation) {
        ownerlessContinue(activationId);
        return;
      }
      ownerlessAttention(setupFailureCopy(result));
    }
    async function runOwnerlessStart(accountPath) {
      if (busy || discovering || !ownerlessCapable || !["existing-unbound", "new-account"].includes(accountPath)) return;
      if (fictionalPreview && accountPath !== "new-account") {
        ownerlessAttention("This fictional setup requires a new account.");
        return;
      }
      if (!eligibleCreate(owner())) {
        ownerlessAttention("The current Pocket changed before setup could begin.");
        return;
      }
      setOwnerlessBusy(true);
      status.textContent = "Setting up Synced Pocket…";
      let result;
      try {
        result = await integration.startOwnerlessFirstCreate(fictionalPreview && accountPath === "new-account"
          ? { accountPath, initialDocument: "blank" } : { accountPath });
      } catch (_error) {
        result = { ok: false, reason: "ownerless-first-create-unavailable" };
      }
      noteSetup(result);
      setOwnerlessBusy(false);
      handleOwnerlessStartResult(result);
      refresh();
    }
    async function runOwnerlessContinue() {
      if (busy || discovering || !ownerlessCapable || !validOwnerlessIdentifier(ownerlessActivationId)) return;
      const activationId = ownerlessActivationId;
      setOwnerlessBusy(true);
      status.textContent = "Continuing Synced Pocket setup…";
      let result;
      try {
        result = await integration.continueOwnerlessFirstCreate({ activationId });
      } catch (_error) {
        result = { ok: false, reason: "ownerless-first-create-unavailable" };
      }
      noteSetup(result);
      setOwnerlessBusy(false);
      handleOwnerlessContinueResult(result, activationId);
      refresh();
    }
    async function run(mode) {
      if (busy || discovering || ["recovery-discovery", "recovery-attention"].includes(mode)) return;
      clearOpenDiagnostic();
      if (mode === "open" && chooseAccount) chooseAccount.hidden = true;
      busy = true;
      primary.disabled = true;
      recovery.disabled = true;
      if (chooseAccount) chooseAccount.disabled = true;
      cancel.disabled = true;
      restart.disabled = true;
      focusDialogFallback();
      status.textContent = mode === "open" ? "Opening synced Pocket…"
        : mode === "recovery-restart" ? "Restarting recovery…"
          : mode.startsWith("recovery") ? "Recovering synced Pocket…" : "Setting up Sync…";
      let result;
      try {
        result = mode === "open" ? await integration.openExisting(openExistingInput || undefined)
          : mode === "continue" ? await integration.resume({ activationId: continuation })
            : mode === "recovery-continue" ? await integration.resumeRecovery({ recoveryAttemptId: continuation })
              : mode === "recovery-restart" ? await integration.restartLegacyRecovery({ recoveryAttemptId: continuation })
                : mode === "recovery" ? await integration.recoverExisting() : await integration.activate();
      } catch (_error) { result = { ok: false, reason: "sync-unavailable" }; }
      busy = false;
      primary.disabled = false;
      recovery.disabled = false;
      if (chooseAccount) chooseAccount.disabled = false;
      cancel.disabled = false;
      restart.disabled = false;
      if (result?.ok === true && result?.recoveryRestarted === true) {
        continuation = null;
        restartEligible = false;
        show("recovery");
        refresh();
        return;
      }
      if (result?.ok === true) {
        clearOpenDiagnostic();
        incomingPreview?.clearIdle();
        overlay.hidden = true;
        continuation = null;
        refresh();
        openPrimaryPaperWorkspace();
        return;
      }
      if (result?.reason === "local-activation-attention") {
        show("local-activation-attention");
        if (mode === "open") showOpenDiagnostic();
        refresh();
        return;
      }
      if (result?.resumable === true && typeof result.recoveryAttemptId === "string") {
        continuation = result.recoveryAttemptId;
        primary.dataset.mode = "recovery-continue";
        primary.textContent = "Continue recovery";
      } else if (result?.locallyDurable === true && result?.resumable === false
          && typeof result.recoveryAttemptId === "string") {
        continuation = result.recoveryAttemptId;
        restartEligible = result.restartable === true;
        show("recovery-attention");
      } else if (primary.dataset.mode === "recovery-continue") {
        continuation = null;
        primary.dataset.mode = "recovery";
        primary.textContent = "Use recovery copy";
        title.textContent = "Use recovery copy";
        body.textContent = integration.localBackupRecovery === true
          ? "Choose your recovery copy and where to save its replacement. Then create a new passkey and approve it with your separate backup passkey."
          : "Pocket will ask for your saved Recovery Copy, create a passkey for this device, then ask where to save the replacement Recovery Copy.";
      } else if (result?.resumable === true && typeof result.activationId === "string") {
        continuation = result.activationId;
        primary.dataset.mode = "continue";
        primary.textContent = "Continue setup";
      }
      status.textContent = message(result);
      if (mode === "open") incomingPreview?.clearIdle();
      if (mode === "open" && result?.reason === "synced-pocket-not-configured" && chooseAccount) {
        chooseAccount.hidden = false;
      }
      if (mode === "open") showOpenDiagnostic();
      refresh();
    }
    async function resolveDirtySwitch(decision) {
      if (busy || discovering || !switchTarget) return;
      busy = true;
      primary.disabled = true;
      recovery.disabled = true;
      cancel.disabled = true;
      focusDialogFallback();
      status.textContent = decision === "save" ? "Saving local changes…" : "Preparing to open Synced Pocket…";
      let result;
      try {
        if (decision === "save") result = await integration.saveSwitchTarget?.(switchTarget);
        else {
          const discardTarget = integration.discardSwitchTarget?.(switchTarget);
          result = discardTarget ? { ok: true, discardTarget } : { ok: false, reason: "additional-device-target-dirty" };
        }
      } catch (_error) { result = { ok: false, reason: decision === "save" ? "save-failed" : "additional-device-target-dirty" }; }
      busy = false;
      primary.disabled = false;
      recovery.disabled = false;
      cancel.disabled = false;
      if (result?.ok !== true) {
        status.textContent = message(result);
        refresh();
        return;
      }
      const current = owner();
      if (!current || current.ownerKind !== switchTarget.ownerKind || current.id !== switchTarget.id) {
        status.textContent = message({ ok: false, reason: "source-session-changed" });
        refresh();
        return;
      }
      openExistingInput = decision === "discard" ? { discardTarget: result.discardTarget } : null;
      switchTarget = null;
      beginExistingOpen(current);
    }
    function beginExistingOpen(session) {
      if (["json", "vault"].includes(session?.ownerKind)) {
        show("open");
        return;
      }
      if (typeof integration.findRecoveryAttempt !== "function") {
        show("open");
        return;
      }
      if (!show("recovery-discovery")) return;
      discovering = true;
      refresh();
      const version = ++discoveryVersion;
      void (async () => {
        let found;
        try { found = await integration.findRecoveryAttempt(); }
        catch (_error) { found = { ok: false, reason: "recovery-discovery-needs-attention" }; }
        const current = owner();
        if (version !== discoveryVersion || overlay.hidden || busy || !eligibleOpen(current)
            || current?.ownerKind !== session.ownerKind || current?.id !== session.id) return;
        discovering = false;
        if (found?.ok === true && typeof found.recoveryAttemptId === "string") {
          restartEligible = false;
          continuation = found.recoveryAttemptId;
          show("recovery-continue");
        } else if (found?.ok === true) {
          restartEligible = false;
          show("open");
        } else {
          continuation = found?.restartable === true && typeof found?.recoveryAttemptId === "string"
            ? found.recoveryAttemptId : null;
          restartEligible = found?.restartable === true;
          show("recovery-attention");
          status.textContent = message(found);
        }
      })();
    }
    function beginCreateNew() {
      if (busy || discovering || !overlay.hidden || !eligibleCreate(owner())) return false;
      ownerlessActivationId = null;
      if (fictionalPreview) {
        overlay.dataset.we01SetupResult = "idle";
        overlay.dataset.we01SetupReason = "other";
        overlay.dataset.we01SetupStage = "other";
      }
      return show("ownerless-create");
    }
    beginCreateNewInstalled = beginCreateNew;

    function begin(intent = "default") {
      if (discovering) return;
      const session = owner();
      if (eligibleOpen(session) && (intent === "open" || !eligibleActivation(session))) {
        if (["json", "vault"].includes(session?.ownerKind) && dirtyStandalonePe()) {
          show("pe-blocked");
          return;
        }
        if (dirtyLocal(session)) {
          const target = integration.captureSwitchTarget?.();
          if (!target || target.ownerKind !== session.ownerKind || target.id !== session.id || !show("switch")) return;
          switchTarget = target;
          return;
        }
        openExistingInput = null;
        beginExistingOpen(session);
      }
      else if (eligibleActivation(session)) show(continuation ? "continue" : "activate");
    }
    button.addEventListener("click", () => begin("default"));
    topbarButton.addEventListener("click", () => begin("open"));
    primary.addEventListener("click", () => {
      if (primary.dataset.mode === "ownerless-create") void runOwnerlessStart("existing-unbound");
      else if (primary.dataset.mode === "ownerless-continue") void runOwnerlessContinue();
      else if (primary.dataset.mode === "switch") void resolveDirtySwitch("save");
      else void run(primary.dataset.mode);
    });
    createAccount.addEventListener("click", () => {
      if (!busy && !discovering && primary.dataset.mode === "ownerless-create") {
        void runOwnerlessStart("new-account");
      }
    });
    recovery.addEventListener("click", () => {
      if (primary.dataset.mode === "switch") void resolveDirtySwitch("discard");
      else if (!busy && !discovering && eligibleOpen(owner())) show("recovery");
    });
    chooseAccount?.addEventListener("click", () => {
      if (busy || discovering || chooseAccount.hidden || primary.dataset.mode !== "open" || !eligibleOpen(owner())) return;
      openExistingInput = { ...(openExistingInput || {}), accountSelection: "choose-another" };
      void run("open");
    });
    restart.addEventListener("click", () => void run("recovery-restart"));
    cancel.addEventListener("click", close);
    document.addEventListener("keydown", (event) => {
      if (overlay.hidden || document.getElementById("pocketPersonalRecoveryStep")?.open) return;
      if (event.key === "Tab") {
        keepDialogTab(event);
        return;
      }
      if (event.key === "Escape" && !busy) {
        event.preventDefault();
        event.stopPropagation?.();
        close();
      }
      // During busy Open, Escape is owned by Sync: no cancellation, no
      // Main Escape action, no synthetic keyboard consumption.
    }, true);
    global.addEventListener?.("pocket-owner-state-changed", refresh);
    refreshInstalled = refresh;
    refresh();
    if (global.canShowPocketTree?.() === false && typeof global.renderTree === "function") {
      global.renderTree();
    }
    return true;
  }

  global.PocketSyncUi = Object.freeze({
    install,
    refresh: () => refreshInstalled(),
    canOpenExisting: () => canOpenExistingInstalled() === true,
    canCreateNew: () => canCreateNewInstalled() === true,
    beginCreateNew: () => beginCreateNewInstalled() === true,
    isDialogOpen: () => installedDialogOpen() === true,
  });
})(typeof window !== "undefined" ? window : globalThis);
