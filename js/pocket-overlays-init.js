/* Controls help, row menus, command palette, event binding and startup. */

function isControlsHelpOpen() {
  return !!(el.controlsOverlay instanceof HTMLElement) && !el.controlsOverlay.hidden;
}

function openControlsHelp() {
  if (!(el.controlsOverlay instanceof HTMLElement)) {
    setStatus("Controls: + add below · Enter edit/copy · right-click actions · Esc back · Ctrl/Cmd+S save", "ok", { persist: true });
    refocusTreeNavigation(state.selectedId);
    return false;
  }
  el.controlsOverlay.hidden = false;
  requestAnimationFrame(() => {
    if (el.btnControlsClose instanceof HTMLElement) el.btnControlsClose.focus({ preventScroll: true });
  });
  return true;
}

function closeControlsHelp(options = {}) {
  const opts = { restoreFocus: true, ...options };
  if (!(el.controlsOverlay instanceof HTMLElement) || el.controlsOverlay.hidden) return false;
  el.controlsOverlay.hidden = true;
  if (opts.restoreFocus) refocusTreeNavigation(state.selectedId);
  return true;
}

function showQuickKeys() {
  openControlsHelp();
}


let rowMiniMenuEl = null;
let rowMiniMenuAnchor = null;
let rowMiniMenuPoint = null;

function isRowMiniMenuOpen() {
  return !!state.rowMiniMenuOpen && rowMiniMenuEl instanceof HTMLElement && document.body.contains(rowMiniMenuEl);
}

function closeRowMiniMenu(options = {}) {
  const opts = { restoreFocus: true, ...options };
  if (rowMiniMenuEl instanceof HTMLElement) rowMiniMenuEl.remove();
  rowMiniMenuEl = null;
  rowMiniMenuAnchor = null;
  rowMiniMenuPoint = null;
  state.rowMiniMenuOpen = false;
  const nodeId = cleanText(state.rowMiniMenuNodeId || state.selectedId, 80);
  state.rowMiniMenuNodeId = "";
  renderTree();
  if (opts.restoreFocus && nodeId) refocusTreeNavigation(nodeId);
  return true;
}

function positionRowMiniMenu() {
  if (!(rowMiniMenuEl instanceof HTMLElement)) return false;
  const gap = 6;
  const vw = Math.max(document.documentElement.clientWidth || 0, window.innerWidth || 0);
  const vh = Math.max(document.documentElement.clientHeight || 0, window.innerHeight || 0);
  const coarsePointer = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
  const sheetMode = coarsePointer && vw <= 340 && !rowMiniMenuPoint;

  rowMiniMenuEl.style.visibility = "hidden";
  rowMiniMenuEl.classList.toggle("sheetMode", sheetMode);
  rowMiniMenuEl.style.left = "";
  rowMiniMenuEl.style.right = "";
  rowMiniMenuEl.style.top = "";
  rowMiniMenuEl.style.bottom = "";
  rowMiniMenuEl.style.width = "";

  if (sheetMode) {
    rowMiniMenuEl.style.visibility = "";
    return true;
  }

  rowMiniMenuEl.style.left = "0px";
  rowMiniMenuEl.style.top = "0px";
  const menuRect = rowMiniMenuEl.getBoundingClientRect();
  const menuWidth = Math.min(menuRect.width || 138, Math.max(112, vw - gap * 2));
  const menuHeight = Math.min(menuRect.height || 210, Math.max(80, vh - gap * 2));
  let left = gap;
  let top = gap;

  if (rowMiniMenuPoint && Number.isFinite(rowMiniMenuPoint.x) && Number.isFinite(rowMiniMenuPoint.y)) {
    left = rowMiniMenuPoint.x + 4;
    top = rowMiniMenuPoint.y + 4;
  } else if (rowMiniMenuAnchor instanceof HTMLElement) {
    const rect = rowMiniMenuAnchor.getBoundingClientRect();
    left = rect.right + 4;
    if (left + menuWidth > vw - gap) left = rect.left - menuWidth - 4;
    top = rect.top;
  }

  if (left + menuWidth > vw - gap) left = vw - menuWidth - gap;
  if (top + menuHeight > vh - gap) top = vh - menuHeight - gap;
  left = Math.max(gap, Math.min(left, vw - menuWidth - gap));
  top = Math.max(gap, Math.min(top, vh - menuHeight - gap));
  rowMiniMenuEl.style.left = `${Math.round(left)}px`;
  rowMiniMenuEl.style.top = `${Math.round(top)}px`;
  rowMiniMenuEl.style.visibility = "";
  return true;
}

