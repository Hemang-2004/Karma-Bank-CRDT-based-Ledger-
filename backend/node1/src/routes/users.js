/**
 * User Routes
 * 
 * Handles user registration and karma management.
 * All karma mutations go through the PNCounter CRDT.
 */

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const router = express.Router();
const { PNCounter } = require('../../../../shared/crdt/PNCounter');
const { User, Transaction } = require('../models/NodeState');

/**
 * POST /api/users/register
 * Creates a new user and initializes their karma CRDT counter
 */
router.post('/register', async (req, res) => {
  const { username, email, skills, location } = req.body;
  const { crdtState, nodeId } = req;

  if (!username || !email) {
    return res.status(400).json({ error: 'username and email required' });
  }

  const userId = `user_${uuidv4().replace(/-/g, '').slice(0, 12)}`;

  try {
    // Initialize karma counter for this user — starts at 5 "hello credits"
    const counter = new PNCounter(nodeId, 3);
    counter.increment(5, { reason: 'welcome_bonus', userId });

    crdtState.karmaCounters.set(userId, counter);
    crdtState.vectorClock[nodeId]++;

    // Save user to local MongoDB
    const user = new User({
      userId,
      username,
      email,
      skills: skills || [],
      location: location || '',
      lastKnownKarma: 5,
      nodeCreatedOn: nodeId,
    });
    await user.save();

    // Log the welcome bonus transaction
    await new Transaction({
      txId: uuidv4(),
      toUserId: userId,
      amount: 5,
      type: 'earn',
      description: 'Welcome bonus — 5 Karma Credits',
      nodeId,
      vectorClock: [...crdtState.vectorClock],
    }).save();

    req.io.emit('user-registered', { userId, username, nodeId, karma: 5 });

    res.status(201).json({
      userId,
      username,
      email,
      karma: 5,
      vectorClock: crdtState.vectorClock,
      message: 'User created with 5 welcome karma credits'
    });

  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ error: 'Email already registered' });
    }
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/users/:userId/karma
 * Returns the CRDT-computed karma value for a user
 * Includes the full vector breakdown for debugging
 */
router.get('/:userId/karma', (req, res) => {
  const { userId } = req.params;
  const { crdtState } = req;

  const counter = crdtState.karmaCounters.get(userId);
  if (!counter) {
    return res.status(404).json({ error: 'User not found in this node' });
  }

  res.json({
    userId,
    karma: counter.value(),
    pVector: counter.P.vector,
    nVector: counter.N.vector,
    totalEarned: counter.P.value(),
    totalSpent: counter.N.value(),
    vectorClock: crdtState.vectorClock,
    recentOps: counter.operationLog.slice(-10),
  });
});

/**
 * GET /api/users
 * List all users with their karma values from this node's view
 */
router.get('/', async (req, res) => {
  const { crdtState } = req;

  try {
    const users = await User.find({}, '-__v').lean();
    
    // Augment with live CRDT karma values
    const enriched = users.map(user => {
      const counter = crdtState.karmaCounters.get(user.userId);
      return {
        ...user,
        karma: counter ? counter.value() : user.lastKnownKarma,
        karmaBreakdown: counter ? {
          earned: counter.P.value(),
          spent: counter.N.value(),
          pVector: counter.P.vector,
          nVector: counter.N.vector,
        } : null
      };
    });

    res.json({ users: enriched, nodeId: req.nodeId, count: enriched.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/users/:userId/transfer
 * Transfer karma between users — both CRDT mutations happen atomically on this node
 * then propagate via gossip
 */
router.post('/:userId/transfer', async (req, res) => {
  const { userId: fromId } = req.params;
  const { toUserId, amount, reason } = req.body;
  const { crdtState, nodeId } = req;

  if (!toUserId || !amount || amount <= 0) {
    return res.status(400).json({ error: 'toUserId and positive amount required' });
  }

  const fromCounter = crdtState.karmaCounters.get(fromId);
  const toCounter = crdtState.karmaCounters.get(toUserId);

  if (!fromCounter) return res.status(404).json({ error: 'Sender not found' });
  if (!toCounter) return res.status(404).json({ error: 'Recipient not found' });

  // Application-layer constraint: prevent negative balances
  if (fromCounter.value() < amount) {
    return res.status(400).json({
      error: 'Insufficient karma',
      current: fromCounter.value(),
      requested: amount
    });
  }

  // Apply CRDT mutations
  const txId = uuidv4();
  fromCounter.decrement(amount, { txId, reason, peerId: toUserId });
  toCounter.increment(amount, { txId, reason, peerId: fromId });

  crdtState.vectorClock[nodeId]++;

  // Persist transaction log
  try {
    await new Transaction({
      txId,
      fromUserId: fromId,
      toUserId,
      amount,
      type: 'transfer',
      description: reason || 'Karma transfer',
      nodeId,
      vectorClock: [...crdtState.vectorClock],
    }).save();
  } catch (e) {
    console.error('Transaction log failed:', e.message);
  }

  req.io.emit('karma-transferred', {
    fromId, toUserId, amount, txId,
    fromKarma: fromCounter.value(),
    toKarma: toCounter.value(),
    vectorClock: crdtState.vectorClock
  });

  res.json({
    txId,
    fromKarma: fromCounter.value(),
    toKarma: toCounter.value(),
    vectorClock: crdtState.vectorClock,
  });
});

module.exports = router;
