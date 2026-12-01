/* Operation history, undo, status toasts, save-state labelling, inline-edit setup. */

function clonePocketOperationValue(value) {
  try {
    const owner = window.PocketDeviceChanges;
    if (owner && typeof owner.cloneJsonCompatible === "function") {
      const cloned = owner.cloneJsonCompatible(value);
      if (cloned && cloned.ok) return cloned.value;
    }
    return JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
}

function validPocketOperationSequence(value) {
  const sequence = Number(value);
  return Number.isSafeInteger(sequence) && sequence > 0 ? sequence : 0;
}

let pocketStarlingOwnerWorkingSetJournal = null;
const pocketStarlingAcceptedDeleteContinuities = new Map();

function retirePocketStarlingAcceptedDeleteContinuitiesThrough(sequence) {
  const boundary = validPocketOperationSequence(sequence);
  if (!boundary) return;
  for (const continuity of pocketStarlingAcceptedDeleteContinuities.values()) {
    if (continuity.operationSequence <= boundary) {
      pocketStarlingAcceptedDeleteContinuities.delete(continuity.operationSequence);
    }
  }
}

function capturePocketStarlingOwnerWorkingOperations(sequence, operations) {
  const journal = pocketStarlingOwnerWorkingSetJournal;
  if (!journal || typeof journal.capture !== "function") return false;
  try {
    journal.capture(sequence, operations);
    return true;
  } catch {
    return false;
  }
}

function currentPocketStarlingOperationSequence(sequence) {
  const target = validPocketOperationSequence(sequence);
  if (!target || !Array.isArray(state.ops) || !state.ops.some((operation) => {
    return validPocketOperationSequence(operation?.seq) === target;
  })) return 0;
  return target;
}

function buildPocketStarlingNodePayloadOperation(node) {
  if (!node || typeof node !== "object" || Array.isArray(node)) return false;
  const nodeId = typeof node.id === "string" && node.id.length <= 80 ? node.id : "";
  if (!nodeId) return false;
  const payload = {};
  for (const key of Object.keys(node)) {
    if (key === "id" || key === "parentId" || key === "order") continue;
    Object.defineProperty(payload, key, {
      value: node[key],
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return {
    type: "payload",
    input: { nodeId, payload },
  };
}

function validPocketStarlingStructuralOperation(operation) {
  if (!operation || typeof operation !== "object" || Array.isArray(operation)) return false;
  const operationKeys = Object.keys(operation);
  if (operationKeys.length !== 2 || !operationKeys.includes("type") || !operationKeys.includes("input")) return false;
  const type = operation.type;
  const input = operation.input;
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const required = type === "move"
    ? ["nodeId", "fromIndex", "newParentId", "toIndex"]
    : (type === "reorder" ? ["nodeId", "fromIndex", "toIndex"] : null);
  if (!required) return false;
  const inputKeys = Object.keys(input);
  if (inputKeys.length !== required.length || !required.every((key) => inputKeys.includes(key))) return false;
  if (typeof input.nodeId !== "string" || !input.nodeId || input.nodeId.length > 80) return false;
  if (!Number.isSafeInteger(input.fromIndex) || input.fromIndex < 0 || !Number.isSafeInteger(input.toIndex) || input.toIndex < 0) return false;
  return type !== "move" || (typeof input.newParentId === "string" && !!input.newParentId && input.newParentId.length <= 80);
}

function capturePocketStarlingNodePayload(sequence, node) {
  const target = currentPocketStarlingOperationSequence(sequence);
  const payloadOperation = buildPocketStarlingNodePayloadOperation(node);
  if (!target || !payloadOperation) return false;
  return capturePocketStarlingOwnerWorkingOperations(target, [payloadOperation]);
}

function capturePocketStarlingNodePayloadAndStructure(sequence, node, structuralOperation) {
  const target = currentPocketStarlingOperationSequence(sequence);
  const payloadOperation = buildPocketStarlingNodePayloadOperation(node);
  if (!target || !payloadOperation || !validPocketStarlingStructuralOperation(structuralOperation)) return false;
  return capturePocketStarlingOwnerWorkingOperations(target, [payloadOperation, structuralOperation]);
}

function capturePocketStarlingStructure(sequence, structuralOperation) {
  const target = currentPocketStarlingOperationSequence(sequence);
  if (!target || !validPocketStarlingStructuralOperation(structuralOperation)) return false;
  return capturePocketStarlingOwnerWorkingOperations(target, [structuralOperation]);
}

function capturePocketStarlingCompletedMove(sequence, node, bucket, completion) {
  try {
    const target = currentPocketStarlingOperationSequence(sequence);
    const nodePayload = buildPocketStarlingNodePayloadOperation(node);
    const bucketPayload = buildPocketStarlingNodePayloadOperation(bucket);
    if (
      !target ||
      !nodePayload ||
      !bucketPayload ||
      nodePayload.input.nodeId === bucketPayload.input.nodeId ||
      !completion ||
      typeof completion !== "object" ||
      Array.isArray(completion) ||
      completion.moved !== true ||
      typeof completion.fromParentId !== "string" ||
      !completion.fromParentId ||
      completion.fromParentId.length > 80 ||
      completion.bucketId !== bucketPayload.input.nodeId ||
      bucket?.parentId !== completion.fromParentId ||
      node?.parentId !== bucketPayload.input.nodeId ||
      !Number.isSafeInteger(completion.fromIndex) ||
      completion.fromIndex < 0 ||
      !Number.isSafeInteger(completion.toIndex) ||
      completion.toIndex < 0 ||
      typeof completion.bucketCreated !== "boolean"
    ) return false;
    const move = {
      type: "move",
      input: {
        nodeId: nodePayload.input.nodeId,
        fromIndex: completion.fromIndex,
        newParentId: bucketPayload.input.nodeId,
        toIndex: completion.toIndex,
      },
    };
    if (!completion.bucketCreated) {
      return capturePocketStarlingOwnerWorkingOperations(target, [bucketPayload, nodePayload, move]);
    }
    if (
      !Number.isSafeInteger(completion.bucketParentIndex) ||
      completion.bucketParentIndex < 0 ||
      completion.bucketParentIndex <= completion.fromIndex
    ) return false;
    return capturePocketStarlingOwnerWorkingOperations(target, [{
      type: "insert",
      input: {
        nodeId: bucketPayload.input.nodeId,
        parentId: completion.fromParentId,
        toIndex: completion.bucketParentIndex,
        payload: bucketPayload.input.payload,
      },
    }, nodePayload, move]);
  } catch {
    return false;
  }
}

function capturePocketStarlingNodeInsert(sequence, node, parentId, toIndex) {
  const target = currentPocketStarlingOperationSequence(sequence);
  const payloadOperation = buildPocketStarlingNodePayloadOperation(node);
  const actualParentId = node?.parentId || "root";
  if (
    !target ||
    !payloadOperation ||
    typeof parentId !== "string" ||
    !parentId ||
    parentId.length > 80 ||
    parentId !== actualParentId ||
    !Number.isSafeInteger(toIndex) ||
    toIndex < 0
  ) return false;
  return capturePocketStarlingOwnerWorkingOperations(target, [{
    type: "insert",
    input: {
      nodeId: payloadOperation.input.nodeId,
      parentId,
      toIndex,
      payload: payloadOperation.input.payload,
    },
  }]);
}

function capturePocketStarlingNodeDelete(sequence, nodeId, fromIndex) {
  const target = currentPocketStarlingOperationSequence(sequence);
  if (
    !target ||
    typeof nodeId !== "string" ||
    !nodeId ||
    nodeId.length > 80 ||
    !Number.isSafeInteger(fromIndex) ||
    fromIndex < 0
  ) return false;
  const captured = capturePocketStarlingOwnerWorkingOperations(target, [{
    type: "delete",
    input: { nodeId, fromIndex },
  }]);
  if (captured) pocketStarlingAcceptedDeleteContinuities.set(target, Object.freeze({
    nodeId, fromIndex, operationSequence: target,
  }));
  return captured;
}

function currentPocketStarlingAcceptedDeleteContinuity(preparation) {
  if (!preparation || !Number.isSafeInteger(preparation.ceiling) || preparation.ceiling < 1
      || !Array.isArray(preparation.operations)) return null;
  const matches = [];
  for (const continuity of pocketStarlingAcceptedDeleteContinuities.values()) {
    if (continuity.operationSequence > preparation.ceiling) continue;
    if (preparation.operations.some((operation) => operation?.type === "delete"
        && operation.input?.nodeId === continuity.nodeId
        && operation.input?.fromIndex === continuity.fromIndex)) matches.push(continuity);
  }
  return matches.length === 1 ? { nodeId: matches[0].nodeId,
    operationSequence: matches[0].operationSequence } : null;
}

function capturePocketStarlingNodeDeletes(sequence, deletes) {
  try {
    const target = currentPocketStarlingOperationSequence(sequence);
    if (!target || !Array.isArray(deletes) || deletes.length === 0) return false;
    const nodeIds = new Set();
    const operations = [];
    for (const entry of deletes) {
      const nodeId = entry?.nodeId;
      const fromIndex = entry?.fromIndex;
      if (
        !entry ||
        typeof entry !== "object" ||
        Array.isArray(entry) ||
        typeof nodeId !== "string" ||
        !nodeId ||
        nodeId.length > 80 ||
        nodeIds.has(nodeId) ||
        !Number.isSafeInteger(fromIndex) ||
        fromIndex < 0
      ) return false;
      nodeIds.add(nodeId);
      operations.push({ type: "delete", input: { nodeId, fromIndex } });
    }
    return capturePocketStarlingOwnerWorkingOperations(target, operations);
  } catch {
    return false;
  }
}

function currentPocketDirectCreationOperation(nodeId) {
  if (typeof nodeId !== "string" || !nodeId || !Array.isArray(state.ops)) return null;
  return state.ops.find((operation) => (
    operation?.id === nodeId
    && (operation.type === "add_below" || operation.type === "add_path")
  )) || null;
}

function bindP153InsertUndoWitness(snapshot, nodeId, operationSequence, forwardSemanticCaptured) {
  const sequence = validPocketOperationSequence(operationSequence);
  if (
    !snapshot ||
    snapshot.kind !== "add" ||
    typeof nodeId !== "string" ||
    !nodeId ||
    nodeId.length > 80 ||
    !sequence
  ) return false;
  Object.defineProperty(snapshot, "p153InsertUndoWitness", {
    value: { nodeId, operationSequence: sequence, forwardSemanticCaptured: forwardSemanticCaptured === true },
    enumerable: false,
    configurable: true,
    writable: true,
  });
  return true;
}

function bindP155DeleteUndoWitness(snapshot, nodeId, operationSequence, forwardSemanticCaptured) {
  const sequence = validPocketOperationSequence(operationSequence);
  if (
    !snapshot ||
    snapshot.kind !== "delete" ||
    typeof nodeId !== "string" ||
    !nodeId ||
    nodeId.length > 80 ||
    !sequence
  ) return false;
  Object.defineProperty(snapshot, "p155DeleteUndoWitness", {
    value: { nodeId, operationSequence: sequence, forwardSemanticCaptured: forwardSemanticCaptured === true },
    enumerable: false,
    configurable: true,
    writable: true,
  });
  return true;
}

function discardPocketStarlingOwnerWorkingOperations(sequence) {
  const target = validPocketOperationSequence(sequence);
  const journal = pocketStarlingOwnerWorkingSetJournal;
  if (!target || !journal || typeof journal.discardUncovered !== "function") return false;
  try {
    const discarded = journal.discardUncovered(
      target,
      validPocketOperationSequence(state.activeSaveOperationCeiling)
    ) === true;
    if (discarded) pocketStarlingAcceptedDeleteContinuities.delete(target);
    return discarded;
  } catch {
    return false;
  }
}

function freezePocketStarlingOwnerWorkingSetThrough(sequence) {
  const journal = pocketStarlingOwnerWorkingSetJournal;
  if (!journal || typeof journal.freezeThrough !== "function") return null;
  try {
    return journal.freezeThrough(sequence);
  } catch {
    return null;
  }
}

function resetPocketStarlingOwnerWorkingSetJournal() {
  const previous = pocketStarlingOwnerWorkingSetJournal;
  pocketStarlingOwnerWorkingSetJournal = null;
  pocketStarlingAcceptedDeleteContinuities.clear();
  try {
    if (previous && typeof previous.invalidate === "function") previous.invalidate();
  } catch {}
  try {
    const factory = window.PocketStarlingOwnerWorkingSetShadow?.createJournal;
    if (typeof factory !== "function") return false;
    const fresh = factory();
    if (!fresh || typeof fresh.capture !== "function" || typeof fresh.freezeThrough !== "function"
        || typeof fresh.retainAfter !== "function" || typeof fresh.discardUncovered !== "function"
        || typeof fresh.invalidate !== "function") return false;
    pocketStarlingOwnerWorkingSetJournal = fresh;
    return true;
  } catch {
    return false;
  }
}

function persistedPocketOperationHighWater() {
  try {
    return validPocketOperationSequence(localStorage.getItem(DEVICE_CHANGE_SEQUENCE_KEY));
  } catch {
    return 0;
  }
}

function rememberPocketOperationHighWater(value) {
  const sequence = validPocketOperationSequence(value);
  if (!sequence) return;
  state.operationHighWater = Math.max(
    validPocketOperationSequence(state.operationHighWater),
    sequence
  );
  try {
    localStorage.setItem(DEVICE_CHANGE_SEQUENCE_KEY, String(state.operationHighWater));
  } catch {}
}

function allocatePocketOperationSequence() {
  const current = Math.max(
    validPocketOperationSequence(state.operationHighWater),
    persistedPocketOperationHighWater()
  );
  const next = current < Number.MAX_SAFE_INTEGER ? current + 1 : 1;
  rememberPocketOperationHighWater(next);
  return next;
}

function normalisePocketOperations(rawOperations, storedHighWater = 0) {
  const source = Array.isArray(rawOperations) ? rawOperations : [];
  const cloned = source.map((operation) => {
    const value = clonePocketOperationValue(operation);
    return value && typeof value === "object" && !Array.isArray(value)
      ? value
      : { type: "change" };
  });
  let previous = 0;
  const validInOrder = cloned.every((operation) => {
    const sequence = validPocketOperationSequence(operation.seq);
    const valid = sequence > previous;
    previous = sequence;
    return valid;
  });

  if (validInOrder) {
    for (const operation of cloned) {
      operation.seq = validPocketOperationSequence(operation.seq);
    }
    const highest = cloned.reduce((max, operation) => {
      return Math.max(max, validPocketOperationSequence(operation.seq));
    }, validPocketOperationSequence(storedHighWater));
    rememberPocketOperationHighWater(highest);
    return { operations: cloned, highestSequence: highest };
  }

  let highest = Math.max(
    validPocketOperationSequence(state.operationHighWater),
    persistedPocketOperationHighWater(),
    validPocketOperationSequence(storedHighWater)
  );
  for (const operation of cloned) {
    highest = highest < Number.MAX_SAFE_INTEGER ? highest + 1 : 1;
    operation.seq = highest;
  }
  rememberPocketOperationHighWater(highest);
  return { operations: cloned, highestSequence: highest };
}

function capturePocketOperationDocument() {
  const owner = window.PocketDeviceChanges;
  if (!owner || typeof owner.coerceDocument !== "function") return null;
  const result = owner.coerceDocument({
    nodes: state.nodes,
    tombstones: state.tombstones,
    rootExtras: state.rootExtras,
    dataExtras: state.dataExtras,
  });
  if (!result || !result.ok) return null;
  const cloned = clonePocketOperationValue(result.document);
  return cloned && typeof cloned === "object" ? cloned : null;
}

function resetPocketOperationAnchor(input = null) {
  if (input) {
    const owner = window.PocketDeviceChanges;
    const result = owner && typeof owner.coerceDocument === "function"
      ? owner.coerceDocument(input)
      : null;
    state.operationDocumentAnchor = result && result.ok
      ? clonePocketOperationValue(result.document)
      : capturePocketOperationDocument();
  } else {
    state.operationDocumentAnchor = capturePocketOperationDocument();
  }
  return !!state.operationDocumentAnchor;
}

function adoptPocketOperations(rawOperations, storedHighWater = 0, options = {}) {
  const prepared = normalisePocketOperations(rawOperations, storedHighWater);
  state.ops = prepared.operations;
  if (options.resetAnchor !== false) resetPocketOperationAnchor(options.anchor || null);
  resetPocketStarlingOwnerWorkingSetJournal();
  return prepared;
}

function getPocketHighestOperationSequence() {
  const prepared = normalisePocketOperations(
    state.ops,
    validPocketOperationSequence(state.operationHighWater)
  );
  state.ops = prepared.operations;
  return state.ops.reduce((max, operation) => {
    return Math.max(max, validPocketOperationSequence(operation.seq));
  }, 0);
}

function retainPocketOperationsAfterSequence(sequence) {
  const boundary = validPocketOperationSequence(sequence);
  const prepared = normalisePocketOperations(
    state.ops,
    validPocketOperationSequence(state.operationHighWater)
  );
  state.ops = prepared.operations.filter((operation) => {
    return validPocketOperationSequence(operation.seq) > boundary;
  });
  resetPocketOperationAnchor();
  if (boundary > 0) {
    try {
      if (pocketStarlingOwnerWorkingSetJournal && typeof pocketStarlingOwnerWorkingSetJournal.retainAfter === "function") {
        pocketStarlingOwnerWorkingSetJournal.retainAfter(boundary);
      }
    } catch {}
    retirePocketStarlingAcceptedDeleteContinuitiesThrough(boundary);
  }
  return state.ops.length;
}

function discardPocketOperationSequence(sequence) {
  const target = validPocketOperationSequence(sequence);
  if (!target || target <= validPocketOperationSequence(state.activeSaveOperationCeiling)) return false;
  const before = Array.isArray(state.ops) ? state.ops.length : 0;
  state.ops = (Array.isArray(state.ops) ? state.ops : []).filter((operation) => {
    return validPocketOperationSequence(operation.seq) !== target;
  });
  if (state.ops.length === before) return false;
  resetPocketOperationAnchor();
  discardPocketStarlingOwnerWorkingOperations(target);
  return true;
}

resetPocketStarlingOwnerWorkingSetJournal();

function capturePocketDeviceChangeSet(
  capturedAt = nowIso(),
  sourceInfo = state.source,
  baselineValue = null,
  rawOperations = state.ops
) {
  const prepared = normalisePocketOperations(
    rawOperations,
    validPocketOperationSequence(state.operationHighWater)
  );
  if (rawOperations === state.ops) state.ops = prepared.operations;
  const baseline = baselineValue && typeof baselineValue === "object"
    ? baselineValue
    : (typeof currentPocketSafetyBaseline === "function" ? currentPocketSafetyBaseline() : null);
  const records = [];
  for (const operation of prepared.operations) {
    const descriptions = Array.isArray(operation.changes)
      ? operation.changes
      : (operation.change && typeof operation.change === "object" ? [operation.change] : []);
    for (const description of descriptions) {
      const cloned = clonePocketOperationValue(description);
      if (!cloned || typeof cloned !== "object" || Array.isArray(cloned)) continue;
      records.push({
        ...cloned,
        sequence: validPocketOperationSequence(operation.seq),
        at: cleanText(operation.at, 40),
        operationType: cleanText(operation.type, 80),
      });
    }
  }
  const highestSequence = prepared.operations.reduce((max, operation) => {
    return Math.max(max, validPocketOperationSequence(operation.seq));
  }, 0);
  return {
    schema: "pocket.deviceChanges.v1",
    baseFingerprint: cleanText(baseline?.fingerprint, 120),
    baseSource: clonePocketOperationValue(baseline?.source || {}) || {},
    capturedAt: cleanText(capturedAt, 40),
    sourceFileName: cleanText(sourceInfo?.fileName, 120),
    records,
    highestSequence,
  };
}

function recordOp(op) {
  const supplied = clonePocketOperationValue(op);
  const entry = supplied && typeof supplied === "object" && !Array.isArray(supplied)
    ? supplied
    : { type: "change" };
  delete entry.seq;
  delete entry.at;
  const before = state.operationDocumentAnchor
    ? clonePocketOperationValue(state.operationDocumentAnchor)
    : clonePocketOperationValue(state.documentBaseline?.payload || null);
  const after = capturePocketOperationDocument();
  if (!entry.change && !Array.isArray(entry.changes) && before && after) {
    const owner = window.PocketDeviceChanges;
    const described = owner && typeof owner.describeDocumentTransition === "function"
      ? owner.describeDocumentTransition(before, after, { operationType: entry.type })
      : null;
    if (described && described.ok && described.records.length > 0) {
      entry.changes = clonePocketOperationValue(described.records) || [];
    }
  }
  entry.seq = allocatePocketOperationSequence();
  entry.at = nowIso();
  state.ops.push(entry);
  state.operationDocumentAnchor = after;
  saveLocalSafetySnapshot(entry.type || "change");
  return entry;
}

// Commit one preflighted Paper group to the existing operation journal before
// exposing any working mutation. No individual Tree move/undo side effects.
function recordPaperSemanticBatch(nextNodes, operations) {
  if (!Array.isArray(state.ops) || state.ops.length || state.activeSaveOperationCeiling
      || !Array.isArray(nextNodes) || nextNodes.length !== state.nodes.length
      || !Array.isArray(operations) || !operations.length || operations.length > 128
      || !operations.every(op=>op.type === operations[0].type
        && ["paper-subordinate","paper-connect"].includes(op.type))) return null;
  const owner = window.PocketDeviceChanges;
  if (typeof owner?.coerceDocument !== "function" || typeof owner?.describeDocumentTransition !== "function") return null;
  const before = capturePocketOperationDocument();
  const next = owner.coerceDocument({nodes:nextNodes,tombstones:state.tombstones,
    rootExtras:state.rootExtras,dataExtras:state.dataExtras});
  if (!before || !next?.ok) return null;
  const type = operations[0].type;
  const described = owner.describeDocumentTransition(before,next.document,{operationType:type});
  if (!described?.ok || !described.records?.length) return null;
  const changes = clonePocketOperationValue(described.records);
  const after = clonePocketOperationValue(next.document);
  if (!changes || !after) return null;
  const seq = allocatePocketOperationSequence();
  const entry = {type,ids:operations.map(op=>op.input.nodeId),changes,seq,at:nowIso()};
  if (!capturePocketStarlingOwnerWorkingOperations(seq,operations)) return null;
  state.nodes = nextNodes;
  state.ops.push(entry);
  state.operationDocumentAnchor = after;
  // The existing safety copy is not an accepted Save receipt.
  try { saveLocalSafetySnapshot(type); } catch (_error) {}
  return entry;
}

function getPocketUnsavedOperationCount() {
  return Array.isArray(state.ops) ? state.ops.length : 0;
}

function cloneForUndo(value) {
  try {
    if (typeof structuredClone === "function") return structuredClone(value);
  } catch {}
  return JSON.parse(JSON.stringify(value));
}

function createTreeUndoSnapshot(kind = "") {
  return {
    kind: cleanText(kind, 40),
    nodes: cloneForUndo(state.nodes),
    tombstones: cloneForUndo(state.tombstones),
    selectedId: cleanText(state.selectedId, 80),
    focusRootId: cleanText(state.focusRootId, 80),
    collapsed: Array.from(state.collapsed),
  };
}

function captureNewInlineProvisionalContinuity() {
  return {
    tree: createTreeUndoSnapshot("provisional-new"),
    captureRhythm: cloneForUndo(state.captureRhythm || {
      parentId: "",
      lastAddedId: "",
      expiresAt: 0,
    }),
    operationHighWater: Number(state.operationHighWater) || 0,
    operationSequences: (Array.isArray(state.ops) ? state.ops : [])
      .map((operation) => validPocketOperationSequence(operation?.seq)),
    lastMoveUndoSnapshot,
    lastEditUndoSnapshot,
    lastDeleteUndoSnapshot,
    lastTreeUndoKind,
  };
}

function newInlineProvisionalOperationContinuityIsCurrent(continuity) {
  if (!continuity || !Array.isArray(continuity.operationSequences)) return false;
  if ((Number(state.operationHighWater) || 0) !== continuity.operationHighWater) return false;
  const currentSequences = (Array.isArray(state.ops) ? state.ops : [])
    .map((operation) => validPocketOperationSequence(operation?.seq));
  if (currentSequences.length !== continuity.operationSequences.length) return false;
  return currentSequences.every((sequence, index) => sequence === continuity.operationSequences[index]);
}

function discardNewInlineProvisional(nodeId, options = {}) {
  const id = cleanText(nodeId, 80);
  const edit = state.inlineEdit || {};
  if (!id || edit.id !== id || edit.isNew !== true) {
    return { ok: false, active: !!edit.id, reason: "not-active-new-provisional" };
  }
  const continuity = edit.provisionalContinuity;
  const snapshot = continuity?.tree;
  const node = nodeMap().get(id) || null;
  if (!snapshot || !Array.isArray(snapshot.nodes) || !node) {
    return { ok: false, active: true, reason: "provisional-continuity-missing" };
  }
  if (cleanText(node.label, 220)) {
    return { ok: false, active: true, reason: "provisional-not-blank" };
  }
  if (!newInlineProvisionalOperationContinuityIsCurrent(continuity)) {
    return { ok: false, active: true, reason: "provisional-operation-frontier-changed" };
  }
  if (typeof options.isCurrent === "function" && options.isCurrent() !== true) {
    return { ok: false, active: true, reason: "owner-switch-not-current" };
  }

  state.nodes = cloneForUndo(snapshot.nodes);
  state.tombstones = cloneForUndo(snapshot.tombstones || []);
  state.selectedId = cleanText(snapshot.selectedId, 80);
  state.focusRootId = cleanText(snapshot.focusRootId, 80);
  state.collapsed = new Set(Array.isArray(snapshot.collapsed) ? snapshot.collapsed : []);
  state.captureRhythm = cloneForUndo(continuity.captureRhythm || {
    parentId: "",
    lastAddedId: "",
    expiresAt: 0,
  });
  lastMoveUndoSnapshot = continuity.lastMoveUndoSnapshot || null;
  lastEditUndoSnapshot = continuity.lastEditUndoSnapshot || null;
  lastDeleteUndoSnapshot = continuity.lastDeleteUndoSnapshot || null;
  lastTreeUndoKind = cleanText(continuity.lastTreeUndoKind, 20);
  clearInlineEditState();
  refreshMeta();
  renderTree();
  persistPipSnapshot();
  refocusTreeNavigation(state.selectedId);
  if (options.statusText) setStatus(options.statusText, options.statusKind || "warn");
  return { ok: true, active: false, discarded: true, committed: false, id };
}

function restoreTreeUndoSnapshot(snapshot, acceptedRestoreOperation = null) {
  if (typeof requirePocketFileForChanges === "function" && !requirePocketFileForChanges()) return false;
  if (!snapshot || !Array.isArray(snapshot.nodes)) return false;
  const insertUndoWitness = snapshot.kind === "add" ? snapshot.p153InsertUndoWitness : null;
  const validInsertUndoWitness = insertUndoWitness
    && typeof insertUndoWitness === "object"
    && typeof insertUndoWitness.nodeId === "string"
    && insertUndoWitness.nodeId
    && insertUndoWitness.nodeId.length <= 80
    && validPocketOperationSequence(insertUndoWitness.operationSequence) === insertUndoWitness.operationSequence
    && insertUndoWitness.forwardSemanticCaptured === true;
  const insertUndoEligible = validInsertUndoWitness
    && validPocketOperationSequence(state.operationHighWater) === insertUndoWitness.operationSequence
    && nodeMap().has(insertUndoWitness.nodeId);
  const deleteUndoWitness = snapshot.kind === "delete" ? snapshot.p155DeleteUndoWitness : null;
  const validDeleteUndoWitness = deleteUndoWitness
    && typeof deleteUndoWitness === "object"
    && typeof deleteUndoWitness.nodeId === "string"
    && deleteUndoWitness.nodeId
    && deleteUndoWitness.nodeId.length <= 80
    && validPocketOperationSequence(deleteUndoWitness.operationSequence) === deleteUndoWitness.operationSequence
    && deleteUndoWitness.forwardSemanticCaptured === true;
  const deleteUndoEligible = acceptedRestoreOperation === null && validDeleteUndoWitness
    && validPocketOperationSequence(state.operationHighWater) === deleteUndoWitness.operationSequence
    && !nodeMap().has(deleteUndoWitness.nodeId);
  const moveUndoWitness = snapshot.p151MoveUndoWitness;
  const validMoveUndoWitness = moveUndoWitness
    && typeof moveUndoWitness === "object"
    && typeof moveUndoWitness.nodeId === "string"
    && moveUndoWitness.nodeId
    && moveUndoWitness.nodeId.length <= 80
    && typeof moveUndoWitness.parentId === "string"
    && moveUndoWitness.parentId
    && moveUndoWitness.parentId.length <= 80
    && Number.isSafeInteger(moveUndoWitness.index)
    && moveUndoWitness.index >= 0
    && validPocketOperationSequence(moveUndoWitness.operationSequence) === moveUndoWitness.operationSequence
    && moveUndoWitness.forwardSemanticCaptured === true;
  let currentMovePlacement = null;
  const moveUndoEligible = validMoveUndoWitness
    && validPocketOperationSequence(state.operationHighWater) === moveUndoWitness.operationSequence;
  if (moveUndoEligible && typeof sortNodesForParent === "function") {
    const currentNode = nodeMap().get(moveUndoWitness.nodeId) || null;
    const currentParentId = currentNode?.parentId || "root";
    const currentIndex = currentNode
      ? sortNodesForParent(currentParentId).findIndex((node) => node.id === currentNode.id)
      : -1;
    if (currentIndex >= 0) currentMovePlacement = { nodeId: currentNode.id, parentId: currentParentId, index: currentIndex };
  }
  state.nodes = cloneForUndo(snapshot.nodes);
  state.tombstones = Array.isArray(snapshot.tombstones) ? cloneForUndo(snapshot.tombstones) : [];
  state.selectedId = cleanText(snapshot.selectedId, 80);
  state.focusRootId = cleanText(snapshot.focusRootId, 80);
  state.collapsed = new Set(Array.isArray(snapshot.collapsed) ? snapshot.collapsed : []);
  clearInlineEditState();
  state.moveMode = false;
  const undoOperation = recordOp({ type: `undo_${cleanText(snapshot.kind, 40) || "tree_change"}` });
  if (snapshot.kind === "rename") {
    const restoredNode = nodeMap().get(state.selectedId) || null;
    capturePocketStarlingNodePayload(undoOperation?.seq, restoredNode);
  }
  if (insertUndoEligible) {
    discardPocketStarlingOwnerWorkingOperations(insertUndoWitness.operationSequence);
  }
  if (deleteUndoEligible) {
    discardPocketStarlingOwnerWorkingOperations(deleteUndoWitness.operationSequence);
  }
  if (acceptedRestoreOperation !== null) {
    capturePocketStarlingOwnerWorkingOperations(undoOperation?.seq, [acceptedRestoreOperation]);
  }
  if (currentMovePlacement && moveUndoEligible && typeof sortNodesForParent === "function") {
    const restoredNode = nodeMap().get(moveUndoWitness.nodeId) || null;
    const restoredParentId = restoredNode?.parentId || "root";
    const restoredIndex = restoredNode
      ? sortNodesForParent(restoredParentId).findIndex((node) => node.id === restoredNode.id)
      : -1;
    if (restoredNode && restoredParentId === moveUndoWitness.parentId && restoredIndex === moveUndoWitness.index) {
      const structuralOperation = currentMovePlacement.parentId === moveUndoWitness.parentId
        ? {
          type: "reorder",
          input: {
            nodeId: restoredNode.id,
            fromIndex: currentMovePlacement.index,
            toIndex: moveUndoWitness.index + (currentMovePlacement.index < moveUndoWitness.index ? 1 : 0),
          },
        }
        : { type: "move", input: { nodeId: restoredNode.id, fromIndex: currentMovePlacement.index, newParentId: moveUndoWitness.parentId, toIndex: moveUndoWitness.index } };
      capturePocketStarlingStructure(undoOperation?.seq, structuralOperation);
    }
  }
  refreshMeta();
  renderTree();
  persistPipSnapshot();
  refocusTreeNavigation(state.selectedId);
  return true;
}

function undoLastDeleteAction() {
  if (!lastDeleteUndoSnapshot) {
    setStatus("Nothing to undo.", "warn");
    return;
  }
  const snapshot = lastDeleteUndoSnapshot;
  const witness = snapshot.p155DeleteUndoWitness;
  const settled = witness && validPocketOperationSequence(witness.operationSequence)
    && !state.ops.some((operation) => validPocketOperationSequence(operation?.seq) === witness.operationSequence);
  if (settled) {
    const original = Array.isArray(snapshot.nodes) ? snapshot.nodes.find((node) => node?.id === witness.nodeId) : null;
    const parentId = original?.parentId || "root";
    const oldSiblings = Array.isArray(snapshot.nodes) ? snapshot.nodes.filter((node) => (node?.parentId || "root") === parentId) : [];
    const toIndex = oldSiblings.findIndex((node) => node?.id === witness.nodeId);
    const currentSiblings = typeof sortNodesForParent === "function" ? sortNodesForParent(parentId) : [];
    const request = window.PocketSyncActiveIntegration?.admitAcceptedDeleteRestore;
    if (!original || toIndex < 0 || !Array.isArray(currentSiblings) || toIndex > currentSiblings.length
        || typeof request !== "function") {
      setStatus("Saved Delete undo needs current Starling proof.", "warn");
      return Promise.resolve(false);
    }
    setStatus("Checking saved Delete against current Starling Head…", "warn");
    return Promise.resolve(request({ nodeId: witness.nodeId, operationSequence: witness.operationSequence,
      newParentId: parentId, toIndex })).then((admitted) => {
      if (!admitted?.ok || lastDeleteUndoSnapshot !== snapshot
          || validPocketOperationSequence(state.operationHighWater) !== witness.operationSequence) {
        setStatus("Saved Delete undo needs attention.", "warn");
        return false;
      }
      const restored = restoreTreeUndoSnapshot(snapshot, admitted.operation);
      if (!restored) { setStatus("Undo unavailable.", "warn"); return false; }
      lastDeleteUndoSnapshot = null;
      lastTreeUndoKind = lastMoveUndoSnapshot ? "move" : "";
      setStatus("Restored locally. Save to settle it.", "ok");
      return true;
    }).catch(() => { setStatus("Saved Delete undo needs attention.", "warn"); return false; });
  }
  const restored = restoreTreeUndoSnapshot(snapshot);
  if (!restored) {
    setStatus("Undo unavailable.", "warn");
    return;
  }
  lastDeleteUndoSnapshot = null;
  lastTreeUndoKind = lastMoveUndoSnapshot ? "move" : "";
  setStatus("Back where it was.", "ok");
}

function undoLastMoveAction() {
  if (!lastMoveUndoSnapshot) {
    setStatus("Nothing to undo.", "warn");
    return;
  }
  const restored = restoreTreeUndoSnapshot(lastMoveUndoSnapshot);
  if (!restored) {
    setStatus("Undo unavailable.", "warn");
    return;
  }
  lastMoveUndoSnapshot = null;
  lastTreeUndoKind = lastEditUndoSnapshot ? "edit" : (lastDeleteUndoSnapshot ? "delete" : "");
  setStatus("Back where it was.", "ok");
}

function undoLastEditAction() {
  if (!lastEditUndoSnapshot) {
    setStatus("Nothing to undo.", "warn");
    return;
  }
  const restored = restoreTreeUndoSnapshot(lastEditUndoSnapshot);
  if (!restored) {
    setStatus("Undo unavailable.", "warn");
    return;
  }
  lastEditUndoSnapshot = null;
  lastTreeUndoKind = lastMoveUndoSnapshot ? "move" : (lastDeleteUndoSnapshot ? "delete" : "");
  setStatus("Back where it was.", "ok");
}

function undoMostRecentTreeMutation() {
  if (lastTreeUndoKind === "edit" && lastEditUndoSnapshot) {
    undoLastEditAction();
    return true;
  }
  if (lastTreeUndoKind === "delete" && lastDeleteUndoSnapshot) {
    undoLastDeleteAction();
    return true;
  }
  if (lastTreeUndoKind === "move" && lastMoveUndoSnapshot) {
    undoLastMoveAction();
    return true;
  }
  if (lastEditUndoSnapshot) {
    undoLastEditAction();
    return true;
  }
  if (lastMoveUndoSnapshot) {
    undoLastMoveAction();
    return true;
  }
  if (lastDeleteUndoSnapshot) {
    undoLastDeleteAction();
    return true;
  }
  setStatus("Nothing to undo.", "warn");
  return false;
}

function compactTopStatus(text, kind = "") {
  let msg = cleanText(text, 260);
  if (!msg) return "";

  const nextIdx = msg.toLowerCase().indexOf(" next:");
  if (nextIdx > 0) msg = msg.slice(0, nextIdx).trim();
  msg = msg.replace(/\s+/g, " ").trim();

  if (!kind && msg.length > 74) {
    msg = `${msg.slice(0, 71).trimEnd()}...`;
  } else if (kind && msg.length > 86) {
    msg = `${msg.slice(0, 83).trimEnd()}...`;
  }
  return msg;
}

function clearStatusActionButtons() {
  if (!el.titleToast || typeof el.titleToast.querySelectorAll !== "function") return;
  for (const button of el.titleToast.querySelectorAll("[data-pocket-status-action]")) {
    button.__pocketStatusAction = null;
    button.disabled = true;
  }
}

function finishStatusProjection(projectionToken, reason = "dismissed", hide = true) {
  if (!projectionToken || projectionToken !== statusProjectionToken) return false;
  const onDismiss = statusProjectionDismissHandler;
  statusProjectionToken = null;
  statusProjectionDismissHandler = null;
  statusActionHandler = null;
  clearStatusActionButtons();
  if (el.titleToast) {
    el.titleToast.removeAttribute("tabindex");
    el.titleToast.removeAttribute("role");
    if (hide) el.titleToast.classList.remove("show");
  }
  if (typeof onDismiss === "function") {
    try {
      onDismiss({ token: projectionToken, reason });
    } catch (err) {
      console.error("[pocket-lite] status dismissal callback failed:", err);
    }
  }
  return true;
}

function setStatus(text, kind = "", options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const action = opts.action && typeof opts.action === "object" ? opts.action : null;
  const actionLabel = cleanText(action && action.label, 20);
  const actionHandler = typeof (action && action.onClick) === "function" ? action.onClick : null;
  const actions = Array.isArray(opts.actions)
    ? opts.actions.slice(0, 2).map((candidate) => {
      const label = cleanText(candidate && candidate.label, 24);
      const handler = typeof (candidate && candidate.onClick) === "function" ? candidate.onClick : null;
      return label && handler ? { label, handler } : null;
    }).filter(Boolean)
    : [];
  const onDismiss = typeof opts.onDismiss === "function" ? opts.onDismiss : null;

  if (titleToastTimer) {
    clearTimeout(titleToastTimer);
    titleToastTimer = null;
  }
  const previousProjectionToken = statusProjectionToken;
  if (previousProjectionToken) {
    finishStatusProjection(previousProjectionToken, text ? "replaced" : "cleared", false);
  }

  if (!el.titleToast) return null;
  if (!text) {
    el.titleToast.textContent = "";
    el.titleToast.className = "topStatusToast";
    el.titleToast.removeAttribute("tabindex");
    el.titleToast.removeAttribute("role");
    return null;
  }

  const projectionToken = {};
  statusProjectionToken = projectionToken;
  statusProjectionDismissHandler = onDismiss;
  statusActionHandler = actions.length === 0 && actionLabel && actionHandler ? actionHandler : null;

  const compact = compactTopStatus(text, kind);
  const canRenderActions = actions.length > 0
    && typeof document !== "undefined"
    && typeof document.createElement === "function"
    && typeof el.titleToast.replaceChildren === "function"
    && typeof el.titleToast.appendChild === "function";
  if (canRenderActions) {
    const message = document.createElement("span");
    message.className = "topStatusMessage";
    message.textContent = compact;
    const actionWrap = document.createElement("span");
    actionWrap.className = "topStatusActions";
    for (const candidate of actions) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "topStatusAction";
      button.textContent = candidate.label;
      button.setAttribute("data-pocket-status-action", "true");
      button.__pocketStatusAction = candidate.handler;
      actionWrap.appendChild(button);
    }
    el.titleToast.replaceChildren(message, actionWrap);
    el.titleToast.className = `topStatusToast${kind ? ` ${kind}` : ""} actions show`;
    el.titleToast.removeAttribute("tabindex");
    el.titleToast.removeAttribute("role");
  } else {
    el.titleToast.textContent = statusActionHandler ? `${compact} · ${actionLabel}` : compact;
    el.titleToast.className = `topStatusToast${kind ? ` ${kind}` : ""}${statusActionHandler ? " action" : ""} show`;
    if (statusActionHandler) {
      el.titleToast.setAttribute("tabindex", "0");
      el.titleToast.setAttribute("role", "button");
    } else {
      el.titleToast.removeAttribute("tabindex");
      el.titleToast.removeAttribute("role");
    }
  }
  const requestedMs = Number(opts.durationMs);
  const defaultMs = kind === "warn" ? 4200 : 3200;
  const actionMinMs = (statusActionHandler || actions.length > 0) ? 7000 : defaultMs;
  const hideAfterMs = Number.isFinite(requestedMs) && requestedMs > 0
    ? Math.max(actionMinMs, requestedMs)
    : actionMinMs;
  titleToastTimer = window.setTimeout(() => {
    if (projectionToken !== statusProjectionToken) return;
    titleToastTimer = null;
    finishStatusProjection(projectionToken, "expired", true);
  }, hideAfterMs);
  return projectionToken;
}

function formatSaveClockLabel(date = new Date()) {
  try {
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).toLowerCase();
  } catch {
    const hours = String(date.getHours()).padStart(2, "0");
    const mins = String(date.getMinutes()).padStart(2, "0");
    return `${hours}:${mins}`;
  }
}

function markSavedNow(payload = null) {
  const meta = payload ? writeLastBackupMeta(payload) : readLastBackupMeta();
  lastSavedLabel = meta?.label || formatSaveClockLabel(new Date());
}

function markVaultSavedNow() {
  lastSavedLabel = formatSaveClockLabel(new Date());
  return lastSavedLabel;
}

function flashSaveChip(label = "saved") {
  if (!el.btnExportTree) return;
  if (saveChipTimer) {
    clearTimeout(saveChipTimer);
    saveChipTimer = null;
  }
  // Re-establish the current Save semantics before applying the short-lived
  // acknowledgement label. This keeps title, aria, disabled state and the
  // dirty/check classes event-driven rather than relying on a watchdog.
  refreshSaveState();
  const nextLabel = cleanText(label, 40) || "saved";
  el.btnExportTree.textContent = nextLabel;
  el.btnExportTree.classList.add("on");
  const timer = window.setTimeout(() => {
    if (saveChipTimer !== timer) return;
    el.btnExportTree.classList.remove("on");
    saveChipTimer = null;
    refreshMeta();
  }, 1200);
  saveChipTimer = timer;
}

function refreshSaveState() {
  const hasData = state.nodes.length > 0;
  const unsavedCount = Array.isArray(state.ops) ? state.ops.length : 0;
  const hasUnsavedDetails = typeof hasUnsavedDetailsEditorChanges === "function"
    && hasUnsavedDetailsEditorChanges();
  const hasUnsaved = unsavedCount > 0 || hasUnsavedDetails;
  const vaultActive = typeof isPocketVaultOwnerActive === "function"
    && isPocketVaultOwnerActive();
  const saveState = { hasData, unsavedCount, hasUnsavedDetails, hasUnsaved, vaultActive };
  if (hasUnsaved && saveChipTimer) {
    clearTimeout(saveChipTimer);
    saveChipTimer = null;
    if (el.btnExportTree) el.btnExportTree.classList.remove("on");
  }
  if (!el.btnExportTree) return saveState;

  const isSaving = !!state.saveInProgress;
  el.btnExportTree.disabled = isSaving || (!hasData && !hasUnsaved);
  el.btnExportTree.classList.remove("safetySafe", "safetyNeed", "safetyCheck");
  if (isSaving) {
    el.btnExportTree.textContent = "saving...";
    el.btnExportTree.title = vaultActive ? "Writing encrypted Vault" : "Writing pocket file";
  } else if (!saveChipTimer) {
    const backupMeta = readLastBackupMeta();
    const hasConflictRisk = !!(state.conflictGuard && state.conflictGuard.active);
    if (hasConflictRisk) {
      el.btnExportTree.textContent = "check";
      el.btnExportTree.classList.add("safetyCheck");
    } else if (hasUnsaved) {
      el.btnExportTree.textContent = "save*";
      el.btnExportTree.classList.add("safetyNeed");
    } else if (backupMeta) {
      el.btnExportTree.textContent = "save";
      el.btnExportTree.classList.add("safetySafe");
    } else {
      el.btnExportTree.textContent = "save";
    }
    el.btnExportTree.title = vaultActive
      ? "Save encrypted Vault"
      : (hasConflictRisk
      ? "This file looks older than a local/saved copy; save carefully"
      : (hasUnsavedDetails
      ? "Detail edit not saved yet"
      : (hasUnsaved
      ? `Local changes only; save ${unsavedCount} change${unsavedCount === 1 ? "" : "s"} to your pocket file`
      : (backupMeta ? `${backupProofLabel(backupMeta)} saved ${formatAgoLabel(backupMeta.exportedAt)}` : "Save a portable pocket copy"))));
    el.btnExportTree.setAttribute("aria-label", vaultActive ? "Save encrypted Vault" : "Save Pocket file");
  }
  return saveState;
}

function refreshMeta() {
  if (!state.selectedId) state.moveMode = false;
  const focusPath = state.focusRootId ? getPath(state.focusRootId) : "";
  const shellOpen = typeof canShowPocketTree === "function" && canShowPocketTree();
  document.body.classList.toggle("pocketShellOpen", shellOpen);
  document.body.classList.toggle("pocketShellClosed", !shellOpen);
  document.body.classList.toggle("focusedView", !!state.focusRootId);
  document.body.classList.toggle("moveModeActive", !!(state.moveMode && state.selectedId));
  if (el.focusPath) el.focusPath.textContent = focusPath ? `Focus: ${focusPath}` : "Focus: all";
  if (el.modePill instanceof HTMLElement) {
    const pillText = state.moveMode && state.selectedId
      ? "Move mode"
      : (state.focusRootId ? "Focused" : "");
    el.modePill.textContent = pillText;
    el.modePill.className = `modePill${pillText ? " show" : ""}${state.moveMode && state.selectedId ? " move" : (state.focusRootId ? " focus" : "")}`;
    el.modePill.title = pillText === "Move mode"
      ? "Use arrows to move. Esc exits."
      : (pillText === "Focused" ? "Esc returns to full pocket." : "");
  }
  const { hasData, unsavedCount, hasUnsavedDetails, hasUnsaved, vaultActive } = refreshSaveState();
  if (el.activeDocumentSource instanceof HTMLElement) {
    const vaultName = vaultActive
      ? cleanText(state.pocketFile?.displayName || state.source?.fileName, 120)
      : "";
    el.activeDocumentSource.textContent = vaultName ? `Encrypted Vault · ${vaultName}` : "";
    el.activeDocumentSource.hidden = !vaultName;
  }
  if (el.vaultRecoveryNotice instanceof HTMLElement) {
    el.vaultRecoveryNotice.hidden = !(vaultActive && hasUnsaved);
    if (vaultActive && hasUnsaved) {
      el.vaultRecoveryNotice.textContent = window.PocketVaultRecovery?.recoveryStatusText?.()
        || "Unsaved Vault changes are being encrypted for browser recovery.";
    }
  }
  const hasSelection = !!state.selectedId;
  const expandableIds = getExpandableIds();
  const anyCollapsed = expandableIds.some((id) => state.collapsed.has(id));
  if (el.btnUnfoldAll) {
    el.btnUnfoldAll.disabled = !hasData || expandableIds.length === 0;
    el.btnUnfoldAll.textContent = anyCollapsed ? "Unfold" : "Fold";
  }
  if (el.btnAddPrimary) el.btnAddPrimary.disabled = false;
  if (el.btnAddMobile) el.btnAddMobile.disabled = false;
  if (document.body && document.body.classList) {
    document.body.classList.toggle("moveModeActive", !!state.moveMode && !!state.selectedId);
  }
  if (!state.moveMode || !state.selectedId) {
    stopMovePadRepeat();
  }
  if (el.btnMovePrimary) {
    el.btnMovePrimary.disabled = !hasSelection;
    el.btnMovePrimary.classList.toggle("on", !!state.moveMode && !!state.selectedId);
  }
  if (el.btnRenamePrimary) el.btnRenamePrimary.disabled = !hasSelection;
  if (el.btnDeletePrimary) el.btnDeletePrimary.disabled = !hasSelection;
  if (el.btnOpenPrimary) el.btnOpenPrimary.disabled = !hasSelection;
  if (el.btnPip instanceof HTMLButtonElement) {
    el.btnPip.disabled = vaultActive;
    el.btnPip.title = vaultActive
      ? "Document PiP is not available for encrypted Vaults yet"
      : "Open pocket in a small pop-out window";
    el.btnPip.setAttribute("aria-label", vaultActive
      ? "Document PiP unavailable for encrypted Vault"
      : "Pop out pocket");
  }
  const movePadEnabled = !!state.moveMode && !!state.selectedId;
  if (el.btnMovePadUp) el.btnMovePadUp.disabled = !movePadEnabled;
  if (el.btnMovePadDown) el.btnMovePadDown.disabled = !movePadEnabled;
  if (el.btnMovePadLeft) el.btnMovePadLeft.disabled = !movePadEnabled;
  if (el.btnMovePadRight) el.btnMovePadRight.disabled = !movePadEnabled;
  notifyPipDirtyState();
}

function clearInlineEditState() {
  state.inlineEdit = {
    id: "",
    isNew: false,
    originalLabel: "",
    afterId: "",
    parentId: "",
    autoFocus: false,
  };
}

function clearCaptureRhythm() {
  state.captureRhythm = { parentId: "", lastAddedId: "", expiresAt: 0 };
}

function armCaptureRhythm(parentId, lastAddedId) {
  const safeParentId = cleanText(parentId, 80) || "root";
  const safeLastAddedId = cleanText(lastAddedId, 80);
  if (!safeLastAddedId) {
    clearCaptureRhythm();
    return;
  }
  state.captureRhythm = {
    parentId: safeParentId,
    lastAddedId: safeLastAddedId,
    expiresAt: Date.now() + 45000,
  };
}

function shouldContinueCaptureRhythm(selectedId) {
  const rhythm = state.captureRhythm || {};
  const safeSelectedId = cleanText(selectedId, 80);
  return !!safeSelectedId
    && cleanText(rhythm.lastAddedId, 80) === safeSelectedId
    && Number(rhythm.expiresAt || 0) > Date.now();
}

function beginInlineEdit(nodeId, options = {}) {
  const map = nodeMap();
  const node = map.get(nodeId);
  if (!node) return;
  state.selectedId = node.id;
  state.inlineEdit = {
    id: node.id,
    isNew: !!options.isNew,
    originalLabel: typeof options.originalLabel === "string" ? options.originalLabel : node.label,
    afterId: cleanText(options.afterId, 80),
    parentId: cleanText(options.parentId, 80) || (node.parentId || "root"),
    provisionalContinuity: options.isNew === true ? (options.provisionalContinuity || null) : null,
    autoFocus: true,
  };
  expandPathToNode(node.id);
  refreshMeta();
  renderTree();
  persistPipSnapshot();
}

function cancelInlineEdit(nodeId) {
  if (!state.inlineEdit.id || state.inlineEdit.id !== nodeId) return;
  const edit = { ...state.inlineEdit };
  if (edit.isNew) {
    const discarded = discardNewInlineProvisional(nodeId, {
      statusText: "New item cancelled.",
      statusKind: "warn",
    });
    if (!discarded.ok) {
      setStatus("Could not safely cancel the new item.", "warn");
    }
    return;
  }
  clearInlineEditState();
  refreshMeta();
  renderTree();
  persistPipSnapshot();
  refocusTreeNavigation(nodeId);
}

function vaultSwitchInlineCommitIsCurrent(options = {}) {
  if (!options.vaultDialogToken) return false;
  return !!(
    window.PocketVaultBrowserIo
    && typeof window.PocketVaultBrowserIo.allowsDialogSave === "function"
    && window.PocketVaultBrowserIo.allowsDialogSave(
      options.vaultDialogToken,
      options.sourceSession
    )
  );
}

function commitInlineEdit(nodeId, rawValue, options = {}) {
  const vaultSwitchCommit = !!options.vaultDialogToken;
  if (vaultSwitchCommit) {
    if (!vaultSwitchInlineCommitIsCurrent(options)) {
      return { ok: false, reason: "owner-switch-not-current" };
    }
  } else if (typeof requirePocketFileForChanges === "function" && !requirePocketFileForChanges()) {
    return { ok: false, reason: "changes-blocked" };
  }
  if (!state.inlineEdit.id || state.inlineEdit.id !== nodeId) {
    return { ok: false, reason: "inline-edit-not-current" };
  }
  const map = nodeMap();
  const node = map.get(nodeId);
  const edit = { ...state.inlineEdit };
  if (vaultSwitchCommit && !vaultSwitchInlineCommitIsCurrent(options)) {
    return { ok: false, reason: "owner-switch-not-current" };
  }
  if (!node) {
    clearInlineEditState();
    refreshMeta();
    renderTree();
    persistPipSnapshot();
    refocusTreeNavigation();
    return { ok: false, reason: "missing-node" };
  }
  const next = cleanText(rawValue, 220);
  if (!next) {
    if (edit.isNew) {
      const discarded = discardNewInlineProvisional(nodeId, {
        isCurrent: vaultSwitchCommit
          ? () => vaultSwitchInlineCommitIsCurrent(options)
          : undefined,
        statusText: "Blank item removed.",
        statusKind: "warn",
      });
      return discarded.ok
        ? { ok: false, active: false, discarded: true, reason: "blank-title" }
        : { ok: false, active: true, reason: discarded.reason || "blank-title" };
    }
    clearInlineEditState();
    refreshMeta();
    renderTree();
    persistPipSnapshot();
    setStatus("Label cannot be blank.", "warn");
    refocusTreeNavigation(nodeId);
    return { ok: false, reason: "blank-title" };
  }
  clearInlineEditState();
  const prev = node.label;
  if (!edit.isNew && next !== prev) {
    lastEditUndoSnapshot = createTreeUndoSnapshot("rename");
    lastTreeUndoKind = "edit";
  }
  node.label = next;
  node.updatedAt = nowIso();
  if (edit.isNew) {
    const addOperation = recordOp({ type: "add_below", id: node.id, afterId: edit.afterId, parentId: edit.parentId, label: next });
    const parentId = node.parentId || "root";
    const finalIndex = typeof sortNodesForParent === "function"
      ? sortNodesForParent(parentId).findIndex((sibling) => sibling.id === node.id)
      : -1;
    const forwardSemanticCaptured = finalIndex >= 0
      && capturePocketStarlingNodeInsert(addOperation?.seq, node, parentId, finalIndex);
    bindP153InsertUndoWitness(lastEditUndoSnapshot, node.id, addOperation?.seq, forwardSemanticCaptured);
    armCaptureRhythm(edit.parentId || node.parentId || "root", node.id);
    setStatus(`Caught.`, "ok", {
      action: { label: "Undo", onClick: () => undoLastEditAction() },
      durationMs: 7600,
    });
  } else if (next !== prev) {
    const renameOperation = recordOp({ type: "rename", id: node.id, from: prev, to: next });
    capturePocketStarlingNodePayload(renameOperation?.seq, node);
    setStatus(`Renamed.`, "ok", {
      action: { label: "Undo", onClick: () => undoLastEditAction() },
      durationMs: 7600,
    });
  }
  refreshMeta();
  renderTree();
  persistPipSnapshot();
  refocusTreeNavigation(node.id);
  requestAnimationFrame(() => flashTouchedRow(node.id));
  return {
    ok: true,
    reason: "",
    kind: edit.isNew ? "add" : "rename",
    changed: edit.isNew || next !== prev,
    id: node.id,
    label: next,
  };
}

function inlineDraftInputBelongsToNode(input, nodeId) {
  if (!(input instanceof HTMLInputElement)) return false;
  const markedId = typeof input.getAttribute === "function"
    ? input.getAttribute("data-edit-id")
    : input.dataset?.editId;
  return String(markedId || "") === nodeId;
}

function validateCapturedInlineDraftValue(rawValue) {
  const value = String(rawValue ?? "");
  if (!cleanText(value, 220)) return { ok: false, reason: "blank-title" };
  if (cleanText(value, 221).length > 220) {
    return { ok: false, reason: "title-too-long" };
  }
  return { ok: true, value };
}

function captureActiveInlineEditForOwnerSwitch() {
  const rawEditId = String(state.inlineEdit?.id || "");
  if (!rawEditId) return { ok: true, active: false };
  const draft = typeof inspectActiveInlineTitleDraft === "function"
    ? inspectActiveInlineTitleDraft()
    : null;
  if (!draft?.active || draft.id !== rawEditId) {
    return { ok: false, active: true, id: rawEditId, reason: "stale-edit-id", input: draft?.input || null };
  }
  if (!draft.node) {
    return { ok: false, active: true, id: draft.id, reason: "missing-node", input: draft.input || null };
  }
  if (!inlineDraftInputBelongsToNode(draft.input, draft.id)) {
    return { ok: false, active: true, id: draft.id, reason: "missing-input", input: draft.input || null };
  }
  const isNew = draft.edit.isNew === true;
  const checked = validateCapturedInlineDraftValue(draft.value);
  const captured = {
    active: true,
    id: draft.id,
    isNew,
    originalLabel: String(draft.edit.originalLabel || ""),
    rawValue: checked.ok ? checked.value : String(draft.value ?? ""),
    storedLabel: String(draft.node.label || ""),
    operationHighWater: typeof getPocketHighestOperationSequence === "function"
      ? getPocketHighestOperationSequence()
      : Number(state.operationHighWater) || 0,
    editRef: state.inlineEdit,
    nodeRef: draft.node,
    input: draft.input,
  };
  if (!checked.ok) return { ...captured, ...checked };
  return { ...captured, ok: true };
}

function discardActiveNewInlineEditForOwnerSwitch(capturedDraft, options = {}) {
  const captured = capturedDraft || captureActiveInlineEditForOwnerSwitch();
  if (!captured || captured.active !== true || captured.isNew !== true || captured.reason !== "blank-title") {
    return { ok: false, active: captured?.active === true, reason: captured?.reason || "not-blank-new-provisional" };
  }
  const contextIsCurrent = typeof options.isCurrent === "function"
    ? options.isCurrent
    : () => true;
  if (!contextIsCurrent()) {
    return { ok: false, active: true, reason: "owner-switch-not-current", input: captured.input || null };
  }
  const draft = inspectActiveInlineTitleDraft();
  if (!draft.active
      || draft.id !== captured.id
      || state.inlineEdit !== captured.editRef
      || draft.node !== captured.nodeRef
      || draft.edit.isNew !== true
      || !inlineDraftInputBelongsToNode(draft.input, captured.id)
      || cleanText(draft.value, 220)) {
    return { ok: false, active: true, reason: "inline-edit-changed", input: draft.input || captured.input || null };
  }
  const discarded = discardNewInlineProvisional(captured.id, { isCurrent: contextIsCurrent });
  if (!discarded.ok) return discarded;
  return { ok: true, active: false, committed: false, discarded: true, id: captured.id };
}

function commitActiveInlineEditForOwnerSwitch(capturedDraft, options = {}) {
  const captured = capturedDraft || captureActiveInlineEditForOwnerSwitch();
  if (!captured?.ok) return captured || { ok: false, reason: "invalid-draft" };
  const contextIsCurrent = typeof options.isCurrent === "function"
    ? options.isCurrent
    : () => true;
  if (!contextIsCurrent()) {
    return { ok: false, active: captured.active === true, reason: "owner-switch-not-current", input: captured.input || null };
  }
  if (!captured.active) {
    return state.inlineEdit?.id
      ? { ok: false, active: true, reason: "inline-edit-changed" }
      : { ok: true, active: false, committed: false };
  }
  if (!state.inlineEdit?.id) {
    const committedNode = nodeMap().get(captured.id) || null;
    const expectedLabel = cleanText(captured.rawValue, 220);
    const expectedType = captured.isNew
      ? "add_below"
      : (expectedLabel !== captured.storedLabel ? "rename" : "");
    const operationRecorded = !expectedType || state.ops.some((operation) => (
      operation?.type === expectedType
      && operation?.id === captured.id
      && Number(operation?.seq) > (Number(captured.operationHighWater) || 0)
      && (
        expectedType !== "rename"
        || cleanText(operation?.to, 220) === expectedLabel
      )
    ));
    if (committedNode?.label === expectedLabel && operationRecorded) {
      return {
        ok: true,
        active: false,
        committed: true,
        kind: captured.isNew ? "add" : "rename",
        changed: !!expectedType,
      };
    }
  }
  const draft = inspectActiveInlineTitleDraft();
  if (!draft.active
      || draft.id !== captured.id
      || state.inlineEdit !== captured.editRef
      || draft.node !== captured.nodeRef
      || draft.edit.isNew !== captured.isNew
      || String(draft.edit.originalLabel || "") !== captured.originalLabel
      || !inlineDraftInputBelongsToNode(draft.input, captured.id)) {
    return { ok: false, active: true, reason: "inline-edit-changed", input: draft.input || captured.input || null };
  }
  if (draft.value !== captured.rawValue) {
    const inputWasRebuilt = draft.input !== captured.input;
    const rebuiltFromModel = cleanText(draft.value, 220) === cleanText(draft.node.label, 220);
    if (!inputWasRebuilt || !rebuiltFromModel) {
      return { ok: false, active: true, reason: "inline-draft-changed", input: draft.input };
    }
    draft.input.value = captured.rawValue;
  }
  const checked = validateCapturedInlineDraftValue(draft.input.value);
  if (!checked.ok || checked.value !== captured.rawValue || !contextIsCurrent()) {
    return {
      ok: false,
      active: true,
      reason: checked.reason || "owner-switch-not-current",
      input: draft.input,
    };
  }
  const result = commitInlineEdit(captured.id, draft.input.value, {
    vaultDialogToken: options.vaultDialogToken,
    sourceSession: options.sourceSession,
  });
  if (!result?.ok) {
    return {
      ok: false,
      active: !!state.inlineEdit?.id,
      reason: result?.reason || "commit-failed",
      input: draft.input,
    };
  }
  if (state.inlineEdit?.id) {
    return { ok: false, active: true, reason: "draft-remains-active", input: draft.input };
  }
  return {
    ok: true,
    active: false,
    committed: true,
    kind: result.kind,
    changed: result.changed === true,
  };
}