function openRowMiniMenu(nodeId, anchorEl, point = null) {
  const id = cleanText(nodeId, 80);
  const node = nodeMap().get(id) || null;
  if (!id || !node || isDetailsEditorOpen()) return false;
  if (isRowMiniMenuOpen() && state.rowMiniMenuNodeId === id) {
    closeRowMiniMenu({ restoreFocus: true });
    return true;
  }
  closeRowMiniMenu({ restoreFocus: false });
  state.selectedId = id;
  state.rowMiniMenuOpen = true;
  state.rowMiniMenuNodeId = id;
  rowMiniMenuAnchor = anchorEl instanceof HTMLElement ? anchorEl : null;
  rowMiniMenuPoint = point && Number.isFinite(point.x) && Number.isFinite(point.y) ? { x: point.x, y: point.y } : null;
  renderTree();
  rowMiniMenuAnchor = document.querySelector(`[data-node-id="${CSS.escape(id)}"]`) || rowMiniMenuAnchor;

  const menu = document.createElement("div");
  menu.className = "rowMiniMenu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Row actions");
  const title = document.createElement("div");
  title.className = "rowMiniMenuTitle";
  title.textContent = `Actions · ${cleanText(node.name || "Untitled", 80) || "Untitled"}`;
  menu.appendChild(title);
  menu.addEventListener("click", (ev) => ev.stopPropagation());
  menu.addEventListener("pointerdown", (ev) => ev.stopPropagation());
  menu.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      closeRowMiniMenu({ restoreFocus: true });
      return;
    }
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      const buttons = Array.from(menu.querySelectorAll(".rowMiniMenuBtn:not([disabled])"))
        .filter((item) => item instanceof HTMLElement);
      if (!buttons.length) return;
      const currentIndex = buttons.indexOf(document.activeElement);
      const delta = ev.key === "ArrowDown" ? 1 : -1;
      const nextIndex = currentIndex < 0 ? 0 : (currentIndex + delta + buttons.length) % buttons.length;
      buttons[nextIndex].focus({ preventScroll: true });
      return;
    }
    if (!ev.metaKey && !ev.ctrlKey && !ev.altKey) {
      const shortcut = cleanText(ev.key || "", 4).toLowerCase();
      if (shortcut) {
        const target = menu.querySelector(`.rowMiniMenuBtn[data-shortcut="${shortcut}"]:not([disabled])`);
        if (target instanceof HTMLElement) {
          ev.preventDefault();
          ev.stopPropagation();
          target.click();
        }
      }
    }
  });

  const addButton = (label, action, shortcut = "", disabled = false) => {
    const btn = document.createElement("button");
    btn.className = "rowMiniMenuBtn";
    btn.type = "button";
    btn.setAttribute("role", "menuitem");
    const key = cleanText(shortcut, 4).toLowerCase();
    if (key) {
      btn.dataset.shortcut = key;
      btn.setAttribute("aria-keyshortcuts", key.toUpperCase());
      btn.title = `${label} (${key.toUpperCase()})`;
    }
    const labelSpan = document.createElement("span");
    labelSpan.className = "rowMiniMenuLabel";
    labelSpan.textContent = label;
    btn.appendChild(labelSpan);
    if (key) {
      const keySpan = document.createElement("span");
      keySpan.className = "rowMiniMenuShortcut";
      keySpan.textContent = key.toUpperCase();
      btn.appendChild(keySpan);
    }
    btn.disabled = !!disabled;
    btn.addEventListener("click", () => {
      if (action === "edit") {
        openItemDetailsForNode(id);
        return;
      }
      closeRowMiniMenu({ restoreFocus: false });
      state.selectedId = id;
      runCommandPaletteAction(action);
    });
    menu.appendChild(btn);
    return btn;
  };
  const addSeparator = () => {
    const sep = document.createElement("div");
    sep.className = "rowMiniMenuSep";
    sep.setAttribute("role", "separator");
    menu.appendChild(sep);
  };

  addButton("Edit", "edit", "e");
  addButton("Add below", "add_sibling", "a");
  addButton("Move", "move", "m");
  addSeparator();
  addButton("Copy text", "copy_text", "c");
  addSeparator();
  addButton("Delete", "delete", "d");

  document.body.appendChild(menu);
  rowMiniMenuEl = menu;
  positionRowMiniMenu();
  requestAnimationFrame(() => {
    positionRowMiniMenu();
    const first = menu.querySelector(".rowMiniMenuBtn:not([disabled])");
    if (first instanceof HTMLElement) first.focus({ preventScroll: true });
  });
  return true;
}

function isCommandPaletteOpen() {
  return !!state.commandPaletteOpen && !(el.commandOverlay?.hidden ?? true);
}

function pocketAppSurfaceBlocked() {
  return (typeof window.isPocketVaultRecoveryFlowOpen === "function"
      && window.isPocketVaultRecoveryFlowOpen())
    || (typeof window.isPocketFilePermissionPromptOpen === "function"
      && window.isPocketFilePermissionPromptOpen())
    || (typeof window.isPocketDeviceChangesDecisionOpen === "function"
      && window.isPocketDeviceChangesDecisionOpen())
    || (window.PocketVaultBrowserIo
      && typeof window.PocketVaultBrowserIo.isDialogOpen === "function"
      && window.PocketVaultBrowserIo.isDialogOpen());
}

function closePocketOpenDoorway(options = {}) {
  if (!(el.pocketOpenOverlay instanceof HTMLElement) || el.pocketOpenOverlay.hidden) return false;
  el.pocketOpenOverlay.hidden = true;
  if (options.restoreFocus !== false) {
    const target = el.btnMore instanceof HTMLElement ? el.btnMore : el.treeWrap;
    target?.focus?.({ preventScroll: true });
  }
  return true;
}

