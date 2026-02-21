/**
 * PN-Counter CRDT (Positive-Negative Counter)
 * 
 * A Conflict-free Replicated Data Type that supports both increment and decrement.
 * Uses two G-Counters: one for increments (P) and one for decrements (N).
 * 
 * Mathematical guarantee: value = sum(P[i]) - sum(N[i]) for all nodes i
 * 
 * Merge semantics: merge(A, B) = { P: max(A.P[i], B.P[i]), N: max(A.N[i], B.N[i]) }
 * This means merges are: commutative, associative, idempotent — always safe.
 */

class GCounter {
  constructor(nodeId, nodeCount) {
    this.nodeId = nodeId;
    this.nodeCount = nodeCount;
    // Vector of counts, one slot per node
    this.vector = new Array(nodeCount).fill(0);
  }

  /**
   * Increment this node's counter slot
   */
  increment(amount = 1) {
    if (amount <= 0) throw new Error('GCounter only supports positive increments');
    this.vector[this.nodeId] += amount;
    return this;
  }

  /**
   * Total value = sum of all slots
   */
  value() {
    return this.vector.reduce((sum, v) => sum + v, 0);
  }

  /**
   * Merge two GCounters by taking element-wise max
   * This is the CRDT "least upper bound" join operation
   */
  merge(other) {
    const merged = new GCounter(this.nodeId, this.nodeCount);
    for (let i = 0; i < this.nodeCount; i++) {
      merged.vector[i] = Math.max(this.vector[i], other.vector[i] || 0);
    }
    return merged;
  }

  /**
   * Check causal ordering: this >= other (dominated by or equal)
   */
  dominates(other) {
    return this.vector.every((v, i) => v >= (other.vector[i] || 0));
  }

  toJSON() {
    return { nodeId: this.nodeId, nodeCount: this.nodeCount, vector: [...this.vector] };
  }

  static fromJSON(data) {
    const g = new GCounter(data.nodeId, data.nodeCount);
    g.vector = [...data.vector];
    return g;
  }
}


class PNCounter {
  constructor(nodeId, nodeCount = 3) {
    this.nodeId = nodeId;
    this.nodeCount = nodeCount;
    this.P = new GCounter(nodeId, nodeCount); // Increments
    this.N = new GCounter(nodeId, nodeCount); // Decrements
    this.timestamp = Date.now();
    this.operationLog = []; // Causal history for debugging
  }

  /**
   * Increment counter (earn karma)
   */
  increment(amount = 1, metadata = {}) {
    this.P.increment(amount);
    this.timestamp = Date.now();
    this.operationLog.push({
      type: 'increment',
      amount,
      nodeId: this.nodeId,
      timestamp: this.timestamp,
      vectorState: this.P.vector.slice(),
      ...metadata
    });
    return this;
  }

  /**
   * Decrement counter (spend karma)
   * CRDT note: we allow the value to go negative in theory,
   * but we enforce a floor at the application layer
   */
  decrement(amount = 1, metadata = {}) {
    this.N.increment(amount);
    this.timestamp = Date.now();
    this.operationLog.push({
      type: 'decrement',
      amount,
      nodeId: this.nodeId,
      timestamp: this.timestamp,
      vectorState: this.N.vector.slice(),
      ...metadata
    });
    return this;
  }

  /**
   * Current value: P - N
   */
  value() {
    return this.P.value() - this.N.value();
  }

  /**
   * Merge two PNCounters — the heart of the CRDT magic
   * Safe to call at any time, in any order, any number of times
   * Result is always mathematically correct
   */
  merge(other) {
    const merged = new PNCounter(this.nodeId, this.nodeCount);
    merged.P = this.P.merge(other.P);
    merged.N = this.N.merge(other.N);
    merged.timestamp = Math.max(this.timestamp, other.timestamp);
    // Merge operation logs (deduplicated by timestamp+nodeId)
    const allOps = [...this.operationLog, ...other.operationLog];
    merged.operationLog = this._deduplicateLogs(allOps);
    return merged;
  }

