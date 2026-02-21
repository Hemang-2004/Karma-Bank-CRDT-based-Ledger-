const mongoose = require('mongoose');

/**
 * Persists the CRDT state of this node to MongoDB.
 * Each node has its own MongoDB instance — no shared database.
 * This is a "local replica" that survives restarts.
 */
const NodeStateSchema = new mongoose.Schema({
  nodeId: { type: Number, required: true, unique: true },
  vectorClock: { type: [Number], default: [0, 0, 0] },
  // Karma counters are stored as arbitrary JSON (CRDT vectors)
  karma: { type: mongoose.Schema.Types.Mixed, default: {} },
  // ORSet for favors
  favors: { type: mongoose.Schema.Types.Mixed, default: null },
  lastUpdated: { type: Date, default: Date.now }
});

const NodeState = mongoose.model('NodeState', NodeStateSchema);

/**
 * User model
 */
const UserSchema = new mongoose.Schema({
  userId: { type: String, required: true, unique: true },
  username: { type: String, required: true },
  email: { type: String, required: true },
  skills: [String],
  location: String,
  joinedAt: { type: Date, default: Date.now },
  // Karma is tracked by CRDT, but we store the last known value here
  // for quick queries. The CRDT is the source of truth.
  lastKnownKarma: { type: Number, default: 0 },
  nodeCreatedOn: { type: Number }, // Which node the user was created on
});

const User = mongoose.model('User', UserSchema);

/**
 * Transaction log — immutable audit trail
 * This is append-only; deletions are never done here.
 */
const TransactionSchema = new mongoose.Schema({
  txId: { type: String, required: true, unique: true },
  fromUserId: String,
  toUserId: String,
  amount: { type: Number, required: true },
  type: { type: String, enum: ['earn', 'spend', 'transfer'], required: true },
  favorId: String,
  description: String,
  nodeId: Number,
  vectorClock: [Number],
  createdAt: { type: Date, default: Date.now }
});

const Transaction = mongoose.model('Transaction', TransactionSchema);

module.exports = { NodeState, User, Transaction };
