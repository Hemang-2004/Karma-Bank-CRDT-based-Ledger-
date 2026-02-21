import { Component, OnInit, OnDestroy } from '@angular/core';
import { FormBuilder, FormGroup, Validators } from '@angular/forms';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { KarmaService, NodeHealth, KarmaUser, AntiEntropyRound } from '../../services/karma.service';

@Component({
  selector: 'app-dashboard',
  template: `
    <div class="dashboard">

      <!-- Header -->
      <header class="header">
        <div class="header-inner">
          <div class="logo">
            <span class="logo-icon">⚡</span>
            <h1>Karma Bank</h1>
            <span class="subtitle">Distributed Favor Economy — CRDT Powered</span>
          </div>
          <div class="clock-display">
            <span class="clock-label">Vector Clock</span>
            <span class="clock-value">{{ karmaService.formatVectorClock(vectorClock) }}</span>
          </div>
        </div>
      </header>

      <!-- Node Status Bar -->
      <section class="nodes-bar">
        <div *ngFor="let node of nodes" 
             class="node-pill"
             [class.healthy]="node.status === 'healthy'"
             [class.partitioned]="node.status === 'partitioned'"
             [class.unreachable]="node.status === 'unreachable'">
          <div class="node-dot"></div>
          <span class="node-name">Node-{{ node.nodeId + 1 }}</span>
          <span class="node-stats" *ngIf="node.status === 'healthy'">
            {{ node.latencyMs }}ms · vc{{ karmaService.formatVectorClock(node.vectorClock) }}
          </span>
          <span class="node-stats" *ngIf="node.status !== 'healthy'">
            {{ node.status }}
          </span>
          <button class="partition-btn"
                  (click)="togglePartition(node)"
                  [title]="node.status === 'partitioned' ? 'Reconnect node' : 'Partition node'">
            {{ node.status === 'partitioned' ? '🔌' : '✂️' }}
          </button>
        </div>
      </section>

      <div class="main-grid">

        <!-- Left Panel: Register + Users -->
        <div class="left-panel">

          <!-- Register User -->
          <div class="card">
            <h2 class="card-title">Register User</h2>
            <form [formGroup]="registerForm" (ngSubmit)="onRegister()" class="form">
              <input formControlName="username" class="input" placeholder="Username" />
              <input formControlName="email" type="email" class="input" placeholder="Email" />
              <input formControlName="skills" class="input" placeholder="Skills (comma-separated)" />
              <input formControlName="location" class="input" placeholder="Location" />
              <button type="submit" class="btn btn-primary" [disabled]="registerForm.invalid || loading">
                {{ loading ? 'Registering...' : 'Register + Get 5 Karma Credits' }}
              </button>
            </form>
            <div *ngIf="registerResult" class="result-box" [class.error]="registerError">
              {{ registerResult }}
            </div>
          </div>

          <!-- Users List -->
          <div class="card">
            <div class="card-header">
              <h2 class="card-title">Users</h2>
              <button class="btn btn-sm" (click)="karmaService.loadUsers()">↻ Refresh</button>
            </div>
            <div class="users-list">
              <div *ngFor="let user of users" class="user-row" (click)="selectUser(user)">
                <div class="user-info">
                  <span class="user-name">{{ user.username }}</span>
                  <span class="user-skills">{{ user.skills?.join(', ') || 'no skills listed' }}</span>
                </div>
                <div class="karma-badge" [class.low]="user.karma < 3">
                  ⚡ {{ user.karma }}
                </div>
              </div>
              <div *ngIf="users.length === 0" class="empty-state">
                No users yet. Register one!
              </div>
            </div>
          </div>

          <!-- Transfer Karma -->
          <div class="card" *ngIf="selectedUser">
            <h2 class="card-title">Transfer Karma from {{ selectedUser.username }}</h2>
            <form [formGroup]="transferForm" (ngSubmit)="onTransfer()" class="form">
              <select formControlName="toUserId" class="input">
                <option value="">-- Select recipient --</option>
                <option *ngFor="let u of users" [value]="u.userId"
                        [disabled]="u.userId === selectedUser.userId">
                  {{ u.username }} ({{ u.karma }} ⚡)
                </option>
              </select>
              <input formControlName="amount" type="number" class="input" placeholder="Amount" min="1" />
              <input formControlName="reason" class="input" placeholder="Reason" />
              <button type="submit" class="btn btn-primary" [disabled]="transferForm.invalid">
                Transfer Karma
              </button>
            </form>
          </div>

        </div>

        <!-- Right Panel: Gossip Logs + CRDT Inspector -->
        <div class="right-panel">

          <!-- CRDT Divergence Meter -->
          <div class="card">
            <h2 class="card-title">⚡ CRDT State Divergence</h2>
            <div class="divergence-grid">
              <div *ngFor="let node of nodes" class="divergence-row">
                <span class="node-label">Node-{{ node.nodeId + 1 }}</span>
                <div class="vector-cells">
                  <span *ngFor="let v of node.vectorClock; let i = index"
                        class="vc-cell"
                        [class.local]="i === node.nodeId"
                        [title]="'Node ' + i + ' events seen by Node ' + node.nodeId">
                    {{ v }}
                  </span>
                </div>
                <span class="divergence-score" [class.diverged]="isDiverged(node)">
                  {{ isDiverged(node) ? '⚠ Diverged' : '✓ Converged' }}
                </span>
              </div>
            </div>
          </div>

          <!-- Anti-Entropy Log -->
          <div class="card">
            <div class="card-header">
              <h2 class="card-title">🔄 Anti-Entropy Gossip Log</h2>
              <button class="btn btn-sm" (click)="triggerSync()">Force Sync</button>
            </div>
            <div class="gossip-log">
              <div *ngFor="let round of antiEntropyRounds.slice(0, 8)" class="gossip-entry">
                <div class="gossip-header">
                  <span class="round-num">#{{ round.round }}</span>
                  <span class="round-duration">{{ round.duration }}ms</span>
                  <span class="round-time">{{ round.timestamp | date:'HH:mm:ss' }}</span>
                </div>
                <div class="gossip-results">
                  <span *ngFor="let r of round.results"
                        class="peer-result"
                        [class.synced]="r.status === 'synced'"
                        [class.failed]="r.status === 'failed'"
                        [class.converged]="r.status === 'already-converged'">
                    Node-{{ r.peerId + 1 }}: {{ r.status }}
                    <span *ngIf="r.mergedItems">({{ r.mergedItems }} merged)</span>
                  </span>
                </div>
              </div>
              <div *ngIf="antiEntropyRounds.length === 0" class="empty-state">
                Waiting for gossip rounds...
              </div>
            </div>
          </div>

          <!-- CAP Theorem Explainer (live) -->
          <div class="card cap-card">
            <h2 class="card-title">📊 CAP Theorem: Live Status</h2>
            <div class="cap-grid">
              <div class="cap-item" [class.active]="healthyNodeCount >= 2">
                <div class="cap-icon">🟢</div>
                <div class="cap-label">Availability</div>
                <div class="cap-desc">{{ healthyNodeCount }}/3 nodes serving requests</div>
              </div>
              <div class="cap-item" [class.active]="isConsistent">
                <div class="cap-icon">{{ isConsistent ? '🟢' : '🟡' }}</div>
                <div class="cap-label">Consistency</div>
                <div class="cap-desc">{{ isConsistent ? 'Clocks converged' : 'Divergence detected' }}</div>
              </div>
              <div class="cap-item active">
                <div class="cap-icon">🟢</div>
                <div class="cap-label">Partition Tolerance</div>
                <div class="cap-desc">CRDTs guarantee safe merge always</div>
              </div>
            </div>
            <p class="cap-note">This system chose <strong>AP</strong> (Available + Partition-tolerant).
            CRDTs ensure eventual consistency without locks or coordination.</p>
          </div>

        </div>
      </div>
    </div>
  `,
  styles: [`
    :host { display: block; font-family: 'Inter', sans-serif; background: #0a0e1a; min-height: 100vh; color: #e2e8f0; }
    
    .header { background: linear-gradient(135deg, #1e293b 0%, #0f172a 100%); border-bottom: 1px solid #334155; padding: 16px 24px; }
    .header-inner { display: flex; align-items: center; justify-content: space-between; max-width: 1400px; margin: 0 auto; }
    .logo { display: flex; align-items: center; gap: 12px; }
    .logo-icon { font-size: 28px; }
    .logo h1 { margin: 0; font-size: 22px; font-weight: 700; background: linear-gradient(90deg, #60a5fa, #a78bfa); -webkit-background-clip: text; -webkit-text-fill-color: transparent; }
    .subtitle { font-size: 11px; color: #64748b; letter-spacing: 0.05em; }
    .clock-display { background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 8px 16px; text-align: center; }
    .clock-label { display: block; font-size: 10px; color: #64748b; text-transform: uppercase; letter-spacing: 0.1em; }
    .clock-value { font-family: 'Courier New', monospace; color: #60a5fa; font-size: 14px; font-weight: 700; }

    .nodes-bar { display: flex; gap: 12px; padding: 12px 24px; background: #0f172a; border-bottom: 1px solid #1e293b; flex-wrap: wrap; }
    .node-pill { display: flex; align-items: center; gap: 8px; background: #1e293b; border: 1px solid #334155; border-radius: 20px; padding: 6px 14px; font-size: 12px; transition: all 0.3s; }
    .node-pill.healthy { border-color: #22c55e44; }
    .node-pill.partitioned { border-color: #f59e0b44; opacity: 0.7; }
    .node-pill.unreachable { border-color: #ef444444; opacity: 0.5; }
    .node-dot { width: 8px; height: 8px; border-radius: 50%; background: #64748b; }
    .node-pill.healthy .node-dot { background: #22c55e; box-shadow: 0 0 6px #22c55e; animation: pulse 2s infinite; }
    .node-pill.partitioned .node-dot { background: #f59e0b; }
    .node-pill.unreachable .node-dot { background: #ef4444; }
    .node-name { font-weight: 600; color: #e2e8f0; }
    .node-stats { color: #64748b; font-family: monospace; font-size: 10px; }
    .partition-btn { background: none; border: none; cursor: pointer; font-size: 14px; padding: 2px; opacity: 0.6; transition: opacity 0.2s; }
    .partition-btn:hover { opacity: 1; }

    .main-grid { display: grid; grid-template-columns: 420px 1fr; gap: 20px; padding: 20px 24px; max-width: 1400px; margin: 0 auto; }

    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 20px; margin-bottom: 16px; }
    .card-title { margin: 0 0 16px 0; font-size: 14px; font-weight: 600; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.05em; }
    .card-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; }
    .card-header .card-title { margin-bottom: 0; }

    .form { display: flex; flex-direction: column; gap: 10px; }
    .input { background: #0f172a; border: 1px solid #334155; border-radius: 6px; padding: 10px 12px; color: #e2e8f0; font-size: 13px; outline: none; transition: border-color 0.2s; }
    .input:focus { border-color: #60a5fa; }
    .btn { padding: 10px 18px; border: none; border-radius: 6px; cursor: pointer; font-size: 13px; font-weight: 600; transition: all 0.2s; }
    .btn-primary { background: linear-gradient(135deg, #3b82f6, #6366f1); color: white; }
    .btn-primary:hover { opacity: 0.9; transform: translateY(-1px); }
    .btn-primary:disabled { opacity: 0.5; cursor: not-allowed; transform: none; }
    .btn-sm { padding: 6px 12px; font-size: 11px; background: #334155; color: #94a3b8; border-radius: 6px; border: none; cursor: pointer; }
    .btn-sm:hover { background: #475569; }

    .result-box { margin-top: 10px; padding: 10px; border-radius: 6px; font-size: 12px; background: #0d2a1a; border: 1px solid #22c55e44; color: #4ade80; }
    .result-box.error { background: #2a0d0d; border-color: #ef444444; color: #f87171; }

    .users-list { max-height: 280px; overflow-y: auto; }
    .user-row { display: flex; align-items: center; justify-content: space-between; padding: 10px; border-radius: 8px; cursor: pointer; transition: background 0.15s; border: 1px solid transparent; }
    .user-row:hover { background: #0f172a; border-color: #334155; }
    .user-info { display: flex; flex-direction: column; gap: 2px; }
    .user-name { font-size: 13px; font-weight: 600; color: #e2e8f0; }
    .user-skills { font-size: 10px; color: #64748b; }
    .karma-badge { background: #1e3a5f; border: 1px solid #3b82f644; padding: 4px 10px; border-radius: 12px; font-size: 12px; font-weight: 700; color: #60a5fa; }
    .karma-badge.low { background: #3a1e1e; border-color: #ef444444; color: #f87171; }

    .empty-state { text-align: center; color: #475569; padding: 20px; font-size: 13px; }

    /* Divergence grid */
    .divergence-grid { display: flex; flex-direction: column; gap: 10px; }
    .divergence-row { display: flex; align-items: center; gap: 12px; }
    .node-label { font-size: 12px; color: #64748b; width: 60px; }
    .vector-cells { display: flex; gap: 4px; }
    .vc-cell { width: 36px; height: 36px; border-radius: 6px; background: #0f172a; border: 1px solid #334155; display: flex; align-items: center; justify-content: center; font-family: monospace; font-size: 14px; font-weight: 700; color: #94a3b8; }
    .vc-cell.local { background: #1e3a5f; border-color: #3b82f644; color: #60a5fa; }
    .divergence-score { font-size: 11px; font-weight: 600; color: #22c55e; }
    .divergence-score.diverged { color: #f59e0b; }

    /* Gossip log */
    .gossip-log { max-height: 280px; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; }
    .gossip-entry { background: #0f172a; border: 1px solid #1e293b; border-radius: 8px; padding: 10px; }
    .gossip-header { display: flex; gap: 10px; align-items: center; margin-bottom: 6px; }
    .round-num { font-weight: 700; color: #6366f1; font-size: 12px; }
    .round-duration { color: #64748b; font-size: 11px; }
    .round-time { margin-left: auto; color: #475569; font-size: 10px; font-family: monospace; }
    .gossip-results { display: flex; gap: 6px; flex-wrap: wrap; }
    .peer-result { font-size: 10px; padding: 2px 8px; border-radius: 10px; background: #1e293b; color: #64748b; border: 1px solid #334155; }
    .peer-result.synced { background: #0d2a1a; border-color: #22c55e44; color: #4ade80; }
    .peer-result.failed { background: #2a0d0d; border-color: #ef444444; color: #f87171; }
    .peer-result.converged { background: #1a1e2a; border-color: #3b82f644; color: #60a5fa; }

    /* CAP card */
    .cap-card { background: linear-gradient(135deg, #1a1e2a, #1e293b); }
    .cap-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-bottom: 14px; }
    .cap-item { background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 12px; text-align: center; opacity: 0.5; }
    .cap-item.active { opacity: 1; border-color: #22c55e44; }
    .cap-icon { font-size: 20px; margin-bottom: 4px; }
    .cap-label { font-size: 11px; font-weight: 700; color: #94a3b8; margin-bottom: 4px; }
    .cap-desc { font-size: 10px; color: #64748b; }
    .cap-note { font-size: 11px; color: #94a3b8; margin: 0; line-height: 1.6; }
    .cap-note strong { color: #60a5fa; }

    @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }
    
    select.input { appearance: none; }
  `]
})
export class DashboardComponent implements OnInit, OnDestroy {
  nodes: NodeHealth[] = [];
  users: KarmaUser[] = [];
  antiEntropyRounds: AntiEntropyRound[] = [];
  vectorClock: number[] = [0, 0, 0];
  selectedUser: KarmaUser | null = null;
  loading = false;
  registerResult = '';
  registerError = false;

