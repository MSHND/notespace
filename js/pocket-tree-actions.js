/* Tree mutation, selection, focus, move mode, keyboard navigation. */

function sortNodesForParent(parentId) {
  const safeParentId = parentId || "root";
  return state.nodes
    .filter((n) => ((n.parentId || "root") === safeParentId))
    .sort((a, b) => compareSiblingOrder(a, b, safeParentId));
}

function renumberChildren(parentId) {
  const siblings = sortNodesForParent(parentId);
  siblings.forEach((node, index) => {
    node.order = 1001 + index;
  });
}

function attachP151MoveUndoWitness(snapshot, nodeId, parentId, index) {
  if (!snapshot || typeof nodeId !== "string" || !nodeId || typeof parentId !== "string" || !parentId || !Number.isSafeInteger(index) || index < 0) return snapshot;
  Object.defineProperty(snapshot, "p151MoveUndoWitness", {
    value: { nodeId, parentId, index },
    enumerable: false,
    configurable: true,
    writable: true,
  });
  return snapshot;
}

function bindP151MoveUndoWitness(snapshot, operationSequence, forwardSemanticCaptured) {
  const witness = snapshot?.p151MoveUndoWitness;
  const sequence = Number(operationSequence);
  if (!witness || !Number.isSafeInteger(sequence) || sequence <= 0) return false;
  witness.operationSequence = sequence;
  witness.forwardSemanticCaptured = forwardSemanticCaptured === true;
  return true;
}

function insertSiblingBelow(nodeId) {
  if (typeof requirePocketFileForChanges === "function" && !requirePocketFileForChanges()) return;
  const map = nodeMap();
  const node = map.get(nodeId);
  if (!node) {
    setStatus("Node not found.", "warn");
    return;
  }
  const parentId = node.parentId || "root";
  const provisionalContinuity = typeof captureNewInlineProvisionalContinuity === "function"
    ? captureNewInlineProvisionalContinuity()
    : null;
  if (!provisionalContinuity) {
    setStatus("Could not safely start a new item.", "warn");
    return;
  }
  const newNode = {
    id: makeId("node"),
    parentId,
    label: "",
    source: "manual",
    order: Number.isFinite(node.order) ? node.order + 0.5 : maxSiblingOrder(parentId) + 1,
    updatedAt: nowIso(),
  };
  lastEditUndoSnapshot = createTreeUndoSnapshot("add");
  lastTreeUndoKind = "edit";
  state.nodes.push(newNode);
  renumberChildren(parentId);
  beginInlineEdit(newNode.id, {
    isNew: true,
    originalLabel: "",
    afterId: node.id,
    parentId,
    provisionalContinuity,
  });
  setStatus("Caught. Type, then Enter.", "ok");
}

function insertChildUnder(nodeId) {
  if (typeof requirePocketFileForChanges === "function" && !requirePocketFileForChanges()) return;
  const map = nodeMap();
  const node = map.get(nodeId);
  if (!node) {
    setStatus("Node not found.", "warn");
    return;
  }
  if (isManagedSystemBucketNode(node)) {
    setStatus("System buckets stay managed. Select a normal item first.", "warn");
    return;
  }
  const parentId = node.id;
  const provisionalContinuity = typeof captureNewInlineProvisionalContinuity === "function"
    ? captureNewInlineProvisionalContinuity()
    : null;
  if (!provisionalContinuity) {
    setStatus("Could not safely start a new item.", "warn");
    return;
  }
  const newNode = {
    id: makeId("node"),
    parentId,
    label: "",
    source: "manual",
    order: maxSiblingOrder(parentId) + 1,
    updatedAt: nowIso(),
  };
  lastEditUndoSnapshot = createTreeUndoSnapshot("add");
  lastTreeUndoKind = "edit";
  state.nodes.push(newNode);
  state.collapsed.delete(parentId);
  beginInlineEdit(newNode.id, {
    isNew: true,
    originalLabel: "",
    afterId: "",
    parentId,
    provisionalContinuity,
  });
  setStatus("Caught. Type, then Enter.", "ok");
}

function clearPendingDeleteGuardState() {
  pendingDeleteConfirmNodeId = "";
  pendingDeleteConfirmExpiresAt = 0;
  pendingDeleteConfirmProjectionToken = null;
}

function invalidatePendingDeleteGuardForProjection(projectionToken) {
  if (!projectionToken || projectionToken !== pendingDeleteConfirmProjectionToken) return false;
  clearPendingDeleteGuardState();
  return true;
}

function activePendingDeleteNodeId() {
  if (!pendingDeleteConfirmNodeId || !pendingDeleteConfirmProjectionToken) return "";
  return pendingDeleteConfirmNodeId;
}

function cancelPendingDeleteGuard() {
  const nodeId = activePendingDeleteNodeId();
  if (!nodeId) return false;
  clearPendingDeleteGuardState();
  setStatus("Delete cancelled.", "ok");
  refocusTreeNavigation(state.selectedId || nodeId);
  return true;
}

function confirmPendingDeleteGuard() {
  const nodeId = activePendingDeleteNodeId();
  if (!nodeId) return false;
  clearPendingDeleteGuardState();
  return deleteNodeById(nodeId, { confirm: false }) === true;
}

function projectPendingDeleteGuard(node, childCount) {
  const message = childCount > 0
    ? `Delete "${node.label}" and ${childCount} child item(s)? This removes the whole branch.`
    : `Delete "${node.label}"?`;
  return setStatus(message, "warn", {
    durationMs: TREE_DELETE_CONFIRM_WINDOW_MS,
    actions: [
      { label: "Confirm delete", onClick: () => confirmPendingDeleteGuard() },
      { label: "Cancel", onClick: () => cancelPendingDeleteGuard() },
    ],
    onDismiss: ({ token }) => invalidatePendingDeleteGuardForProjection(token),
  });
}

