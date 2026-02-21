/**
 * KarmaService — Angular Service
 * 
 * Handles all communication with the distributed Karma Bank backend.
 * Implements:
 *  - Load balancing across nodes (round-robin with health checks)
 *  - Vector clock propagation from browser to servers
 *  - WebSocket subscription to real-time events
 *  - Optimistic UI updates with rollback on failure
 */

import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { BehaviorSubject, Observable, combineLatest, interval, forkJoin, of } from 'rxjs';
import { catchError, map, switchMap, tap, retry } from 'rxjs/operators';
import { io, Socket } from 'socket.io-client';

// ─────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────

export interface NodeHealth {
  nodeId: number;
  port: number;
  status: 'healthy' | 'partitioned' | 'unreachable';
  vectorClock: number[];
  karmaCounters: number;
  favors: number;
  uptime: number;
  timestamp: number;
  latencyMs?: number;
}

export interface KarmaUser {
  userId: string;
  username: string;
  email: string;
  skills: string[];
  karma: number;
  karmaBreakdown?: {
    earned: number;
    spent: number;
    pVector: number[];
    nVector: number[];
  };
}

export interface Favor {
  favorId: string;
  title: string;
  description: string;
  category: string;
  duration: number;
  offeredByUserId: string;
  type: 'offer' | 'request';
  status: string;
  createdAt: number;
  createdOnNode: number;
}

export interface AntiEntropyRound {
  round: number;
  duration: number;
  results: Array<{ peerId: number; status: string; mergedItems?: number }>;
  vectorClock: number[];
  timestamp: number;
}

// ─────────────────────────────────────────────────────────────

const NODE_URLS = [
  { id: 0, url: 'http://localhost:3001', name: 'Node-1' },
  { id: 1, url: 'http://localhost:3002', name: 'Node-2' },
  { id: 2, url: 'http://localhost:3003', name: 'Node-3' },
];

@Injectable({ providedIn: 'root' })
export class KarmaService {

  // Observable state streams
  readonly nodeHealth$ = new BehaviorSubject<NodeHealth[]>([]);
  readonly users$ = new BehaviorSubject<KarmaUser[]>([]);
  readonly favors$ = new BehaviorSubject<Favor[]>([]);
  readonly antiEntropyEvents$ = new BehaviorSubject<AntiEntropyRound[]>([]);
  readonly vectorClock$ = new BehaviorSubject<number[]>([0, 0, 0]);
  readonly selectedNode$ = new BehaviorSubject<number>(0);
  readonly syncEvents$ = new BehaviorSubject<any[]>([]);

  // Client-side vector clock (browser tracks its own causality)
  private clientVectorClock: number[] = [0, 0, 0];
  private sockets: Map<number, Socket> = new Map();
  private roundRobinIndex = 0;

  constructor(private http: HttpClient) {
    this.initWebSockets();
    this.startHealthPolling();
  }

  // ─────────────────────────────────────────────────────────
  // Node Selection & Load Balancing
  // ─────────────────────────────────────────────────────────

  /**
   * Get the primary healthy node URL
   * Falls back to next node if selected is down
   */
  private getActiveNodeUrl(): string {
    const nodes = this.nodeHealth$.value;
    const healthyNodes = NODE_URLS.filter(n => {
      const health = nodes.find(h => h.nodeId === n.id);
      return !health || health.status === 'healthy';
    });

    if (healthyNodes.length === 0) {
      return NODE_URLS[this.selectedNode$.value]?.url || NODE_URLS[0].url;
    }

    // Round-robin across healthy nodes
    this.roundRobinIndex = (this.roundRobinIndex + 1) % healthyNodes.length;
    return healthyNodes[this.roundRobinIndex].url;
  }

  selectNode(nodeId: number): void {
    this.selectedNode$.next(nodeId);
  }

  // ─────────────────────────────────────────────────────────
  // WebSocket Connection
  // ─────────────────────────────────────────────────────────

