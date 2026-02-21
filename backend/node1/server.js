/**
 * Karma Bank — Node 1 (Port 3001)
 * 
 * This is one of three replicated nodes in the Karma Bank distributed system.
 * Implements:
 *  - REST API for clients
 *  - Anti-entropy gossip protocol for state sync
 *  - Vector clock tracking
 *  - Partition simulation (manual network "kill switch")
 */

const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const { createServer } = require('http');
const { Server: SocketIO } = require('socket.io');
const axios = require('axios');

const { PNCounter, ORSet } = require('../../shared/crdt/PNCounter');
const userRoutes = require('./src/routes/users');
const favorRoutes = require('./src/routes/favors');
const syncRoutes = require('./src/routes/sync');
const NodeState = require('./src/models/NodeState');
const { antiEntropyLoop } = require('./src/sync/antiEntropy');
const { vectorClockMiddleware } = require('./src/middleware/vectorClock');

const app = express();
const httpServer = createServer(app);
const io = new SocketIO(httpServer, {
  cors: { origin: 'http://localhost:4200', methods: ['GET', 'POST'] }
});

// ─────────────────────────────────────────────────────────────
// Configuration
// ─────────────────────────────────────────────────────────────
const NODE_ID = 0; // This is Node 0 (index in the cluster)
const PORT = 3001;
const MONGO_URI = 'mongodb://localhost:27017/karmabank_node1';

const PEER_NODES = [
  { id: 1, url: 'http://localhost:3002', name: 'Node-2' },
  { id: 2, url: 'http://localhost:3003', name: 'Node-3' }
];

// Global network partition flag — simulates node going offline
let isPartitioned = false;

// In-memory CRDT state (persisted to MongoDB periodically)
const crdtState = {
  karmaCounters: new Map(), // userId -> PNCounter
  favorSet: new ORSet(NODE_ID),
  vectorClock: [0, 0, 0], // Logical clock per node
};

// ─────────────────────────────────────────────────────────────
// Middleware
// ─────────────────────────────────────────────────────────────
app.use(cors({ origin: 'http://localhost:4200' }));
app.use(express.json());
app.use(vectorClockMiddleware(crdtState.vectorClock, NODE_ID));

// Attach shared state to all requests
app.use((req, _res, next) => {
  req.nodeId = NODE_ID;
  req.crdtState = crdtState;
  req.peers = PEER_NODES;
  req.isPartitioned = () => isPartitioned;
  req.io = io;
  next();
});

// ─────────────────────────────────────────────────────────────
// Routes
// ─────────────────────────────────────────────────────────────
app.use('/api/users', userRoutes);
app.use('/api/favors', favorRoutes);
app.use('/api/sync', syncRoutes);

/**
 * Health check — peers use this to detect if node is alive
 */
app.get('/health', (req, res) => {
  if (isPartitioned) {
    return res.status(503).json({ status: 'partitioned', nodeId: NODE_ID });
  }
  res.json({
    status: 'healthy',
    nodeId: NODE_ID,
    port: PORT,
    vectorClock: crdtState.vectorClock,
    karmaCounters: crdtState.karmaCounters.size,
    favors: crdtState.favorSet.values().length,
    uptime: process.uptime(),
    timestamp: Date.now()
  });
});

/**
 * Simulate network partition — disconnect this node from peers
 */
app.post('/admin/partition', (req, res) => {
  isPartitioned = req.body.partitioned ?? true;
  io.emit('partition-change', { nodeId: NODE_ID, partitioned: isPartitioned });
  console.log(`[Node ${NODE_ID}] Network partition: ${isPartitioned}`);
  res.json({ nodeId: NODE_ID, partitioned: isPartitioned });
});

/**
 * Force a manual anti-entropy sync
 */