function deleteNodeById(nodeId, options = {}) {
  if (typeof requirePocketFileForChanges === "function" && !requirePocketFileForChanges()) return false;
  const opts = { confirm: true, ...options };
  const map = nodeMap();
  const node = map.get(nodeId);
  if (!node) {
    setStatus("Selected node was not found.", "warn");
    return false;
  }
  const byParent = childrenMap();
  const ids = [];
  const q = [node.id];
  const seen = new Set();
  while (q.length > 0) {
    const id = q.shift();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    const kids = byParent.get(id) || [];
    for (const k of kids) q.push(k.id);
  }
  const childCount = Math.max(0, ids.length - 1);
  if (opts.confirm) {
    const activeNodeId = activePendingDeleteNodeId();
    if (activeNodeId && activeNodeId !== node.id) clearPendingDeleteGuardState();
    const projectionToken = projectPendingDeleteGuard(node, childCount);
    if (!projectionToken) {
      clearPendingDeleteGuardState();
      return false;
    }
    pendingDeleteConfirmNodeId = node.id;
    pendingDeleteConfirmExpiresAt = Date.now() + TREE_DELETE_CONFIRM_WINDOW_MS;
    pendingDeleteConfirmProjectionToken = projectionToken;
    refocusTreeNavigation(state.selectedId || node.id);
    return false;
  }
  clearPendingDeleteGuardState();

  // Safety snapshot before destructive delete, so Restore last can recover quickly.
  const safetyPayload = {
    ...(state.rootExtras || {}),
    schema: "portal.export.v1",
    exportedAt: nowIso(),
    writtenAt: nowIso(),
    mainThoughtTree: state.nodes,
    mainThoughtTreeTombstones: state.tombstones,
    data: {
      ...(state.dataExtras || {}),
      mainThoughtTree: state.nodes,
      mainThoughtTreeTombstones: state.tombstones,
    },
  };
  saveLastSaveSnapshot(safetyPayload);

  const drop = new Set(ids);
  lastDeleteUndoSnapshot = createTreeUndoSnapshot("delete");
  lastTreeUndoKind = "delete";
  const parentId = node.parentId || "root";
  const siblings = sortNodesForParent(parentId);
  const siblingIndex = siblings.findIndex((s) => s.id === node.id);
  const creationOperation = typeof currentPocketDirectCreationOperation === "function"
    ? currentPocketDirectCreationOperation(node.id)
    : null;
  const insertUndoWitness = lastEditUndoSnapshot?.p153InsertUndoWitness;
  const cancelUncoveredInsert = opts.provisionalCleanup !== true
    && creationOperation?.type === "add_below"
    && insertUndoWitness
    && insertUndoWitness.nodeId === node.id
    && insertUndoWitness.forwardSemanticCaptured === true
    && insertUndoWitness.operationSequence === creationOperation.seq
    && state.operationHighWater === creationOperation.seq;
  const captureExistingDelete = opts.provisionalCleanup !== true
    && siblingIndex >= 0
    && !(typeof isManagedSystemBucketNode === "function" && isManagedSystemBucketNode(node) === true)
    && !creationOperation;
  const nextSiblingId = siblingIndex >= 0 && siblingIndex + 1 < siblings.length
    ? siblings[siblingIndex + 1].id
    : "";
  const prevSiblingId = siblingIndex > 0 ? siblings[siblingIndex - 1].id : "";
  const parentSelection = parentId !== "root" ? parentId : "";
  const fallbackSelection = nextSiblingId || prevSiblingId || parentSelection;
  state.nodes = state.nodes.filter((n) => !drop.has(n.id));
  state.tombstones.push(...ids.map((id) => ({ id, deletedAt: nowIso() })));
  const deleteOperation = recordOp({ type: "delete", id: node.id, subtreeCount: ids.length });
  if (cancelUncoveredInsert && typeof discardPocketStarlingOwnerWorkingOperations === "function") {
    discardPocketStarlingOwnerWorkingOperations(creationOperation.seq);
  } else if (captureExistingDelete) {
    const forwardSemanticCaptured = typeof capturePocketStarlingNodeDelete === "function"
      && capturePocketStarlingNodeDelete(deleteOperation?.seq, node.id, siblingIndex) === true;
    if (typeof bindP155DeleteUndoWitness === "function") {
      bindP155DeleteUndoWitness(lastDeleteUndoSnapshot, node.id, deleteOperation?.seq, forwardSemanticCaptured);
    }
  }
  if (state.focusRootId && drop.has(state.focusRootId)) state.focusRootId = "";
  if (state.inlineEdit.id && drop.has(state.inlineEdit.id)) clearInlineEditState();
  state.selectedId = fallbackSelection;
  const deletedLabel = ids.length === 1
    ? "Deleted 1 item. Ctrl+Z to undo."
    : `Deleted ${ids.length} items. Ctrl+Z to undo.`;
  setStatus(deletedLabel, "ok", {
    action: { label: "Undo", onClick: () => undoLastDeleteAction() },
  });
  refreshMeta();
  renderTree();
  refocusTreeNavigation(state.selectedId);
    softlyEnsureSelectionVisible();
  persistPipSnapshot();
  return true;
}

function indentNodeById(nodeId) {
  if (typeof requirePocketFileForChanges === "function" && !requirePocketFileForChanges()) return;
  const map = nodeMap();
  const node = map.get(nodeId);
  if (!node) {
    setStatus("Selected node was not found.", "warn");
    return;
  }
  const parentId = node.parentId || "root";
  const siblings = sortNodesForParent(parentId);
  const index = siblings.findIndex((s) => s.id === node.id);
  if (index <= 0) {
    setStatus("Indent needs a previous sibling.", "warn");
    return;
  }
  const previousSibling = siblings[index - 1];
  lastMoveUndoSnapshot = attachP151MoveUndoWitness(createTreeUndoSnapshot("indent"), node.id, parentId, index);
  lastTreeUndoKind = "move";
  node.parentId = previousSibling.id;
  node.order = maxSiblingOrder(previousSibling.id) + 1;
  renumberChildren(parentId);
  renumberChildren(previousSibling.id);
  state.selectedId = node.id;
  expandPathToNode(node.id);
  const indentOperation = recordOp({ type: "indent", id: node.id, newParentId: previousSibling.id });
  const toIndex = sortNodesForParent(previousSibling.id).findIndex((sibling) => sibling.id === node.id);
  let forwardSemanticCaptured = false;
  if (toIndex >= 0 && typeof capturePocketStarlingStructure === "function") {
    forwardSemanticCaptured = capturePocketStarlingStructure(indentOperation?.seq, {
      type: "move",
      input: { nodeId: node.id, fromIndex: index, newParentId: previousSibling.id, toIndex },
    });
  }
  bindP151MoveUndoWitness(lastMoveUndoSnapshot, indentOperation?.seq, forwardSemanticCaptured);
  if (typeof refreshSaveState === "function") refreshSaveState();
  renderTree();
  persistPipSnapshot();
  refocusTreeNavigation(node.id);
  setStatus(`Tucked under "${previousSibling.label}".`, "ok", {
    action: { label: "Undo", onClick: () => undoLastMoveAction() },
  });
}

function outdentNodeById(nodeId) {
  if (typeof requirePocketFileForChanges === "function" && !requirePocketFileForChanges()) return;
  const map = nodeMap();
  const node = map.get(nodeId);
  if (!node) {
    setStatus("Selected node was not found.", "warn");
    return;
  }
  const parentId = node.parentId || "root";
  if (parentId === "root") {
    setStatus("That node is already at the top level.", "warn");
    return;
  }
  const parent = map.get(parentId);
  if (!parent) {
    setStatus("Could not find the parent node.", "warn");
    return;
  }
  const grandParentId = parent.parentId || "root";
  const sourceIndex = sortNodesForParent(parentId).findIndex((sibling) => sibling.id === node.id);
  lastMoveUndoSnapshot = attachP151MoveUndoWitness(createTreeUndoSnapshot("outdent"), node.id, parentId, sourceIndex);
  lastTreeUndoKind = "move";
  node.parentId = grandParentId;
  node.order = Number.isFinite(parent.order) ? parent.order + 0.5 : maxSiblingOrder(grandParentId) + 1;
  renumberChildren(parentId);
  renumberChildren(grandParentId);
  state.selectedId = node.id;
  expandPathToNode(node.id);
  const outdentOperation = recordOp({ type: "outdent", id: node.id, newParentId: grandParentId, afterId: parent.id });
  const toIndex = sortNodesForParent(grandParentId).findIndex((sibling) => sibling.id === node.id);
  let forwardSemanticCaptured = false;
  if (sourceIndex >= 0 && toIndex >= 0 && typeof capturePocketStarlingStructure === "function") {
    forwardSemanticCaptured = capturePocketStarlingStructure(outdentOperation?.seq, {
      type: "move",
      input: { nodeId: node.id, fromIndex: sourceIndex, newParentId: grandParentId, toIndex },
    });
  }
  bindP151MoveUndoWitness(lastMoveUndoSnapshot, outdentOperation?.seq, forwardSemanticCaptured);
  if (typeof refreshSaveState === "function") refreshSaveState();
  renderTree();
  persistPipSnapshot();
  refocusTreeNavigation(node.id);
  setStatus(`Lifted up a level.`, "ok", {
    action: { label: "Undo", onClick: () => undoLastMoveAction() },
  });
}