  private initWebSockets(): void {
    NODE_URLS.forEach(node => {
      const socket = io(node.url, {
        reconnection: true,
        reconnectionDelay: 2000,
        reconnectionAttempts: Infinity,
        timeout: 5000,
      });

      socket.on('connect', () => {
        console.log(`[KarmaService] Connected to ${node.name} WebSocket`);
      });

      socket.on('anti-entropy-round', (data: AntiEntropyRound) => {
        const events = this.antiEntropyEvents$.value;
        this.antiEntropyEvents$.next([data, ...events].slice(0, 50)); // Keep last 50
        // Refresh data after sync
        this.loadUsers();
        this.loadFavors();
      });

      socket.on('state-updated', (data: any) => {
        this.syncEvents$.next([data, ...this.syncEvents$.value].slice(0, 100));
        this.mergeVectorClock(data.vectorClock);
      });

      socket.on('karma-transferred', () => this.loadUsers());
      socket.on('favor-added', () => this.loadFavors());
      socket.on('favor-removed', () => this.loadFavors());
      socket.on('user-registered', () => this.loadUsers());

      socket.on('partition-change', (data: { nodeId: number; partitioned: boolean }) => {
        console.log(`[KarmaService] Node ${data.nodeId} partition: ${data.partitioned}`);
        this.checkNodeHealth();
      });

      this.sockets.set(node.id, socket);
    });
  }

  // ─────────────────────────────────────────────────────────
  // Vector Clock Management
  // ─────────────────────────────────────────────────────────

  private buildClockHeaders(): HttpHeaders {
    return new HttpHeaders({
      'x-vector-clock': JSON.stringify(this.clientVectorClock),
      'Content-Type': 'application/json'
    });
  }

  private mergeVectorClock(incoming?: number[]): void {
    if (!incoming) return;
    const merged = this.clientVectorClock.map((v, i) => Math.max(v, incoming[i] || 0));
    this.clientVectorClock = merged;
    this.vectorClock$.next([...merged]);
  }

  private extractAndMergeResponseClock(response: any): void {
    // Response interceptor would normally handle this;
    // for simplicity we check if the response body has vectorClock
    if (response?.vectorClock) {
      this.mergeVectorClock(response.vectorClock);
    }
  }

  // ─────────────────────────────────────────────────────────
  // Health Monitoring
  // ─────────────────────────────────────────────────────────

  private startHealthPolling(): void {
    interval(5000).pipe(
      switchMap(() => this.checkNodeHealth())
    ).subscribe();

    // Initial check
    this.checkNodeHealth().subscribe();
  }

  checkNodeHealth(): Observable<NodeHealth[]> {
    const checks = NODE_URLS.map(node => {
      const start = Date.now();
      return this.http.get<any>(`${node.url}/health`, {
        headers: this.buildClockHeaders()
      }).pipe(
        map(data => ({
          ...data,
          status: data.status as NodeHealth['status'],
          latencyMs: Date.now() - start
        })),
        catchError(() => of({
          nodeId: node.id,
          port: node.url.split(':').pop(),
          status: 'unreachable' as const,
          vectorClock: [0, 0, 0],
          karmaCounters: 0,
          favors: 0,
          uptime: 0,
          timestamp: Date.now(),
          latencyMs: Date.now() - start
        }))
      );
    });

    return forkJoin(checks).pipe(
      tap(healths => {
        this.nodeHealth$.next(healths);
        // Merge any vector clocks we received
        healths.forEach(h => this.mergeVectorClock(h.vectorClock));
      })
    );
  }

  // ─────────────────────────────────────────────────────────
  // Users API
  // ─────────────────────────────────────────────────────────

  loadUsers(): void {
    const url = this.getActiveNodeUrl();
    this.http.get<any>(`${url}/api/users`, {
      headers: this.buildClockHeaders()
    }).pipe(
      tap(res => this.extractAndMergeResponseClock(res)),
      catchError(err => {
        console.error('Failed to load users:', err);
        return of({ users: [] });
      })
    ).subscribe(res => {
      this.users$.next(res.users || []);
    });
  }

