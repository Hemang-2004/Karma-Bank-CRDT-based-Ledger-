# ⚡ Karma Bank — Distributed Favor Economy

> A peer-to-peer favor exchange system backed by **CRDT-based distributed state** across 3 independent nodes with **no shared database**.

---

## 🏗️ Architecture

```
┌─────────────────────────────────────────────────────────┐
│                    Angular Frontend                      │
│            (Port 4200 — Real-time WebSocket UI)          │
└────────────────────────┬────────────────────────────────┘
                         │ HTTP + WebSocket
           ┌─────────────┼─────────────┐
           │             │             │
    ┌──────▼──────┐ ┌────▼─────┐ ┌────▼──────┐
    │  Node-1     │ │  Node-2  │ │  Node-3   │
    │  :3001      │ │  :3002   │ │  :3003    │
    │             │ │          │ │           │
    │  PNCounter  │ │PNCounter │ │PNCounter  │
    │  ORSet      │ │ORSet     │ │ORSet      │
    │  VectorClk  │ │VectorClk │ │VectorClk  │
    └──────┬──────┘ └────┬─────┘ └────┬──────┘
           │  gossip     │  gossip     │
           └─────────────┼─────────────┘
           │             │             │
    ┌──────▼──────┐ ┌────▼─────┐ ┌────▼──────┐
    │  MongoDB-1  │ │MongoDB-2 │ │MongoDB-3  │
    │  :27017     │ │  :27018  │ │  :27019   │
    │  (own DB)   │ │ (own DB) │ │ (own DB)  │
    └─────────────┘ └──────────┘ └───────────┘
```

## 🧠 Key Distributed Systems Concepts

### 1. PN-Counter CRDT (Positive-Negative Counter)
Used for **Karma balances**. Two G-Counters: one for increments (earn), one for decrements (spend).

```
Merge rule: merged[i] = max(A[i], B[i]) for all nodes i
Value = sum(P) - sum(N)
```

This means:
- No locks needed
- Merging is commutative, associative, idempotent
- Works even if nodes go offline and rejoin later

### 2. ORSet CRDT (Observed-Remove Set)
Used for **active favors**. Each element gets a unique "dot" (causal token) when added.

```
Add(x) → tags x with dot d = (nodeId, counter)
Remove(x) → tombstones all known dots of x
Merge → union of elements, union of tombstones
```

This solves the "concurrent add/remove" problem: if two nodes add the same favor simultaneously, both copies survive. If you remove while another adds, only that specific "version" gets removed.

### 3. Vector Clocks
Every request carries a vector clock `[v0, v1, v2]` where `vi = events node i has processed`.

```
A happens-before B  iff  A[i] <= B[i] for all i  AND  A[j] < B[j] for some j
```

### 4. Anti-Entropy Gossip Protocol
Every 10 seconds, each node "gossips" with peers:
1. Check peer health
2. Compare vector clocks to detect divergence
3. Exchange state snapshots
4. Merge using CRDT semantics

Exponential backoff prevents flooding when peers are down.

### 5. CAP Theorem — This is an AP System
- **Available**: All nodes serve requests independently
- **Partition-tolerant**: CRDTs guarantee safe merges after partition heals
- Sacrifices **Consistency**: Different nodes may temporarily show different karma values — but they WILL converge

---

## 🚀 Quick Start

### Option A: Docker (recommended)

```bash
# Start everything
docker-compose up

# Frontend (in separate terminal)
cd frontend && npm install && npm start
```

### Option B: Manual (3 terminals for 3 nodes)

**Terminal 1 — MongoDB instances**
```bash
# Make sure you have MongoDB installed
mongod --port 27017 --dbpath /tmp/karma-db1 &
mongod --port 27018 --dbpath /tmp/karma-db2 &
mongod --port 27019 --dbpath /tmp/karma-db3 &
```

**Terminal 2 — Node 1**
```bash
cd backend/node1
npm install
npm run start:node1
```

**Terminal 3 — Node 2**
```bash
cd backend/node1
NODE_ID=1 PORT=3002 MONGO_URI=mongodb://localhost:27018/karmabank_node2 node server.js
```

**Terminal 4 — Node 3**
```bash
cd backend/node1
NODE_ID=2 PORT=3003 MONGO_URI=mongodb://localhost:27019/karmabank_node3 node server.js
```

**Terminal 5 — Angular Frontend**
```bash
cd frontend
npm install
npm start
# Open http://localhost:4200
```

---

## 🧪 Try These Experiments

### Experiment 1: Network Partition
1. Register 2 users (one per different node)
2. **Click ✂️ Partition on Node-2**
3. Transfer karma from user on Node-1 — Node-2 misses this
4. Watch the gossip log — Node-2 is skipped with exponential backoff
5. **Click 🔌 Reconnect Node-2**
6. Watch the anti-entropy round merge the missing operations automatically

### Experiment 2: Concurrent Writes
1. Open two browser tabs pointing to different node APIs
2. Post the same favor offer from both tabs simultaneously
3. Both will appear in the ORSet — the CRDT handles concurrent adds
4. Delete from one tab while the other is posting — see conflict resolution

### Experiment 3: Vector Clock Divergence
1. Partition one node
2. Do 5 karma transfers on the remaining nodes
3. Check the Node Monitor — diverged clocks turn amber
4. Reconnect and watch clocks converge

---

## 📁 File Structure

```
karma-bank/
├── shared/
│   └── crdt/
│       └── PNCounter.js          ← Core CRDT math (GCounter, PNCounter, ORSet)
├── backend/
│   └── node1/
│       ├── server.js             ← Express + Socket.IO + merge endpoint
│       ├── src/
│       │   ├── routes/
│       │   │   ├── users.js      ← Register, karma, transfer
│       │   │   └── favors.js     ← ORSet-backed favor board
│       │   ├── models/
│       │   │   └── NodeState.js  ← MongoDB schemas
│       │   ├── sync/
│       │   │   └── antiEntropy.js ← Gossip protocol loop
│       │   └── middleware/
│       │       └── vectorClock.js ← Request/response clock tracking
│       └── Dockerfile
├── frontend/
│   └── src/app/
│       ├── services/
│       │   └── karma.service.ts  ← Load balancing, WebSocket, clock merge
│       └── components/
│           ├── dashboard/        ← Main UI + gossip log + CAP theorem display
│           ├── favor-board/      ← ORSet-powered favor marketplace
│           └── node-monitor/     ← SVG cluster visualization + partition ctrl
├── docker-compose.yml            ← 3 Mongo + 3 Node.js + Nginx
└── README.md
```

---

## 🔬 CRDT Math Quick Reference

```javascript
// G-Counter merge (grow only)
merge(A, B).vector[i] = max(A.vector[i], B.vector[i])

// PN-Counter value
value = sum(P.vector) - sum(N.vector)

// PN-Counter merge
merged.P = merge(A.P, B.P)
merged.N = merge(A.N, B.N)

// ORSet add
add(x) → x.dots.add(`${nodeId}:${++counter}`)

// ORSet merge
merged.elements = union(A.elements, B.elements)
merged.tombstones = union(A.tombstones, B.tombstones)
// element is "live" if it has any dot NOT in tombstones
```

---

Built with ❤️ using Angular 17, Node.js, MongoDB, Socket.IO, and pure math.