function moveNodeWithinSiblings(nodeId, direction) {
  if (typeof requirePocketFileForChanges === "function" && !requirePocketFileForChanges()) return;
  const map = nodeMap();
  const node = map.get(nodeId);
  if (!node) {
    setStatus("Selected node was not found.", "warn");
    return;
  }
  const parentId = node.parentId || "root";
  const siblings = sortNodesForParent(parentId);
  const index = siblings.findIndex((s) => s.id === node.id);
  if (index < 0) {
    setStatus("Could not find that node among its siblings.", "warn");
    return;
  }
  const targetIndex = direction < 0 ? index - 1 : index + 1;
  if (targetIndex < 0 || targetIndex >= siblings.length) {
    setStatus(direction < 0 ? "That node is already at the top of its level." : "That node is already at the bottom of its level.", "warn");
    return;
  }
  const moving = siblings[index];
  const adjacentTargetId = cleanText(siblings[targetIndex]?.id, 80);
  lastMoveUndoSnapshot = attachP151MoveUndoWitness(createTreeUndoSnapshot(direction < 0 ? "move_up" : "move_down"), node.id, parentId, index);
  lastTreeUndoKind = "move";
  siblings.splice(index, 1);
  siblings.splice(targetIndex, 0, moving);
  siblings.forEach((item, i) => {
    item.order = 1001 + i;
  });
  state.selectedId = node.id;
  const reorderOperation = recordOp({ type: direction < 0 ? "move_up" : "move_down", id: node.id, parentId, toIndex: targetIndex });
  const finalIndex = sortNodesForParent(parentId).findIndex((sibling) => sibling.id === node.id);
  const semanticToIndex = finalIndex + (index < finalIndex ? 1 : 0);
  let forwardSemanticCaptured = false;
  if (finalIndex >= 0 && typeof capturePocketStarlingStructure === "function") {
    forwardSemanticCaptured = capturePocketStarlingStructure(reorderOperation?.seq, {
      type: "reorder",
      input: { nodeId: node.id, fromIndex: index, toIndex: semanticToIndex },
    });
  }
  bindP151MoveUndoWitness(lastMoveUndoSnapshot, reorderOperation?.seq, forwardSemanticCaptured);
  if (typeof refreshSaveState === "function") refreshSaveState();
  let projected = false;
  if (typeof projectMainSameParentReorder === "function") {
    try {
      projected = projectMainSameParentReorder(node.id, adjacentTargetId, direction) === true;
    } catch {}
  }
  if (!projected) renderTree();
  persistPipSnapshot();
  refocusTreeNavigation(node.id);
  setStatus(`${direction < 0 ? "Moved up" : "Moved down"}.`, "ok", {
    action: { label: "Undo", onClick: () => undoLastMoveAction() },
  });
}

const TREE_GUTTER_DRAG_THRESHOLD_PX = 6;

function treeBranchIds(nodeId, byParent = childrenMap()) {
  const ids = [];
  const pending = [cleanText(nodeId, 80)];
  const seen = new Set();
  while (pending.length > 0) {
    const id = pending.shift();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    for (const child of byParent.get(id) || []) pending.push(child.id);
  }
  return ids;
}

function moveTreeBranchByDrop(nodeId, targetId, position = "inside") {
  if (typeof requirePocketFileForChanges === "function" && !requirePocketFileForChanges()) return false;
  const sourceId = cleanText(nodeId, 80);
  const destinationId = cleanText(targetId, 80);
  if (!sourceId || !destinationId || !["before", "inside", "after"].includes(position)) return false;
  const map = nodeMap();
  const node = map.get(sourceId) || null;
  const target = map.get(destinationId) || null;
  if (!node || !target || isManagedSystemBucketNode(node) || isManagedSystemBucketNode(target)) return false;

  const branchIds = new Set(treeBranchIds(sourceId));
  if (branchIds.has(destinationId)) return false;
  const nextParentId = position === "inside" ? target.id : (target.parentId || "root");
  const nextParent = nextParentId === "root" ? null : (map.get(nextParentId) || null);
  if ((nextParent && isCompletedSystemBucketNode(nextParent)) || branchIds.has(nextParentId)) return false;

  const previousParentId = node.parentId || "root";
  const sourceIndex = sortNodesForParent(previousParentId).findIndex((sibling) => sibling.id === node.id);
  lastMoveUndoSnapshot = attachP151MoveUndoWitness(createTreeUndoSnapshot("drag_branch"), node.id, previousParentId, sourceIndex);
  lastTreeUndoKind = "move";
  node.parentId = nextParentId;
  if (position === "inside") {
    node.order = maxSiblingOrder(nextParentId) + 1;
    state.collapsed.delete(nextParentId);
  } else {
    const targetOrder = Number.isFinite(target.order) ? target.order : maxSiblingOrder(nextParentId) + 1;
    node.order = targetOrder + (position === "before" ? -0.5 : 0.5);
  }
  renumberChildren(previousParentId);
  if (nextParentId !== previousParentId) renumberChildren(nextParentId);
  state.selectedId = node.id;
  expandPathToNode(node.id);
  const dragOperation = recordOp({ type: "drag_branch", id: node.id, targetId: target.id, position, newParentId: nextParentId });
  const finalParentId = node.parentId || "root";
  const finalIndex = sortNodesForParent(finalParentId).findIndex((sibling) => sibling.id === node.id);
  let forwardSemanticCaptured = false;
  if (sourceIndex >= 0 && finalIndex >= 0 && typeof capturePocketStarlingStructure === "function") {
    const semanticToIndex = finalIndex + (finalParentId === previousParentId && sourceIndex < finalIndex ? 1 : 0);
    const structuralOperation = finalParentId === previousParentId
      ? { type: "reorder", input: { nodeId: node.id, fromIndex: sourceIndex, toIndex: semanticToIndex } }
      : { type: "move", input: { nodeId: node.id, fromIndex: sourceIndex, newParentId: finalParentId, toIndex: finalIndex } };
    forwardSemanticCaptured = capturePocketStarlingStructure(dragOperation?.seq, structuralOperation);
  }
  bindP151MoveUndoWitness(lastMoveUndoSnapshot, dragOperation?.seq, forwardSemanticCaptured);
  if (typeof refreshSaveState === "function") refreshSaveState();
  renderTree();
  persistPipSnapshot();
  refocusTreeNavigation(node.id);
  requestAnimationFrame(() => flashTouchedRow(node.id));
  setStatus("Moved branch.", "ok", {
    action: { label: "Undo", onClick: () => undoLastMoveAction() },
  });
  return true;
}

function treeDropPositionForPointer(row, clientY) {
  if (!(row instanceof HTMLElement) || !Number.isFinite(clientY)) return "inside";
  const rect = row.getBoundingClientRect();
  const height = Math.max(1, Number(rect.height) || (Number(rect.bottom) - Number(rect.top)) || 1);
  const offset = clientY - Number(rect.top || 0);
  if (offset < height * 0.3) return "before";
  if (offset > height * 0.7) return "after";
  return "inside";
}

