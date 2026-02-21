import { Component, OnInit, OnDestroy } from '@angular/core';
import { Subject, interval } from 'rxjs';
import { takeUntil, switchMap } from 'rxjs/operators';
import { KarmaService, NodeHealth } from '../../services/karma.service';

@Component({
  selector: 'app-node-monitor',
  template: `
    <div class="page">
      <div class="page-header">
        <h1 class="page-title">🌐 Distributed Node Monitor</h1>
        <p class="page-sub">Real-time view of the 3-node cluster — vector clocks, partitions, and CRDT convergence</p>
      </div>

      <!-- Node Cards Grid -->
      <div class="nodes-grid">
        <div *ngFor="let node of nodes" class="node-card" [class.healthy]="node.status === 'healthy'" [class.partitioned]="node.status === 'partitioned'" [class.unreachable]="node.status === 'unreachable'">
          
          <div class="node-status-bar">
            <div class="node-indicator"></div>
            <span class="node-title">Node-{{ node.nodeId + 1 }}</span>
            <span class="node-port">:{{ 3001 + node.nodeId }}</span>
            <span class="status-chip">{{ node.status }}</span>
          </div>

          <div class="node-metrics" *ngIf="node.status === 'healthy'">
            <div class="metric">
              <span class="metric-label">Latency</span>
              <span class="metric-val" [class.fast]="node.latencyMs! < 50" [class.slow]="node.latencyMs! > 200">{{ node.latencyMs }}ms</span>
            </div>
            <div class="metric">
              <span class="metric-label">Users tracked</span>
              <span class="metric-val">{{ node.karmaCounters }}</span>
            </div>
            <div class="metric">
              <span class="metric-label">Active favors</span>
              <span class="metric-val">{{ node.favors }}</span>
            </div>
            <div class="metric">
              <span class="metric-label">Uptime</span>
              <span class="metric-val">{{ formatUptime(node.uptime) }}</span>
            </div>
          </div>

          <!-- Vector Clock Visualization -->
          <div class="vc-section" *ngIf="node.vectorClock">
            <div class="vc-label">Vector Clock</div>
            <div class="vc-bars">
              <div *ngFor="let v of node.vectorClock; let i = index" class="vc-bar-wrap">
                <div class="vc-bar" 
                     [style.height.px]="Math.min(v * 8 + 4, 80)"
                     [class.own]="i === node.nodeId"
                     [title]="'Node ' + i + ' events seen: ' + v">
                  <span class="vc-bar-val">{{ v }}</span>
                </div>
                <span class="vc-bar-label">N{{ i + 1 }}</span>
              </div>
            </div>
          </div>

          <!-- Partition Control -->
          <div class="node-actions">
            <button class="action-btn partition" 
                    (click)="togglePartition(node)"
                    [class.reconnect]="node.status === 'partitioned'">
              {{ node.status === 'partitioned' ? '🔌 Reconnect' : '✂️ Partition' }}
            </button>
            <button class="action-btn sync"
                    (click)="syncNode(node)"
                    [disabled]="node.status !== 'healthy'">
              🔄 Force Sync
            </button>
            <button class="action-btn inspect"
                    (click)="inspectNode(node)"
                    [disabled]="node.status !== 'healthy'">
              🔍 Inspect
            </button>
          </div>

          <!-- Unreachable / Partitioned overlay -->
          <div class="node-overlay" *ngIf="node.status !== 'healthy'">
            <div class="overlay-icon">{{ node.status === 'partitioned' ? '✂️' : '🔴' }}</div>
            <div class="overlay-msg">{{ node.status === 'partitioned' ? 'Network Partitioned' : 'Unreachable' }}</div>
            <div class="overlay-sub" *ngIf="node.status === 'partitioned'">
              CRDT state is accumulating locally. Will merge on reconnect.
            </div>
          </div>
        </div>
      </div>

      <!-- Snapshot Inspector Modal -->
      <div class="modal-overlay" *ngIf="inspectedSnapshot" (click)="inspectedSnapshot = null">
        <div class="modal" (click)="$event.stopPropagation()">
          <div class="modal-header">
            <h3>Node-{{ inspectedSnapshot.nodeId + 1 }} State Snapshot</h3>
            <button class="close-btn" (click)="inspectedSnapshot = null">✕</button>
          </div>
          <div class="snapshot-section">
            <div class="snapshot-label">Vector Clock</div>
            <code class="snapshot-code">{{ inspectedSnapshot.vectorClock | json }}</code>
          </div>
          <div class="snapshot-section">
            <div class="snapshot-label">Karma Counters ({{ objectKeys(inspectedSnapshot.karma).length }} users)</div>
            <div class="karma-table">
              <div *ngFor="let entry of karmaEntries(inspectedSnapshot.karma)" class="karma-row">
                <span class="karma-user">{{ entry.userId }}</span>
                <span class="karma-val">P: {{ entry.data.P?.vector | json }} → +{{ entry.data.P?.vector | sum }}</span>
                <span class="karma-val">N: {{ entry.data.N?.vector | json }} → -{{ entry.data.N?.vector | sum }}</span>
                <span class="karma-total">= {{ (entry.data.P?.vector | sum) - (entry.data.N?.vector | sum) }}⚡</span>
              </div>
            </div>
          </div>
          <div class="snapshot-section">
            <div class="snapshot-label">ORSet Favors ({{ inspectedSnapshot.favors?.elements ? objectKeys(inspectedSnapshot.favors.elements).length : 0 }} elements)</div>
            <code class="snapshot-code small">{{ inspectedSnapshot.favors | json }}</code>
          </div>
        </div>
      </div>

      <!-- Network Topology Diagram -->
      <div class="topology-section">
        <h2 class="section-title">Network Topology</h2>
        <div class="topology-diagram">
          <svg viewBox="0 0 400 280" class="topology-svg">
            <!-- Connections -->
            <line *ngFor="let edge of edges" 
                  [attr.x1]="edge.x1" [attr.y1]="edge.y1" 
                  [attr.x2]="edge.x2" [attr.y2]="edge.y2"
                  [attr.stroke]="edge.active ? '#22c55e' : '#ef4444'"
                  [attr.stroke-width]="edge.active ? '2' : '1'"
                  [attr.stroke-dasharray]="edge.active ? '0' : '6,4'"
                  stroke-opacity="0.6" />
            
            <!-- Node circles -->
            <g *ngFor="let pos of nodePositions">
              <circle [attr.cx]="pos.x" [attr.cy]="pos.y" r="36"
                      [attr.fill]="getNodeFill(pos.nodeId)"
                      [attr.stroke]="getNodeStroke(pos.nodeId)"
                      stroke-width="2" />
              <text [attr.x]="pos.x" [attr.y]="pos.y - 8" text-anchor="middle" fill="white" font-size="12" font-weight="bold">
                Node-{{ pos.nodeId + 1 }}
              </text>
              <text [attr.x]="pos.x" [attr.y]="pos.y + 8" text-anchor="middle" fill="#94a3b8" font-size="10">
                :{{ 3001 + pos.nodeId }}
              </text>
              <text [attr.x]="pos.x" [attr.y]="pos.y + 22" text-anchor="middle" fill="#64748b" font-size="9">
                {{ getNodeStatus(pos.nodeId) }}
              </text>
            </g>

            <!-- Gossip animation dots -->
            <circle *ngFor="let dot of gossipDots" 
                    [attr.cx]="dot.x" [attr.cy]="dot.y" r="4"
                    fill="#60a5fa" opacity="0.8" />
          </svg>
        </div>
        <div class="topology-legend">
          <span class="legend-item"><span class="legend-line solid"></span> Active gossip channel</span>
          <span class="legend-item"><span class="legend-line dashed"></span> Partitioned / unreachable</span>
        </div>
      </div>

    </div>
  `,
  styles: [`
    :host { display: block; font-family: 'Inter', sans-serif; background: #0a0e1a; min-height: 100vh; color: #e2e8f0; }
    .page { max-width: 1200px; margin: 0 auto; padding: 24px; }
    .page-header { margin-bottom: 24px; }
    .page-title { font-size: 28px; font-weight: 800; margin: 0 0 6px 0; }
    .page-sub { color: #64748b; font-size: 13px; margin: 0; }

    .nodes-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin-bottom: 24px; }
    
    .node-card { background: #1e293b; border: 2px solid #334155; border-radius: 16px; padding: 20px; position: relative; overflow: hidden; transition: border-color 0.3s; }
    .node-card.healthy { border-color: #22c55e44; }
    .node-card.partitioned { border-color: #f59e0b44; }
    .node-card.unreachable { border-color: #ef444444; opacity: 0.6; }

    .node-status-bar { display: flex; align-items: center; gap: 8px; margin-bottom: 16px; }
    .node-indicator { width: 10px; height: 10px; border-radius: 50%; background: #64748b; flex-shrink: 0; }
    .node-card.healthy .node-indicator { background: #22c55e; box-shadow: 0 0 8px #22c55e; animation: pulse 2s infinite; }
    .node-card.partitioned .node-indicator { background: #f59e0b; }
    .node-card.unreachable .node-indicator { background: #ef4444; }
    .node-title { font-weight: 700; font-size: 16px; color: #e2e8f0; }
    .node-port { font-family: monospace; color: #64748b; font-size: 12px; }
    .status-chip { margin-left: auto; font-size: 10px; padding: 2px 8px; border-radius: 10px; background: #0f172a; color: #64748b; text-transform: uppercase; letter-spacing: 0.05em; }
    .node-card.healthy .status-chip { color: #22c55e; }
    .node-card.partitioned .status-chip { color: #f59e0b; }
    .node-card.unreachable .status-chip { color: #ef4444; }

    .node-metrics { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 16px; }
    .metric { background: #0f172a; border-radius: 8px; padding: 8px 12px; }
    .metric-label { display: block; font-size: 10px; color: #475569; text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 2px; }
    .metric-val { font-size: 18px; font-weight: 700; color: #e2e8f0; }
    .metric-val.fast { color: #22c55e; }
    .metric-val.slow { color: #ef4444; }

    .vc-section { margin-bottom: 16px; }
    .vc-label { font-size: 10px; color: #64748b; text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 8px; }
    .vc-bars { display: flex; gap: 8px; align-items: flex-end; height: 90px; }
    .vc-bar-wrap { display: flex; flex-direction: column; align-items: center; gap: 4px; }
    .vc-bar { background: #334155; border-radius: 4px 4px 0 0; width: 32px; display: flex; align-items: flex-end; justify-content: center; padding-bottom: 2px; transition: height 0.5s ease; min-height: 20px; }
    .vc-bar.own { background: linear-gradient(180deg, #6366f1, #3b82f6); }
    .vc-bar-val { font-size: 11px; font-weight: 700; color: white; }
    .vc-bar-label { font-size: 9px; color: #64748b; }

    .node-actions { display: flex; gap: 6px; flex-wrap: wrap; }
    .action-btn { padding: 6px 10px; border: 1px solid #334155; background: #0f172a; color: #94a3b8; border-radius: 6px; cursor: pointer; font-size: 11px; font-weight: 600; transition: all 0.2s; }
    .action-btn:hover { border-color: #60a5fa44; color: #60a5fa; }
    .action-btn.partition { color: #f87171; border-color: #ef444444; }
    .action-btn.partition.reconnect { color: #4ade80; border-color: #22c55e44; }
    .action-btn:disabled { opacity: 0.3; cursor: not-allowed; }

    .node-overlay { position: absolute; inset: 0; background: rgba(10, 14, 26, 0.85); display: flex; flex-direction: column; align-items: center; justify-content: center; border-radius: 16px; backdrop-filter: blur(2px); }
    .overlay-icon { font-size: 36px; margin-bottom: 8px; }
    .overlay-msg { font-size: 14px; font-weight: 700; color: #f59e0b; margin-bottom: 6px; }
    .overlay-sub { font-size: 11px; color: #64748b; text-align: center; max-width: 180px; line-height: 1.5; }

    /* Modal */
    .modal-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.8); display: flex; align-items: center; justify-content: center; z-index: 100; }
    .modal { background: #1e293b; border: 1px solid #334155; border-radius: 16px; padding: 24px; width: 600px; max-height: 80vh; overflow-y: auto; }
    .modal-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 20px; }
    .modal-header h3 { margin: 0; font-size: 18px; }
    .close-btn { background: none; border: none; color: #64748b; font-size: 18px; cursor: pointer; }
    .snapshot-section { margin-bottom: 16px; }
    .snapshot-label { font-size: 11px; color: #64748b; text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 8px; }
    .snapshot-code { display: block; background: #0f172a; border: 1px solid #334155; border-radius: 6px; padding: 12px; font-family: monospace; font-size: 11px; color: #4ade80; white-space: pre-wrap; word-break: break-all; }
    .snapshot-code.small { max-height: 200px; overflow-y: auto; }
    .karma-table { display: flex; flex-direction: column; gap: 6px; }
    .karma-row { display: flex; gap: 10px; align-items: center; background: #0f172a; border-radius: 6px; padding: 8px 12px; font-size: 11px; font-family: monospace; flex-wrap: wrap; }
    .karma-user { color: #94a3b8; min-width: 140px; }
    .karma-val { color: #64748b; }
    .karma-total { margin-left: auto; font-weight: 700; color: #60a5fa; }

    /* Topology */
    .topology-section { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 20px; }
    .section-title { margin: 0 0 16px 0; font-size: 14px; font-weight: 600; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.05em; }
    .topology-diagram { display: flex; justify-content: center; }
    .topology-svg { width: 400px; height: 280px; }
    .topology-legend { display: flex; gap: 20px; justify-content: center; margin-top: 12px; font-size: 11px; color: #64748b; }
    .legend-item { display: flex; align-items: center; gap: 6px; }
    .legend-line { display: inline-block; width: 24px; height: 2px; background: #22c55e; }
    .legend-line.dashed { background: repeating-linear-gradient(90deg, #ef4444 0, #ef4444 4px, transparent 4px, transparent 8px); }

    @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }
  `]
})
export class NodeMonitorComponent implements OnInit, OnDestroy {
  nodes: NodeHealth[] = [];
  inspectedSnapshot: any = null;
  gossipDots: Array<{ x: number; y: number }> = [];
  