function openPocketDoorway() {
  if (pocketAppSurfaceBlocked()) return false;
  closeCommandPalette({ restoreFocus: false });
  closePocketNewDoorway({ restoreFocus: false });
  closeStorageMenu({ restoreFocus: false });
  window.PocketSyncUi?.refresh?.();

  const capabilities = window.PocketDoorwayCapabilities?.read?.() || Object.freeze({
    localOpen: false,
    localNew: false,
    syncedOpen: false,
    syncedNew: false,
    anyOpen: false,
    anyNew: false,
    anyAction: false,
  });

  if (el.cmdOpenFile instanceof HTMLButtonElement) {
    el.cmdOpenFile.hidden = !capabilities.localOpen;
    el.cmdOpenFile.disabled = !capabilities.localOpen;
  }
  if (el.cmdOpenSyncedPocket instanceof HTMLButtonElement) {
    el.cmdOpenSyncedPocket.hidden = !capabilities.syncedOpen;
    el.cmdOpenSyncedPocket.disabled = !capabilities.syncedOpen;
  }

  if (!capabilities.anyOpen) return false;

  if (!capabilities.localOpen && capabilities.syncedOpen) {
    el.btnOpenSynced?.click?.();
    return true;
  }

  if (capabilities.localOpen && !capabilities.syncedOpen) {
    if (typeof openPocketFile === "function") {
      void openPocketFile();
      return true;
    }
    return false;
  }

  if (!(el.pocketOpenOverlay instanceof HTMLElement)) return false;
  el.pocketOpenOverlay.hidden = false;
  requestAnimationFrame(() => {
    const first = el.pocketOpenOverlay?.querySelector(".commandBtn:not([disabled]):not([hidden])");
    if (first instanceof HTMLElement) first.focus({ preventScroll: true });
  });
  return true;
}

function closePocketNewDoorway(options = {}) {
  if (!(el.pocketNewOverlay instanceof HTMLElement) || el.pocketNewOverlay.hidden) return false;
  el.pocketNewOverlay.hidden = true;
  if (options.restoreFocus !== false) {
    const target = el.btnMore instanceof HTMLElement ? el.btnMore : el.treeWrap;
    target?.focus?.({ preventScroll: true });
  }
  return true;
}

function openPocketNewDoorway() {
  if (pocketAppSurfaceBlocked()) return false;
  closeCommandPalette({ restoreFocus: false });
  closePocketOpenDoorway({ restoreFocus: false });
  closeStorageMenu({ restoreFocus: false });
  window.PocketSyncUi?.refresh?.();

  const capabilities = window.PocketDoorwayCapabilities?.read?.() || Object.freeze({
    localOpen: false,
    localNew: false,
    syncedOpen: false,
    syncedNew: false,
    anyOpen: false,
    anyNew: false,
    anyAction: false,
  });

  if (!capabilities.anyNew) return false;

  if (capabilities.localNew && !capabilities.syncedNew) {
    if (typeof createNewPocketFile === "function") {
      void createNewPocketFile();
      return true;
    }
    return false;
  }

  if (!capabilities.localNew && capabilities.syncedNew) {
    return window.PocketSyncUi?.beginCreateNew?.() === true;
  }

  if (!(el.pocketNewOverlay instanceof HTMLElement)) return false;
  el.pocketNewOverlay.hidden = false;
  requestAnimationFrame(() => {
    const first = el.pocketNewOverlay?.querySelector(".commandBtn:not([disabled]):not([hidden])");
    if (first instanceof HTMLElement) first.focus({ preventScroll: true });
  });
  return true;
}

function closeStorageMenu(options = {}) {
  if (!(el.storageOverlay instanceof HTMLElement) || el.storageOverlay.hidden) return false;
  el.storageOverlay.hidden = true;
  if (options.restoreFocus !== false) el.btnMore?.focus?.({ preventScroll: true });
  return true;
}

function openStorageMenu() {
  if (pocketAppSurfaceBlocked()) return false;
  closeCommandPalette({ restoreFocus: false });
  closePocketOpenDoorway({ restoreFocus: false });
  closePocketNewDoorway({ restoreFocus: false });
  if (!(el.storageOverlay instanceof HTMLElement)) return false;
  refreshCommandPaletteState();
  el.storageOverlay.hidden = false;
  requestAnimationFrame(() => {
    const first = el.storageOverlay?.querySelector(".commandBtn:not([disabled]):not([hidden])");
    if (first instanceof HTMLElement) first.focus({ preventScroll: true });
  });
  return true;
}

function refreshCommandPaletteState() {
  window.PocketSyncUi?.refresh?.();
  window.PocketSyncedTruthHandover?.refresh?.();
  const hasSelection = !!cleanText(state.selectedId, 80) && !!nodeMap().get(cleanText(state.selectedId, 80));
  const setDisabled = (button, disabled) => {
    if (button instanceof HTMLButtonElement) button.disabled = !!disabled;
  };
  setDisabled(el.cmdAddChild, false);
  setDisabled(el.cmdAddSibling, !hasSelection);
  setDisabled(el.cmdRename, !hasSelection);
  setDisabled(el.cmdEdit, !hasSelection);
  setDisabled(el.cmdMove, !hasSelection);
  setDisabled(el.cmdFocus, !hasSelection);
  const doorwayCapabilities = window.PocketDoorwayCapabilities?.read?.() || Object.freeze({
    localOpen: false,
    localNew: false,
    syncedOpen: false,
    syncedNew: false,
    anyOpen: false,
    anyNew: false,
    anyAction: false,
  });
  setDisabled(el.cmdNewPocket, !doorwayCapabilities.anyNew);
  const ownerKind = typeof pocketDocumentOwnerKind === "function"
    ? pocketDocumentOwnerKind()
    : "none";
  const vaultActive = ownerKind === "vault"
    && typeof isPocketVaultOwnerActive === "function"
    && isPocketVaultOwnerActive();
  const trail = vaultActive ? [] : readLocalSafetyTrail();
  const latest = readLocalSafetySnapshot();
  const latestMs = latest ? latest.capturedMs : 0;
  const previousLocalVersion = trail.find((item) => item && item.capturedMs > 0 && (!latestMs || item.capturedMs < latestMs - 1000));
  const hasPreviousLocalVersion = !!previousLocalVersion;
  if (el.cmdRestoreRecent instanceof HTMLButtonElement) {
    const hint = el.cmdRestoreRecent.querySelector(".commandHint");
    if (hint) hint.textContent = previousLocalVersion
      ? `${formatSaveClockLabel(new Date(previousLocalVersion.capturedMs))} · ${previousLocalVersion.norm.nodes.length} nodes`
      : "safety";
  }
  setDisabled(el.cmdRestoreRecent, !hasPreviousLocalVersion);
  if (el.cmdCreateVault instanceof HTMLButtonElement) {
    el.cmdCreateVault.hidden = ownerKind !== "json";
    setDisabled(el.cmdCreateVault, ownerKind !== "json");
  }
  if (el.cmdExportVaultJson instanceof HTMLButtonElement) {
    el.cmdExportVaultJson.hidden = !vaultActive;
    setDisabled(el.cmdExportVaultJson, !vaultActive);
  }
}