function installTreeGutterDrag(gutter, nodeId) {
  if (!(gutter instanceof HTMLElement)) return;
  let dragGhost = null;
  let dropTargetRow = null;
  const clearDragFeedback = () => {
    gutter.classList.remove("branchDragSource");
    const sourceRow = typeof gutter.closest === "function" ? gutter.closest(".row[data-node-id]") : null;
    sourceRow?.classList.remove("branchDragLifted");
    if (dropTargetRow) {
      dropTargetRow.classList.remove("branchDropBefore", "branchDropInside", "branchDropAfter");
      dropTargetRow = null;
    }
    if (dragGhost?.parentNode && typeof dragGhost.parentNode.removeChild === "function") dragGhost.parentNode.removeChild(dragGhost);
    dragGhost = null;
  };
  const showDragGhost = (event) => {
    if (!document.body || typeof document.createElement !== "function" || typeof document.body.appendChild !== "function") return;
    const node = nodeMap().get(cleanText(nodeId, 80));
    if (!node) return;
    const branchSize = treeBranchIds(node.id).length;
    dragGhost = document.createElement("div");
    dragGhost.className = "branchDragGhost";
    dragGhost.setAttribute("aria-hidden", "true");
    dragGhost.textContent = `${node.label || "Untitled"}${branchSize > 1 ? ` · ${branchSize - 1} below` : ""}`;
    document.body.appendChild(dragGhost);
    moveDragFeedback(event);
  };
  const moveDragFeedback = (event) => {
    if (dragGhost) {
      dragGhost.style.left = `${(Number(event.clientX) || 0) + 14}px`;
      dragGhost.style.top = `${(Number(event.clientY) || 0) + 14}px`;
    }
    const pointed = typeof document.elementFromPoint === "function"
      ? document.elementFromPoint(Number(event.clientX) || 0, Number(event.clientY) || 0)
      : event.target;
    const targetRow = pointed && typeof pointed.closest === "function" ? pointed.closest(".row[data-node-id]") : null;
    const targetId = cleanText(targetRow?.getAttribute("data-node-id"), 80);
    const position = targetRow ? treeDropPositionForPointer(targetRow, Number(event.clientY)) : "";
    const source = nodeMap().get(cleanText(nodeId, 80));
    const target = nodeMap().get(targetId);
    const branchIds = new Set(treeBranchIds(nodeId));
    const nextParentId = position === "inside" ? target?.id : (target?.parentId || "root");
    const nextParent = nextParentId === "root" ? null : nodeMap().get(nextParentId);
    const valid = !!(source && target && targetId !== cleanText(nodeId, 80)
      && !isManagedSystemBucketNode(source) && !isManagedSystemBucketNode(target)
      && !branchIds.has(targetId) && !branchIds.has(nextParentId)
      && !(nextParent && isCompletedSystemBucketNode(nextParent)));
    if (dropTargetRow) dropTargetRow.classList.remove("branchDropBefore", "branchDropInside", "branchDropAfter");
    dropTargetRow = valid ? targetRow : null;
    if (dropTargetRow) {
      dropTargetRow.classList.remove("branchDropBefore", "branchDropInside", "branchDropAfter");
      dropTargetRow.classList.add(position === "before" ? "branchDropBefore" : position === "after" ? "branchDropAfter" : "branchDropInside");
    }
  };
  const suppressGestureClick = () => {
    let timeoutId = 0;
    const clear = () => {
      gutter.removeEventListener("click", suppress, true);
      if (timeoutId) clearTimeout(timeoutId);
      timeoutId = 0;
    };
    const suppress = (ev) => {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      clear();
    };
    gutter.addEventListener("click", suppress, true);
    timeoutId = setTimeout(clear, 0);
  };
  gutter.addEventListener("pointerdown", (ev) => {
    if (ev.button !== undefined && ev.button !== 0) return;
    const startX = Number(ev.clientX) || 0;
    const startY = Number(ev.clientY) || 0;
    let dragging = false;
    const cleanup = () => {
      document.removeEventListener("pointermove", onMove, true);
      document.removeEventListener("pointerup", onUp, true);
      document.removeEventListener("pointercancel", onCancel, true);
      clearDragFeedback();
    };
    const onMove = (moveEvent) => {
      const dx = (Number(moveEvent.clientX) || 0) - startX;
      const dy = (Number(moveEvent.clientY) || 0) - startY;
      if (!dragging) {
        if (Math.hypot(dx, dy) < TREE_GUTTER_DRAG_THRESHOLD_PX) return;
        dragging = true;
        gutter.classList.add("branchDragSource");
        const sourceRow = typeof gutter.closest === "function" ? gutter.closest(".row[data-node-id]") : null;
        sourceRow?.classList.add("branchDragLifted");
        showDragGhost(moveEvent);
      }
      moveDragFeedback(moveEvent);
    };
    const onUp = (upEvent) => {
      cleanup();
      if (!dragging) return;
      suppressGestureClick();
      upEvent.preventDefault();
      const pointed = typeof document.elementFromPoint === "function"
        ? document.elementFromPoint(Number(upEvent.clientX) || 0, Number(upEvent.clientY) || 0)
        : upEvent.target;
      const targetRow = pointed && typeof pointed.closest === "function"
        ? pointed.closest(".row[data-node-id]") : null;
      const targetId = cleanText(targetRow?.getAttribute("data-node-id"), 80);
      if (targetId) moveTreeBranchByDrop(nodeId, targetId, treeDropPositionForPointer(targetRow, Number(upEvent.clientY)));
    };
    const onCancel = () => cleanup();
    document.addEventListener("pointermove", onMove, true);
    document.addEventListener("pointerup", onUp, true);
    document.addEventListener("pointercancel", onCancel, true);
  });
}

function getVisibleNodeIdsInRenderOrder() {
  if (!(el.treeRoot instanceof HTMLElement)) return [];
  return Array.from(el.treeRoot.querySelectorAll(".row[data-node-id]"))
    .map((row) => cleanText(row.getAttribute("data-node-id"), 80))
    .filter(Boolean);
}