  Math = Math;

  nodePositions = [
    { nodeId: 0, x: 80, y: 140 },
    { nodeId: 1, x: 200, y: 60 },
    { nodeId: 2, x: 320, y: 140 },
  ];

  get edges() {
    const pairs = [
      { a: 0, b: 1 },
      { a: 1, b: 2 },
      { a: 0, b: 2 },
    ];
    return pairs.map(p => {
      const from = this.nodePositions[p.a];
      const to = this.nodePositions[p.b];
      const nA = this.nodes.find(n => n.nodeId === p.a);
      const nB = this.nodes.find(n => n.nodeId === p.b);
      const active = nA?.status === 'healthy' && nB?.status === 'healthy';
      return { x1: from.x, y1: from.y, x2: to.x, y2: to.y, active };
    });
  }

  private destroy$ = new Subject<void>();

  constructor(public karmaService: KarmaService) {}

  ngOnInit(): void {
    this.karmaService.nodeHealth$
      .pipe(takeUntil(this.destroy$))
      .subscribe(nodes => this.nodes = nodes);

    this.karmaService.antiEntropyEvents$
      .pipe(takeUntil(this.destroy$))
      .subscribe(() => this.animateGossip());
  }

  ngOnDestroy(): void { this.destroy$.next(); this.destroy$.complete(); }

