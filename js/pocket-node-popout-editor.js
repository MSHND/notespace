/* Standalone node popout editor.
   This editor reads directly from nodeMap/state and saves directly back to the
   node. It deliberately does not read the retired inline details editor fields
   or recover browser drafts. */

(function initialisePocketNodePopoutEditor(global) {
  "use strict";

  function clean(value, max = 80) {
    return typeof cleanText === "function" ? cleanText(value, max) : String(value || "").trim().slice(0, max);
  }

  function popoutModel() {
    if (!global.PocketNodePopoutModel || typeof global.PocketNodePopoutModel.buildPayload !== "function" || typeof global.PocketNodePopoutModel.classifyNodeEditor !== "function" || typeof global.PocketNodePopoutModel.prepareSave !== "function") {
      throw new Error("PocketNodePopoutModel is not loaded.");
    }
    return global.PocketNodePopoutModel;
  }

  function popoutWindow() {
    if (!global.PocketNodePopoutWindow || typeof global.PocketNodePopoutWindow.open !== "function") {
      throw new Error("PocketNodePopoutWindow is not loaded.");
    }
    return global.PocketNodePopoutWindow;
  }

  function popoutTarget() {
    if (!global.PocketNodePopoutTarget || typeof global.PocketNodePopoutTarget.get !== "function" || typeof global.PocketNodePopoutTarget.getById !== "function") {
      throw new Error("PocketNodePopoutTarget is not loaded.");
    }
    return global.PocketNodePopoutTarget;
  }

  function open(input, options = {}) {
    if (integratedPaper) return false;
    if (typeof global.requirePocketFileForChanges === "function" && !global.requirePocketFileForChanges()) return false;
    const node = popoutTarget().get(input);
    if (!node) {
      if (typeof setStatus === "function") setStatus("Select an item first.", "warn");
      console.warn("[node popout editor] no node");
      return false;
    }

    const payload = popoutModel().buildPayload(node);
    if (options.paperMode === true) {
      // Avoid silently projecting older dual/outline data into a new editor.
      if (payload.readOnly || !["v2", "details"].includes(payload.contentKind)) {
        if (typeof setStatus === "function") setStatus("This item needs its existing editor.", "warn");
        return false;
      }
      return openIntegratedPaper(payload, { returnToFilter: options.returnToFilter === true });
    }
    if (!popoutWindow().open(payload)) return false;
    console.info("[node popout editor] opened");
    return true;
  }

  function hasUnsavedOps() {
    if (typeof global.getPocketUnsavedOperationCount !== "function") return true;
    return Number(global.getPocketUnsavedOperationCount()) > 0;
  }

  function rejection(reason, message, status, extra = {}) {
    if (typeof setStatus === "function" && status) {
      setStatus(status, "warn", { durationMs: 7200 });
    }
    return {
      ok: false,
      changed: false,
      reason,
      message,
      status,
      ...extra
    };
  }

  function sourceIdentityFromPayload(payload) {
    return {
      fileSessionId: payload?.fileSessionId,
      sourceFileName: payload?.sourceFileName,
      sourcePipSession: payload?.sourcePipSession,
      sourceOwnerKind: payload?.sourceOwnerKind,
      sourceVaultSessionId: payload?.sourceVaultSessionId,
    };
  }

  function validateSourceIdentity(payload) {
    const identity = sourceIdentityFromPayload(payload);
    const validShape = Number.isSafeInteger(identity.fileSessionId)
      && identity.fileSessionId >= 0
      && typeof identity.sourceFileName === "string"
      && identity.sourceFileName.length <= 120
      && typeof identity.sourcePipSession === "boolean"
      && ["json", "vault", "synced", "detached"].includes(identity.sourceOwnerKind)
      && typeof identity.sourceVaultSessionId === "string"
      && identity.sourceVaultSessionId.length <= 120
      && (identity.sourceOwnerKind !== "vault" || identity.sourceVaultSessionId.length > 0);
    if (!validShape || typeof global.isPocketEditorSourceIdentityCurrent !== "function") {
      return rejection(
        "missing-source-identity",
        "Pocket could not verify where this editor belongs. Nothing was changed. Close and reopen the item before saving.",
        "Editor source could not be verified — not saved"
      );
    }
    if (!global.isPocketEditorSourceIdentityCurrent(identity)) {
      return rejection(
        "file-session-changed",
        "Pocket is now using a different file. Your editor changes were not applied. Copy anything you need, close this editor, and reopen the item from the current file.",
        "Different Pocket file — not saved"
      );
    }
    return null;
  }

  function nextNodeUpdatedAt(previous) {
    const next = typeof nowIso === "function" ? nowIso() : new Date().toISOString();
    const previousMs = Date.parse(clean(previous, 40));
    const nextMs = Date.parse(next);
    if (Number.isFinite(previousMs) && Number.isFinite(nextMs) && nextMs <= previousMs) {
      try {
        return new Date(previousMs + 1).toISOString();
      } catch (_error) {}
    }
    return next;
  }

  function cloneNodeForRollback(node) {
    try { return JSON.parse(JSON.stringify(node)); }
    catch (_error) { return null; }
  }

  function restoreNodeFromRollback(node, snapshot) {
    if (!node || !snapshot || typeof snapshot !== "object") return false;
    Object.keys(node).forEach((key) => { delete node[key]; });
    Object.assign(node, snapshot);
    return true;
  }

  function largeJsonOutlineSave(prepared, payload) {
    return prepared.contentChanged === true
      && payload?.sourceOwnerKind === "json"
      && global.capturePocketFileSaveSession?.()?.ownerKind === "json";
  }

  function verifyLargeJsonOutlineEnvelope() {
    const policy = global.PocketOutlinePersistencePolicy;
    let data;
    try {
      const prospective = typeof global.buildPocketPayload === "function"
        ? global.buildPocketPayload()
        : null;
      data = prospective ? `${JSON.stringify(prospective, null, 2)}\n` : "";
    } catch (_error) {
      return { ok: false, reason: "large-outline-local-envelope-unavailable" };
    }
    if (!policy || typeof policy.allowsLocalFileText !== "function" || !policy.allowsLocalFileText(data)) {
      return { ok: false, reason: "large-outline-local-file-too-large" };
    }
    return { ok: true };
  }

  function applyPayload(payload, options = {}) {
    if (typeof global.isPocketFilePermissionPromptOpen === "function"
        && global.isPocketFilePermissionPromptOpen()) {
      return rejection(
        "file-permission-pending",
        "Finish opening the new file, or cancel, before saving this editor. Your editor changes are still here.",
        "New Pocket file decision — not saved"
      );
    }
    if (typeof global.canModifyPocket !== "function" || !global.canModifyPocket()) {
      return rejection(
        "no-pocket-file",
        "Pocket does not have a current writable file. Nothing was changed.",
        "No writable Pocket file — not saved"
      );
    }

    const sourceIssue = validateSourceIdentity(payload);
    if (sourceIssue) return sourceIssue;

    const fullId = clean(payload?.id, Number.MAX_SAFE_INTEGER);
    if (!fullId || fullId.length > 80) {
      return rejection(
        "missing-node",
        "This item no longer exists. Your editor changes were not applied.",
        "Item no longer exists — not saved"
      );
    }
    const id = clean(fullId, 80);
    const node = popoutTarget().getById(id);
    if (!node) {
      return rejection(
        "missing-node",
        "This item no longer exists. Your editor changes were not applied.",
        "Item no longer exists — not saved"
      );
    }

    const originalUpdatedAt = typeof payload?.originalUpdatedAt === "string"
      ? payload.originalUpdatedAt.trim()
      : "";
    if (!originalUpdatedAt || originalUpdatedAt.length > 40) {
      return rejection(
        "missing-node-revision",
        "Pocket could not verify where this editor belongs. Nothing was changed. Close and reopen the item before saving.",
        "Editor revision could not be verified — not saved"
      );
    }
    const currentUpdatedAt = clean(node.updatedAt, 40);
    if (!currentUpdatedAt || originalUpdatedAt !== currentUpdatedAt) {
      return rejection(
        "node-revision-changed",
        "This item changed after the editor was opened. Your changes were not applied. Copy anything you need, then close and reopen the item.",
        "Item changed elsewhere — not saved"
      );
    }

    const model = popoutModel();
    const currentEditor = model.classifyNodeEditor(node);
    if (currentEditor.kind === "unsupported-or-malformed") {
      return rejection(
        "unsupported-editor",
        "This item uses editor data that this Pocket version cannot safely edit. Nothing was changed.",
        "Unsupported editor data — not saved",
        {
          id: id,
          label: clean(node.label, 220),
          readOnly: true,
        }
      );
    }

    const prepared = model.prepareSave(node, payload);
    if (!prepared.ok) {
      return rejection(
        prepared.reason || "invalid-save-payload",
        prepared.message || "Pocket could not safely apply this editor save. Nothing was changed.",
        prepared.status || "Editor save was rejected",
        {
          ...prepared,
          ok: false,
          changed: false,
          id,
          label: clean(node.label, 220),
        }
      );
    }

    const sourceIdentity = sourceIdentityFromPayload(payload);
    if (!prepared.changed) {
      if (options.quiet !== true && typeof setStatus === "function") setStatus("No editor changes to save.", "ok");
      return {
        ok: true,
        changed: false,
        id,
        label: prepared.beforeLabel,
        reason: "unchanged",
        nodeUpdatedAt: currentUpdatedAt,
        sourceIdentity,
      };
    }

    const needsLargeOutlineSafety = largeJsonOutlineSave(prepared, payload);
    const rollback = needsLargeOutlineSafety ? cloneNodeForRollback(node) : null;
    if (needsLargeOutlineSafety && !rollback) {
      return rejection(
        "large-outline-rollback-unavailable",
        "Pocket could not prepare a safe rollback for this large Outline. Nothing was changed.",
        "Large Outline safety check failed — not saved"
      );
    }
    const updatedAt = nextNodeUpdatedAt(currentUpdatedAt);
    if (prepared.titleChanged) node.label = prepared.nextLabel;
    if (prepared.contentChanged) {
      if (prepared.nextDetails) node.details = prepared.nextDetails;
      else delete node.details;
      if (prepared.editorMeta) node.editor = prepared.editorMeta;
      else delete node.editor;
    }
    node.updatedAt = updatedAt;

    if (rollback) {
      const safety = verifyLargeJsonOutlineEnvelope();
      if (!safety.ok) {
        restoreNodeFromRollback(node, rollback);
        return rejection(
          safety.reason,
          safety.reason === "large-outline-local-file-too-large"
            ? "This editor document would create a Pocket file that cannot be safely reopened. Nothing was changed."
            : "Pocket could not retain a complete current safety copy for this large Outline. Nothing was changed.",
          safety.reason === "large-outline-local-file-too-large"
            ? "Editor document is too large for this Pocket file — not saved"
            : "Large Outline safety copy failed — not saved"
        );
      }
    }

    const changedSections = [];
    if (prepared.titleChanged) changedSections.push("title");
    if (prepared.contentChanged) changedSections.push("content");
    const changedSection = changedSections.join("-and-");
    const operation = typeof recordOp === "function"
      ? recordOp({ type: "details_edit", id: id, path: typeof getPath === "function" ? getPath(id) : "", changed: changedSection })
      : null;
    if (typeof global.capturePocketStarlingNodePayload === "function") {
      global.capturePocketStarlingNodePayload(operation?.seq, node);
    }
    if (typeof refreshMeta === "function") refreshMeta();
    if (typeof renderTree === "function") renderTree();
    if (typeof focusRowByNodeId === "function") focusRowByNodeId(id, { instant: true });
    if (typeof saveWorkspaceState === "function") saveWorkspaceState();
    if (typeof persistPipSnapshot === "function") persistPipSnapshot();
    if (options.quiet !== true && typeof setStatus === "function") setStatus(`Saved editor content for "${clean(node.label, 80)}".`, "ok");
    console.info("[node popout editor] saved", { changed: changedSection });
    return {
      ok: true,
      changed: true,
      id,
      label: clean(node.label, 220),
      reason: "changed",
      nodeUpdatedAt: node.updatedAt,
      sourceIdentity,
      rollback,
      largeJsonOutline: needsLargeOutlineSafety,
    };
  }

  function apply(payload, options = {}) {
    const result = applyPayload(payload, options);
    return options.returnDetails === true ? result : result.ok === true;
  }

  async function applyAndSave(payload, options = {}) {
    const opsBeforeApply = Array.isArray(state.ops) ? state.ops.length : 0;
    const applied = applyPayload(payload, { quiet: true });
    if (!applied.ok) {
      return { ...applied, ok: false, applied: false, changed: false, exported: false, reason: applied.reason || "apply-failed" };
    }

    if (!applied.changed && !hasUnsavedOps() && options.exportUnchanged !== true) {
      if (typeof setStatus === "function") setStatus("No editor changes to save.", "ok");
      return {
        ok: true,
        applied: false,
        changed: false,
        exported: false,
        reason: "unchanged",
        nodeUpdatedAt: applied.nodeUpdatedAt,
        sourceIdentity: applied.sourceIdentity,
      };
    }

    if (applied.largeJsonOutline === true) {
      const safetyStored = typeof global.saveLocalSafetySnapshotDurably === "function"
        && await global.saveLocalSafetySnapshotDurably("large-outline-before-truth-save") === true;
      if (!safetyStored) {
        restoreNodeFromRollback(popoutTarget().getById(applied.id), applied.rollback);
        const rolledBackSequences = (Array.isArray(state.ops) ? state.ops : [])
          .slice(opsBeforeApply)
          .map((operation) => Number(operation?.seq) || 0);
        state.ops = Array.isArray(state.ops) ? state.ops.slice(0, opsBeforeApply) : [];
        if (typeof global.resetPocketOperationAnchor === "function") global.resetPocketOperationAnchor();
        if (typeof global.discardPocketStarlingOwnerWorkingOperations === "function") {
          for (const sequence of rolledBackSequences) global.discardPocketStarlingOwnerWorkingOperations(sequence);
        }
        return rejection(
          "large-outline-safety-copy-failed",
          "Pocket could not retain a complete current safety copy for this large Outline. Nothing was changed.",
          "Large Outline safety copy failed — not saved"
        );
      }
    }

    if (typeof exportTree !== "function") {
      if (typeof setStatus === "function") setStatus("Editor saved locally. Main save is not available here.", "warn", { durationMs: 5200 });
      if (typeof flashSaveChip === "function") flashSaveChip("save*");
      return {
        ok: false,
        applied: true,
        changed: applied.changed,
        exported: false,
        reason: "export-unavailable",
        nodeUpdatedAt: applied.nodeUpdatedAt,
        sourceIdentity: applied.sourceIdentity,
      };
    }

    if (typeof flashSaveChip === "function") flashSaveChip("saving");
    if (typeof setStatus === "function") setStatus("Saving editor content and truth file...", "ok", { durationMs: 3200 });

    try {
      const exported = await exportTree({ ...(options.exportOptions || {}), returnDetails: true });
      if (exported && exported.ok === true) {
        return {
          ok: true,
          applied: true,
          changed: applied.changed,
          exported: true,
          reason: "exported",
          exportReason: exported.reason || "truth-file",
          target: exported.target || "truth-file",
          nodeUpdatedAt: applied.nodeUpdatedAt,
          sourceIdentity: exported.sourceIdentity || applied.sourceIdentity,
        };
      }
      if (exported && exported.downloaded === true) {
        return {
          ok: false,
          applied: true,
          changed: applied.changed,
          exported: false,
          downloaded: true,
          reason: "downloaded-copy",
          nodeUpdatedAt: applied.nodeUpdatedAt,
          sourceIdentity: applied.sourceIdentity,
        };
      }
      const reason = exported && typeof exported.reason === "string"
        ? (exported.reason === "unsupported" ? "export-unavailable" : exported.reason)
        : "export-failed";
      return {
        ok: false,
        applied: true,
        changed: applied.changed,
        exported: false,
        reason,
        nodeUpdatedAt: applied.nodeUpdatedAt,
        sourceIdentity: applied.sourceIdentity,
      };
    } catch (error) {
      console.error("[node popout editor] apply and save failed", error);
      if (typeof setStatus === "function") setStatus("Editor content saved locally, but the truth file save failed.", "warn", { durationMs: 6200 });
      if (typeof flashSaveChip === "function") flashSaveChip("save*");
      return {
        ok: false,
        applied: true,
        changed: applied.changed,
        exported: false,
        reason: "write-failed",
        nodeUpdatedAt: applied.nodeUpdatedAt,
        sourceIdentity: applied.sourceIdentity,
      };
    }
  }


  // Paper uses the already-loaded Main document, canonical node model and
  // guarded applyAndSave below. No child window or additional script delivery.
  let integratedPaper = null;
  // Presentation-only generation: deferred Tree focus must not cross Paper ownership.
  let paperFocusGeneration = 0;
  function getPaperFocusGeneration() { return paperFocusGeneration; }
  function isIntegratedPaperOpen() { return integratedPaper !== null; }
  function hasIntegratedPaperDraft() {
    const s = integratedPaper;
    return !!s && (s.dirty || s.busy || s.appliedPending);
  }
  function paperAuthorityCurrent(payload) {
    try {
      return typeof global.isPocketEditorSourceIdentityCurrent === "function"
        && global.isPocketEditorSourceIdentityCurrent(sourceIdentityFromPayload(payload))
        && typeof global.canShowPocketTree === "function" && global.canShowPocketTree();
    } catch (_error) { return false; }
  }
  function refreshIntegratedPaperAuthority() {
    const s = integratedPaper;
    if (!s || s.invalid) return;
    if (paperAuthorityCurrent(s.payload) && (!s.creating || !s.copySource || paperCopySourceCurrent(s.copySource))) {
      // Refresh only the lawful, already retrieved presentation; never mutate Canon.
      s.refreshHistory?.();
      return;
    }
    s.clearHistory?.();
    // A forced source replacement must not leave the former source visible.
    // Preserve draft custody in memory only; no re-exposure or cross-source Save.
    s.invalid = true;
    s.field.value = "";
    s.field.hidden = true;
    s.field.readOnly = true;
    s.label.textContent = "Paper";
    s.label.removeAttribute("title");
    s.save.disabled = true;
    s.saveClose.disabled = true;
    s.saveNew.disabled = true;
    s.decisionSave.disabled = true;
    s.discard.disabled = false;
    s.warning.textContent = "This former-source draft is concealed. Exiting discards the private draft.";
    s.status.className = "paperStatus failed";
    s.status.textContent = "Pocket changed. This draft is concealed and cannot be saved here.";
  }
  // New Paper is a private memory draft, not a provisional Tree node.
  // Only explicit Save may enter the existing root capture transaction.
  function blankCaptureCurrent(payload) {
    return paperAuthorityCurrent(payload) && payload.sourceOwnerKind === "synced"
      && typeof global.canModifyPocket === "function" && global.canModifyPocket()
      && Array.isArray(state.nodes)
      && !state.inlineEdit?.id && !state.focusRootId && !hasUnsavedOps();
  }
  function openBlankPaper() {
    if (typeof global.capturePocketEditorSourceIdentity !== "function") return false;
    const identity = global.capturePocketEditorSourceIdentity();
    return openIntegratedPaper({ ...sourceIdentityFromPayload(identity),
      title: "New thought", text: "", body: "" }, { creating: true });
  }
  // Device-local presentation hint only. It is never a content cache or authority.
  const PAPER_NAVIGATION_KEY = "pocket.paper.navigation.v1";
  const navigationId = (value, max) => typeof value === "string"
    && value.length > 0 && value.length <= max && /^[A-Za-z0-9_-]+$/.test(value);
  function paperNavigationScope(payload) {
    try {
      if (typeof workingEditionPaperPreview !== "function" || !workingEditionPaperPreview()
          || !blankCaptureCurrent(payload)) return null;
      const boundary = global.PocketOwnerSaveBoundary;
      const session = boundary?.captureOwnerSaveSession?.();
      const id = session?.controllerSession?.syncedPocketId;
      if (session?.ownerKind !== "synced" || !navigationId(id,120)
          || boundary.isOwnerSaveSessionCurrent(session) !== true) return null;
      return id;
    } catch (_error) { return null; }
  }
  function rememberSavedPaperPosition(s, caret) {
    // Only called after truthful successful persistent Save and clean settlement.
    try {
      if (s.creating || s.dirty || s.busy || s.invalid || s.appliedPending
          || !navigationId(s.payload.id,80)) return;
      const scope = paperNavigationScope(s.payload);
      if (!scope) return;
      const node = popoutTarget().getById(s.payload.id);
      if (!node || isManagedSystemBucketNode(node)) return;
      const current = popoutModel().buildPayload(node);
      const versionTime = Date.parse(current.originalUpdatedAt);
      if (current.id !== s.payload.id || validateSourceIdentity(current)
          || current.readOnly || current.text !== s.field.value
          || !Number.isSafeInteger(versionTime) || !Number.isSafeInteger(caret)
          || caret < 0 || caret > current.text.length) return;
      // Fixed shape: one opaque Pocket id, opaque node id, revision time, caret.
      // No title, body, path, search, draft, credentials or source file name.
      global.localStorage.setItem(PAPER_NAVIGATION_KEY,
        JSON.stringify({pocketId:scope,nodeId:current.id,versionTime,caret}));
    } catch (_error) { /* Navigation storage is optional; never change Save result. */ }
  }
  function openLastSavedPaper() {
    if (integratedPaper || typeof global.capturePocketEditorSourceIdentity !== "function") return false;
    const identity = sourceIdentityFromPayload(global.capturePocketEditorSourceIdentity());
    const scope = paperNavigationScope(identity);
    if (!scope) return false;
    try {
      const raw = global.localStorage.getItem(PAPER_NAVIGATION_KEY);
      const hint = typeof raw === "string" && raw.length <= 512 ? JSON.parse(raw) : null;
      if (hint && typeof hint === "object" && !Array.isArray(hint)
          && Object.keys(hint).length === 4 && hint.pocketId === scope
          && navigationId(hint.nodeId,80) && Number.isSafeInteger(hint.versionTime)
          && Number.isSafeInteger(hint.caret) && hint.caret >= 0) {
        const node = popoutTarget().getById(hint.nodeId);
        if (node && node.id === hint.nodeId && !isManagedSystemBucketNode(node)) {
          const current = popoutModel().buildPayload(node);
          if (!current.readOnly && ["v2","details"].includes(current.contentKind)
              && typeof current.text === "string" && current.originalUpdatedAt
              && !validateSourceIdentity(current) && paperNavigationScope(current) === scope) {
            // A changed version is lawful current content, but its old caret
            // has no proven correspondence. Land at the end instead.
            const caret = Date.parse(current.originalUpdatedAt) === hint.versionTime
              ? Math.min(hint.caret,current.text.length) : current.text.length;
            if (openIntegratedPaper(current,{restoreCaret:caret})) return true;
          }
        }
      }
    } catch (_error) { /* Missing, malformed, unavailable or blocked hint. */ }
    return openBlankPaper();
  }
  // Context is an explicit current node selection, never a query or selectedId fallback.
  function capturePaperContext(parentId) {
    const node = popoutTarget().getById(parentId);
    if (!node || node.id !== parentId || isManagedSystemBucketNode(node)) return null;
    const payload = popoutModel().buildPayload(node);
    if (!payload.originalUpdatedAt || validateSourceIdentity(payload)) return null;
    return Object.freeze({ id: node.id, parentId: node.parentId || "root",
      updatedAt: payload.originalUpdatedAt, title: payload.title, path: payload.path || payload.title });
  }
  function contextParentCurrent(context) {
    if (!context) return true;
    const current = capturePaperContext(context.id);
    return !!current && current.parentId === context.parentId
      && current.updatedAt === context.updatedAt && current.title === context.title
      && current.path === context.path;
  }
  function openContextPaper(parentId, options = {}) {
    if (integratedPaper || typeof global.capturePocketEditorSourceIdentity !== "function") return false;
    const identity = sourceIdentityFromPayload(global.capturePocketEditorSourceIdentity());
    if (!blankCaptureCurrent(identity)) return false;
    const context = capturePaperContext(parentId);
    if (!context) return false;
    return openIntegratedPaper({ ...identity, title: "New thought in " + context.title,
      path: context.path, text: "", body: "" }, { creating: true, context,
      returnToFilter: options.returnToFilter === true });
  }
  // Content-only copy from an exact current source. Never clone authority or other metadata.
  function paperCopySourceCurrent(source) {
    if (!source || !navigationId(source.id,80)) return false;
    const node = popoutTarget().getById(source.id);
    if (!node || isManagedSystemBucketNode(node)) return false;
    const current = popoutModel().buildPayload(node);
    return paperAuthorityCurrent(current) && !current.readOnly && !validateSourceIdentity(current)
      && ["v2","details"].includes(current.contentKind) && current.id === source.id
      && current.originalUpdatedAt === source.versionTime && current.title === source.title
      && current.text === source.text && popoutTarget().getById(source.id) === node;
  }
  async function saveNewPaper(s) {
    if (s.creationAttempted || !blankCaptureCurrent(s.payload) || !contextParentCurrent(s.context)
        || (s.copySource && !paperCopySourceCurrent(s.copySource))
        || (s.context ? typeof insertChildUnder !== "function" : typeof addItemsFromPrimaryAction !== "function")
        || typeof commitInlineEdit !== "function"
        || typeof discardNewInlineProvisional !== "function") {
      return rejection("blank-capture-not-current", "New thought capture is no longer available.", "New thought not saved — draft retained");
    }
    const title = s.copySource && s.draft === s.copySource.text
      ? s.copySource.title : clean(s.draft.split("\n").find(line => line.trim()) || "", 220);
    if (!title) return rejection("blank-paper", "Write something before saving.", "Nothing written — not saved");
    const validated = popoutModel().validateSavePayload({ title, text: s.draft });
    if (!validated.ok) return validated;
    // Preflight the complete canonical document before touching the working Tree.
    const prepared = popoutModel().prepareSave({label: title}, {title, text: s.draft});
    if (!prepared.ok) return prepared;
    s.creationAttempted = true;
    let provisionalId = "";
    const parentId = s.context ? s.context.id : "root";
    try {
      if (s.context) insertChildUnder(parentId);
      else addItemsFromPrimaryAction({ rootOnly: true });
      provisionalId = state.inlineEdit?.id || "";
      if (!provisionalId || state.inlineEdit?.isNew !== true
          || state.nodes.find(node => node.id === provisionalId)?.parentId !== parentId
          || !paperAuthorityCurrent(s.payload) || !global.canModifyPocket()
          || !contextParentCurrent(s.context) || (s.copySource && !paperCopySourceCurrent(s.copySource))) {
        throw new Error("New thought placement refused");
      }
      // Capture time belongs to the new thought, not to its later edits or Tree placement.
      // Existing generic node extras travel through the same guarded insert payload.
      const provisional = popoutTarget().getById(provisionalId);
      if (!provisional || !paperAuthorityCurrent(s.payload)) throw new Error("Capture time source refused");
      provisional.paperCapturedAt = new Date().toISOString();
      if (s.copySource) provisional.paperCopiedFrom = {nodeId:s.copySource.id,versionTime:s.copySource.versionTime};
      const committed = commitInlineEdit(provisionalId, title);
      if (!committed?.ok || committed.id !== provisionalId) throw new Error("New thought commit refused");
      // Creation is now a local operation. Never create a second thought on retry.
      s.appliedPending = true;
      const node = popoutTarget().getById(provisionalId);
      if (!node || node.parentId !== parentId || !paperAuthorityCurrent(s.payload))
        throw new Error("Created thought unavailable");
      const next = popoutModel().buildPayload(node);
      if (validateSourceIdentity(next) || next.id !== provisionalId || !next.originalUpdatedAt)
        throw new Error("Created thought source refused");
      s.payload = next;
      s.creating = false;
      s.label.textContent = next.title;
      s.label.title = next.path || next.title;
      return await applyAndSave({ ...next, text: s.draft, body: s.draft,
        updatedAt: new Date().toISOString() }, { exportOptions: { downloadFallback: false } });
    } catch (_error) {
      // Only the existing verified provisional rollback may undo a blank root.
      if (provisionalId && paperAuthorityCurrent(s.payload)
          && state.inlineEdit?.id === provisionalId && state.inlineEdit?.isNew === true) {
        try { discardNewInlineProvisional(provisionalId, {isCurrent: () => paperAuthorityCurrent(s.payload)}); }
        catch (_ignored) {}
      }
      if (blankCaptureCurrent(s.payload)) {
        s.creationAttempted = false;
        s.appliedPending = false;
      } else {
        s.appliedPending = true;
      }
      return rejection("new-paper-save-incomplete", "New thought capture did not complete.", "New thought not saved — draft retained");
    }
  }
  function openIntegratedPaper(payload, options = {}) {
    const creating = options.creating === true;
    const context = creating ? options.context || null : null;
    if (integratedPaper || !paperAuthorityCurrent(payload) || validateSourceIdentity(payload)
        || typeof workingEditionPaperPreview !== "function" || !workingEditionPaperPreview()
        || typeof global.canModifyPocket !== "function" || !global.canModifyPocket()
        || popoutWindow().hasUnsavedChanges()
        || (typeof global.hasUnsavedDetailsEditorChanges === "function" && global.hasUnsavedDetailsEditorChanges())
        || (typeof global.hasUnsavedInlineTitleDraft === "function" && global.hasUnsavedInlineTitleDraft())
        || (creating ? !blankCaptureCurrent(payload) || !contextParentCurrent(context) : !payload.originalUpdatedAt)
        || typeof payload.text !== "string") return false;

    const doc = global.document;
    const dialog = doc.createElement("dialog");
    if (typeof dialog.showModal !== "function") return false;
    dialog.id = "pocketIntegratedPaper";
    dialog.className = "integratedPaper";
    dialog.setAttribute("aria-label", "Paper writing surface");
    const make = (tag, parent, className, label) => {
      const element = doc.createElement(tag);
      if (className) element.className = className;
      if (label) element.textContent = label;
      parent.appendChild(element);
      return element;
    };
    const normal = make("section", dialog, "paperMain");
    const bar = make("header", normal, "paperToolbar");
    const label = make("span", bar, "paperThought", payload.title);
    label.title = payload.path || payload.title;
    const status = make("span", bar, "paperStatus");
    status.id = "paperSaveState";
    status.setAttribute("aria-live", "polite");
    const button = (parent, text) => {
      const btn = make("button", parent, "chip paperButton", text);
      btn.type = "button";
      return btn;
    };
    const save = button(bar, "save"), saveClose = button(bar, "save & close");
    const saveNew = button(bar, "save & new");
    saveNew.title = context ? "Save this thought and begin another in the same context"
      : "Save this thought and begin a fresh Paper";
    const subordinateHere = button(bar, "Subordinate selected to current thought");
    const connectHere = button(bar, "Connect selected to current thought");
    subordinateHere.hidden = connectHere.hidden = true;
    const connectionSummary = make("span",bar,"paperConnectionSummary");
    connectionSummary.hidden = true;
    const returnFlow = button(bar, "Return to Flow");
    returnFlow.hidden = true;
    const close = button(bar, "Tree");
    close.setAttribute("aria-label", "Close editor");
    close.title = "Return to Tree";
    const filter = button(bar, "Filter");
    filter.title = "Find a thought in Pocket";
    const defaultCloseDestination = (!creating || context) && options.returnToFilter === true ? "filter" : "tree";
    let closeDestination = defaultCloseDestination;
    if (defaultCloseDestination === "filter") saveClose.title = "Save and return to Filter";
    const desk = make("div", normal, "paperDesk");
    const page = make("div", desk, "paperContinuousPage");
    const earlier = button(page, "Earlier thoughts");
    earlier.className = "paperHistoryMore";
    earlier.hidden = true;
    const historyBefore = make("div", page, "paperHistory");
    historyBefore.setAttribute("aria-label", "Previous thoughts");
    const field = make("textarea", page, "paperSheet");
    const historyAfter = make("div", page, "paperHistory");
    historyAfter.setAttribute("aria-label", "Later thoughts");
    const later = button(page, "Later thoughts");
    later.className = "paperHistoryMore";
    later.hidden = true;
    const writeNew = button(page, "Write a new thought");
    writeNew.className = "paperWriteNew";
    writeNew.hidden = true;
    field.id = "paperText";
    field.setAttribute("aria-label", "Paper");
    field.setAttribute("spellcheck", "true");
    field.setAttribute("placeholder", "Write here…");
    field.autofocus = true;
    field.value = payload.text;
    field.readOnly = true;
    save.disabled = saveClose.disabled = saveNew.disabled = true;
    const decision = make("section", dialog, "paperDecision");
    decision.hidden = true;
    decision.setAttribute("role", "dialog");
    decision.setAttribute("aria-modal", "true");
    decision.setAttribute("aria-label", "Unsaved changes");
    const warning = make("p", decision, "", "There are unsaved changes.");
    const decisionSave = button(decision, "Save & close");
    const discard = button(decision, "Exit without saving");
    const cancel = button(decision, "Go back to editing");
    const s = { payload: { ...payload }, dialog, field, label, save, saveClose, saveNew, status, warning, decisionSave, discard,
      draft: payload.text, dirty: false, busy: false, invalid: false, appliedPending: false, creating, context, creationAttempted: false, besideAnchor: null, copySource: null, copyPlacement: null, semanticPending: false };
    const owns = () => integratedPaper === s && dialog.isConnected && dialog.open;
    let historyLimit = 2, earlierExtra = 0, laterExtra = 0;
    // Native content sizing keeps selection and IME composition in one textarea.
    // Older browsers get a local height-only fallback, not a duplicate text mirror.
    const nativeGrowth = global.CSS?.supports?.("field-sizing", "content") === true;
    function fitPaperField() {
      if (nativeGrowth || !owns() || field.hidden || normal.hidden) return;
      const scroll = desk.scrollTop;
      field.style.height = "auto";
      field.style.height = field.scrollHeight + "px";
      desk.scrollTop = scroll;
    }
    function stopPaperSizing() {
      if (!nativeGrowth) global.removeEventListener("resize", fitPaperField);
    }
    const captureTime = node => {
      const raw = node?.paperCapturedAt;
      if (typeof raw !== "string" || raw.length !== 24) return null;
      const time = Date.parse(raw);
      return Number.isSafeInteger(time) && new Date(time).toISOString() === raw ? time : null;
    };
    // Only the existing complete, clean, current authorised owner projection is used.
    // No additional fetch, plaintext storage, hidden dependency lookup or authority grant.
    function historyScope() {
      return owns() && !s.invalid && !s.busy && !s.appliedPending
        ? paperNavigationScope(s.payload) : null;
    }
    // Device-local spatial presentation only. No content cache, canonical
    // mutation, hidden-neighbour reference, authority grant or sync promise.
    const layoutKey = "pocket.paper.layout.v1";
    const limitLayout = 128;
    const bound = (n,max) => Math.max(0,Math.min(max,Math.round(n)));
    const defaultLayout = () => ({mode:"flow",x:0,y:0,thread:true});
    function validLayout(v) {
      return v && typeof v === "object" && (Object.keys(v).length === 4 || (Object.keys(v).length === 5
          && navigationId(v.beside,80) && v.mode === "snap" && v.x === 18 && v.y === 0 && v.thread === false))
        && ["flow","snap","free"].includes(v.mode)
        && Number.isInteger(v.x) && v.x >= 0 && v.x <= 45
        && Number.isInteger(v.y) && v.y >= 0 && v.y <= 160
        && typeof v.thread === "boolean"
        && (v.mode !== "flow" || (!v.x && !v.y))
        && (v.mode !== "snap" || ([0,18,36].includes(v.x) && [0,32,64,96,128,160].includes(v.y)));
    }
    function readLayouts(scope) {
      try {
        const raw = global.localStorage.getItem(layoutKey);
        const p = typeof raw === "string" && raw.length <= 32768 ? JSON.parse(raw) : null;
        if (!p || p.pocketId !== scope || !Array.isArray(p.rows) || p.rows.length > limitLayout) return new Map();
        return new Map(p.rows.filter(v => Array.isArray(v) && v.length === 2
          && navigationId(v[0],80) && validLayout(v[1])));
      } catch (_error) { return new Map(); }
    }
    function rowLayout(row) {
      return {mode:row.dataset.paperMode || "flow",x:Number(row.dataset.paperX || 0),
        y:Number(row.dataset.paperY || 0),thread:row.dataset.paperThread !== "false"};
    }
    function drawLayout(row,v) {
      // A beside hint is only displayed as a pair when its active editor and lawful anchor are present.
      if (v.beside) v = defaultLayout();
      row.dataset.paperMode = v.mode;
      row.dataset.paperPlacement = v.mode === "flow" ? "flow" : "side";
      row.dataset.paperX = String(v.x);
      row.dataset.paperY = String(v.y);
      row.dataset.paperThread = String(v.thread);
      row.style.setProperty("--paper-place-x",v.x + "%");
      row.style.setProperty("--paper-place-y",v.y + "px");
      row.querySelector(".paperLayoutMode").value = v.mode;
      const thread = row.querySelector(".paperLayoutThread");
      thread.setAttribute("aria-pressed",String(v.thread));
      thread.textContent = v.thread ? "Hide thread" : "Show thread";
      thread.disabled = v.mode === "flow";
      const curve = row.querySelector(".paperChronologyThread");
      curve.style.display = v.mode !== "flow" && v.thread && (v.x || v.y) ? "block" : "none";
      curve.style.width = "calc(" + v.x + "% + 8px)";
      curve.style.height = (v.y + 24) + "px";
    }
    function storeLayout(row,entry,v) {
      const scope = historyScope();
      if (!scope || !validLayout(v) || !currentSpatialRow(row,entry)) return false;
      const id = entry.dataset.paperHistoryId;
      if (!navigationId(id,80)) return false;
      const rows = readLayouts(scope);
      rows.delete(id);
      if (v.mode !== "flow" || !v.thread) rows.set(id,v);
      while (rows.size > limitLayout) rows.delete(rows.keys().next().value);
      try {
        if (historyScope() !== scope || !currentSpatialRow(row,entry)) return false;
        const encoded = JSON.stringify({pocketId:scope,rows:Array.from(rows)});
        global.localStorage.setItem(layoutKey,encoded);
        if (global.localStorage.getItem(layoutKey) !== encoded) throw new Error("layout readback");
      } catch (_error) {
        setStatusText("Layout not retained on this device.");
        return false;
      }
      drawLayout(row,v);
      return true;
    }
    function makeLayoutControls(row,entry) {
      const controls = make("div",row,"paperLayoutControls");
      const mode = make("select",controls,"paperLayoutMode");
      mode.setAttribute("aria-label","Placement mode");
      for (const name of ["Flow","Snap","Free"]) make("option",mode,"",name).value = name.toLowerCase();
      const thread = make("button",controls,"paperLayoutThread","Hide thread");
      thread.type = "button";
      thread.setAttribute("aria-label","Chronology thread");
      mode.addEventListener("change",() => {
        const requested = mode.value, original = rowLayout(row);
        endLift();
        if (!validSpatialRow(row,entry)) return;
        const v = requested === "flow" ? {...original,mode:"flow",x:0,y:0}
          : requested === "snap" ? {...original,mode:"snap",x:18,y:0}
          : {...original,mode:"free",x:original.x || 18,y:original.y};
        if (!storeLayout(row,entry,v)) drawLayout(row,original);
      });
      thread.addEventListener("click",() => {
        endLift();
        if (!validSpatialRow(row,entry)) return;
        const v = rowLayout(row);
        storeLayout(row,entry,{...v,thread:!v.thread});
      });
      const ns = "http://www.w3.org/2000/svg";
      const curve = doc.createElementNS(ns,"svg");
      curve.setAttribute("class","paperChronologyThread");
      curve.setAttribute("viewBox","0 0 100 100");
      curve.setAttribute("preserveAspectRatio","none");
      curve.setAttribute("aria-hidden","true");
      const path = doc.createElementNS(ns,"path");
      path.setAttribute("d","M 2 5 C 38 5, 62 82, 98 95");
      path.setAttribute("vector-effect","non-scaling-stroke");
      curve.appendChild(path);
      row.prepend(curve);
      drawLayout(row,defaultLayout());
    }
    // Paper15: selection is ephemeral and restricted to currently displayed lawful rows.
    // A group uses one common displacement in the existing bounded placement coordinates.
    const selectedRows = new Map();
    let selectionScope = null;
    function showSelected(row,on) {
      if (on) row.dataset.paperSelected = "true";
      else row.removeAttribute("data-paper-selected");
      row.querySelector(".paperSelectThought")?.setAttribute("aria-pressed",String(on));
    }
    function clearSelection() {
      if (lifted?.group) endLift();
      for (const row of selectedRows.keys()) showSelected(row,false);
      selectedRows.clear();
      selectionScope = null;
      refreshSemanticControls();
    }
    function groupRowCurrent(row,entry,scope) {
      return scope && historyScope() === scope && !page.dataset.paperBeside
        && currentSpatialRow(row,entry) && !readLayouts(scope).get(entry.dataset.paperHistoryId)?.beside;
    }
    function selectionCurrent(scope) {
      return selectionScope === scope && selectedRows.size > 0
        && [...selectedRows].every(([row,entry]) => groupRowCurrent(row,entry,scope));
    }
    function toggleSelection(row,entry) {
      endLift();
      const scope = historyScope();
      if (selectedRows.size && !selectionCurrent(scope)) clearSelection();
      if (!groupRowCurrent(row,entry,scope)) return;
      if (selectedRows.has(row)) {
        selectedRows.delete(row); showSelected(row,false);
        if (!selectedRows.size) selectionScope = null;
      } else {
        if (selectedRows.size >= limitLayout) return;
        selectionScope = scope;
        selectedRows.set(row,entry); showSelected(row,true);
      }
      refreshSemanticControls();
    }
    // Semantic organisation uses a separate explicit action. Spatial lift and
    // placement never call this path. No target is inferred from geometry.
    function refreshSemanticControls() {
      subordinateHere.hidden = connectHere.hidden = !selectedRows.size || s.creating;
      for (const row of page.querySelectorAll(".paperSpatialRow")) {
        const hidden = !selectedRows.size || selectedRows.has(row);
        for (const action of row.querySelectorAll(".paperSemanticAction")) action.hidden = hidden;
      }
    }
    const semanticLinks = node => {
      if (!Object.hasOwn(node,"paperConnectedTo")) return [];
      const links = node.paperConnectedTo;
      return Array.isArray(links) && links.length <= 128
        && links.every(id=>navigationId(id,80) && id!=="root")
        && new Set(links).size===links.length ? links : null;
    };
    function semanticPlan(kind,targetId,targetRow,targetEntry) {
      const scope = historyScope();
      if (!scope || s.dirty || s.appliedPending || !selectionCurrent(scope)
          || !["paper-subordinate","paper-connect"].includes(kind)
          || typeof recordPaperSemanticBatch !== "function" || typeof sortNodesForParent !== "function") return null;
      const map = new Map(state.nodes.map(node=>[node.id,node]));
      if (map.size !== state.nodes.length) return null;
      function endpoint(id) {
        const node = map.get(id);
        if (!node || popoutTarget().getById(id)!==node || isManagedSystemBucketNode(node) || !semanticLinks(node)) return null;
        const p = popoutModel().buildPayload(node);
        return !p.readOnly && ["v2","details"].includes(p.contentKind) && p.originalUpdatedAt
          && !validateSourceIdentity(p) && paperNavigationScope(p)===scope ? node : null;
      }
      if (targetRow ? !currentSpatialRow(targetRow,targetEntry) || targetEntry.dataset.paperHistoryId!==targetId
          : s.creating || s.payload.id!==targetId || !endpoint(targetId)
            || endpoint(targetId).updatedAt!==s.payload.originalUpdatedAt) return null;
      if (!endpoint(targetId)) return null;
      const ids = [...page.querySelectorAll(".paperSpatialRow")].filter(row=>selectedRows.has(row))
        .map(row=>selectedRows.get(row).dataset.paperHistoryId);
      const chosen = new Set(ids);
      if (ids.length !== selectedRows.size || chosen.size!==ids.length || chosen.has(targetId)) return null;
      const next = new Map(), operations = [];
      function change(id,values) { next.set(id,{...(next.get(id)||map.get(id)),...values}); }
      function parentChain(id) {
        const chain = new Set([id]);
        let parent = endpoint(id)?.parentId;
        while (parent && parent!=="root") {
          if (chain.has(parent) || !endpoint(parent)) return null;
          chain.add(parent); parent=endpoint(parent).parentId;
        }
        return parent==="root" ? chain : null;
      }
      if (kind === "paper-subordinate") {
        const destinationChain = parentChain(targetId);
        if (!destinationChain || ids.some(id=>destinationChain.has(id))) return null;
        const siblings = new Map();
        function children(parent) {
          if (!siblings.has(parent)) {
            const nodes = sortNodesForParent(parent);
            if (nodes.some(isManagedSystemBucketNode)) return null;
            siblings.set(parent,nodes.map(node=>node.id));
          }
          return siblings.get(parent);
        }
        const destination = children(targetId);
        if (!destination) return null;
        for (const id of ids) {
          const node = endpoint(id), chain = parentChain(id);
          if (!node || !chain || node.parentId===targetId || [...chain].some(parent=>parent!==id && chosen.has(parent))) return null;
          const source = children(node.parentId);
          if (!source || !source.includes(id)) return null;
          const fromIndex = source.indexOf(id), toIndex = destination.length;
          operations.push({type:kind,input:{nodeId:id,fromIndex,newParentId:targetId,toIndex}});
          source.splice(fromIndex,1); destination.push(id);
          change(id,{parentId:targetId});
        }
        for (const children of siblings.values()) children.forEach((id,index)=>change(id,{order:1001+index}));
      } else {
        const visiting = new Set(), visited = new Set();
        function walk(id) {
          if (chosen.has(id) || visiting.has(id)) return false;
          if (visited.has(id)) return true;
          if (visiting.size+visited.size>=512) return false;
          const node=endpoint(id);
          if (!node) return false;
          visiting.add(id);
          for (const next of semanticLinks(node)) if (!walk(next)) return false;
          visiting.delete(id); visited.add(id); return true;
        }
        if (!walk(targetId)) return null;
        for (const id of ids) {
          const node = endpoint(id), links = node && semanticLinks(node);
          if (!links || links.includes(targetId) || links.length>=128) return null;
          operations.push({type:kind,input:{nodeId:id,targetId}});
          change(id,{paperConnectedTo:[...links,targetId]});
        }
      }
      return {scope,ids,operations,nextNodes:state.nodes.map(node=>next.get(node.id)||node),
        // Compare the entire local plan again after explicit confirmation.
        stamp:JSON.stringify([operations,ids.map(id=>endpoint(id)),endpoint(targetId)])};
    }
    function organiseSelected(kind,targetId,targetRow=null,targetEntry=null) {
      endLift();
      const planned = semanticPlan(kind,targetId,targetRow,targetEntry);
      if (!planned) { setStatusText("Organisation refused — no changes made.","failed"); return; }
      const verb = kind==="paper-subordinate" ? "Subordinate" : "Connect";
      if (!global.confirm(verb+" "+planned.ids.length+" selected thought(s) to this thought and save?")) return;
      const current = semanticPlan(kind,targetId,targetRow,targetEntry);
      if (!current || current.scope!==planned.scope || current.stamp!==planned.stamp
          || !recordPaperSemanticBatch(current.nextNodes,current.operations)) {
        setStatusText("Organisation no longer current — no changes made.","failed"); return;
      }
      s.semanticPending = true;
      s.appliedPending = true;
      field.readOnly = true;
      void savePaper(false);
    }
    subordinateHere.addEventListener("click",()=>organiseSelected("paper-subordinate",s.payload.id));
    connectHere.addEventListener("click",()=>organiseSelected("paper-connect",s.payload.id));
    function refreshConnectionPresentation(scope) {
      // Only describe links to presently displayed, lawfully resolved endpoints.
      const visible = new Map();
      const rows = [...page.querySelectorAll(".paperSpatialRow")];
      // Avoid extra owner-scope resolution on ordinary pages with no links.
      if (!state.nodes.some(node=>node && Object.hasOwn(node,"paperConnectedTo"))) {
        for (const el of [connectionSummary,...rows.map(row=>row.querySelector(".paperConnectionSummary"))]) {
          if (el) { el.textContent=""; el.hidden=true; }
        }
        return;
      }
      for (const row of rows) {
        const entry=row.querySelector(".paperHistoryEntry");
        if (entry && currentSpatialRow(row,entry)) visible.set(entry.dataset.paperHistoryId,entry.getAttribute("aria-label").slice("Edit earlier thought: ".length));
      }
      if (!s.creating && historyScope()===scope) {
        const node=popoutTarget().getById(s.payload.id);
        if (node && !isManagedSystemBucketNode(node)) {
          const p=popoutModel().buildPayload(node);
          if (!p.readOnly && !validateSourceIdentity(p) && paperNavigationScope(p)===scope) visible.set(node.id,p.title);
        }
      }
      function show(element,id) {
        const node=visible.has(id) && popoutTarget().getById(id);
        const links=node && semanticLinks(node);
        const names=links ? links.filter(target=>visible.has(target)).map(target=>visible.get(target)) : [];
        element.textContent=names.length ? "Connected to: "+names.join("; ") : "";
        element.hidden=!names.length;
      }
      for (const row of rows) show(row.querySelector(".paperConnectionSummary"),row.querySelector(".paperHistoryEntry").dataset.paperHistoryId);
      show(connectionSummary,s.creating ? "" : s.payload.id);
    }
    function groupCurrent(lift) {
      return lift.group && selectionCurrent(lift.scope)
        && lift.group.length === selectedRows.size
        && lift.group.every(m => selectedRows.get(m.row) === m.entry
          && JSON.stringify(rowLayout(m.row)) === JSON.stringify(m.original));
    }
    function groupDestination(lift,next) {
      const dx = next.x-lift.original.x, dy = next.y-lift.original.y;
      const result = lift.group.map(m => {
        const x = m.original.x+dx, y = m.original.y+dy;
        return {...m.original,x,y,mode:m.original.mode === "free" ? "free" : x || y ? "snap" : "flow"};
      });
      return result.every(validLayout) ? result : null;
    }
    function storeGroup(lift) {
      if (!groupCurrent(lift) || lift.groupBlocked) return false;
      const destinations = groupDestination(lift,lift.next);
      if (!destinations) return false;
      const rows = readLayouts(lift.scope);
      for (const [i,m] of lift.group.entries()) {
        const id = m.entry.dataset.paperHistoryId, v = destinations[i];
        rows.delete(id);
        if (v.mode !== "flow" || !v.thread) rows.set(id,v);
      }
      // No partial move or eviction of unrelated hints to fit the group.
      if (rows.size > limitLayout) return false;
      try {
        if (!groupCurrent(lift) || global.localStorage.getItem(layoutKey) !== lift.raw) return false;
        const encoded = JSON.stringify({pocketId:lift.scope,rows:Array.from(rows)});
        global.localStorage.setItem(layoutKey,encoded);
        if (global.localStorage.getItem(layoutKey) !== encoded) throw new Error("layout readback");
      } catch (_error) { return false; }
      for (const [i,m] of lift.group.entries()) drawLayout(m.row,destinations[i]);
      return true;
    }
    let lifted = null;
    function endLift(place = false) {
      const lift = lifted;
      if (!lift) return false;
      lifted = null;
      if (place && !lift.copy) {
        if (lift.group) {
          if (!storeGroup(lift)) setStatusText("Group layout not retained.");
        } else storeLayout(lift.row,lift.entry,lift.next);
      }
      for (const m of lift.group || [lift]) {
        m.row.removeAttribute("data-paper-lifted");
        m.row.removeAttribute("data-paper-copy-lift");
        m.row.removeAttribute("data-paper-group-lift");
        m.row.style.removeProperty("--paper-lift-x");
        m.row.style.removeProperty("--paper-lift-y");
        m.row.querySelector(".paperSpatialSquare")?.setAttribute("aria-pressed","false");
      }
      lift.handle.setAttribute("aria-pressed","false");
      if (lift.pointer !== null && lift.handle.hasPointerCapture(lift.pointer)) {
        lift.handle.releasePointerCapture(lift.pointer);
      }
      if (place && lift.copy && currentSpatialRow(lift.row,lift.entry)) {
        openCopyDraft(lift.entry.dataset.paperHistoryId,lift.next);
      }
      return true;
    }
    function currentSpatialRow(row, entry) {
      const scope = historyScope();
      if (!scope || normal.hidden || !row.isConnected || !dialog.contains(row)) return false;
      const node = popoutTarget().getById(entry.dataset.paperHistoryId);
      if (!node || isManagedSystemBucketNode(node)) return false;
      const payload = popoutModel().buildPayload(node);
      const time = captureTime(node);
      return !payload.readOnly && ["v2","details"].includes(payload.contentKind)
        && !!payload.originalUpdatedAt && !validateSourceIdentity(payload)
        && paperNavigationScope(payload) === scope && historyScope() === scope
        && popoutTarget().getById(node.id) === node
        && entry.getAttribute("aria-label") === "Edit earlier thought: " + payload.title
        && entry.children[0]?.textContent === (time === null ? "Entry time unavailable" : new Date(time).toLocaleDateString())
        && entry.children[1]?.textContent === (payload.text || payload.title);
    }
    function validSpatialRow(row, entry) {
      if (currentSpatialRow(row,entry)) return true;
      endLift();
      refreshIntegratedPaperAuthority();
      return false;
    }
    function beginLift(row, entry, handle, pointer = null, x = 0, y = 0, copy = false) {
      if (!validSpatialRow(row,entry)) return false;
      endLift();
      if (copy && s.dirty) {
        setStatusText("Save or discard the current draft before copying a thought.");
        field.focus({preventScroll:true}); return false;
      }
      const original = rowLayout(row);
      const scope = historyScope();
      if (selectedRows.size && !selectionCurrent(scope)) { clearSelection(); return false; }
      const grouped = selectedRows.has(row) && selectedRows.size > 1;
      if (grouped && copy) {
        setStatusText("Deselect the group before copying one thought."); return false;
      }
      let group = null, raw = null;
      if (grouped) {
        group = [...selectedRows].map(([row,entry]) => ({row,entry,original:rowLayout(row)}));
        if (!group.every(m=>validLayout(m.original))) return false;
        try { raw = global.localStorage.getItem(layoutKey); } catch (_error) { return false; }
      }
      lifted = {row,entry,handle,pointer,x,y,original,next:original,moved:false,copy,scope,group,raw,groupBlocked:false};
      if (group) for (const m of group) {
        m.row.dataset.paperLifted = "true";
        m.row.dataset.paperGroupLift = "true";
        m.row.querySelector(".paperSpatialSquare").setAttribute("aria-pressed","true");
      }
      if (copy) {
        row.dataset.paperCopyLift = "true";
        if (pointer === null) previewPlacement({...original,mode:original.mode === "free" ? "free" : "snap",
          x:original.mode === "free" ? Math.min(45,original.x+5) : Math.min(36,original.x+18)});
      }
      row.dataset.paperLifted = "true";
      handle.setAttribute("aria-pressed","true");
      return true;
    }
    function previewPlacement(next) {
      if (!lifted) return;
      if (lifted.group) {
        if (!groupCurrent(lifted)) { endLift(); clearSelection(); return; }
        const destinations = groupDestination(lifted,next);
        lifted.groupBlocked = !destinations;
        if (!destinations) return;
        lifted.next = next;
        for (const [i,m] of lifted.group.entries()) {
          const width = m.row.parentElement?.clientWidth || 1;
          m.row.style.setProperty("--paper-lift-x",((destinations[i].x-m.original.x)*width/100)+"px");
          m.row.style.setProperty("--paper-lift-y",(destinations[i].y-m.original.y)+"px");
        }
        return;
      }
      lifted.next = next;
      const width = lifted.row.parentElement?.clientWidth || 1;
      lifted.row.style.setProperty("--paper-lift-x",((next.x-lifted.original.x)*width/100) + "px");
      lifted.row.style.setProperty("--paper-lift-y",(next.y-lifted.original.y) + "px");
    }
    function bindSpatialHandle(row,entry,handle) {
      let suppressClick = false;
      handle.addEventListener("pointerdown",ev => {
        if (!ev.isPrimary || ev.button !== 0 || ev.metaKey || ev.altKey || ev.shiftKey) return;
        const copy = ev.ctrlKey;
        suppressClick = copy;
        ev.preventDefault();
        if (!beginLift(row,entry,handle,ev.pointerId,ev.clientX,ev.clientY,copy)) return;
        try { handle.setPointerCapture(ev.pointerId); }
        catch (_error) { endLift(); }
      });
      handle.addEventListener("pointermove",ev => {
        if (lifted?.handle !== handle || lifted.pointer !== ev.pointerId) return;
        if (!validSpatialRow(row,entry)) return;
        const dx = ev.clientX-lifted.x, dy = ev.clientY-lifted.y;
        const v = lifted.original;
        if (Math.abs(dx) >= 24 || Math.abs(dy) >= 24) lifted.moved = true;
        if (!lifted.moved) return;
        if (v.mode === "free" && (!lifted.group || lifted.group.every(m=>m.original.mode === "free"))) {
          const width = row.parentElement?.clientWidth || 1;
          previewPlacement({...v,x:bound(v.x+dx*100/width,45),y:bound(v.y+dy,160)});
        } else {
          // A mixed group uses the snap step as a displacement, not an independently rounded target.
          if (lifted.group) {
            const x = v.x+(dx >= 24 ? 18 : dx <= -24 ? -18 : 0);
            const y = v.y+Math.round(dy/32)*32;
            previewPlacement({...v,x,y}); return;
          }
          const x = dx >= 24 ? Math.min(36,v.x+18) : dx <= -24 ? Math.max(0,v.x-18) : v.x;
          const y = bound(v.y+Math.round(dy/32)*32,160);
          previewPlacement({...v,mode:x || y ? "snap" : "flow",x,y});
        }
      });
      handle.addEventListener("pointerup",ev => {
        if (lifted?.handle !== handle || lifted.pointer !== ev.pointerId) return;
        if (!validSpatialRow(row,entry)) { suppressClick = true; return; }
        suppressClick = lifted.copy || lifted.moved;
        const bounds = desk.getBoundingClientRect();
        const inside = ev.clientX >= bounds.left && ev.clientX <= bounds.right && ev.clientY >= bounds.top && ev.clientY <= bounds.bottom;
        endLift(lifted.moved && (!(lifted.copy || lifted.group) || inside));
      });
      for (const type of ["pointercancel","lostpointercapture"]) {
        handle.addEventListener(type,ev => {
          if (lifted?.handle === handle && lifted.pointer === ev.pointerId) {
            suppressClick = true;
            endLift();
          }
        });
      }
      handle.addEventListener("contextmenu",ev => { if (ev.ctrlKey || lifted?.copy) ev.preventDefault(); });
      handle.addEventListener("click",ev => {
        ev.stopPropagation();
        if (ev.detail !== 0 && suppressClick) { suppressClick = false; return; }
        if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return;
        if (!validSpatialRow(row,entry)) return;
        // Enter/Space or a tap lifts; arrows choose a position, Enter/Space places.
        if (lifted?.handle === handle && lifted.pointer === null) endLift(true);
        else beginLift(row,entry,handle);
      });
      handle.addEventListener("keydown",ev => {
        if (lifted?.handle !== handle || lifted.pointer !== null
            || !["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(ev.key)) return;
        ev.preventDefault(); ev.stopPropagation();
        if (!validSpatialRow(row,entry)) return;
        const v = lifted.next, free = v.mode === "free";
        if (lifted.group) {
          const allFree = lifted.group.every(m=>m.original.mode === "free");
          const x = v.x+(ev.key === "ArrowRight" ? (allFree?5:18) : ev.key === "ArrowLeft" ? -(allFree?5:18) : 0);
          const y = v.y+(ev.key === "ArrowDown" ? (allFree?12:32) : ev.key === "ArrowUp" ? -(allFree?12:32) : 0);
          previewPlacement({...v,x,y}); return;
        }
        const x = bound(v.x+(ev.key === "ArrowRight" ? (free?5:18) : ev.key === "ArrowLeft" ? -(free?5:18) : 0),free?45:36);
        const y = bound(v.y+(ev.key === "ArrowDown" ? (free?12:32) : ev.key === "ArrowUp" ? -(free?12:32) : 0),160);
        previewPlacement({...v,mode:free?"free":x||y?"snap":"flow",x,y});
      });
      handle.addEventListener("blur",() => {
        if (lifted?.handle === handle && lifted.pointer === null) endLift();
      });
    }
    // Presentation-only pair: the existing textarea remains in its chronological DOM slot.
    // A single active pair shares a grid row; all other visible units keep their order.
    function resetBeside() {
      page.removeAttribute("data-paper-beside");
      for (const el of page.querySelectorAll("[data-paper-pair-slot]")) {
        el.removeAttribute("data-paper-pair-slot");
        el.style.removeProperty("--paper-pair-row");
      }
      returnFlow.hidden = true;
      field.removeAttribute("data-paper-copy-placement");
      field.style.removeProperty("--paper-copy-x");
      field.style.removeProperty("--paper-copy-y");
    }
    function findBesideAnchor(id) {
      if (!navigationId(id,80) || id === s.payload.id) return null;
      for (const row of [...historyBefore.children,...historyAfter.children]) {
        const entry = row.querySelector(".paperHistoryEntry");
        if (entry?.dataset.paperHistoryId === id && currentSpatialRow(row,entry)) return row;
      }
      return null;
    }
    function applyBeside(id) {
      const anchor = findBesideAnchor(id);
      resetBeside();
      if (!anchor) return;
      const elements = [...page.children].flatMap(el => el === historyBefore || el === historyAfter
        ? [...el.children] : el.hidden ? [] : [el]);
      let index = 0, anchorRow = 0;
      for (const el of elements) {
        if (el === field) continue;
        index++;
        el.dataset.paperPairSlot = el === anchor ? "anchor" : "full";
        el.style.setProperty("--paper-pair-row",String(index));
        if (el === anchor) anchorRow = index;
      }
      if (!anchorRow) { resetBeside(); return; }
      field.dataset.paperPairSlot = "writing";
      field.style.setProperty("--paper-pair-row",String(anchorRow));
      page.dataset.paperBeside = "true";
      returnFlow.hidden = false;
    }
    function writeBesideHint(scope, id, anchorId) {
      if (!scope || historyScope() !== scope || s.creating || s.invalid || s.appliedPending
          || !navigationId(id,80) || s.payload.id !== id) return false;
      const node = popoutTarget().getById(id);
      if (!node || isManagedSystemBucketNode(node)) return false;
      const payload = popoutModel().buildPayload(node);
      if (payload.readOnly || validateSourceIdentity(payload) || paperNavigationScope(payload) !== scope) return false;
      if (anchorId && !findBesideAnchor(anchorId)) return false;
      const rows = readLayouts(scope);
      if (!anchorId && !rows.get(id)?.beside) return true;
      rows.delete(id);
      if (anchorId) rows.set(id,{mode:"snap",x:18,y:0,thread:false,beside:anchorId});
      while (rows.size > limitLayout) rows.delete(rows.keys().next().value);
      try {
        if (historyScope() !== scope || (anchorId && !findBesideAnchor(anchorId))) return false;
        const encoded = JSON.stringify({pocketId:scope,rows:Array.from(rows)});
        global.localStorage.setItem(layoutKey,encoded);
        return global.localStorage.getItem(layoutKey) === encoded;
      } catch (_error) { return false; }
    }
    function applyCopyPlacement(scope) {
      if (page.dataset.paperBeside === "true") return;
      const node = !s.creating && popoutTarget().getById(s.payload.id);
      const v = s.copyPlacement || (node?.paperCopiedFrom && readLayouts(scope).get(s.payload.id));
      if (!v || !validLayout(v) || v.beside || v.mode === "flow") return;
      field.dataset.paperCopyPlacement = v.mode;
      field.style.setProperty("--paper-copy-x",v.x+"%");
      field.style.setProperty("--paper-copy-y",v.y+"px");
      returnFlow.hidden = false;
    }
    function writeCopyLayout(scope,id,v,sourceId) {
      if (!scope || historyScope() !== scope || s.creating || s.payload.id !== id
          || !navigationId(id,80) || !validLayout(v) || v.beside) return false;
      const node = popoutTarget().getById(id);
      if (!node || !node.paperCopiedFrom || isManagedSystemBucketNode(node)) return false;
      const payload = popoutModel().buildPayload(node);
      if (payload.readOnly || validateSourceIdentity(payload) || paperNavigationScope(payload) !== scope) return false;
      const rows = readLayouts(scope);
      rows.delete(id);
      if (v.mode !== "flow" || !v.thread) rows.set(id,v);
      while (rows.size > limitLayout) rows.delete([...rows.keys()].find(key=>key!==sourceId && key!==id));
      try {
        if (historyScope() !== scope) return false;
        const encoded = JSON.stringify({pocketId:scope,rows:Array.from(rows)});
        global.localStorage.setItem(layoutKey,encoded);
        return global.localStorage.getItem(layoutKey) === encoded;
      } catch (_error) { return false; }
    }
    returnFlow.addEventListener("click",() => {
      if (!historyScope() || normal.hidden) return;
      if (field.dataset.paperCopyPlacement) {
        if (s.creating) s.copyPlacement = defaultLayout();
        else if (!writeCopyLayout(historyScope(),s.payload.id,defaultLayout(),s.copySource?.id)) {
          setStatusText("Layout not retained on this device."); return;
        }
        else s.copyPlacement = null;
        refreshHistory();
        field.focus({preventScroll:true}); return;
      }
      if (!s.creating && !writeBesideHint(historyScope(),s.payload.id,null)) {
        setStatusText("Layout not retained on this device."); return;
      }
      s.besideAnchor = null;
      refreshHistory();
      field.focus({preventScroll:true});
    });
    function clearHistory() {
      endLift();
      clearSelection();
      resetBeside();
      historyBefore.replaceChildren();
      historyAfter.replaceChildren();
      earlier.hidden = true;
      later.hidden = true;
      writeNew.hidden = true;
      field.removeAttribute("data-paper-current-id");
      connectionSummary.textContent="";
      connectionSummary.hidden=true;
      subordinateHere.hidden=connectHere.hidden=true;
    }
    s.clearHistory = clearHistory;
    function refreshHistory() {
      const scope = historyScope();
      if (!scope) { clearHistory(); return; }
      // Unknown legacy entry times are deliberately not inferred from updatedAt or sibling order.
      // They appear before the dated sequence in a deterministic, explicitly undated group.
      const candidates = state.nodes.filter(node => node && navigationId(node.id,80)
        && !isManagedSystemBucketNode(node) && typeof node.updatedAt === "string");
      const ordered = candidates.map(node => ({node,time:captureTime(node)}))
        .sort((a,b) => (a.time === null ? -Infinity : a.time) - (b.time === null ? -Infinity : b.time)
          || a.node.id.localeCompare(b.node.id));
      const active = s.creating ? "" : s.payload.id;
      const activeIndex = ordered.findIndex(entry => entry.node.id === active);
      const requestedAnchor = s.besideAnchor || (!s.creating && readLayouts(scope).get(active)?.beside) || "";
      const start = Math.max(0,Math.min(Math.max(0,ordered.length-historyLimit-(active ? 1 : 0)),
        activeIndex < 0 ? ordered.length : activeIndex)-(activeIndex >= 0 ? earlierExtra : 0));
      // An old resumed thought must not materialise the entire later history.
      // Each explicit reveal adds a bounded batch; nothing is fetched or saved.
      const end = activeIndex < 0 ? ordered.length
        : Math.min(ordered.length,activeIndex+1+historyLimit+laterExtra);
      const before = [], after = [];
      for (let i=0;i<ordered.length;i++) {
        const {node,time}=ordered[i];
        // A single previously chosen anchor may be included outside the usual bounded window.
        if ((i < start || i >= end) && node.id !== requestedAnchor) continue;
        if (node.id === active) continue;
        // Re-resolve each displayed node at the same current scope before reading text.
        if (historyScope() !== scope || popoutTarget().getById(node.id) !== node) {
          clearHistory(); return;
        }
        const payload = popoutModel().buildPayload(node);
        if (payload.readOnly || !["v2","details"].includes(payload.contentKind)
            || !payload.originalUpdatedAt || validateSourceIdentity(payload)) continue;
        (activeIndex >= 0 && i > activeIndex ? after : before).push({
          id:node.id, date:time === null ? "Entry time unavailable" : new Date(time).toLocaleDateString(),
          text:payload.text || payload.title, label:"Edit earlier thought: " + payload.title
        });
      }
      if (historyScope() !== scope) { clearHistory(); return; }
      // Recheck lawful content on every existing authority refresh, but leave
      // identical visible elements alone (including focus and scroll anchoring).
      function reconcile(target, entries) {
        const children = Array.from(target.children);
        if (children.length === entries.length && entries.every((value,i) => {
          const el = children[i].querySelector(".paperHistoryEntry");
          return el?.dataset.paperHistoryId === value.id
            && el.getAttribute("aria-label") === value.label
            && el.children[0]?.textContent === value.date
            && el.children[1]?.textContent === value.text;
        })) return;
        if (lifted && (target.contains(lifted.row) || lifted.group)) endLift();
        clearSelection();
        const fragment = doc.createDocumentFragment();
        for (const value of entries) {
          const row = make("div",fragment,"paperSpatialRow");
          row.dataset.paperPlacement = "flow";
          const entry = make("button",row,"paperHistoryEntry");
          entry.type = "button";
          entry.dataset.paperHistoryId = value.id;
          make("span",entry,"paperHistoryDate",value.date);
          make("span",entry,"paperHistoryText",value.text);
          entry.setAttribute("aria-label",value.label);
          entry.addEventListener("click",() => switchPaperTarget(value.id));
          const handle = make("button",row,"paperSpatialSquare");
          handle.type = "button";
          handle.setAttribute("aria-label","Lift thought");
          handle.setAttribute("aria-pressed","false");
          handle.title = "Drag to move, Control-drag to copy; Enter to lift, arrows to choose, Enter to place, Escape to cancel";
          bindSpatialHandle(row,entry,handle);
          makeLayoutControls(row,entry);
          const select = make("button",row.querySelector(".paperLayoutControls"),"paperSelectThought","Select");
          select.type = "button";
          select.setAttribute("aria-label","Select thought");
          select.setAttribute("aria-pressed","false");
          select.title = "Select or deselect for movement or deliberate organisation";
          select.addEventListener("click",() => toggleSelection(row,entry));
          for (const [kind,title] of [["paper-subordinate","Subordinate selected here"],["paper-connect","Connect selected here"]]) {
            const action=button(row.querySelector(".paperLayoutControls"),title);
            action.classList.add("paperSemanticAction"); action.hidden=true;
            action.addEventListener("click",()=>organiseSelected(kind,value.id,row,entry));
          }
          const relation=make("span",row,"paperConnectionSummary"); relation.hidden=true;
          const copy = make("button",row.querySelector(".paperLayoutControls"),"paperCopyThought","Copy");
          copy.type = "button";
          copy.setAttribute("aria-label","Copy thought");
          copy.title = "Lift a copy; arrows choose placement, Enter places, Escape cancels";
          copy.addEventListener("click",() => {
            if (!validSpatialRow(row,entry)) return;
            handle.focus({preventScroll:true});
            beginLift(row,entry,handle,null,0,0,true);
          });
          const beside = make("button",row.querySelector(".paperLayoutControls"),"paperWriteBeside","Write beside");
          beside.type = "button";
          beside.setAttribute("aria-label","Write beside this thought");
          beside.addEventListener("click",() => {
            if (validSpatialRow(row,entry)) switchPaperTarget("",value.id);
          });
        }
        target.replaceChildren(fragment);
        const retained = readLayouts(scope);
        for (const row of target.children) {
          const entry = row.querySelector(".paperHistoryEntry");
          if (!entry || !currentSpatialRow(row,entry)) continue;
          const v = retained.get(entry.dataset.paperHistoryId);
          if (v) drawLayout(row,v);
        }
      }
      reconcile(historyBefore,before);
      reconcile(historyAfter,after);
      earlier.hidden = start === 0;
      later.hidden = end === ordered.length;
      writeNew.hidden = s.creating;
      if (field.dataset.paperCurrentId !== active) field.dataset.paperCurrentId = active;
      applyBeside(requestedAnchor);
      applyCopyPlacement(scope);
      if (selectedRows.size && !selectionCurrent(scope)) clearSelection();
      refreshSemanticControls();
      refreshConnectionPresentation(scope);
    }
    s.refreshHistory = refreshHistory;
    function openCopyDraft(id,placement) {
      const scope = historyScope();
      if (!scope || s.dirty || !navigationId(id,80) || !validLayout(placement) || placement.beside) return false;
      const node = popoutTarget().getById(id);
      if (!node || isManagedSystemBucketNode(node)) return false;
      const payload = popoutModel().buildPayload(node);
      if (!payload.text?.trim() || !payload.title || !Number.isFinite(Date.parse(payload.originalUpdatedAt))
          || paperNavigationScope(payload) !== scope) return false;
      const source = Object.freeze({id,versionTime:payload.originalUpdatedAt,title:payload.title,text:payload.text});
      if (!paperCopySourceCurrent(source)) return false;
      return switchPaperTarget("","",{source,placement:{...placement,thread:true}});
    }
    function switchPaperTarget(id, besideAnchor = "", copy = null) {
      if (!owns() || s.busy || s.invalid || s.appliedPending) return false;
      endLift();
      if (s.dirty) {
        setStatusText("Save or discard the current draft before changing thoughts.");
        field.focus({preventScroll:true});
        return false;
      }
      const scope = historyScope();
      if (!scope) return false;
      let next;
      if (id) {
        const node = popoutTarget().getById(id);
        if (!node || isManagedSystemBucketNode(node)) return false;
        next = popoutModel().buildPayload(node);
        if (next.readOnly || !["v2","details"].includes(next.contentKind)
            || !next.originalUpdatedAt || validateSourceIdentity(next)
            || paperNavigationScope(next) !== scope) return false;
      } else {
        const identity = global.capturePocketEditorSourceIdentity();
        next = {...sourceIdentityFromPayload(identity),title:"New thought",text:"",body:""};
        if (!blankCaptureCurrent(next) || paperNavigationScope(next) !== scope) return false;
        if (copy) {
          if (!paperCopySourceCurrent(copy.source)) return false;
          next = {...next,title:"New copy",text:copy.source.text,body:copy.source.text};
        }
      }
      clearSelection();
      // Same surface, same native textarea; only one active private draft at a time.
      // No operation, Save, change of parent or new authority follows selection alone.
      s.payload = next;
      s.creating = !id;
      earlierExtra = laterExtra = 0;
      s.context = null;
      s.besideAnchor = !id && navigationId(besideAnchor,80) ? besideAnchor : null;
      s.copySource = copy?.source || null;
      s.copyPlacement = copy?.placement || null;
      s.creationAttempted = false;
      s.draft = next.text;
      s.dirty = !!copy;
      field.value = next.text;
      label.textContent = next.title;
      label.title = next.path || next.title;
      saveNew.title = "Save this thought and begin a fresh Paper";
      setStatusText(copy ? "Copy draft — save to create a new thought." : "");
      refreshHistory();
      fitPaperField();
      field.focus({preventScroll:true});
      field.setSelectionRange(field.value.length,field.value.length);
      field.scrollIntoView({block:"nearest"});
      return true;
    }
    earlier.addEventListener("click",() => {
      if (!historyScope()) return;
      if (s.creating) historyLimit += 10;
      else earlierExtra += 10;
      refreshHistory();
      if (earlier.hidden) historyBefore.querySelector(".paperHistoryEntry")?.focus({preventScroll:true});
    });
    later.addEventListener("click",() => {
      if (!historyScope()) return;
      laterExtra += 10;
      refreshHistory();
      if (later.hidden) Array.from(historyAfter.querySelectorAll(".paperHistoryEntry")).at(-1)?.focus({preventScroll:true});
    });
    writeNew.addEventListener("click",() => switchPaperTarget(""));
    const setStatusText = (message, kind = "") => {
      status.className = "paperStatus" + (kind ? " " + kind : "");
      status.textContent = message;
    };
    const setDirty = () => {
      refreshIntegratedPaperAuthority();
      if (!owns() || s.invalid || s.busy) return;
      s.draft = field.value;
      s.dirty = true;
      fitPaperField();
      setStatusText("");
    };
    const showDecision = () => {
      if (!owns() || s.busy) return;
      endLift();
      clearSelection();
      warning.textContent = s.invalid
        ? "This former-source draft is concealed. Exiting discards the private draft."
        : s.appliedPending
          ? "Changes have already been applied locally, but persistent Save has not completed. Retry Save before closing."
          : "There are unsaved changes.";
      decisionSave.disabled = s.invalid;
      discard.disabled = s.appliedPending && !s.invalid;
      normal.hidden = true;
      decision.hidden = false;
      (s.invalid ? discard : decisionSave).focus({preventScroll:true});
    };
    const hideDecision = () => {
      decision.hidden = true;
      normal.hidden = false;
      fitPaperField();
      (s.invalid ? close : field).focus({preventScroll:true});
    };
    function finishClose(destination = "tree") {
      if (!owns() || s.busy) return false;
      s.dirty = false;
      s.draft = "";
      s.field.value = "";
      clearHistory();
      stopPaperSizing();
      // Native dialog closing restores its invoker's focus. Keep Paper ownership
      // until that handoff is finished, then apply the authorised destination.
      dialog.close();
      dialog.remove();
      integratedPaper = null;
      paperFocusGeneration += 1;
      if (paperAuthorityCurrent(s.payload)) {
        if (destination === "filter") {
          doc.getElementById("search")?.focus({preventScroll:true});
        } else if (s.payload.id && typeof focusRowByNodeId === "function") {
          focusRowByNodeId(s.payload.id, { instant: true });
        } else {
          doc.querySelector("#treeRoot .we01NewPaper .emptyStateAction, #treeRoot .we01BlankPaper .emptyStateAction")?.focus({preventScroll:true});
        }
      }
      return true;
    }
    function requestClose(destination = defaultCloseDestination) {
      if (!owns() || s.busy) return;
      refreshIntegratedPaperAuthority();
      closeDestination = destination === "filter" ? "filter" : "tree";
      if (s.dirty || s.appliedPending) showDecision();
      else finishClose(closeDestination);
    }
    // Only a settled or clean document may give way to another draft.
    function startNextPaper() {
      if (!owns() || s.busy || s.invalid || s.dirty || s.appliedPending
          || !blankCaptureCurrent(s.payload) || !contextParentCurrent(s.context)) return false;
      if (!finishClose(defaultCloseDestination === "filter" && s.context ? "filter" : "tree")) return false;
      const opened = s.context ? openContextPaper(s.context.id, { returnToFilter: defaultCloseDestination === "filter" }) : openBlankPaper();
      if (!opened) {
        setStatus("Fresh Paper could not open. Your existing thought remains in Pocket.", "warn");
        return false;
      }
      return true;
    }
    async function savePaper(closeAfter, nextAfter = false) {
      if (!owns() || s.busy || s.invalid) return;
      endLift();
      refreshIntegratedPaperAuthority();
      if (s.invalid) return;
      if (!s.dirty && !s.appliedPending) {
        hideDecision();
        if (closeAfter) finishClose(closeDestination);
        else if (nextAfter && !s.creating) {
          if (!startNextPaper() && owns()) setStatusText("no changes — fresh Paper unavailable");
        } else setStatusText("no changes");
        return;
      }
      hideDecision();
      const savedCaret = field.selectionEnd;
      s.busy = true;
      clearHistory();
      s.draft = field.value;
      field.readOnly = true;
      save.disabled = saveClose.disabled = saveNew.disabled = close.disabled = filter.disabled = true;
      setStatusText("saving…");
      let result;
      try {
        if (s.semanticPending) {
          const exported=await exportTree({downloadFallback:false,returnDetails:true});
          result={ok:exported?.ok===true,exported:exported?.ok===true,applied:true,
            sourceIdentity:exported?.sourceIdentity,reason:exported?.reason};
        } else result = s.creating ? await saveNewPaper(s) : await applyAndSave({
          ...s.payload, text: s.draft, body: s.draft, updatedAt: new Date().toISOString()
        }, { exportOptions: { downloadFallback: false } });
      } catch (_error) { result = { ok: false, reason: "write-failed" }; }
      if (!owns()) return;
      s.busy = false;
      if (result?.applied === true && typeof result.nodeUpdatedAt === "string") {
        s.payload.originalUpdatedAt = result.nodeUpdatedAt;
        s.payload.updatedAt = result.nodeUpdatedAt;
      }
      if (result?.applied === true && !(result.ok && result.exported)) s.appliedPending = true;
      if (result?.ok && result.exported && result.sourceIdentity) {
        const identity = result.sourceIdentity;
        // Accept source transition only via the existing truthful Save result.
        if (Number.isSafeInteger(identity.fileSessionId)) Object.assign(s.payload, sourceIdentityFromPayload(identity));
      }
      refreshIntegratedPaperAuthority();
      close.disabled = filter.disabled = false;
      if (s.invalid) return;
      field.readOnly = s.semanticPending && !(result?.ok && result.exported);
      save.disabled = saveClose.disabled = saveNew.disabled = false;
      if (result?.ok && (result.exported || result.reason === "unchanged")) {
        s.dirty = false;
        s.appliedPending = false;
        s.semanticPending = false;
        setStatusText(result.exported ? "saved" : "no changes", result.exported ? "saved" : "");
        if (result.exported === true) rememberSavedPaperPosition(s,savedCaret);
        refreshHistory();
        if (result.exported === true && s.besideAnchor && !s.creating) {
          const retained = writeBesideHint(historyScope(),s.payload.id,s.besideAnchor);
          s.besideAnchor = null;
          refreshHistory();
          if (!retained) setStatusText("saved — beside layout not retained on this device", "saved");
        }
        if (result.exported === true && s.copySource && !s.creating) {
          const retained = writeCopyLayout(historyScope(),s.payload.id,s.copyPlacement || defaultLayout(),s.copySource.id);
          s.copySource = null;
          s.copyPlacement = null;
          refreshHistory();
          if (!retained) setStatusText("saved — copy layout not retained on this device", "saved");
        }
        if (closeAfter) finishClose(closeDestination);
        else if (nextAfter) {
          if (!startNextPaper() && owns()) {
            setStatusText(result.exported ? "saved — fresh Paper unavailable" : "no changes — fresh Paper unavailable", result.exported ? "saved" : "");
            field.focus({preventScroll:true});
          }
        } else field.focus({preventScroll:true});
      } else {
        s.dirty = true;
        setStatusText(result?.status || "Save not completed — changes retained", "failed");
        field.focus({preventScroll:true});
      }
    }

    field.addEventListener("input", setDirty);
    field.addEventListener("keydown", ev => {
      if (!owns() || s.invalid || s.busy || ev.isComposing || ev.keyCode === 229 || ev.metaKey || ev.ctrlKey || ev.altKey) return;
      if (ev.key === "F6") { ev.preventDefault(); save.focus(); return; }
      if (ev.key !== "Tab") return;
      ev.preventDefault();
      // The prior Paper native, undoable selected-paragraph indentation.
      const value=field.value, start=field.selectionStart, end=field.selectionEnd;
      const first=start===0?0:value.lastIndexOf("\n",start-1)+1;
      const last=end>start && value[end-1]==="\n"?end-1:end;
      let boundary=value.indexOf("\n",last);
      if(boundary<0)boundary=value.length;
      const block=value.slice(first,boundary), originals=block.split("\n");
      const edits=originals.map(line => ev.shiftKey ? -(line.match(/^ {1,2}/)?.[0].length || 0)
        : (line.match(/^ */)?.[0].length || 0) <= 14 ? 2 : 0);
      const replacement=originals.map((line,i) =>
        edits[i]>0?"  "+line:edits[i]<0?line.slice(-edits[i]):line).join("\n");
      if(replacement===block)return;
      function remap(offset) {
        let pos=first, delta=0;
        for(let i=0;i<originals.length;i++){
          const length=originals[i].length, change=edits[i];
          if(offset<=pos+length) return pos+delta+Math.max(0,offset-pos+change);
          pos+=length+1; delta+=change;
        }
        return offset+delta;
      }
      const nextStart=remap(start), nextEnd=remap(end);
      field.setSelectionRange(first,boundary);
      let inserted=false;
      try { inserted=doc.execCommand("insertText",false,replacement); } catch(_error) {}
      if(field.value!==value){
        setDirty();
        field.setSelectionRange(nextStart,nextEnd);
      }else{
        field.setSelectionRange(start,end);
        if(!inserted)setStatusText("Indent unavailable in this browser");
      }
    });
    dialog.addEventListener("keydown", ev => {
      if (!owns()) return;
      if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && String(ev.key).toLowerCase()==="s") {
        ev.preventDefault(); ev.stopPropagation(); void savePaper(false); return;
      }
      if (ev.key==="Escape") {
        ev.preventDefault(); ev.stopPropagation();
        if (endLift()) return;
        if (selectedRows.size) { clearSelection(); return; }
        if (!decision.hidden) { closeDestination = defaultCloseDestination; hideDecision(); } else requestClose();
        return;
      }
      if (!decision.hidden && ["ArrowUp","ArrowDown"].includes(ev.key)) {
        ev.preventDefault();
        const actions=[decisionSave,discard,cancel].filter(btn=>!btn.disabled);
        const i=actions.indexOf(doc.activeElement);
        actions[(i+(ev.key==="ArrowUp"?actions.length-1:1))%actions.length]?.focus();
      }
    });
    dialog.addEventListener("cancel", ev => { ev.preventDefault(); if (!endLift()) requestClose(); });
    save.addEventListener("click", () => void savePaper(false));
    saveClose.addEventListener("click", () => { closeDestination = defaultCloseDestination; void savePaper(true); });
    saveNew.addEventListener("click", () => void savePaper(false, true));
    close.addEventListener("click", () => requestClose("tree"));
    filter.addEventListener("click", () => requestClose("filter"));
    decisionSave.addEventListener("click", () => void savePaper(true));
    discard.addEventListener("click", () => {
      if (!s.busy && (!s.appliedPending || s.invalid)) finishClose(closeDestination);
    });
    cancel.addEventListener("click", () => { closeDestination = defaultCloseDestination; hideDecision(); });
    paperFocusGeneration += 1;
    integratedPaper = s;
    try {
      doc.body.appendChild(dialog);
      dialog.showModal();
      if (!owns() || !paperAuthorityCurrent(s.payload)) throw new Error("Paper opening refused");
      field.readOnly = false;
      save.disabled = saveClose.disabled = saveNew.disabled = false;
      refreshHistory();
      fitPaperField();
      if (!nativeGrowth) global.addEventListener("resize", fitPaperField);
      field.focus({preventScroll:true});
      field.scrollIntoView({block:"nearest"});
      if (Number.isSafeInteger(options.restoreCaret) && options.restoreCaret >= 0) {
        const caret = Math.min(options.restoreCaret,field.value.length);
        field.setSelectionRange(caret,caret);
      }
      return true;
    } catch (_error) {
      stopPaperSizing();
      integratedPaper = null;
      paperFocusGeneration += 1;
      field.value = "";
      dialog.remove();
      return false;
    }
  }

  if (typeof global.addEventListener === "function") global.addEventListener("beforeunload", ev => {
    if (!hasIntegratedPaperDraft()) return;
    ev.preventDefault();
    ev.returnValue = "";
  });

  global.PocketNodePopoutEditor = Object.freeze({ open: open, apply: apply, applyAndSave: applyAndSave,
    openBlankPaper, openContextPaper, openLastSavedPaper, isIntegratedPaperOpen, hasIntegratedPaperDraft, refreshIntegratedPaperAuthority, getPaperFocusGeneration });
})(window);
