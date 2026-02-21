FROM node:20-alpine

WORKDIR /app

# Copy shared CRDT library
COPY ../../shared ./shared

# Copy package files and install
COPY package.json ./
RUN npm install --production

# Copy server source
COPY . .

EXPOSE 3001

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3001/health || exit 1

CMD ["node", "server.js"]
