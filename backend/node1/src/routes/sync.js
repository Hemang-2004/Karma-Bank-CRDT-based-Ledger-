/**
 * Sync Debug Routes
 * Used to inspect and manually trigger CRDT state synchronization
 */

const express = require('express');
const router = express.Router();
const { PNCounter, ORSet } = require('../../../../shared/crdt/PNCounter');

/**
 * GET /api/sync/diff/:targetNodeId
 * Compare our state against another node's state and show what would merge
 */
router.get('/diff/:targetNodeId', async (req, res) => {
  const axios = require('axios');
  const targetNodeId = parseInt(req.params.targetNodeId);
  const nodePorts = { 0: 3001, 1: 3002, 2: 3003 };
  const targetPort = nodePorts[targetNodeId];

  if (!targetPort || targetNodeId === req.nodeId) {
    return res.status(400).json({ error: 'Invalid target node' });
  }

  try {
    const theirSnapshot = await axios.get(`http://localhost:${targetPort}/api/state-snapshot`, { timeout: 3000 });
    const their = theirSnapshot.data;

    const ourIds = new Set(req.crdtState.karmaCounters.keys());
    const theirIds = new Set(Object.keys(their.karma || {}));

    const onlyOurs = [...ourIds].filter(id => !theirIds.has(id));
    const onlyTheirs = [...theirIds].filter(id => !ourIds.has(id));
    const shared = [...ourIds].filter(id => theirIds.has(id));

    const divergedUsers = shared.filter(userId => {
      const ours = req.crdtState.karmaCounters.get(userId);
      const theirs = PNCounter.fromJSON(their.karma[userId]);
      return !ours.causallyDominates(theirs) || !theirs.causallyDominates(ours);
    });

    res.json({
      ourNodeId: req.nodeId,
      theirNodeId: targetNodeId,
      ourVectorClock: req.crdtState.vectorClock,
      theirVectorClock: their.vectorClock,
      usersOnlyOnOurNode: onlyOurs,
      usersOnlyOnTheirNode: onlyTheirs,
      divergedUsers,
      convergedUsers: shared.filter(id => !divergedUsers.includes(id)),
      verdict: divergedUsers.length === 0 && onlyOurs.length === 0 && onlyTheirs.length === 0
        ? 'CONVERGED — nodes are identical'
        : `DIVERGED — ${divergedUsers.length} users differ, ${onlyOurs.length + onlyTheirs.length} missing`
    });

  } catch (err) {
    res.status(503).json({ error: `Cannot reach node ${targetNodeId}: ${err.message}` });
  }
});

/**
 * GET /api/sync/history/:userId
 * Get full operation log for a user across all known operations
 */
router.get('/history/:userId', (req, res) => {
  const { userId } = req.params;
  const counter = req.crdtState.karmaCounters.get(userId);
  if (!counter) return res.status(404).json({ error: 'User not found' });

  const history = counter.operationLog.map(op => ({
    ...op,
    humanDate: new Date(op.timestamp).toISOString(),
    cumulativeValue: null, // would need to replay for this
  }));

  res.json({
    userId,
    currentValue: counter.value(),
    totalEarned: counter.P.value(),
    totalSpent: counter.N.value(),
    operationCount: history.length,
    pVector: counter.P.vector,
    nVector: counter.N.vector,
    operations: history
  });
});

module.exports = router;