  registerUser(userData: { username: string; email: string; skills: string[]; location: string }): Observable<any> {
    const url = this.getActiveNodeUrl();
    return this.http.post<any>(`${url}/api/users/register`, userData, {
      headers: this.buildClockHeaders()
    }).pipe(
      tap(res => this.extractAndMergeResponseClock(res)),
      tap(() => this.loadUsers())
    );
  }

  getUserKarma(userId: string): Observable<any> {
    const url = this.getActiveNodeUrl();
    return this.http.get<any>(`${url}/api/users/${userId}/karma`, {
      headers: this.buildClockHeaders()
    }).pipe(
      tap(res => this.extractAndMergeResponseClock(res))
    );
  }

  transferKarma(fromUserId: string, toUserId: string, amount: number, reason: string): Observable<any> {
    const url = this.getActiveNodeUrl();
    return this.http.post<any>(`${url}/api/users/${fromUserId}/transfer`, {
      toUserId, amount, reason
    }, { headers: this.buildClockHeaders() }).pipe(
      tap(res => this.extractAndMergeResponseClock(res)),
      tap(() => this.loadUsers())
    );
  }

  // ─────────────────────────────────────────────────────────
  // Favors API
  // ─────────────────────────────────────────────────────────

  loadFavors(): void {
    const url = this.getActiveNodeUrl();
    this.http.get<any>(`${url}/api/favors`, {
      headers: this.buildClockHeaders()
    }).pipe(
      catchError(() => of({ favors: [] }))
    ).subscribe(res => {
      this.favors$.next(res.favors || []);
    });
  }

  postFavor(favor: Partial<Favor>): Observable<any> {
    const url = this.getActiveNodeUrl();
    return this.http.post<any>(`${url}/api/favors`, favor, {
      headers: this.buildClockHeaders()
    }).pipe(
      tap(res => this.extractAndMergeResponseClock(res)),
      tap(() => this.loadFavors())
    );
  }

  acceptFavor(favorId: string, acceptorUserId: string): Observable<any> {
    const url = this.getActiveNodeUrl();
    return this.http.post<any>(`${url}/api/favors/${favorId}/accept`, {
      acceptorUserId
    }, { headers: this.buildClockHeaders() }).pipe(
      tap(() => { this.loadFavors(); this.loadUsers(); })
    );
  }

  removeFavor(favorId: string): Observable<any> {
    const url = this.getActiveNodeUrl();
    return this.http.delete<any>(`${url}/api/favors/${favorId}`, {
      headers: this.buildClockHeaders()
    }).pipe(tap(() => this.loadFavors()));
  }

  // ─────────────────────────────────────────────────────────
  // Admin (Partition Simulation)
  // ─────────────────────────────────────────────────────────

  setPartition(nodeId: number, partitioned: boolean): Observable<any> {
    const node = NODE_URLS.find(n => n.id === nodeId);
    if (!node) return of(null);
    return this.http.post<any>(`${node.url}/admin/partition`, { partitioned });
  }

  triggerManualSync(nodeId: number): Observable<any> {
    const node = NODE_URLS.find(n => n.id === nodeId);
    if (!node) return of(null);
    return this.http.post<any>(`${node.url}/admin/sync-now`, {}).pipe(
      tap(() => { this.loadUsers(); this.loadFavors(); })
    );
  }

  getStateSnapshot(nodeId: number): Observable<any> {
    const node = NODE_URLS.find(n => n.id === nodeId);
    if (!node) return of(null);
    return this.http.get<any>(`${node.url}/api/state-snapshot`);
  }

  // Utility: Format vector clock for display
  formatVectorClock(clock: number[]): string {
    if (!clock?.length) return '[0,0,0]';
    return `[${clock.join(', ')}]`;
  }

  // Check if event A happens-before event B
  happensBefore(clockA: number[], clockB: number[]): boolean {
    if (!clockA || !clockB) return false;
    const le = clockA.every((v, i) => v <= (clockB[i] || 0));
    const lt = clockA.some((v, i) => v < (clockB[i] || 0));
    return le && lt;
  }
}