app.post('/admin/sync-now', async (req, res) => {
  if (isPartitioned) {
    return res.status(503).json({ error: 'Node is partitioned' });
  }
  try {
    const result = await triggerAntiEntropy(crdtState, PEER_NODES, NODE_ID, io);
    res.json({ success: true, syncResult: result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Get full CRDT state snapshot — used during sync
 */
app.get('/api/state-snapshot', (req, res) => {
  if (isPartitioned) {
    return res.status(503).json({ error: 'Node partitioned' });
  }
  
  const karmaSnapshot = {};
  crdtState.karmaCounters.forEach((counter, userId) => {
    karmaSnapshot[userId] = counter.toJSON();
  });

  res.json({
    nodeId: NODE_ID,
    vectorClock: crdtState.vectorClock,
    karma: karmaSnapshot,
    favors: crdtState.favorSet.toJSON(),
    timestamp: Date.now()
  });
});

/**
 * Receive and merge state from a peer
 */
app.post('/api/merge-state', async (req, res) => {
  if (isPartitioned) {
    return res.status(503).json({ error: 'Node partitioned' });
  }

  const { karma, favors, vectorClock: peerClock, nodeId: peerId } = req.body;

  console.log(`[Node ${NODE_ID}] Received merge from Node ${peerId}`);

  let mergeCount = 0;

  // Merge karma counters
  if (karma) {
    Object.entries(karma).forEach(([userId, counterData]) => {
      const incoming = PNCounter.fromJSON(counterData);
      if (crdtState.karmaCounters.has(userId)) {
        const existing = crdtState.karmaCounters.get(userId);
        // Only merge if there's actually new information
        if (!existing.causallyDominates(incoming)) {
          crdtState.karmaCounters.set(userId, existing.merge(incoming));
          mergeCount++;
        }
      } else {
        crdtState.karmaCounters.set(userId, incoming);
        mergeCount++;
      }
    });
  }

  // Merge favor set
  if (favors) {
    const incomingFavorSet = ORSet.fromJSON(favors);
    const mergedFavorSet = crdtState.favorSet.merge(incomingFavorSet);
    crdtState.favorSet = mergedFavorSet;
  }

  // Update vector clock: take element-wise max (happens-before tracking)
  if (peerClock) {
    for (let i = 0; i < crdtState.vectorClock.length; i++) {
      crdtState.vectorClock[i] = Math.max(
        crdtState.vectorClock[i],
        peerClock[i] || 0
      );
    }
  }

  // Bump our own clock after receiving
  crdtState.vectorClock[NODE_ID]++;

  // Notify connected clients of state change
  io.emit('state-updated', {
    source: `merge-from-node-${peerId}`,
    mergeCount,
    vectorClock: crdtState.vectorClock
  });

  // Persist to MongoDB
  await persistState(crdtState);

  res.json({
    success: true,
    mergeCount,
    vectorClock: crdtState.vectorClock
  });
});

// ─────────────────────────────────────────────────────────────
// WebSocket — real-time events
// ─────────────────────────────────────────────────────────────
io.on('connection', (socket) => {
  console.log(`[Node ${NODE_ID}] Client connected: ${socket.id}`);

  // Send current state on connect
  socket.emit('node-state', {
    nodeId: NODE_ID,
    port: PORT,
    vectorClock: crdtState.vectorClock,
    isPartitioned,
    peers: PEER_NODES,
  });

  socket.on('disconnect', () => {
    console.log(`[Node ${NODE_ID}] Client disconnected: ${socket.id}`);
  });
});

// ─────────────────────────────────────────────────────────────
// Anti-Entropy: Gossip Protocol
// ─────────────────────────────────────────────────────────────
async function triggerAntiEntropy(state, peers, myNodeId, ioInstance) {
  const results = [];
  
  for (const peer of peers) {
    try {
      // 1. Check if peer is alive
      const healthRes = await axios.get(`${peer.url}/health`, { timeout: 2000 });
      if (healthRes.data.status !== 'healthy') continue;

      // 2. Fetch their vector clock to detect divergence
      const peerClock = healthRes.data.vectorClock;
      const needsSync = peerClock.some((v, i) => v > state.vectorClock[i]);

      if (needsSync || true) { // Always sync for demo purposes
        // 3. Get their full state snapshot
        const snapshotRes = await axios.get(`${peer.url}/api/state-snapshot`, { timeout: 5000 });
        const peerSnapshot = snapshotRes.data;

        // 4. Merge their state into ours
        const karmaToMerge = {};
        Object.entries(peerSnapshot.karma || {}).forEach(([userId, data]) => {
          karmaToMerge[userId] = data;
        });

        const ourSnapshot = {};
        state.karmaCounters.forEach((counter, userId) => {
          ourSnapshot[userId] = counter.toJSON();
        });

        // 5. Send our state to them
        await axios.post(`${peer.url}/api/merge-state`, {
          karma: ourSnapshot,
          favors: state.favorSet.toJSON(),
          vectorClock: state.vectorClock,
          nodeId: myNodeId
        }, { timeout: 5000 });

        results.push({ peer: peer.id, status: 'synced' });
        console.log(`[Node ${myNodeId}] ✓ Synced with Node ${peer.id}`);
      }
    } catch (err) {
      results.push({ peer: peer.id, status: 'failed', error: err.message });
      console.log(`[Node ${myNodeId}] ✗ Failed to sync with Node ${peer.id}: ${err.message}`);
    }
  }

  if (ioInstance) {
    ioInstance.emit('sync-completed', { results, timestamp: Date.now() });
  }

  return results;
}

// ─────────────────────────────────────────────────────────────
// MongoDB Persistence
// ─────────────────────────────────────────────────────────────
async function persistState(state) {
  try {
    const karmaData = {};
    state.karmaCounters.forEach((counter, userId) => {
      karmaData[userId] = counter.toJSON();
    });

    await NodeState.findOneAndUpdate(
      { nodeId: NODE_ID },
      {
        nodeId: NODE_ID,
        vectorClock: state.vectorClock,
        karma: karmaData,
        favors: state.favorSet.toJSON(),
        lastUpdated: new Date()
      },
      { upsert: true, new: true }
    );
  } catch (err) {
    console.error(`[Node ${NODE_ID}] Failed to persist state:`, err.message);
  }
}

async function restoreState() {
  try {
    const saved = await NodeState.findOne({ nodeId: NODE_ID });
    if (saved) {
      console.log(`[Node ${NODE_ID}] Restoring state from MongoDB...`);
      if (saved.karma) {
        Object.entries(saved.karma).forEach(([userId, data]) => {
          crdtState.karmaCounters.set(userId, PNCounter.fromJSON(data));
        });
      }
      if (saved.favors) {
        crdtState.favorSet = ORSet.fromJSON(saved.favors);
      }
      if (saved.vectorClock) {
        crdtState.vectorClock = saved.vectorClock;
      }
      console.log(`[Node ${NODE_ID}] ✓ State restored: ${crdtState.karmaCounters.size} users, ${crdtState.favorSet.values().length} favors`);
    }
  } catch (err) {
    console.error(`[Node ${NODE_ID}] State restore failed:`, err.message);
  }
}

// ─────────────────────────────────────────────────────────────
// Bootstrap
// ─────────────────────────────────────────────────────────────
async function bootstrap() {
  try {
    await mongoose.connect(MONGO_URI);
    console.log(`[Node ${NODE_ID}] ✓ MongoDB connected: ${MONGO_URI}`);

    await restoreState();

    httpServer.listen(PORT, () => {
      console.log(`[Node ${NODE_ID}] ✓ Listening on port ${PORT}`);
    });

    // Start background anti-entropy gossip every 10 seconds
    antiEntropyLoop(crdtState, PEER_NODES, NODE_ID, io, () => isPartitioned, persistState, 10000);

    console.log(`[Node ${NODE_ID}] ✓ Anti-entropy gossip started (10s interval)`);
  } catch (err) {
    console.error(`[Node ${NODE_ID}] Bootstrap failed:`, err);
    process.exit(1);
  }
}

bootstrap();

module.exports = { app, crdtState };