function openCommandPalette() {
  if (typeof window.isPocketVaultRecoveryFlowOpen === "function"
      && window.isPocketVaultRecoveryFlowOpen()) return false;
  if (typeof window.isPocketFilePermissionPromptOpen === "function"
      && window.isPocketFilePermissionPromptOpen()) {
    if (typeof showPocketFilePermissionPendingStatus === "function") {
      showPocketFilePermissionPendingStatus();
    }
    return false;
  }
  if (typeof window.isPocketDeviceChangesDecisionOpen === "function"
      && window.isPocketDeviceChangesDecisionOpen()) return false;
  if (window.PocketVaultBrowserIo
      && typeof window.PocketVaultBrowserIo.isDialogOpen === "function"
      && window.PocketVaultBrowserIo.isDialogOpen()) return false;
  closePocketOpenDoorway({ restoreFocus: false });
  closePocketNewDoorway({ restoreFocus: false });
  closeStorageMenu({ restoreFocus: false });
  closeRowMiniMenu({ restoreFocus: false });
  if (!(el.commandOverlay instanceof HTMLElement)) return false;
  if (isDetailsEditorOpen()) return false;
  refreshCommandPaletteState();
  state.commandPaletteOpen = true;
  el.commandOverlay.hidden = false;
  requestAnimationFrame(() => {
    const first = el.commandOverlay?.querySelector(".commandBtn:not([disabled]):not([hidden])");
    if (first instanceof HTMLElement) first.focus({ preventScroll: true });
  });
  return true;
}

function closeCommandPalette(options = {}) {
  const opts = { restoreFocus: true, ...options };
  if (!(el.commandOverlay instanceof HTMLElement)) return false;
  if (!isCommandPaletteOpen()) return false;
  state.commandPaletteOpen = false;
  el.commandOverlay.hidden = true;
  if (opts.restoreFocus) refocusTreeNavigation(state.selectedId);
  return true;
}

function runCommandPaletteAction(action) {
  closeCommandPalette({ restoreFocus: false });
  closeStorageMenu({ restoreFocus: true });
  if (action === "edit") {
    openSelectedItemDetailsFromControls();
    return;
  }
  requestAnimationFrame(() => {
    let shouldReturnToTree = true;
    if (action === "open_pocket") {
      shouldReturnToTree = false;
      openPocketDoorway();
    } else if (action === "new_pocket") {
      shouldReturnToTree = false;
      openPocketNewDoorway();
    } else if (action === "storage") {
      shouldReturnToTree = false;
      openStorageMenu();
    } else if (action === "add_child") {
      shouldReturnToTree = false;
      const id = cleanText(state.selectedId, 80);
      if (id) insertChildUnder(id);
      else addItemsFromPrimaryAction();
    }
    else if (action === "add_sibling") {
      shouldReturnToTree = false;
      const id = cleanText(state.selectedId, 80);
      if (id) insertSiblingBelow(id);
      else addItemsFromPrimaryAction();
    } else if (action === "rename") {
      shouldReturnToTree = false;
      renameSelected();
    }
    else if (action === "move") toggleMoveMode();
    else if (action === "focus") toggleFocusHere();
    else if (action === "search") {
      shouldReturnToTree = false;
      if (el.search instanceof HTMLInputElement) {
        el.search.focus({ preventScroll: true });
        el.search.select();
      }
    } else if (action === "save") saveCurrentContext();
    else if (action === "create_vault") {
      shouldReturnToTree = false;
      void window.PocketVaultBrowserIo?.createActiveVault?.();
    }
    else if (action === "export_vault_json") {
      shouldReturnToTree = false;
      void window.PocketVaultBrowserIo?.convertActiveVaultToJson?.();
    }
    else if (action === "delete") deleteSelected();
    else if (action === "health") showPocketHealth();
    else if (action === "restore_recent") restorePreviousLocalSafetyVersion();
    else if (action === "copy_text") {
      const selectedId = cleanText(state.selectedId, 80);
      const selectedNode = nodeMap().get(selectedId) || null;
      if (!selectedNode) setStatus("Select an item first.", "warn");
      else {
        const selectedHasKids = sortNodesForParent(selectedNode.id).length > 0;
        if (shouldCopyOnSingleClick(selectedNode, selectedHasKids)) {
          clearFilterForCopyLoop();
          refreshMeta();
          renderTree();
          refocusTreeNavigation(selectedId);
        }
        const useCopyContextPayload = shouldCopyOnSingleClick(selectedNode, selectedHasKids);
        const payload = useCopyContextPayload && typeof copyContextPayloadForNode === "function"
          ? copyContextPayloadForNode(selectedNode)
          : { text: selectedNode.label, preserveLines: false, max: 220 };
        void copyText(payload.text, {
          preserveLines: payload.preserveLines === true,
          max: payload.max || (payload.preserveLines ? 4000 : 220),
        }).then((ok) => {
          if (ok) showCopiedFeedback(selectedId);
        });
      }
    }
    else if (action === "help") showQuickKeys();
    if (shouldReturnToTree) refocusTreeNavigation(state.selectedId);
  });
}