  registerForm: FormGroup;
  transferForm: FormGroup;

  private destroy$ = new Subject<void>();

  constructor(
    public karmaService: KarmaService,
    private fb: FormBuilder
  ) {
    this.registerForm = this.fb.group({
      username: ['', [Validators.required, Validators.minLength(2)]],
      email: ['', [Validators.required, Validators.email]],
      skills: [''],
      location: ['']
    });

    this.transferForm = this.fb.group({
      toUserId: ['', Validators.required],
      amount: [1, [Validators.required, Validators.min(1)]],
      reason: ['Karma transfer']
    });
  }

  ngOnInit(): void {
    this.karmaService.nodeHealth$
      .pipe(takeUntil(this.destroy$))
      .subscribe(nodes => this.nodes = nodes);

    this.karmaService.users$
      .pipe(takeUntil(this.destroy$))
      .subscribe(users => this.users = users);

    this.karmaService.antiEntropyEvents$
      .pipe(takeUntil(this.destroy$))
      .subscribe(rounds => this.antiEntropyRounds = rounds);

    this.karmaService.vectorClock$
      .pipe(takeUntil(this.destroy$))
      .subscribe(vc => this.vectorClock = vc);

    this.karmaService.loadUsers();
    this.karmaService.loadFavors();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  onRegister(): void {
    if (this.registerForm.invalid) return;
    this.loading = true;
    this.registerResult = '';

    const { username, email, skills, location } = this.registerForm.value;
    const skillsArray = skills.split(',').map((s: string) => s.trim()).filter(Boolean);

    this.karmaService.registerUser({ username, email, skills: skillsArray, location })
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          this.registerResult = `✓ ${username} registered! UserID: ${res.userId}. Got 5 ⚡ welcome credits.`;
          this.registerError = false;
          this.registerForm.reset();
          this.loading = false;
        },
        error: (err) => {
          this.registerResult = `Error: ${err.error?.error || err.message}`;
          this.registerError = true;
          this.loading = false;
        }
      });
  }

  selectUser(user: KarmaUser): void {
    this.selectedUser = user;
    this.transferForm.reset({ amount: 1, reason: 'Karma transfer' });
  }

  onTransfer(): void {
    if (!this.selectedUser || this.transferForm.invalid) return;
    const { toUserId, amount, reason } = this.transferForm.value;

    this.karmaService.transferKarma(this.selectedUser.userId, toUserId, amount, reason)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: () => {
          this.selectedUser = null;
          this.transferForm.reset();
        },
        error: (err) => alert(`Transfer failed: ${err.error?.error}`)
      });
  }

  togglePartition(node: NodeHealth): void {
    const newState = node.status !== 'partitioned';
    this.karmaService.setPartition(node.nodeId, newState).subscribe();
  }

  triggerSync(): void {
    const healthyNode = this.nodes.find(n => n.status === 'healthy');
    if (healthyNode) {
      this.karmaService.triggerManualSync(healthyNode.nodeId).subscribe();
    }
  }

  get healthyNodeCount(): number {
    return this.nodes.filter(n => n.status === 'healthy').length;
  }

  get isConsistent(): boolean {
    const clocks = this.nodes.filter(n => n.status === 'healthy').map(n => n.vectorClock);
    if (clocks.length < 2) return true;
    return clocks.every(c => JSON.stringify(c) === JSON.stringify(clocks[0]));
  }

  isDiverged(node: NodeHealth): boolean {
    if (!node.vectorClock) return false;
    const others = this.nodes.filter(n => n.nodeId !== node.nodeId && n.status === 'healthy');
    return others.some(other => 
      JSON.stringify(other.vectorClock) !== JSON.stringify(node.vectorClock)
    );
  }
}