  togglePartition(node: NodeHealth): void {
    const newState = node.status !== 'partitioned';
    this.karmaService.setPartition(node.nodeId, newState).subscribe();
  }

  syncNode(node: NodeHealth): void {
    this.karmaService.triggerManualSync(node.nodeId).subscribe();
  }

  inspectNode(node: NodeHealth): void {
    this.karmaService.getStateSnapshot(node.nodeId).subscribe(snapshot => {
      this.inspectedSnapshot = snapshot;
    });
  }

  getNodeFill(nodeId: number): string {
    const node = this.nodes.find(n => n.nodeId === nodeId);
    if (!node || node.status === 'unreachable') return '#1e293b';
    if (node.status === 'partitioned') return '#2a1f0d';
    return '#0d2a1a';
  }

  getNodeStroke(nodeId: number): string {
    const node = this.nodes.find(n => n.nodeId === nodeId);
    if (!node || node.status === 'unreachable') return '#ef4444';
    if (node.status === 'partitioned') return '#f59e0b';
    return '#22c55e';
  }

  getNodeStatus(nodeId: number): string {
    return this.nodes.find(n => n.nodeId === nodeId)?.status || '...';
  }

  formatUptime(seconds: number): string {
    if (!seconds) return '0s';
    if (seconds < 60) return `${Math.floor(seconds)}s`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
    return `${Math.floor(seconds / 3600)}h`;
  }

  objectKeys(obj: any): string[] {
    return obj ? Object.keys(obj) : [];
  }

  karmaEntries(karma: any): Array<{ userId: string; data: any }> {
    if (!karma) return [];
    return Object.entries(karma).map(([userId, data]) => ({ userId, data }));
  }

  private animateGossip(): void {
    // Flash gossip dots along edges briefly
    this.edges.forEach(edge => {
      if (!edge.active) return;
      this.gossipDots.push({
        x: (edge.x1 + edge.x2) / 2,
        y: (edge.y1 + edge.y2) / 2,
      });
    });
    setTimeout(() => this.gossipDots = [], 800);
  }
}
