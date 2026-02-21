import { Component, OnInit, OnDestroy } from '@angular/core';
import { FormBuilder, FormGroup, Validators } from '@angular/forms';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { KarmaService, Favor, KarmaUser } from '../../services/karma.service';

@Component({
  selector: 'app-favor-board',
  template: `
    <div class="page">
      <div class="page-header">
        <h1 class="page-title">🤝 Favor Board</h1>
        <p class="page-sub">Offers and requests stored in an ORSet CRDT — safe concurrent add/remove</p>
      </div>

      <div class="board-grid">

        <!-- Post a Favor -->
        <div class="card">
          <h2 class="card-title">Post a Favor</h2>
          <form [formGroup]="favorForm" (ngSubmit)="onPost()" class="form">
            <select formControlName="type" class="input">
              <option value="offer">I'm offering help</option>
              <option value="request">I need help</option>
            </select>
            <input formControlName="title" class="input" placeholder="e.g. Python tutoring for 1 hour" />
            <textarea formControlName="description" class="input textarea" placeholder="Describe what you can offer or what you need..."></textarea>
            <select formControlName="category" class="input">
              <option value="tech">💻 Tech & Coding</option>
              <option value="transport">🚗 Transport</option>
              <option value="food">🍕 Food & Cooking</option>
              <option value="education">📚 Education</option>
              <option value="health">🏃 Health & Fitness</option>
              <option value="creative">🎨 Creative</option>
              <option value="general">⭐ General</option>
            </select>
            <div class="form-row">
              <div class="input-group">
                <label class="input-label">Duration (hours)</label>
                <input formControlName="duration" type="number" class="input" min="1" max="40" />
              </div>
              <div class="input-group">
                <label class="input-label">Your User</label>
                <select formControlName="offeredByUserId" class="input">
                  <option value="">-- Select yourself --</option>
                  <option *ngFor="let u of users" [value]="u.userId">{{ u.username }} ({{ u.karma }}⚡)</option>
                </select>
              </div>
            </div>
            <button type="submit" class="btn btn-primary" [disabled]="favorForm.invalid || posting">
              {{ posting ? 'Posting...' : 'Post Favor (free — earns karma when accepted)' }}
            </button>
          </form>
        </div>

        <!-- Favor Listings -->
        <div class="listings">
          <div class="listings-header">
            <h2 class="card-title">Active Favors ({{ favors.length }})</h2>
            <div class="filter-btns">
              <button class="filter-btn" [class.active]="filter === 'all'" (click)="filter = 'all'">All</button>
              <button class="filter-btn" [class.active]="filter === 'offer'" (click)="filter = 'offer'">Offers</button>
              <button class="filter-btn" [class.active]="filter === 'request'" (click)="filter = 'request'">Requests</button>
            </div>
          </div>

          <div class="favor-grid">
            <div *ngFor="let favor of filteredFavors" class="favor-card" [class.offer]="favor.type === 'offer'" [class.request]="favor.type === 'request'">
              <div class="favor-header">
                <span class="favor-type-badge">{{ favor.type === 'offer' ? '🟢 Offer' : '🔵 Request' }}</span>
                <span class="favor-category">{{ getCategoryEmoji(favor.category) }} {{ favor.category }}</span>
                <span class="favor-node">Node-{{ favor.createdOnNode + 1 }}</span>
              </div>
              <h3 class="favor-title">{{ favor.title }}</h3>
              <p class="favor-desc">{{ favor.description }}</p>
              <div class="favor-footer">
                <span class="favor-cost">⚡ {{ favor.duration }} karma credit{{ favor.duration !== 1 ? 's' : '' }}</span>
                <div class="favor-actions">
                  <button class="btn btn-accept" (click)="acceptFavor(favor)">Accept</button>
                  <button class="btn btn-remove" (click)="removeFavor(favor.favorId)">✕</button>
                </div>
              </div>
              <div class="crdt-info">
                <span class="crdt-label">ORSet ID: {{ favor.favorId }}</span>
              </div>
            </div>

            <div *ngIf="filteredFavors.length === 0" class="empty-state">
              <div class="empty-icon">📭</div>
              <p>No favors posted yet. Be the first!</p>
            </div>
          </div>
        </div>
      </div>

      <!-- Accept Dialog -->
      <div class="modal-overlay" *ngIf="acceptingFavor" (click)="cancelAccept()">
        <div class="modal" (click)="$event.stopPropagation()">
          <h3 class="modal-title">Accept Favor</h3>
          <p>You're about to spend <strong>{{ acceptingFavor.duration }} ⚡</strong> to get:</p>
          <p class="modal-favor-title">{{ acceptingFavor.title }}</p>
          <label class="input-label">Select your user account</label>
          <select [(ngModel)]="acceptorUserId" class="input">
            <option value="">-- Select yourself --</option>
            <option *ngFor="let u of users" [value]="u.userId"
                    [disabled]="u.karma < acceptingFavor.duration">
              {{ u.username }} ({{ u.karma }}⚡) {{ u.karma < acceptingFavor.duration ? '— insufficient karma' : '' }}
            </option>
          </select>
          <div class="modal-actions">
            <button class="btn btn-primary" (click)="confirmAccept()" [disabled]="!acceptorUserId">Confirm</button>
            <button class="btn btn-remove" (click)="cancelAccept()">Cancel</button>
          </div>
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

    .board-grid { display: grid; grid-template-columns: 360px 1fr; gap: 20px; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 20px; }
    .card-title { margin: 0 0 16px 0; font-size: 14px; font-weight: 600; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.05em; }

    .form { display: flex; flex-direction: column; gap: 10px; }
    .input { background: #0f172a; border: 1px solid #334155; border-radius: 6px; padding: 10px 12px; color: #e2e8f0; font-size: 13px; outline: none; width: 100%; box-sizing: border-box; }
    .input:focus { border-color: #60a5fa; }
    .textarea { min-height: 80px; resize: vertical; }
    .form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .input-group { display: flex; flex-direction: column; gap: 4px; }
    .input-label { font-size: 11px; color: #64748b; }

    .btn { padding: 8px 16px; border: none; border-radius: 6px; cursor: pointer; font-size: 12px; font-weight: 600; transition: all 0.2s; }
    .btn-primary { background: linear-gradient(135deg, #3b82f6, #6366f1); color: white; }
    .btn-primary:disabled { opacity: 0.5; cursor: not-allowed; }
    .btn-accept { background: #0d2a1a; border: 1px solid #22c55e44; color: #4ade80; }
    .btn-accept:hover { background: #22c55e22; }
    .btn-remove { background: #2a0d0d; border: 1px solid #ef444444; color: #f87171; }

    .listings { }
    .listings-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; }
    .filter-btns { display: flex; gap: 6px; }
    .filter-btn { padding: 5px 12px; border: 1px solid #334155; background: #1e293b; color: #64748b; border-radius: 16px; cursor: pointer; font-size: 11px; font-weight: 600; }
    .filter-btn.active { background: #1e3a5f; border-color: #3b82f644; color: #60a5fa; }

    .favor-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 14px; }
    .favor-card { background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 14px; }
    .favor-card.offer { border-left: 3px solid #22c55e; }
    .favor-card.request { border-left: 3px solid #3b82f6; }
    .favor-header { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; font-size: 10px; }
    .favor-type-badge { font-weight: 600; }
    .favor-category { color: #64748b; }
    .favor-node { margin-left: auto; background: #0f172a; padding: 2px 6px; border-radius: 4px; color: #475569; }
    .favor-title { font-size: 14px; font-weight: 600; margin: 0 0 6px 0; color: #e2e8f0; }
    .favor-desc { font-size: 12px; color: #94a3b8; margin: 0 0 12px 0; line-height: 1.5; }
    .favor-footer { display: flex; align-items: center; justify-content: space-between; }
    .favor-cost { font-size: 12px; font-weight: 700; color: #60a5fa; }
    .favor-actions { display: flex; gap: 6px; }
    .crdt-info { margin-top: 8px; padding-top: 8px; border-top: 1px solid #0f172a; }
    .crdt-label { font-size: 9px; color: #334155; font-family: monospace; }

    .empty-state { grid-column: 1/-1; text-align: center; padding: 40px; color: #475569; }
    .empty-icon { font-size: 40px; margin-bottom: 10px; }

    /* Modal */
    .modal-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.7); display: flex; align-items: center; justify-content: center; z-index: 100; }
    .modal { background: #1e293b; border: 1px solid #334155; border-radius: 16px; padding: 28px; width: 400px; }
    .modal-title { margin: 0 0 16px; font-size: 18px; font-weight: 700; }
    .modal-favor-title { font-size: 15px; font-weight: 600; color: #60a5fa; margin-bottom: 16px; }
    .modal-actions { display: flex; gap: 10px; margin-top: 16px; }
  `]
})
export class FavorBoardComponent implements OnInit, OnDestroy {
  favors: Favor[] = [];
  users: KarmaUser[] = [];
  filter: 'all' | 'offer' | 'request' = 'all';
  posting = false;
  acceptingFavor: Favor | null = null;
  acceptorUserId = '';
  