function moveCommandPaletteFocus(delta) {
  if (!isCommandPaletteOpen()) return false;
  const buttons = Array.from(el.commandOverlay.querySelectorAll(".commandBtn:not([disabled]):not([hidden])"))
    .filter((item) => item instanceof HTMLElement);
  if (buttons.length === 0) return false;
  const active = document.activeElement;
  const currentIndex = buttons.indexOf(active);
  const nextIndex = currentIndex < 0
    ? 0
    : (currentIndex + delta + buttons.length) % buttons.length;
  buttons[nextIndex].focus({ preventScroll: true });
  return true;
}

function openSelectedItemDetailsFromControls() {
  const id = cleanText(state.selectedId, 80);
  if (!id || !nodeMap().get(id)) {
    setStatus("Select an item first.", "warn");
    return false;
  }
  return openItemDetailsForNode(id);
}

function handleWindowFocusToTree() {
  if (window.PocketNodePopoutEditor?.isIntegratedPaperOpen?.() === true) {
      window.PocketNodePopoutEditor.refreshIntegratedPaperAuthority();
      return;
    }
  if (state.inlineEdit.id || window.PocketSyncUi?.isDialogOpen?.() === true) return;
  const pickerOwner = window.PocketNativeFilePickerActivity;
  if (pickerOwner && typeof pickerOwner.isActive === "function" && pickerOwner.isActive()) return;
  if (typeof window.isPocketVaultRecoveryFlowOpen === "function"
      && window.isPocketVaultRecoveryFlowOpen()) return;
  if (typeof window.isPocketDeviceChangesDecisionOpen === "function"
      && window.isPocketDeviceChangesDecisionOpen()) return;
  if (isDetailsEditorOpen()) return;
  // Paper's explicit return to Filter must survive incidental window focus.
  const paperFilterOwnsFocus = () => typeof workingEditionPaperPreview === "function"
    && workingEditionPaperPreview() && document.activeElement === el.search;
  if (paperFilterOwnsFocus()) return;
  const paperFocusGeneration = window.PocketNodePopoutEditor?.getPaperFocusGeneration?.();
  // When the popout/browser regains focus after the user has scrolled,
  // do not pull the list back to the previously selected row.
  // The next actual click/keyboard action will choose where focus belongs.
  requestAnimationFrame(() => {
    // A newer editor or protected dialog may own focus now.
    if (window.PocketNodePopoutEditor?.isIntegratedPaperOpen?.() === true) {
      window.PocketNodePopoutEditor.refreshIntegratedPaperAuthority();
      return;
    }
    if (state.inlineEdit.id || window.PocketSyncUi?.isDialogOpen?.() === true) return;
    if (paperFilterOwnsFocus() || paperFocusGeneration !== window.PocketNodePopoutEditor?.getPaperFocusGeneration?.()) return;
    const currentPickerOwner = window.PocketNativeFilePickerActivity;
    if (currentPickerOwner
        && typeof currentPickerOwner.isActive === "function"
        && currentPickerOwner.isActive()) return;
    if (el.treeWrap instanceof HTMLElement) {
      el.treeWrap.focus({ preventScroll: true });
    }
  });
}

