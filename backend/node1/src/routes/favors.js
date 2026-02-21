/**
 * Favor Routes
 * 
 * Favors are stored in an ORSet CRDT, which means:
 *  - Adding a favor on any node will eventually appear on all nodes
 *  - Deleting a favor is safe even if it was added concurrently on another node
 *  - No "phantom deletes" — the ORSet tracks causal history with dots
 */

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const router = express.Router();

/**
 * GET /api/favors
 * Returns all active favors from this node's ORSet view
 */
router.get('/', (req, res) => {
  const { crdtState, nodeId } = req;
  const favors = crdtState.favorSet.values().map(item => item.value);
  
  res.json({
    favors,
    count: favors.length,
    nodeId,
    vectorClock: crdtState.vectorClock
  });
});

/**
 * POST /api/favors
 * Add a new favor to the ORSet
 */
router.post('/', async (req, res) => {
  const { title, description, category, duration, offeredByUserId, type } = req.body;
  const { crdtState, nodeId } = req;

  if (!title || !offeredByUserId) {
    return res.status(400).json({ error: 'title and offeredByUserId required' });
  }

  if (!crdtState.karmaCounters.has(offeredByUserId)) {
    return res.status(404).json({ error: 'User not found on this node' });
  }

  const favorId = `favor_${uuidv4().replace(/-/g, '').slice(0, 10)}`;
  const favor = {
    favorId,
    title,
    description: description || '',
    category: category || 'general',
    duration: duration || 1, // hours
    offeredByUserId,
    type: type || 'offer', // 'offer' or 'request'
    status: 'open',
    createdAt: Date.now(),
    createdOnNode: nodeId,
  };

  // Add to ORSet — returns the dot (causal token)
  const dot = crdtState.favorSet.add(favorId, favor);
  crdtState.vectorClock[nodeId]++;

  req.io.emit('favor-added', { favor, dot, nodeId });

  res.status(201).json({
    favor,
    dot,
    vectorClock: crdtState.vectorClock,
    message: 'Favor added to ORSet — will propagate to peers via gossip'
  });
});

/**
 * DELETE /api/favors/:favorId
 * Remove a favor from the ORSet (tombstones all its dots)
 * 
 * CRDT note: Even if this favor was added concurrently on another node,
 * our removal will "win" for the specific dots we know about.
 */
router.delete('/:favorId', (req, res) => {
  const { favorId } = req.params;
  const { crdtState, nodeId } = req;

  const existed = crdtState.favorSet.remove(favorId);
  if (!existed) {
    return res.status(404).json({ error: 'Favor not found or already removed' });
  }

  crdtState.vectorClock[nodeId]++;
  req.io.emit('favor-removed', { favorId, nodeId, vectorClock: crdtState.vectorClock });

  res.json({
    removed: favorId,
    vectorClock: crdtState.vectorClock,
    message: 'Tombstoned in ORSet — will propagate to peers'
  });
});

/**
 * POST /api/favors/:favorId/accept
 * Accept a favor — deducts karma from acceptor, credits favor owner
 */
router.post('/:favorId/accept', async (req, res) => {
  const { favorId } = req.params;
  const { acceptorUserId } = req.body;
  const { crdtState, nodeId } = req;

  if (!acceptorUserId) {
    return res.status(400).json({ error: 'acceptorUserId required' });
  }

  const favorEntry = crdtState.favorSet.values().find(f => f.value.favorId === favorId);
  if (!favorEntry) {
    return res.status(404).json({ error: 'Favor not found' });
  }

  const favor = favorEntry.value;
  const cost = favor.duration; // 1 karma per hour

  const acceptorCounter = crdtState.karmaCounters.get(acceptorUserId);
  const ownerCounter = crdtState.karmaCounters.get(favor.offeredByUserId);

  if (!acceptorCounter) return res.status(404).json({ error: 'Acceptor not found' });
  if (acceptorCounter.value() < cost) {
    return res.status(400).json({
      error: 'Insufficient karma to accept this favor',
      required: cost,
      current: acceptorCounter.value()
    });
  }

  // CRDT mutations: deduct from acceptor, credit owner
  const txId = uuidv4();
  acceptorCounter.decrement(cost, { txId, favorId, role: 'acceptor' });
  if (ownerCounter) {
    ownerCounter.increment(cost, { txId, favorId, role: 'owner' });
  }

  // Remove favor from ORSet (it's been claimed)
  crdtState.favorSet.remove(favorId);
  crdtState.vectorClock[nodeId]++;

  req.io.emit('favor-accepted', {
    favorId,
    acceptorUserId,
    ownerId: favor.offeredByUserId,
    cost,
    txId,
    vectorClock: crdtState.vectorClock
  });

  res.json({
    success: true,
    txId,
    favorId,
    cost,
    acceptorKarma: acceptorCounter.value(),
    ownerKarma: ownerCounter ? ownerCounter.value() : null,
    vectorClock: crdtState.vectorClock
  });
});

module.exports = router;