  favorForm: FormGroup;
  private destroy$ = new Subject<void>();

  constructor(public karmaService: KarmaService, private fb: FormBuilder) {
    this.favorForm = this.fb.group({
      type: ['offer', Validators.required],
      title: ['', Validators.required],
      description: [''],
      category: ['general'],
      duration: [1, [Validators.required, Validators.min(1)]],
      offeredByUserId: ['', Validators.required],
    });
  }

  ngOnInit(): void {
    this.karmaService.favors$.pipe(takeUntil(this.destroy$)).subscribe(f => this.favors = f);
    this.karmaService.users$.pipe(takeUntil(this.destroy$)).subscribe(u => this.users = u);
    this.karmaService.loadFavors();
    this.karmaService.loadUsers();
  }

  ngOnDestroy(): void { this.destroy$.next(); this.destroy$.complete(); }

  get filteredFavors(): Favor[] {
    if (this.filter === 'all') return this.favors;
    return this.favors.filter(f => f.type === this.filter);
  }

  onPost(): void {
    if (this.favorForm.invalid) return;
    this.posting = true;
    this.karmaService.postFavor(this.favorForm.value)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: () => { this.favorForm.patchValue({ title: '', description: '' }); this.posting = false; },
        error: (e) => { alert(`Error: ${e.error?.error || e.message}`); this.posting = false; }
      });
  }

  acceptFavor(favor: Favor): void {
    this.acceptingFavor = favor;
    this.acceptorUserId = '';
  }

  cancelAccept(): void { this.acceptingFavor = null; }

  confirmAccept(): void {
    if (!this.acceptingFavor || !this.acceptorUserId) return;
    this.karmaService.acceptFavor(this.acceptingFavor.favorId, this.acceptorUserId)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: () => { this.acceptingFavor = null; this.acceptorUserId = ''; },
        error: (e) => alert(`Error: ${e.error?.error}`)
      });
  }

  removeFavor(favorId: string): void {
    if (confirm('Remove this favor? (Tombstone will propagate to all nodes)')) {
      this.karmaService.removeFavor(favorId).subscribe();
    }
  }

  getCategoryEmoji(cat: string): string {
    const map: Record<string, string> = {
      tech: '💻', transport: '🚗', food: '🍕', education: '📚',
      health: '🏃', creative: '🎨', general: '⭐'
    };
    return map[cat] || '⭐';
  }
}
