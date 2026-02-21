/**
 * Vector Clock Middleware
 * 
 * Every incoming request carries a vector clock from the client.
 * We compare it to our own, advance our clock, and attach it to responses.
 * 
 * Vector clocks allow us to determine causal ordering of events:
 *   A happens-before B if A's clock <= B's clock in all dimensions
 */

function vectorClockMiddleware(vectorClock, nodeId) {
  return (req, res, next) => {
    // Parse incoming vector clock from header
    const incomingClockHeader = req.headers['x-vector-clock'];
    if (incomingClockHeader) {
      try {
        const incomingClock = JSON.parse(incomingClockHeader);
        // Merge clocks: take element-wise max
        for (let i = 0; i < vectorClock.length; i++) {
          vectorClock[i] = Math.max(vectorClock[i], incomingClock[i] || 0);
        }
      } catch (e) {
        // Malformed clock — ignore
      }
    }

    // Advance our own slot (internal event)
    vectorClock[nodeId]++;

    // Attach our current clock to the response
    res.setHeader('x-vector-clock', JSON.stringify(vectorClock));
    res.setHeader('x-node-id', String(nodeId));

    // Attach clock snapshot to request for use in handlers
    req.vectorClock = [...vectorClock];
    req.vectorClockSnapshot = () => [...vectorClock]; // Closure for later capture

    next();
  };
}

module.exports = { vectorClockMiddleware };