function bind() {
  el.controlsOverlay?.addEventListener("click", (ev) => {
    if (ev.target === el.controlsOverlay) {
      closeControlsHelp({ restoreFocus: true });
    }
  });
  el.controlsOverlay?.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      closeControlsHelp({ restoreFocus: true });
    }
  });
  el.btnControlsClose?.addEventListener("click", () => closeControlsHelp({ restoreFocus: true }));

  el.commandOverlay?.addEventListener("click", (ev) => {
    if (ev.target === el.commandOverlay) {
      closeCommandPalette({ restoreFocus: true });
    }
  });
  el.commandOverlay?.addEventListener("keydown", (ev) => {
    if (!isCommandPaletteOpen()) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      closeCommandPalette({ restoreFocus: true });
      return;
    }
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      moveCommandPaletteFocus(1);
      return;
    }
    if (ev.key === "ArrowUp") {
      ev.preventDefault();
      moveCommandPaletteFocus(-1);
      return;
    }
  });
  el.pocketNewOverlay?.addEventListener("click", (ev) => {
    if (ev.target === el.pocketNewOverlay) closePocketNewDoorway({ restoreFocus: true });
  });
  el.pocketNewOverlay?.addEventListener("keydown", (ev) => {
    if (el.pocketNewOverlay.hidden) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      closePocketNewDoorway({ restoreFocus: true });
    }
  });
  document.addEventListener("pointerdown", (ev) => {
    if (!isRowMiniMenuOpen()) return;
    if (rowMiniMenuEl instanceof HTMLElement && rowMiniMenuEl.contains(ev.target)) return;
    if (rowMiniMenuAnchor instanceof HTMLElement && rowMiniMenuAnchor.contains(ev.target)) return;
    closeRowMiniMenu({ restoreFocus: false });
  }, true);
  document.addEventListener("keydown", (ev) => {
    if (!isRowMiniMenuOpen()) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      closeRowMiniMenu({ restoreFocus: true });
    }
  }, true);
  window.addEventListener("resize", () => {
    if (isRowMiniMenuOpen()) positionRowMiniMenu();
  });
  window.addEventListener("scroll", () => {
    if (isRowMiniMenuOpen()) positionRowMiniMenu();
  }, true);

  el.cmdAddChild?.addEventListener("click", () => runCommandPaletteAction("add_child"));
  el.cmdAddSibling?.addEventListener("click", () => runCommandPaletteAction("add_sibling"));
  el.cmdRename?.addEventListener("click", () => runCommandPaletteAction("rename"));
  el.cmdEdit?.addEventListener("click", () => runCommandPaletteAction("edit"));
  el.cmdMove?.addEventListener("click", () => runCommandPaletteAction("move"));
  el.cmdFocus?.addEventListener("click", () => runCommandPaletteAction("focus"));
  el.cmdSearch?.addEventListener("click", () => runCommandPaletteAction("search"));
  el.cmdSave?.addEventListener("click", () => runCommandPaletteAction("save"));
  el.cmdCreateVault?.addEventListener("click", () => runCommandPaletteAction("create_vault"));
  el.cmdExportVaultJson?.addEventListener("click", () => runCommandPaletteAction("export_vault_json"));
  el.cmdHealth?.addEventListener("click", () => runCommandPaletteAction("health"));
  el.cmdRestoreRecent?.addEventListener("click", () => runCommandPaletteAction("restore_recent"));
  el.cmdOpenPocket?.addEventListener("click", () => runCommandPaletteAction("open_pocket"));
  el.cmdNewPocket?.addEventListener("click", () => runCommandPaletteAction("new_pocket"));
  el.cmdStorage?.addEventListener("click", () => runCommandPaletteAction("storage"));
  el.cmdHelp?.addEventListener("click", () => runCommandPaletteAction("help"));
  el.btnHelp?.addEventListener("click", openControlsHelp);
  el.cmdOpenFile?.addEventListener("click", () => {
    closePocketOpenDoorway({ restoreFocus: false });
    if (typeof openPocketFile === "function") void openPocketFile();
  });
  el.cmdOpenSyncedPocket?.addEventListener("click", () => {
    closePocketOpenDoorway({ restoreFocus: false });
    el.btnOpenSynced?.click?.();
  });
  el.cmdOpenCancel?.addEventListener("click", () => closePocketOpenDoorway({ restoreFocus: true }));
  el.cmdNewFile?.addEventListener("click", () => {
    closePocketNewDoorway({ restoreFocus: false });
    if (typeof createNewPocketFile === "function") void createNewPocketFile();
  });
  el.cmdNewSyncedPocket?.addEventListener("click", () => {
    closePocketNewDoorway({ restoreFocus: false });
    window.PocketSyncUi?.beginCreateNew?.();
  });
  el.cmdNewCancel?.addEventListener("click", () => closePocketNewDoorway({ restoreFocus: true }));
  el.cmdStorageClose?.addEventListener("click", () => closeStorageMenu({ restoreFocus: true }));
  el.cmdSync?.addEventListener("click", () => closeStorageMenu({ restoreFocus: true }));
  el.btnUnfoldAll?.addEventListener("click", toggleUnfoldAll);
  el.btnAddPrimary?.addEventListener("click", addItemsFromPrimaryAction);
  el.btnAddMobile?.addEventListener("click", addItemsFromPrimaryAction);
  el.btnMovePrimary?.addEventListener("click", () => toggleMoveMode());
  const bindMovePadButton = (button, direction) => {
    if (!button) return;
    button.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      startMovePadRepeat(direction);
    });
    button.addEventListener("pointerup", () => stopMovePadRepeat());
    button.addEventListener("pointercancel", () => stopMovePadRepeat());
    button.addEventListener("pointerleave", (ev) => {
      if (ev.buttons === 0) stopMovePadRepeat();
    });
    button.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      ev.preventDefault();
      moveSelectedViaPad(direction);
    });
  };
  bindMovePadButton(el.btnMovePadUp, "up");
  bindMovePadButton(el.btnMovePadDown, "down");
  bindMovePadButton(el.btnMovePadLeft, "left");
  bindMovePadButton(el.btnMovePadRight, "right");
  document.addEventListener("pointerup", () => stopMovePadRepeat(), true);
  document.addEventListener("pointercancel", () => stopMovePadRepeat(), true);
  el.btnRenamePrimary?.addEventListener("click", renameSelected);
  el.btnDeletePrimary?.addEventListener("click", deleteSelected);
  el.btnOpenPrimary?.addEventListener("click", openSelectedItemDetailsFromControls);
  el.btnLoad.addEventListener("click", () => {
    if (typeof openPocketFile === "function") {
      void openPocketFile();
      return;
    }
    setStatus("Pocket file picker is not available in this browser.", "warn", { durationMs: 6200 });
  });
  el.btnPip?.addEventListener("click", () => {
    void openPipWindow();
  });
  el.btnImportNow?.addEventListener("click", commitPendingPathImport);
  el.btnCancelImport?.addEventListener("click", cancelPendingPathImport);
  el.btnUndoImport?.addEventListener("click", undoLastImportBatch);
  el.fileInput.addEventListener("change", async (ev) => {
    setStatus("Use Choose Pocket file so changes save in the right place.", "warn", { durationMs: 6200 });
    ev.target.value = "";
  });

  el.search.addEventListener("input", () => {
    const hasFilter = cleanText(el.search.value, 120).length > 0;
    if (hasFilter) rememberFilterOrigin();
    else if (typeof restoreFilterViewStateOnClear === "function") restoreFilterViewStateOnClear();
    else clearFilterMemory();
    resetTypeJump();
    renderTree();
    if (!hasFilter) refocusTreeNavigation(state.selectedId);
  });
  el.search.addEventListener("keydown", (ev) => {
    if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return;
    if (ev.key === "Tab") {
      ev.preventDefault();
      const visibleIds = getVisibleNodeIdsInRenderOrder();
      const targetId = (state.selectedId && visibleIds.includes(state.selectedId))
        ? state.selectedId
        : (visibleIds[0] || state.selectedId || "");
      if (targetId) {
        state.selectedId = targetId;
        refreshMeta();
        renderTree();
        refocusTreeNavigation(targetId);
        return;
      }
      refocusTreeNavigation(state.selectedId);
      return;
    }
    if (ev.key === "Enter") {
      ev.preventDefault();
      const visibleIds = getVisibleNodeIdsInRenderOrder();
      const targetId = visibleIds[0] || state.selectedId || "";
      if (!targetId) {
        setStatus("No matching items.", "warn");
        return;
      }
      const map = nodeMap();
      const targetNode = map.get(targetId) || null;
      const targetHasKids = !!targetNode && sortNodesForParent(targetNode.id).length > 0;
      const copyOnEnter = !!targetNode && shouldCopyOnSingleClick(targetNode, targetHasKids);
      state.selectedId = targetId;
      if (copyOnEnter) {
        const hadFilter = cleanText(el.search.value, 120).length > 0;
        if (hadFilter) {
          el.search.value = "";
          resetTypeJump();
          if (typeof restoreFilterViewStateOnClear === "function") restoreFilterViewStateOnClear();
          else clearFilterMemory();
        } else {
          expandPathToNode(targetId);
        }
        state.selectedId = targetId;
        refreshMeta();
        renderTree();
        refocusTreeNavigation(targetId);
        const payload = typeof copyContextPayloadForNode === "function"
          ? copyContextPayloadForNode(targetNode)
          : { text: targetNode.label, preserveLines: false, max: 220 };
        void copyText(payload.text, {
          preserveLines: payload.preserveLines === true,
          max: payload.max || (payload.preserveLines ? 4000 : 220),
        }).then((ok) => {
          if (ok) showCopiedFeedback(targetId);
        });
        return;
      }
      refreshMeta();
      renderTree();
      refocusTreeNavigation(targetId);
      saveWorkspaceState();
      return;
    }
    if (ev.key === "Escape") {
      ev.preventDefault();
      const cleared = clearFilterAndReturnHome("Filter cleared.");
      if (!cleared) refocusTreeNavigation(state.selectedId);
    }
  });
  el.treeWrap?.addEventListener("keydown", handleTreeKeydown);
  el.btnDetailSave?.addEventListener("click", saveDetailsEditor);
  el.btnDetailCancel?.addEventListener("click", () => {
    closeDetailsEditor({ restoreFocus: true, revertDraft: true });
    setStatus("Details edit cancelled.", "warn");
  });
  el.detailOverlay?.addEventListener("click", (ev) => {
    if (ev.target !== el.detailOverlay) return;
    closeDetailsEditor({ restoreFocus: true, revertDraft: true });
    setStatus("Details edit cancelled.", "warn");
  });
  el.detailEditorLabel?.addEventListener("keydown", handleDetailsEditorKeydown);
  el.detailEditorBody?.addEventListener("keydown", handleDetailsEditorKeydown);
  el.detailEditorLabel?.addEventListener("input", stageDetailsEditorDraft);
  el.detailEditorBody?.addEventListener("input", stageDetailsEditorDraft);
  el.detailEditorUrgent?.addEventListener("change", stageDetailsEditorDraft);
  el.detailEditorCopyContext?.addEventListener("change", stageDetailsEditorDraft);
  el.btnExportTree.addEventListener("click", saveCurrentContext);
  el.titleToast?.addEventListener("click", (ev) => {
    triggerStatusAction(ev);
  });
  el.titleToast?.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter" && ev.key !== " ") return;
    triggerStatusAction(ev);
  });
  const handleGlobalShortcuts = (ev) => {
    if (window.PocketNodePopoutEditor?.isIntegratedPaperOpen?.() === true) {
      window.PocketNodePopoutEditor.refreshIntegratedPaperAuthority();
      return;
    }
    // Yield before any Main command, on both capture listeners.
    // Do not preventDefault: Sync owns Escape/Tab and normal browser keys.
    if (window.PocketSyncUi?.isDialogOpen?.() === true) return;
    if (typeof window.isPocketVaultRecoveryFlowOpen === "function"
        && window.isPocketVaultRecoveryFlowOpen()) return;
    if (typeof window.isPocketDeviceChangesDecisionOpen === "function"
        && window.isPocketDeviceChangesDecisionOpen()) return;
    const key = String(ev.key || "").toLowerCase();
    const target = ev.target instanceof HTMLElement ? ev.target : null;
    const tag = target ? String(target.tagName || "").toLowerCase() : "";
    const isEditableTarget = !!target && (target.isContentEditable || tag === "input" || tag === "textarea");
    if (el.pocketOpenOverlay instanceof HTMLElement && !el.pocketOpenOverlay.hidden) {
      if (key === "escape") {
        ev.preventDefault();
        ev.stopPropagation();
        closePocketOpenDoorway({ restoreFocus: true });
      }
      return;
    }
    if (el.storageOverlay instanceof HTMLElement && !el.storageOverlay.hidden) {
      if (key === "escape") {
        ev.preventDefault();
        ev.stopPropagation();
        closeStorageMenu({ restoreFocus: true });
      }
      return;
    }
    if (isControlsHelpOpen()) {
      if (key === "escape") {
        ev.preventDefault();
        ev.stopPropagation();
        closeControlsHelp({ restoreFocus: true });
        return;
      }
      return;
    }
    if (isCommandPaletteOpen()) {
      if (key === "escape") {
        ev.preventDefault();
        ev.stopPropagation();
        closeCommandPalette({ restoreFocus: true });
        return;
      }
      if (
        key === "?"
        && !ev.metaKey
        && !ev.ctrlKey
        && !ev.altKey
        && !isEditableTarget
      ) {
        ev.preventDefault();
        ev.stopPropagation();
        closeCommandPalette({ restoreFocus: false });
        openControlsHelp();
        return;
      }
      return;
    }
    if (
      key === "?"
      && !ev.metaKey
      && !ev.ctrlKey
      && !ev.altKey
      && !isEditableTarget
    ) {
      ev.preventDefault();
      ev.stopPropagation();
      openControlsHelp();
      return;
    }
    if (
      key === "/"
      && !ev.shiftKey
      && !ev.metaKey
      && !ev.ctrlKey
      && !ev.altKey
      && !isEditableTarget
    ) {
      ev.preventDefault();
      ev.stopPropagation();
      openCommandPalette();
      return;
    }
    if (
      key === "k"
      && (ev.metaKey || ev.ctrlKey)
      && !ev.altKey
      && !ev.shiftKey
      && !isEditableTarget
    ) {
      ev.preventDefault();
      ev.stopPropagation();
      openCommandPalette();
      return;
    }
    if (
      key === "escape"
      && typeof activePendingDeleteNodeId === "function"
      && activePendingDeleteNodeId()
      && typeof cancelPendingDeleteGuard === "function"
    ) {
      ev.preventDefault();
      ev.stopPropagation();
      cancelPendingDeleteGuard();
      return;
    }
    if (key === "escape") {
      const isInlineRenameInput = !!(target && (target.classList.contains("labelEdit") || target.closest(".labelEdit")));
      if (isInlineRenameInput) return;
      if (target === el.search) return;
      if (isDetailsEditorOpen()) {
        ev.preventDefault();
        ev.stopPropagation();
        closeDetailsEditor({ restoreFocus: true, revertDraft: true });
        setStatus("Details edit cancelled.", "warn");
        return;
      }
      if (state.moveMode) {
        ev.preventDefault();
        ev.stopPropagation();
        toggleMoveMode(false);
        refocusTreeNavigation(state.selectedId);
        return;
      }
      const hasFilterText = cleanText(el.search?.value || "", 120).length > 0;
      if (hasFilterText && el.search instanceof HTMLInputElement) {
        ev.preventDefault();
        ev.stopPropagation();
        clearFilterAndReturnHome("Filter cleared.");
        return;
      }
      if (state.focusRootId) {
        ev.preventDefault();
        ev.stopPropagation();
        clearFocusAndReturnHome("Back to full pocket.");
        return;
      }
    }
    const hasPrimaryMod = ev.ctrlKey || ev.metaKey;
    if (!hasPrimaryMod || ev.altKey || ev.shiftKey) return;
    if (key === "z" && !isEditableTarget) {
      ev.preventDefault();
      ev.stopPropagation();
      undoMostRecentTreeMutation();
      refocusTreeNavigation(state.selectedId);
      return;
    }
    if (key === "s") {
      ev.preventDefault();
      ev.stopPropagation();
      saveCurrentContext();
      return;
    }
    if (key === "f") {
      ev.preventDefault();
      ev.stopPropagation();
      if (el.search instanceof HTMLInputElement) {
        el.search.focus({ preventScroll: true });
        el.search.select();
      }
      return;
    }
    if (key === "c") {
      if (isEditableTarget || target === el.search) return;
      if (typeof window.settlePocketPendingFilterRender === "function") {
        window.settlePocketPendingFilterRender({ preserveScroll: false });
      }
      const selectedId = cleanText(state.selectedId, 80);
      if (!selectedId) return;
      const selectedNode = nodeMap().get(selectedId) || null;
      if (!selectedNode) return;
      ev.preventDefault();
      ev.stopPropagation();
      const selectedHasKids = sortNodesForParent(selectedNode.id).length > 0;
      const copyLoopMode = shouldCopyOnSingleClick(selectedNode, selectedHasKids);
      if (copyLoopMode) {
        clearFilterForCopyLoop();
        refreshMeta();
        renderTree();
        refocusTreeNavigation(selectedId);
      }
      const payload = copyLoopMode && typeof copyContextPayloadForNode === "function"
        ? copyContextPayloadForNode(selectedNode)
        : { text: selectedNode.label, preserveLines: false, max: 220 };
      void copyText(payload.text, {
        preserveLines: payload.preserveLines === true,
        max: payload.max || (payload.preserveLines ? 4000 : 220),
      }).then((ok) => {
        if (!ok) return;
        showCopiedFeedback(selectedId);
      });
      return;
    }
  };
  window.addEventListener("keydown", handleGlobalShortcuts, { capture: true });
  document.addEventListener("keydown", handleGlobalShortcuts, { capture: true });
  window.addEventListener("focus", handleWindowFocusToTree);
  window.addEventListener("beforeunload", handlePocketLiteBeforeUnload);
}

bind();
refreshMeta();
renderTree();
const initialisePocketStartupOwner = () => {
  if (isPipMode) {
    if (!restoreFromPipSnapshot() && typeof initialisePocketFileGate === "function") {
      void initialisePocketFileGate();
    }
  } else if (typeof initialisePocketFileGate === "function") {
    void initialisePocketFileGate();
  }
};
if (window.PocketVaultRecovery?.deferNormalStartup?.(initialisePocketStartupOwner) !== true) {
  initialisePocketStartupOwner();
}
