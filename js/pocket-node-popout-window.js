/* Popup window orchestration for the standalone node popout editor. */
(function initialisePocketNodePopoutWindow(global) {
  "use strict";

  const ownerToken = randomToken("owner");
  const livePopups = new Set();
  let lastOpenedPopup = null;
  let lastPaperStartup = "none";

  function randomToken(prefix) {
    let value = "";
    try {
      if (global.crypto && typeof global.crypto.randomUUID === "function") {
        value = global.crypto.randomUUID();
      } else if (global.crypto && typeof global.crypto.getRandomValues === "function") {
        const bytes = new Uint32Array(4);
        global.crypto.getRandomValues(bytes);
        value = Array.from(bytes, function (part) {
          return part.toString(16).padStart(8, "0");
        }).join("");
      }
    } catch (_error) {}
    if (!value) {
      const parts = [];
      for (let index = 0; index < 6; index += 1) {
        parts.push(Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, "0"));
      }
      value = parts.join("");
    }
    return `${prefix}_${String(value).replace(/[^a-zA-Z0-9_-]/g, "")}`;
  }

  function htmlEscape(value) {
    return String(value || "").replace(/[&<>\"]/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[ch];
    });
  }

  function editorHtml(payload, helpers, popupToken, deferPaperScripts) {
    helpers = helpers || {};
    if (!global.PocketNodePopoutTemplate || typeof global.PocketNodePopoutTemplate.render !== "function") {
      throw new Error("PocketNodePopoutTemplate is not loaded.");
    }
    const escape = typeof helpers.htmlEscape === "function" ? helpers.htmlEscape : htmlEscape;
    const runtimePayload = {
      ...payload,
      popupOwnerToken: ownerToken,
      popupInstanceToken: popupToken
    };
    if (!global.PocketNodeContent) throw new Error("PocketNodeContent is not loaded.");
    return global.PocketNodePopoutTemplate.render(runtimePayload, { htmlEscape: escape, deferPaperScripts: deferPaperScripts === true });
  }

  function setBlockedPopupStatus(helpers) {
    const status = helpers && typeof helpers.setStatus === "function"
      ? helpers.setStatus
      : (typeof setStatus === "function" ? setStatus : null);
    if (status) status("Popout blocked. Allow popups for pocket, then try again.", "warn", { durationMs: 5200 });
  }

  function setIsolatedPopupFailureStatus(helpers) {
    const status = helpers && typeof helpers.setStatus === "function"
      ? helpers.setStatus
      : (typeof setStatus === "function" ? setStatus : null);
    if (status) {
      status("Pocket could not open a private editor window. Nothing was changed.", "warn", { durationMs: 6200 });
    }
  }

  function popupGeometry() {
    const width = Math.min(820, Math.max(600, Math.round(global.screen.availWidth * 0.5)));
    const height = Math.min(820, Math.max(600, Math.round(global.screen.availHeight * 0.76)));
    return {
      width: width,
      height: height,
      left: Math.round((global.screen.availWidth - width) / 2),
      top: Math.round((global.screen.availHeight - height) / 2)
    };
  }

  function isOpen(win) {
    try {
      return !!win && win.closed !== true;
    } catch (_error) {
      return false;
    }
  }

  function sessionFor(win) {
    try {
      return win && win.PocketNodePopoutSession ? win.PocketNodePopoutSession : null;
    } catch (_error) {
      return null;
    }
  }

  function identityFor(session) {
    try {
      return session && typeof session.getIdentity === "function"
        ? session.getIdentity()
        : null;
    } catch (_error) {
      return null;
    }
  }

  function sessionMatches(session, popupToken) {
    const identity = identityFor(session);
    return !!identity
      && identity.ownerToken === ownerToken
      && identity.popupToken === popupToken;
  }

  function freshPopupIsOwned(win) {
    try {
      return isOpen(win)
        && win.opener === global
        && !win.PocketNodePopoutSession;
    } catch (_error) {
      return false;
    }
  }

  function ownedSession(record) {
    if (!record || !isOpen(record.window)) return null;
    const session = sessionFor(record.window);
    return sessionMatches(session, record.popupToken) ? session : null;
  }

  function nodeIdFromPayload(payload) {
    return payload && typeof payload.id === "string" && payload.id
      ? payload.id
      : null;
  }

  function pendingPopupIsOwned(record) {
    if (!record || !isOpen(record.window)) return false;
    try {
      if (record.window.opener !== global) return false;
      const session = sessionFor(record.window);
      return !session || sessionMatches(session, record.popupToken);
    } catch (_error) {
      return false;
    }
  }

  function removeStartupListener(record) {
    if (!record || !record.startupListener) return;
    try {
      if (record.window && typeof record.window.removeEventListener === "function") {
        record.window.removeEventListener("load", record.startupListener);
      }
    } catch (_error) {}
    record.startupListener = null;
  }

  function unregisterPopup(record) {
    if (!record) return;
    removeStartupListener(record);
    if (record.paperStartupTimer != null) global.clearTimeout(record.paperStartupTimer);
    record.paperStartupTimer = null;
    livePopups.delete(record);
    if (lastOpenedPopup === record) {
      lastOpenedPopup = Array.from(livePopups).at(-1) || null;
    }
  }

  function focusPopup(record) {
    try {
      if (record && record.window && typeof record.window.focus === "function") record.window.focus();
    } catch (_error) {}
  }

  function reusePopupForNode(nodeId) {
    if (!nodeId) return false;
    for (const record of Array.from(livePopups)) {
      if (!record || record.nodeId !== nodeId) continue;
      if (record.startupState === "ready") {
        if (!ownedSession(record)) {
          unregisterPopup(record);
          continue;
        }
      } else if (record.startupState === "pending") {
        if (!pendingPopupIsOwned(record)) {
          unregisterPopup(record);
          continue;
        }
      } else {
        unregisterPopup(record);
        continue;
      }
      lastOpenedPopup = record;
      focusPopup(record);
      return true;
    }
    return false;
  }

  function closeFreshPopup(record) {
    try {
      if (record && record.window && typeof record.window.close === "function") record.window.close();
    } catch (_error) {}
  }

  function popupHasUnsavedChanges(record) {
    if (record && record.startupState === "pending") return false;
    const session = ownedSession(record);
    if (!session) {
      unregisterPopup(record);
      return false;
    }
    try {
      return !!(session && typeof session.hasUnsavedChanges === "function" && session.hasUnsavedChanges());
    } catch (_error) {
      unregisterPopup(record);
      return false;
    }
  }

  function hasUnsavedChanges(win) {
    if (win) {
      const record = Array.from(livePopups).find((candidate) => candidate.window === win);
      return !!record && popupHasUnsavedChanges(record);
    }
    let dirty = false;
    for (const record of Array.from(livePopups)) {
      if (popupHasUnsavedChanges(record)) dirty = true;
    }
    return dirty;
  }

  function requestUnsavedProtection(record) {
    if (record && record.startupState === "pending") return false;
    const session = ownedSession(record);
    if (!session) {
      unregisterPopup(record);
      return false;
    }
    try {
      if (typeof session.requestUnsavedProtection !== "function"
          || session.requestUnsavedProtection(ownerToken, record.popupToken) !== true) {
        unregisterPopup(record);
        return false;
      }
      if (record.window && typeof record.window.focus === "function") record.window.focus();
      return true;
    } catch (_error) {
      unregisterPopup(record);
      return false;
    }
  }

  function failPendingStartup(record, helpers) {
    if (!record || !livePopups.has(record)) return false;
    closeFreshPopup(record);
    unregisterPopup(record);
    setIsolatedPopupFailureStatus(helpers);
    return false;
  }

  function confirmPendingStartup(record, helpers) {
    if (!record || !livePopups.has(record) || record.startupState !== "pending") return false;
    removeStartupListener(record);
    try {
      const session = ownedSession(record);
      if (!isOpen(record.window)
          || record.window.opener !== global
          || !session) {
        return failPendingStartup(record, helpers);
      }
      record.startupState = "ready";
      if (typeof record.window.focus === "function") record.window.focus();
      if (record.paperMode === true
          && (typeof session.activatePaper !== "function"
              || session.activatePaper(ownerToken, record.popupToken) !== true)) {
        return failPendingStartup(record, helpers);
      }
      return true;
    } catch (_error) {
      return failPendingStartup(record, helpers);
    }
  }

  function beginPendingStartup(record, helpers) {
    if (!record || !livePopups.has(record) || record.startupState !== "pending") return false;
    if (!record.window || typeof record.window.addEventListener !== "function") return false;
    record.startupListener = function () { confirmPendingStartup(record, helpers); };
    try {
      record.window.addEventListener("load", record.startupListener, { once: true });
      return true;
    } catch (_error) {
      record.startupListener = null;
      return false;
    }
  }

  // Paper uses the same canonical PE assets, but does not ask the parser of a
  // dynamically written about:blank document to block on external scripts.
  // Finish the shell, return to the opener event loop, then load the exact
  // same-origin assets in order and explicitly confirm the owned session.
  function startPaperStartup(record, doc, assets, helpers) {
    let index = 0;
    const stages = ["content", "runtime", "polish"];
    function stillOwned() {
      try {
        return livePopups.has(record) && record.startupState === "pending"
          && pendingPopupIsOwned(record) && record.window.document === doc;
      } catch (_error) { return false; }
    }
    function fail(reason) {
      if (!livePopups.has(record) || record.startupState !== "pending") return;
      lastPaperStartup = reason;
      if (stillOwned()) failPendingStartup(record, helpers);
      else {
        // Do not close a navigated or foreign window on a delayed callback.
        unregisterPopup(record);
        setIsolatedPopupFailureStatus(helpers);
      }
    }
    function advance() {
      if (!livePopups.has(record) || record.startupState !== "pending") return;
      if (!stillOwned()) { fail("ownership-failed"); return; }
      if (index === assets.length) {
        global.clearTimeout(record.paperStartupTimer);
        record.paperStartupTimer = null;
        lastPaperStartup = "activation-failed";
        if (confirmPendingStartup(record, helpers)) lastPaperStartup = "ready";
        return;
      }
      const stage = stages[index];
      lastPaperStartup = stage;
      try {
        const script = doc.createElement("script");
        script.async = false;
        script.onload = function () {
          if (!stillOwned()) { fail("ownership-failed"); return; }
          index += 1;
          advance();
        };
        script.onerror = function () { fail(stage + "-error"); };
        script.src = assets[index];
        doc.head.appendChild(script);
      } catch (_error) { fail(stage + "-error"); }
    }
    // Current contract has exactly content, runtime, polish. Refuse an
    // unexpected dependency list instead of silently omitting an asset.
    if (assets.length !== stages.length || !assets.every(function (asset) {
      try { return new global.URL(asset).origin === global.location.origin; }
      catch (_error) { return false; }
    })) { fail("asset-contract-failed"); return; }
    lastPaperStartup = "shell";
    record.paperStartupTimer = global.setTimeout(function () {
      fail((stages[index] || "shell") + "-timeout");
    }, 20000);
    global.setTimeout(advance, 0);
  }

  function writeFreshPopup(record, payload, helpers) {
    if (!record || !livePopups.has(record) || !freshPopupIsOwned(record.window)) return false;
    try {
      record.window.name = record.targetName;
      record.window.document.open();
    } catch (_error) {
      closeFreshPopup(record);
      unregisterPopup(record);
      return false;
    }
    if (record.paperMode) {
      lastPaperStartup = "shell";
      try {
        const doc = record.window.document;
        const assets = global.PocketNodePopoutTemplate.paperScriptUrls();
        doc.write(editorHtml(payload, helpers, record.popupToken, true));
        doc.close();
        startPaperStartup(record, doc, assets, helpers);
        return true;
      } catch (_error) {
        lastPaperStartup = "shell-error";
        failPendingStartup(record, helpers);
        return false;
      }
    }
    if (!beginPendingStartup(record, helpers)) {
      closeFreshPopup(record);
      unregisterPopup(record);
      return false;
    }
    try {
      record.window.document.write(editorHtml(payload, helpers, record.popupToken));
      record.window.document.close();
    } catch (_error) {
      closeFreshPopup(record);
      unregisterPopup(record);
      return false;
    }
    return true;
  }

  function openFresh(payload, helpers) {
    helpers = helpers || {};
    const bounds = popupGeometry();
    const popupToken = randomToken("popup");
    const targetName = `pocketPe_${ownerToken}_${popupToken}`;
    const win = global.open("", "_blank", `popup=yes,width=${bounds.width},height=${bounds.height},left=${bounds.left},top=${bounds.top}`);
    if (!win) {
      setBlockedPopupStatus(helpers);
      return false;
    }
    if (!freshPopupIsOwned(win)) {
      setIsolatedPopupFailureStatus(helpers);
      return false;
    }
    const record = {
      window: win,
      popupToken: popupToken,
      targetName: targetName,
      nodeId: nodeIdFromPayload(payload),
      paperMode: payload?.paperMode === true && payload?.readOnly !== true,
      startupState: "pending",
      startupListener: null,
      paperStartupTimer: null
    };
    livePopups.add(record);
    lastOpenedPopup = record;
    if (!writeFreshPopup(record, payload, helpers)) {
      setIsolatedPopupFailureStatus(helpers);
      return false;
    }
    return true;
  }

  function open(payload, helpers) {
    helpers = helpers || {};
    if (reusePopupForNode(nodeIdFromPayload(payload))) return true;
    return openFresh(payload, helpers);
  }

  function popupSessionRejection() {
    return {
      ok: false,
      applied: false,
      changed: false,
      exported: false,
      reason: "popup-session-changed",
      status: "This editor belongs to an earlier Pocket window — not saved",
      message: "Pocket could not verify that this editor still belongs to the current window. Nothing was changed. Copy anything you need, then close it and reopen the item from the current Pocket window."
    };
  }

  function validatePopupCall(candidateOwnerToken, candidatePopupToken, callerWindow) {
    const record = Array.from(livePopups).find((candidate) => candidate.window === callerWindow);
    if (!record
        || candidateOwnerToken !== ownerToken
        || candidatePopupToken !== record.popupToken
        || record.startupState !== "ready") {
      return null;
    }
    const session = ownedSession(record);
    if (!session) {
      unregisterPopup(record);
      return null;
    }
    return record;
  }

  async function applyAndSaveFromOwnedPopup(candidateOwnerToken, candidatePopupToken, payload, callerWindow) {
    if (!validatePopupCall(candidateOwnerToken, candidatePopupToken, callerWindow)) {
      return popupSessionRejection();
    }
    const editor = global.PocketNodePopoutEditor;
    if (!editor || typeof editor.applyAndSave !== "function") {
      return popupSessionRejection();
    }
    return editor.applyAndSave(payload);
  }

  function completeCloseFromOwnedPopup(candidateOwnerToken, candidatePopupToken, callerWindow) {
    const record = validatePopupCall(candidateOwnerToken, candidatePopupToken, callerWindow);
    if (!record) return false;
    const session = ownedSession(record);
    if (!session || typeof session.requestOwnedClose !== "function") return false;
    try {
      if (session.requestOwnedClose(ownerToken, record.popupToken) !== true) return false;
    } catch (_error) {
      return false;
    }
    unregisterPopup(record);
    return true;
  }

  function cancelPendingOpen(candidateOwnerToken, candidatePopupToken, callerWindow) {
    const record = validatePopupCall(candidateOwnerToken, candidatePopupToken, callerWindow);
    if (!record) return false;
    return true;
  }

  global.PocketNodePopoutWindow = Object.freeze({
    open: open,
    hasUnsavedChanges: function () {
      return hasUnsavedChanges() || global.PocketNodePopoutEditor?.hasIntegratedPaperDraft?.() === true;
    },
    getPaperStartupStatus: function () { return lastPaperStartup; },
    getOwnerToken: function () {
      return ownerToken;
    },
    getCurrentSessionIdentity: function () {
      return lastOpenedPopup && livePopups.has(lastOpenedPopup)
        ? { ownerToken: ownerToken, popupToken: lastOpenedPopup.popupToken, targetName: lastOpenedPopup.targetName }
        : null;
    },
    applyAndSaveFromOwnedPopup: applyAndSaveFromOwnedPopup,
    completeCloseFromOwnedPopup: completeCloseFromOwnedPopup,
    cancelPendingOpen: cancelPendingOpen
  });
})(window);