  _deduplicateLogs(logs) {
    const seen = new Set();
    return logs
      .filter(op => {
        const key = `${op.nodeId}-${op.timestamp}-${op.type}-${op.amount}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => a.timestamp - b.timestamp);
  }

  /**
   * Check if this counter causally dominates another
   * Used to detect stale state during sync
   */
  causallyDominates(other) {
    return this.P.dominates(other.P) && this.N.dominates(other.N);
  }

  /**
   * Get a delta — only the changes since a given vector state
   * Used for efficient partial syncs instead of sending full state
   */
  delta(sinceVector) {
    const delta = { P: [], N: [] };
    for (let i = 0; i < this.nodeCount; i++) {
      const since = sinceVector ? (sinceVector[i] || 0) : 0;
      delta.P.push(Math.max(0, this.P.vector[i] - since));
      delta.N.push(Math.max(0, this.N.vector[i] - since));
    }
    return delta;
  }

  toJSON() {
    return {
      nodeId: this.nodeId,
      nodeCount: this.nodeCount,
      P: this.P.toJSON(),
      N: this.N.toJSON(),
      value: this.value(),
      timestamp: this.timestamp,
      operationLog: this.operationLog
    };
  }

  static fromJSON(data) {
    const c = new PNCounter(data.nodeId, data.nodeCount);
    c.P = GCounter.fromJSON(data.P);
    c.N = GCounter.fromJSON(data.N);
    c.timestamp = data.timestamp;
    c.operationLog = data.operationLog || [];
    return c;
  }
}


/**
 * ORSet (Observed-Remove Set) CRDT
 * Used for the set of active favors — supports add and remove without conflicts
 * 
 * Key insight: each element is tagged with a unique ID (dot) when added.
 * Removal only removes specific dots, not all copies.
 * This solves the "add/remove concurrency" problem.
 */
class ORSet {
  constructor(nodeId) {
    this.nodeId = nodeId;
    // Map of elementId -> Set of (nodeId, counter) dots
    this.elements = new Map();
    // Tombstone set for removed dots
    this.tombstones = new Set();
    this.counter = 0;
  }

  /**
   * Add element with a unique dot for causal tracking
   */
  add(elementId, value) {
    const dot = `${this.nodeId}:${++this.counter}:${Date.now()}`;
    if (!this.elements.has(elementId)) {
      this.elements.set(elementId, { value, dots: new Set() });
    }
    const entry = this.elements.get(elementId);
    entry.value = value; // update value
    entry.dots.add(dot);
    return dot;
  }

  /**
   * Remove element by tombstoning all its current dots
   */
  remove(elementId) {
    const entry = this.elements.get(elementId);
    if (!entry) return false;
    entry.dots.forEach(dot => this.tombstones.add(dot));
    this.elements.delete(elementId);
    return true;
  }

  /**
   * Check if element is in the set
   */
  has(elementId) {
    const entry = this.elements.get(elementId);
    if (!entry) return false;
    // Element exists if it has any non-tombstoned dots
    return [...entry.dots].some(dot => !this.tombstones.has(dot));
  }

  /**
   * Get all live elements
   */
  values() {
    const result = [];
    this.elements.forEach((entry, id) => {
      const liveDots = [...entry.dots].filter(d => !this.tombstones.has(d));
      if (liveDots.length > 0) {
        result.push({ id, value: entry.value, dots: liveDots });
      }
    });
    return result;
  }

  /**
   * Merge two ORSets — union of elements, union of tombstones
   */
  merge(other) {
    const merged = new ORSet(this.nodeId);
    merged.counter = Math.max(this.counter, other.counter);

    // Union tombstones
    this.tombstones.forEach(d => merged.tombstones.add(d));
    other.tombstones.forEach(d => merged.tombstones.add(d));

    // Union elements
    const allIds = new Set([...this.elements.keys(), ...other.elements.keys()]);
    allIds.forEach(id => {
      const a = this.elements.get(id);
      const b = other.elements.get(id);
      const mergedEntry = { value: (b || a).value, dots: new Set() };
      if (a) a.dots.forEach(d => mergedEntry.dots.add(d));
      if (b) b.dots.forEach(d => mergedEntry.dots.add(d));
      merged.elements.set(id, mergedEntry);
    });

    return merged;
  }

  toJSON() {
    const elements = {};
    this.elements.forEach((entry, id) => {
      elements[id] = { value: entry.value, dots: [...entry.dots] };
    });
    return {
      nodeId: this.nodeId,
      counter: this.counter,
      elements,
      tombstones: [...this.tombstones]
    };
  }

  static fromJSON(data) {
    const s = new ORSet(data.nodeId);
    s.counter = data.counter;
    s.tombstones = new Set(data.tombstones);
    Object.entries(data.elements).forEach(([id, entry]) => {
      s.elements.set(id, { value: entry.value, dots: new Set(entry.dots) });
    });
    return s;
  }
}

module.exports = { GCounter, PNCounter, ORSet };