function repairVisibleSelectionAfterRender(options = {}) {
  if (state.inlineEdit.id || isDetailsEditorOpen()) return;
  const visibleIds = getVisibleNodeIdsInRenderOrder();
  if (visibleIds.length === 0) return;

  const selectedId = cleanText(state.selectedId, 80);
  const repairFilteredSelection = options?.repairFilteredSelection === true;
  const actualMatchIds = repairFilteredSelection && Array.isArray(options?.actualMatchIds)
    ? options.actualMatchIds
      .map((id) => cleanText(id, 80))
      .filter(Boolean)
    : [];

  if (repairFilteredSelection) {
    if (actualMatchIds.length === 0) return;
    if (selectedId && actualMatchIds.includes(selectedId)) return;
  } else if (selectedId && visibleIds.includes(selectedId)) {
    return;
  }

  const nextId = repairFilteredSelection ? actualMatchIds[0] : visibleIds[0];
  if (!nextId || nextId === selectedId) return;
  state.selectedId = nextId;

  if (el.treeRoot instanceof HTMLElement) {
    if (selectedId) {
      const previousEscaped = typeof CSS?.escape === "function" ? CSS.escape(selectedId) : selectedId.replace(/"/g, '\\"');
      const previousRow = el.treeRoot.querySelector(`.row[data-node-id="${previousEscaped}"]`);
      if (previousRow instanceof HTMLElement) previousRow.classList.remove("selected");
    }
    const escaped = typeof CSS?.escape === "function" ? CSS.escape(nextId) : nextId.replace(/"/g, '\\"');
    const row = el.treeRoot.querySelector(`.row[data-node-id="${escaped}"]`);
    if (row instanceof HTMLElement) row.classList.add("selected");
  }
  refreshMeta();
  persistPipSnapshot();
}

function focusRowByNodeId(nodeId, options = {}) {
  // Paper owns navigation until it explicitly closes; do not enqueue stale Tree focus.
  if (window.PocketNodePopoutEditor?.isIntegratedPaperOpen?.() === true) return;
  const paperFocusGeneration = window.PocketNodePopoutEditor?.getPaperFocusGeneration?.();
  const id = cleanText(nodeId, 80);
  if (!id || !(el.treeRoot instanceof HTMLElement)) return;
  requestAnimationFrame(() => {
    if (paperFocusGeneration !== window.PocketNodePopoutEditor?.getPaperFocusGeneration?.()) return;
    if (state.inlineEdit.id || window.PocketSyncUi?.isDialogOpen?.() === true
        || window.PocketNodePopoutEditor?.isIntegratedPaperOpen?.() === true) return;
    const escaped = typeof CSS?.escape === "function" ? CSS.escape(id) : id.replace(/"/g, '\\"');
    const row = el.treeRoot.querySelector(`.row[data-node-id="${escaped}"]`);
    if (row instanceof HTMLElement) {
      row.focus({ preventScroll: true });
      scrollRowComfortably(row, { instant: options.instant === true });
    }
  });
}

function refocusTreeNavigation(preferredNodeId = "") {
  // Paper owns navigation until it explicitly closes; do not enqueue stale Tree focus.
  if (window.PocketNodePopoutEditor?.isIntegratedPaperOpen?.() === true) return;
  const paperFocusGeneration = window.PocketNodePopoutEditor?.getPaperFocusGeneration?.();
  const id = cleanText(preferredNodeId, 80) || cleanText(state.selectedId, 80);
  requestAnimationFrame(() => {
    if (paperFocusGeneration !== window.PocketNodePopoutEditor?.getPaperFocusGeneration?.()) return;
    // A newer editor may have opened since navigation was scheduled.
    if (state.inlineEdit.id || window.PocketSyncUi?.isDialogOpen?.() === true
        || window.PocketNodePopoutEditor?.isIntegratedPaperOpen?.() === true) return;
    if (id && el.treeRoot instanceof HTMLElement) {
      let row = typeof getMountedMainRowForNodeId === "function"
        ? getMountedMainRowForNodeId(id)
        : null;
      if (!(row instanceof HTMLElement)) {
        const escaped = typeof CSS?.escape === "function" ? CSS.escape(id) : id.replace(/"/g, '\\"');
        row = el.treeRoot.querySelector(`.row[data-node-id="${escaped}"]`);
      }
      if (row instanceof HTMLElement) {
        scrollRowComfortably(row);
      }
    }
    if (el.treeWrap instanceof HTMLElement) {
      el.treeWrap.focus({ preventScroll: true });
    }
  });
}





function restoreTreeNavigation(selectedId = state.selectedId) {
  // Paper owns navigation until it explicitly closes; do not enqueue stale Tree focus.
  if (window.PocketNodePopoutEditor?.isIntegratedPaperOpen?.() === true) return;
  const paperFocusGeneration = window.PocketNodePopoutEditor?.getPaperFocusGeneration?.();
  requestAnimationFrame(() => {
    if (paperFocusGeneration !== window.PocketNodePopoutEditor?.getPaperFocusGeneration?.()) return;
    if (state.inlineEdit.id || window.PocketSyncUi?.isDialogOpen?.() === true
        || window.PocketNodePopoutEditor?.isIntegratedPaperOpen?.() === true) return;
    if (el.treeWrap instanceof HTMLElement) {
      el.treeWrap.focus({ preventScroll: true });
    }

    if (!selectedId) return;

    const row = document.querySelector(".row.selected");
    if (row instanceof HTMLElement) {
      scrollRowComfortably(row);
    }
  });
}

function softlyEnsureSelectionVisible() {
  requestAnimationFrame(() => {
    const selected = document.querySelector(".row.selected");
    if (!(selected instanceof HTMLElement)) return;

    scrollRowComfortably(selected);
  });
}

function clearFilterForCopyLoop() {
  if (!(el.search instanceof HTMLInputElement)) return false;
  const hadFilter = cleanText(el.search.value, 120).length > 0;
  if (!hadFilter) return false;
  if (typeof window.cancelPocketPendingFilterRender === "function") {
    window.cancelPocketPendingFilterRender();
  }
  el.search.value = "";
  restoreFilterViewStateOnClear();
  resetTypeJump();
  return true;
}

function refocusFilterForCopyLoop() {
  if (!(el.search instanceof HTMLInputElement)) return;
  requestAnimationFrame(() => {
    if (!(el.search instanceof HTMLInputElement)) return;
    el.search.focus({ preventScroll: true });
    el.search.setSelectionRange(0, 0);
  });
}

function resetTypeJump() {
  state.typeJump.query = "";
  state.typeJump.cycle = 0;
  state.typeJump.lastAt = 0;
}

function hasNodeId(nodeId) {
  const id = cleanText(nodeId, 80);
  return !!id && state.nodes.some((node) => cleanText(node?.id, 80) === id);
}

let filterCollapsedSnapshot = null;

function rememberFilterOrigin() {
  if (!state.navigationMemory || typeof state.navigationMemory !== "object") return;
  if (Array.isArray(filterCollapsedSnapshot)) return;
  state.navigationMemory.filterSelectedId = cleanText(state.selectedId, 80);
  state.navigationMemory.filterFocusRootId = cleanText(state.focusRootId, 80);
  const collapsedIds = state.collapsed instanceof Set ? Array.from(state.collapsed) : [];
  filterCollapsedSnapshot = Object.freeze(
    collapsedIds.map((id) => cleanText(id, 80)).filter(Boolean)
  );
}

function clearFilterMemory() {
  if (state.navigationMemory && typeof state.navigationMemory === "object") {
    state.navigationMemory.filterSelectedId = "";
    state.navigationMemory.filterFocusRootId = "";
  }
  filterCollapsedSnapshot = null;
}

function restoreFilterViewStateOnClear() {
  const snapshot = Array.isArray(filterCollapsedSnapshot) ? filterCollapsedSnapshot : null;
  const targetId = hasNodeId(state.selectedId) ? cleanText(state.selectedId, 80) : "";

  if (snapshot) {
    const currentIds = new Set(
      (Array.isArray(state.nodes) ? state.nodes : [])
        .map((node) => cleanText(node?.id, 80))
        .filter(Boolean)
    );
    state.collapsed = new Set(snapshot.filter((id) => currentIds.has(id)));
    if (targetId) {
      state.selectedId = targetId;
      expandPathToNode(targetId);
    }
  }

  clearFilterMemory();
  return targetId;
}

function restoreRememberedSelectionAfterFilter(fallbackId = "") {
  const memory = state.navigationMemory && typeof state.navigationMemory === "object" ? state.navigationMemory : {};
  const rememberedFocusId = cleanText(memory.filterFocusRootId, 80);
  const rememberedSelectedId = cleanText(memory.filterSelectedId, 80);
  const fallback = cleanText(fallbackId || state.selectedId, 80);
  const targetId = hasNodeId(rememberedSelectedId) ? rememberedSelectedId : (hasNodeId(fallback) ? fallback : "");

  if (rememberedFocusId && hasNodeId(rememberedFocusId)) {
    state.focusRootId = rememberedFocusId;
  }
  if (targetId) {
    state.selectedId = targetId;
    expandPathToNode(targetId);
  }
  clearFilterMemory();
  return targetId;
}

function clearFilterAndReturnHome(statusText = "Filter cleared.") {
  if (!(el.search instanceof HTMLInputElement)) return false;
  const hadFilter = cleanText(el.search.value, 120).length > 0;
  if (!hadFilter) return false;

  if (typeof window.cancelPocketPendingFilterRender === "function") {
    window.cancelPocketPendingFilterRender();
  }

  el.search.value = "";
  const targetId = restoreFilterViewStateOnClear();
  resetTypeJump();
  refreshMeta();
  renderTree();
  refocusTreeNavigation(targetId || state.selectedId);
  requestAnimationFrame(() => {
    if (targetId) flashTouchedRow(targetId);
    else softlyEnsureSelectionVisible();
  });
  if (statusText) setStatus(statusText, "ok");
  return true;
}

function clearFocusAndReturnHome(statusText = "Back to full pocket.") {
  if (!state.focusRootId) return false;
  const previousFocusId = cleanText(state.focusRootId, 80);
  const rememberedId = cleanText(state.navigationMemory?.preFocusSelectedId, 80);
  const targetId = hasNodeId(rememberedId) ? rememberedId : (hasNodeId(state.selectedId) ? state.selectedId : previousFocusId);
  state.focusRootId = "";
  if (state.navigationMemory && typeof state.navigationMemory === "object") {
    state.navigationMemory.preFocusSelectedId = "";
  }
  if (targetId) state.selectedId = targetId;
  expandPathToNode(targetId || previousFocusId);
  refreshMeta();
  renderTree();
  refocusTreeNavigation(targetId || previousFocusId);
  requestAnimationFrame(() => {
    if (targetId) flashTouchedRow(targetId);
    else softlyEnsureSelectionVisible();
  });
  saveWorkspaceState();
  persistPipSnapshot();
  if (statusText) setStatus(statusText, "ok");
  return true;
}

function toggleFocusHere() {
  if (!state.selectedId) {
    setStatus("Select something to focus.", "warn");
    return;
  }
  const map = nodeMap();
  const node = map.get(state.selectedId);
  if (!node) {
    setStatus("Selected node was not found.", "warn");
    return;
  }
  if (state.focusRootId === node.id) {
    clearFocusAndReturnHome("Back to full pocket.");
    return;
  }
  if (state.navigationMemory && typeof state.navigationMemory === "object") {
    state.navigationMemory.preFocusSelectedId = cleanText(state.selectedId, 80);
  }
  state.focusRootId = node.id;
  state.selectedId = node.id;
  state.collapsed.delete(node.id);
  refreshMeta();
  renderTree();
  refocusTreeNavigation(node.id);
  softlyEnsureSelectionVisible();
  persistPipSnapshot();
  setStatus("Focused. Esc returns.", "ok");
}

function selectNodeById(nodeId, options = {}) {
  const id = cleanText(nodeId, 80);
  if (!id) return false;
  if (!state.nodes.some((n) => n.id === id)) return false;
  const previousId = cleanText(state.selectedId, 80);
  const collapsedSizeBefore = state.collapsed instanceof Set ? state.collapsed.size : null;
  state.selectedId = id;
  if (options.expandPath) expandPathToNode(id);
  const collapsedSizeAfter = state.collapsed instanceof Set ? state.collapsed.size : null;
  const collapsedStateUnchanged = collapsedSizeBefore !== null && collapsedSizeAfter === collapsedSizeBefore;
  refreshMeta();
  let projected = false;
  if (collapsedStateUnchanged && typeof projectMainPrimarySelection === "function") {
    try {
      projected = projectMainPrimarySelection(previousId, id) === true;
    } catch {}
  }
  if (!projected) renderTree();
  focusRowByNodeId(id, { block: "nearest" });
  saveWorkspaceState();
  return true;
}

function moveSelectionByVisibleDelta(delta) {
  const visibleIds = getVisibleNodeIdsInRenderOrder();
    softlyEnsureSelectionVisible();
  if (visibleIds.length === 0) return false;
  const applySelection = (nodeId) => {
    const id = cleanText(nodeId, 80);
    if (!id) return false;
    if (!state.nodes.some((n) => n.id === id)) return false;
    state.selectedId = id;
    refreshMeta();
    renderTree();
    focusRowByNodeId(id, { block: "nearest" });
    return true;
  };
  if (!state.selectedId) {
    const fallbackId = delta < 0 ? visibleIds[visibleIds.length - 1] : visibleIds[0];
    return applySelection(fallbackId);
  }
  const currentIndex = visibleIds.indexOf(state.selectedId);
  if (currentIndex < 0) {
    return applySelection(visibleIds[0]);
  }
  const nextIndex = currentIndex + delta;
  if (nextIndex < 0 || nextIndex >= visibleIds.length) return false;
  return applySelection(visibleIds[nextIndex]);
}

function moveSelectionToVisibleEdge(edge) {
  const visibleIds = getVisibleNodeIdsInRenderOrder();
  if (visibleIds.length === 0) return false;
  const toEnd = cleanText(edge, 16).toLowerCase() === "end";
  const nextId = toEnd ? visibleIds[visibleIds.length - 1] : visibleIds[0];
  if (!nextId) return false;
  if (state.selectedId === nextId) return false;
  const id = cleanText(nextId, 80);
  if (!id || !state.nodes.some((n) => n.id === id)) return false;
  state.selectedId = id;
  refreshMeta();
  renderTree();
  focusRowByNodeId(id, { block: "nearest" });
  saveWorkspaceState();
  return true;
}

function jumpSelectionByTypedChar(rawKey) {
  const key = cleanText(rawKey, 8).toLowerCase();
  if (!key || key.length !== 1) return false;
  const visibleIds = getVisibleNodeIdsInRenderOrder();
  if (visibleIds.length === 0) return false;
  const map = nodeMap();
  const nowMs = Date.now();
  const activeWindowMs = 850;
  const previousQuery = cleanText(state.typeJump.query, 40).toLowerCase();
  const withinWindow = (nowMs - Number(state.typeJump.lastAt || 0)) <= activeWindowMs;
  const repeatSingleKey = previousQuery.length === 1 && previousQuery === key;
  let cycleFromCurrentSelection = false;

  if (repeatSingleKey) {
    state.typeJump.query = key;
    state.typeJump.cycle = 0;
    cycleFromCurrentSelection = true;
  } else if (!withinWindow) {
    state.typeJump.query = key;
    state.typeJump.cycle = 0;
  } else {
    state.typeJump.query = `${previousQuery}${key}`.slice(0, 40);
    state.typeJump.cycle = 0;
  }
  state.typeJump.lastAt = nowMs;

  const findMatches = (prefix) => {
    const needle = cleanText(prefix, 60).toLowerCase();
    if (!needle) return [];
    return visibleIds.filter((id) => {
      const node = map.get(id);
      const label = cleanText(node?.label || "", 200).toLowerCase();
      return label.startsWith(needle);
    });
  };

  let query = state.typeJump.query;
  let matches = findMatches(query);
  if (matches.length === 0 && query.length > 1) {
    query = key;
    matches = findMatches(query);
    state.typeJump.query = query;
    state.typeJump.cycle = 0;
    cycleFromCurrentSelection = true;
  }
  if (matches.length === 0) return false;

  let targetId = "";
  if (cycleFromCurrentSelection) {
    const currentMatchIndex = matches.indexOf(state.selectedId);
    const nextMatchIndex = currentMatchIndex >= 0 ? (currentMatchIndex + 1) % matches.length : 0;
    targetId = matches[nextMatchIndex];
  } else {
    targetId = matches[0];
  }
  if (!targetId || !state.nodes.some((n) => n.id === targetId)) return false;
  state.selectedId = targetId;
  refreshMeta();
  renderTree();
  focusRowByNodeId(targetId);
  return true;
}

function clearMoveModeIdleTimer() {
  if (moveModeIdleTimer) {
    clearTimeout(moveModeIdleTimer);
    moveModeIdleTimer = null;
  }
}

function stopMovePadRepeat() {
  if (movePadRepeatStartTimer) {
    clearTimeout(movePadRepeatStartTimer);
    movePadRepeatStartTimer = null;
  }
  if (movePadRepeatInterval) {
    clearInterval(movePadRepeatInterval);
    movePadRepeatInterval = null;
  }
}

function startMovePadRepeat(direction) {
  stopMovePadRepeat();
  moveSelectedViaPad(direction);
  if (!state.moveMode || !state.selectedId) return;
  movePadRepeatStartTimer = window.setTimeout(() => {
    movePadRepeatStartTimer = null;
    movePadRepeatInterval = window.setInterval(() => {
      if (!state.moveMode || !state.selectedId) {
        stopMovePadRepeat();
        return;
      }
      moveSelectedViaPad(direction);
    }, 95);
  }, 260);
}

function armMoveModeIdleTimer() {
  clearMoveModeIdleTimer();
  if (!state.moveMode) return;
  moveModeIdleTimer = window.setTimeout(() => {
    moveModeIdleTimer = null;
    if (!state.moveMode) return;
    state.moveMode = false;
    stopMovePadRepeat();
    refreshMeta();
    setStatus("Move mode off (idle).", "ok");
    refocusTreeNavigation(state.selectedId);
  }, 12000);
}

function toggleMoveMode(force) {
  if (!state.selectedId && force !== false) {
    setStatus("Select a node first.", "warn");
    return;
  }
  const next = typeof force === "boolean" ? force : !state.moveMode;
  if (next && typeof requirePocketFileForChanges === "function" && !requirePocketFileForChanges()) return;
  state.moveMode = !!next && !!state.selectedId;
  refreshMeta();
  if (state.moveMode) {
    const selected = nodeMap().get(state.selectedId);
    const label = cleanText(selected?.label, 120) || "item";
    setStatus(`Move "${label}": Move mode on. Use ↑ ↓ to reorder, → to indent, ← to outdent. Enter confirms, Esc cancels.`, "ok");
    armMoveModeIdleTimer();
    refocusTreeNavigation(state.selectedId);
  }
  else {
    clearMoveModeIdleTimer();
    stopMovePadRepeat();
    setStatus("Move mode off.", "ok");
    refocusTreeNavigation(state.selectedId);
  }
}

function moveSelectedViaPad(direction) {
  if (!state.selectedId) {
    setStatus("Select an item first.", "warn");
    return;
  }
  if (!state.moveMode) {
    setStatus("Turn on Move mode first.", "warn");
    return;
  }
  if (direction === "up") moveNodeWithinSiblings(state.selectedId, -1);
  else if (direction === "down") moveNodeWithinSiblings(state.selectedId, 1);
  else if (direction === "left") outdentNodeById(state.selectedId);
  else if (direction === "right") indentNodeById(state.selectedId);
  else return;
  armMoveModeIdleTimer();
  refocusTreeNavigation(state.selectedId);
}

function openRowMiniMenuForSelected() {
  const id = cleanText(state.selectedId, 80);
  if (!id) {
    setStatus("Select an item first.", "warn");
    return false;
  }
  const node = nodeMap().get(id) || null;
  if (!node) {
    setStatus("That item is not available now.", "warn");
    return false;
  }
  const anchor = document.querySelector(`[data-node-id="${CSS.escape(id)}"] .rowActionBtn.more`);
  const row = document.querySelector(`[data-node-id="${CSS.escape(id)}"]`);
  return openRowMiniMenu(id, anchor instanceof HTMLElement ? anchor : row);
}

function shouldCopyOnTreeEnter(node) {
  if (!node) return false;
  if (typeof findCopyContextRootId === "function") {
    const rootId = cleanText(findCopyContextRootId(node.id), 80);
    if (rootId) return true;
  }
  if (typeof isCopyFocusMode === "function" && isCopyFocusMode()) return true;
  if (typeof isPipMode !== "undefined" && isPipMode) return true;
  return false;
}

function copyNodeLabelFromTreeEnter(node) {
  if (!node || typeof copyText !== "function") return false;
  cancelPendingCopyClick();
  const id = cleanText(node.id, 80);
  const payload = typeof copyContextPayloadForNode === "function"
    ? copyContextPayloadForNode(node)
    : { text: cleanText(node.label, 220), preserveLines: false, max: 220 };
  if (!id || !payload.text) {
    setStatus("Nothing to copy from that item.", "warn");
    return true;
  }
  clearFilterForCopyLoop();
  refreshMeta();
  renderTree();
  focusRowByNodeId(id);
  void copyText(payload.text, {
    preserveLines: payload.preserveLines === true,
    max: payload.max || (payload.preserveLines ? 4000 : 220),
  }).then((ok) => {
    if (ok) showCopiedFeedback(id);
    else setStatus("Copy did not work.", "warn");
  });
  return true;
}

function openPeFromTreeEnter(node) {
  const id = cleanText(node?.id, 80);
  if (!id) return false;
  cancelPendingCopyClick();
  if (typeof window.openPocketNodeEditor === "function") {
    return window.openPocketNodeEditor(id) === true;
  }
  if (typeof window.openPocketPeEditor === "function") {
    return window.openPocketPeEditor(id) === true;
  }
  if (window.PocketPeEditor && typeof window.PocketPeEditor.open === "function") {
    return window.PocketPeEditor.open(id) === true;
  }
  return false;
}

function routeTreeEnterForSelectedNode() {
  const id = cleanText(state.selectedId, 80);
  if (!id) {
    setStatus("Select an item first.", "warn");
    return true;
  }
  const node = nodeMap().get(id) || null;
  if (!node) {
    setStatus("Selected node was not found.", "warn");
    return true;
  }
  if (shouldCopyOnTreeEnter(node)) return copyNodeLabelFromTreeEnter(node);
  if (openPeFromTreeEnter(node)) return true;
  setStatus("Item details are not ready yet.", "warn");
  return true;
}

function currentMainFilterQueryRaw() {
  if (!(el.search instanceof HTMLInputElement)) return "";
  return String(el.search.value || "").slice(0, 120);
}

function isMainImplicitFilterCharacter(ev) {
  if (!ev || state.moveMode || ev.metaKey || ev.ctrlKey || ev.altKey) return false;
  const key = String(ev.key || "");
  if (key.length !== 1) return false;
  if (key === " ") return !ev.shiftKey && cleanText(currentMainFilterQueryRaw(), 120).length > 0;
  if (!/\S/.test(key)) return false;
  const lowerKey = key.toLowerCase();
  if ([".", "=", "+", "-", "/", "?"].includes(key)) return false;
  if (ev.shiftKey && lowerKey === "f") return false;
  return true;
}

function isMainImplicitFilterBackspace(ev) {
  if (!ev || state.moveMode || ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return false;
  if (ev.key !== "Backspace") return false;
  return cleanText(currentMainFilterQueryRaw(), 120).length > 0;
}

function stabiliseMainImplicitFilterKeyboardOwner() {
  if (!(el.treeWrap instanceof HTMLElement)) return false;
  try {
    el.treeWrap.focus({ preventScroll: true });
  } catch {
    el.treeWrap.focus();
  }
  return true;
}

function settlePendingFilterBeforeMainCommand(ev) {
  if (cleanText(currentMainFilterQueryRaw(), 120).length === 0) return false;
  if (
    !ev.metaKey
    && !ev.ctrlKey
    && !ev.altKey
    && !ev.shiftKey
    && ev.key === "Escape"
  ) return false;
  if (isMainImplicitFilterBackspace(ev) || isMainImplicitFilterCharacter(ev)) return false;
  if (typeof window.settlePocketPendingFilterRender !== "function") return false;
  return window.settlePocketPendingFilterRender({ preserveScroll: false }) === true;
}

function handleTreeKeydown(ev) {
  if (isDetailsEditorOpen()) return;
  if (state.inlineEdit.id) return;
  const target = ev.target instanceof HTMLElement ? ev.target : null;
  const targetTag = target ? String(target.tagName || "").toLowerCase() : "";
  if (target?.isContentEditable || ["input", "textarea", "select"].includes(targetTag)
      || target === el.search) return;
  if ((typeof isControlsHelpOpen === "function" && isControlsHelpOpen())
      || (typeof isCommandPaletteOpen === "function" && isCommandPaletteOpen())
      || (typeof isPocketVaultRecoveryFlowOpen === "function" && isPocketVaultRecoveryFlowOpen())
      || (typeof isPocketDeviceChangesDecisionOpen === "function" && isPocketDeviceChangesDecisionOpen())) return;
  const hasPendingImport = !!pendingPathImport;
  if (
    hasPendingImport
    && !ev.metaKey
    && !ev.ctrlKey
    && !ev.altKey
    && !ev.shiftKey
    && ev.key === "Enter"
  ) {
    ev.preventDefault();
    commitPendingPathImport();
    refocusTreeNavigation(state.selectedId);
    return;
  }
  if (
    hasPendingImport
    && !ev.metaKey
    && !ev.ctrlKey
    && !ev.altKey
    && !ev.shiftKey
    && ev.key === "Escape"
  ) {
    ev.preventDefault();
    cancelPendingPathImport();
    refocusTreeNavigation(state.selectedId);
    return;
  }
  if (
    !ev.metaKey
    && !ev.ctrlKey
    && !ev.altKey
    && !ev.shiftKey
    && activePendingDeleteNodeId()
    && (ev.key === "Enter" || ev.key === " " || ev.code === "Space")
  ) {
    ev.preventDefault();
    confirmPendingDeleteGuard();
    return;
  }
  if (
    !ev.metaKey
    && !ev.ctrlKey
    && !ev.altKey
    && !ev.shiftKey
    && activePendingDeleteNodeId()
    && ev.key === "Escape"
  ) {
    ev.preventDefault();
    cancelPendingDeleteGuard();
    return;
  }
  const lowerKey = String(ev.key || "").toLowerCase();
  settlePendingFilterBeforeMainCommand(ev);
  if (
    !ev.metaKey
    && !ev.ctrlKey
    && !ev.altKey
    && !ev.shiftKey
    && ev.key === "ContextMenu"
  ) {
    ev.preventDefault();
    openRowMiniMenuForSelected();
    return;
  }
  if (
    !ev.metaKey
    && !ev.ctrlKey
    && !ev.altKey
    && ev.shiftKey
    && ev.key === "F10"
  ) {
    ev.preventDefault();
    openRowMiniMenuForSelected();
    return;
  }
  if ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && !ev.altKey && lowerKey === "z") {
    ev.preventDefault();
    undoMostRecentTreeMutation();
    return;
  }
  if (
    !ev.metaKey
    && !ev.ctrlKey
    && !ev.altKey
    && !ev.shiftKey
    && ev.key === "Escape"
    && !state.moveMode
  ) {
    ev.preventDefault();
    const cleared = clearFilterAndReturnHome("Filter cleared.");
    if (!cleared) {
      const unfocused = clearFocusAndReturnHome("Back to full pocket.");
      if (!unfocused) refocusTreeNavigation(state.selectedId);
    }
    return;
  }
  if (
    !ev.metaKey
    && !ev.ctrlKey
    && !ev.altKey
    && !ev.shiftKey
    && ev.key === "F2"
  ) {
    ev.preventDefault();
    renameSelected();
    return;
  }
  if (
    !ev.metaKey
    && !ev.ctrlKey
    && !ev.altKey
    && ev.shiftKey
    && lowerKey === "f"
  ) {
    ev.preventDefault();
    toggleFocusHere();
    return;
  }
  if (
    !ev.metaKey
    && !ev.ctrlKey
    && !ev.altKey
    && (ev.key === "=" || ev.key === "+" || ev.key === "Add")
  ) {
    ev.preventDefault();
    if (state.selectedId) insertSiblingBelow(state.selectedId);
    else addItemsFromPrimaryAction();
    return;
  }
  if (
    !ev.metaKey
    && !ev.ctrlKey
    && !ev.altKey
    && !ev.shiftKey
    && (ev.key === "-" || ev.key === "Subtract" || ev.key === "Delete")
  ) {
    ev.preventDefault();
    deleteSelected();
    return;
  }
  if (
    !state.moveMode
    && !ev.metaKey
    && !ev.ctrlKey
    && !ev.altKey
    && !ev.shiftKey
    && ev.key === "Backspace"
    && cleanText(currentMainFilterQueryRaw(), 120).length === 0
  ) {
    ev.preventDefault();
    return;
  }
  if (isMainImplicitFilterBackspace(ev)) {
    ev.preventDefault();
    stabiliseMainImplicitFilterKeyboardOwner();
    const characters = Array.from(currentMainFilterQueryRaw());
    characters.pop();
    const nextValue = characters.join("");
    if (typeof window.applyPocketFilterQueryValue === "function") {
      window.applyPocketFilterQueryValue(nextValue, {
        keepMainFocus: true,
        immediate: cleanText(nextValue, 120).length === 0,
        preserveScroll: false,
      });
    }
    return;
  }
  if (isMainImplicitFilterCharacter(ev)) {
    ev.preventDefault();
    stabiliseMainImplicitFilterKeyboardOwner();
    if (typeof window.applyPocketFilterQueryValue === "function") {
      window.applyPocketFilterQueryValue(currentMainFilterQueryRaw() + String(ev.key || ""), {
        keepMainFocus: true,
      });
    }
    return;
  }
  if (
    (ev.metaKey || ev.ctrlKey)
    && !ev.shiftKey
    && !ev.altKey
    && (ev.key === "," || ev.key === ".")
  ) {
    ev.preventDefault();
    if (ev.key === ",") collapseAllNodes();
    else unfoldAllNodes();
    refreshMeta();
    renderTree();
    refocusTreeNavigation(state.selectedId);
    softlyEnsureSelectionVisible();
    persistPipSnapshot();
    setStatus(ev.key === "," ? "Folded all." : "Unfolded all.", "ok");
    return;
  }
  if (
    (ev.metaKey || ev.ctrlKey)
    && !ev.shiftKey
    && !ev.altKey
    && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(ev.key)
  ) {
    ev.preventDefault();
    if (ev.key === "ArrowUp") moveNodeWithinSiblings(state.selectedId, -1);
    else if (ev.key === "ArrowDown") moveNodeWithinSiblings(state.selectedId, 1);
    else if (ev.key === "ArrowLeft") outdentNodeById(state.selectedId);
    else indentNodeById(state.selectedId);
    return;
  }
  if (
    !ev.metaKey
    && !ev.ctrlKey
    && !ev.shiftKey
    && !ev.altKey
    && ["Home", "End", "PageUp", "PageDown"].includes(ev.key)
  ) {
    if (state.moveMode) return;
    ev.preventDefault();
    const goStart = ev.key === "Home" || ev.key === "PageUp";
    const moved = moveSelectionToVisibleEdge(goStart ? "start" : "end");
    if (!moved) {
      setStatus(
        goStart ? "Already at the top visible item." : "Already at the bottom visible item.",
        "warn"
      );
    }
    return;
  }
  if (
    !ev.metaKey
    && !ev.ctrlKey
    && !ev.shiftKey
    && !ev.altKey
    && typeof ev.getModifierState === "function"
    && ev.getModifierState("Fn")
    && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(ev.key)
  ) {
    if (state.moveMode) return;
    ev.preventDefault();
    const goStart = ev.key === "ArrowUp" || ev.key === "ArrowLeft";
    const moved = moveSelectionToVisibleEdge(goStart ? "start" : "end");
    if (!moved) {
      setStatus(
        goStart ? "Already at the top visible item." : "Already at the bottom visible item.",
        "warn"
      );
    }
    return;
  }
  if (state.moveMode) {
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(ev.key)) {
      ev.preventDefault();
      if (ev.key === "ArrowUp") moveNodeWithinSiblings(state.selectedId, -1);
      else if (ev.key === "ArrowDown") moveNodeWithinSiblings(state.selectedId, 1);
      else if (ev.key === "ArrowLeft") outdentNodeById(state.selectedId);
      else if (ev.key === "ArrowRight") indentNodeById(state.selectedId);
      armMoveModeIdleTimer();
      refocusTreeNavigation(state.selectedId);
      return;
    }
    if (ev.key === "Enter") {
      ev.preventDefault();
      toggleMoveMode(false);
      setStatus("Move confirmed.", "ok");
      return;
    }
    if (ev.key === "Escape") {
      ev.preventDefault();
      toggleMoveMode(false);
      setStatus("Move cancelled.", "ok");
      return;
    }
  }
  if (
    !ev.metaKey
    && !ev.ctrlKey
    && !ev.altKey
    && !ev.shiftKey
    && (ev.key === " " || ev.code === "Space")
  ) {
    ev.preventDefault();
    return;
  }
  if (
    !ev.metaKey
    && !ev.ctrlKey
    && !ev.altKey
    && !ev.shiftKey
    && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(ev.key)
  ) {
    ev.preventDefault();
    if (!state.selectedId) {
      moveSelectionByVisibleDelta(1);
      return;
    }
    const map = nodeMap();
    const current = map.get(state.selectedId);
    if (!current) return;
    if (ev.key === "ArrowUp") {
      moveSelectionByVisibleDelta(-1);
      return;
    }
    if (ev.key === "ArrowDown") {
      moveSelectionByVisibleDelta(1);
      return;
    }
    const kids = sortNodesForParent(current.id);
    if (ev.key === "ArrowRight") {
      if (kids.length === 0) {
        setStatus("No child items to open.", "warn");
        return;
      }
      if (state.collapsed.has(current.id)) {
        if (el.treeWrap instanceof HTMLElement) {
          el.treeWrap.focus({ preventScroll: true });
        }
        state.collapsed.delete(current.id);
        refreshMeta();
        renderTree();
        refocusTreeNavigation(current.id);
    softlyEnsureSelectionVisible();
        persistPipSnapshot();
        return;
      }
      selectNodeById(kids[0].id, { expandPath: true });
      return;
    }
    if (ev.key === "ArrowLeft") {
      if (kids.length > 0 && !state.collapsed.has(current.id)) {
        if (el.treeWrap instanceof HTMLElement) {
          el.treeWrap.focus({ preventScroll: true });
        }
        state.collapsed.add(current.id);
        refreshMeta();
        renderTree();
        refocusTreeNavigation(current.id);
    softlyEnsureSelectionVisible();
        persistPipSnapshot();
        return;
      }
      if (state.focusRootId === current.id && current.parentId && current.parentId !== "root") {
        if (el.treeWrap instanceof HTMLElement) {
          el.treeWrap.focus({ preventScroll: true });
        }
        state.focusRootId = current.parentId;
        state.selectedId = current.parentId;
        state.collapsed.add(current.parentId);
        refreshMeta();
        renderTree();
        refocusTreeNavigation(current.parentId);
        persistPipSnapshot();
        return;
      }
      if (current.parentId && current.parentId !== "root") {
        selectNodeById(current.parentId, { expandPath: true });
      }
      return;
    }
  }
  if (
    !ev.metaKey
    && !ev.ctrlKey
    && !ev.altKey
    && !ev.shiftKey
    && ev.key === "Enter"
  ) {
    ev.preventDefault();
    if (typeof window.settlePocketPendingFilterRender === "function") {
      window.settlePocketPendingFilterRender({ preserveScroll: false });
    }
    routeTreeEnterForSelectedNode();
    return;
  }
}
