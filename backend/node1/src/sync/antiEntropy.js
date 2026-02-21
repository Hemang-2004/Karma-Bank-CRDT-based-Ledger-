/**
 * Anti-Entropy Protocol — Background Gossip Loop
 * 
 * In distributed systems, anti-entropy is a background process that periodically
 * compares state between nodes and reconciles differences.
 * 
 * We use the "push-pull" gossip strategy:
 *   1. Pick a random peer
 *   2. Push our state to them
 *   3. Pull their state back
 *   4. Merge both sides
 * 
 * This guarantees eventual consistency: even if messages are lost,
 * dropped, or delayed — the system will EVENTUALLY converge.
 */

const axios = require('axios');
const { PNCounter, ORSet } = require('../../../../shared/crdt/PNCounter');

// Exponential backoff for failed sync attempts
const backoffState = new Map(); // peerId -> { failures, nextRetry }

function getBackoffDelay(peerId) {
  const state = backoffState.get(peerId) || { failures: 0, nextRetry: 0 };
  if (Date.now() < state.nextRetry) return state.nextRetry - Date.now();
  return 0;
}

function recordFailure(peerId) {
  const state = backoffState.get(peerId) || { failures: 0, nextRetry: 0 };
  state.failures++;
  // Exponential backoff: 2^failures seconds, max 60s
  const delay = Math.min(Math.pow(2, state.failures) * 1000, 60000);
  state.nextRetry = Date.now() + delay;
  backoffState.set(peerId, state);
  return delay;
}

function recordSuccess(peerId) {
  backoffState.set(peerId, { failures: 0, nextRetry: 0 });
}

/**
 * Single gossip round with one peer
 * Returns sync stats
 */
async function gossipWithPeer(peer, crdtState, myNodeId) {
  const backoffDelay = getBackoffDelay(peer.id);
  if (backoffDelay > 0) {
    return { peerId: peer.id, skipped: true, backoffMs: backoffDelay };
  }

  try {
    // ── Step 1: Health check ──────────────────────────────────
    const healthRes = await axios.get(`${peer.url}/health`, { timeout: 2000 });
    if (healthRes.data.status !== 'healthy') {
      throw new Error(`Peer unhealthy: ${healthRes.data.status}`);
    }

    const peerVectorClock = healthRes.data.vectorClock || [];

    // ── Step 2: Check if we need to sync ─────────────────────
    // Compare vector clocks to detect divergence
    const ourClock = crdtState.vectorClock;
    const theyHaveNew = peerVectorClock.some((v, i) => v > (ourClock[i] || 0));
    const weHaveNew = ourClock.some((v, i) => v > (peerVectorClock[i] || 0));

    if (!theyHaveNew && !weHaveNew) {
      recordSuccess(peer.id);
      return { peerId: peer.id, status: 'already-converged' };
    }

    // ── Step 3: Pull their snapshot ───────────────────────────
    let theirKarma = {};
    let theirFavors = null;

    if (theyHaveNew) {
      const snapshotRes = await axios.get(`${peer.url}/api/state-snapshot`, { timeout: 5000 });
      theirKarma = snapshotRes.data.karma || {};
      theirFavors = snapshotRes.data.favors;
    }

    // ── Step 4: Build our snapshot ────────────────────────────
    const ourKarma = {};
    crdtState.karmaCounters.forEach((counter, userId) => {
      ourKarma[userId] = counter.toJSON();
    });

    // ── Step 5: Push our state to peer ────────────────────────
    if (weHaveNew) {
      await axios.post(`${peer.url}/api/merge-state`, {
        karma: ourKarma,
        favors: crdtState.favorSet.toJSON(),
        vectorClock: crdtState.vectorClock,
        nodeId: myNodeId
      }, { timeout: 5000 });
    }

    // ── Step 6: Merge their state into ours ───────────────────
    let mergedItems = 0;
    if (theyHaveNew) {
      Object.entries(theirKarma).forEach(([userId, data]) => {
        const incoming = PNCounter.fromJSON(data);
        if (crdtState.karmaCounters.has(userId)) {
          const existing = crdtState.karmaCounters.get(userId);
          if (!existing.causallyDominates(incoming)) {
            crdtState.karmaCounters.set(userId, existing.merge(incoming));
            mergedItems++;
          }
        } else {
          crdtState.karmaCounters.set(userId, incoming);
          mergedItems++;
        }
      });

      if (theirFavors) {
        const incomingFavorSet = ORSet.fromJSON(theirFavors);
        crdtState.favorSet = crdtState.favorSet.merge(incomingFavorSet);
      }

      // Update vector clock
      peerVectorClock.forEach((v, i) => {
        crdtState.vectorClock[i] = Math.max(crdtState.vectorClock[i] || 0, v);
      });
      crdtState.vectorClock[myNodeId]++;
    }

    recordSuccess(peer.id);
    return {
      peerId: peer.id,
      status: 'synced',
      mergedItems,
      theyHadNew: theyHaveNew,
      weHadNew: weHaveNew,
    };

  } catch (err) {
    const delay = recordFailure(peer.id);
    return {
      peerId: peer.id,
      status: 'failed',
      error: err.message,
      nextRetryMs: delay
    };
  }
}

/**
 * Start the anti-entropy background loop
 * Runs gossip rounds at the specified interval (default 10s)
 */
function antiEntropyLoop(crdtState, peers, myNodeId, io, isPartitionedFn, persistFn, intervalMs = 10000) {
  let roundNumber = 0;

  const runRound = async () => {
    if (isPartitionedFn()) {
      // Node is partitioned — skip sync but log it
      if (io) {
        io.emit('anti-entropy-round', {
          round: ++roundNumber,
          status: 'skipped-partitioned',
          timestamp: Date.now()
        });
      }
      return;
    }

    roundNumber++;
    const startTime = Date.now();
    const results = [];

    // Gossip with all peers (in parallel)
    const gossipPromises = peers.map(peer => gossipWithPeer(peer, crdtState, myNodeId));
    const settled = await Promise.allSettled(gossipPromises);

    settled.forEach((result, i) => {
      if (result.status === 'fulfilled') {
        results.push(result.value);
      } else {
        results.push({ peerId: peers[i].id, status: 'error', error: result.reason?.message });
      }
    });

    const duration = Date.now() - startTime;
    const hadMerges = results.some(r => (r.mergedItems || 0) > 0);

    if (hadMerges && persistFn) {
      await persistFn(crdtState);
    }

    if (io) {
      io.emit('anti-entropy-round', {
        round: roundNumber,
        duration,
        results,
        vectorClock: crdtState.vectorClock,
        timestamp: Date.now()
      });
    }

    console.log(`[Node ${myNodeId}] Anti-entropy round #${roundNumber} — ${duration}ms — ${results.map(r => `${r.peerId}:${r.status}`).join(', ')}`);
  };

  // Run first round immediately after 3s startup delay
  setTimeout(runRound, 3000);

  // Then run every intervalMs
  const handle = setInterval(runRound, intervalMs);

  // Return cleanup function
  return () => clearInterval(handle);
}

module.exports = { antiEntropyLoop, gossipWithPeer };
