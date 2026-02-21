import { Component } from '@angular/core';

@Component({
  selector: 'app-root',
  template: `
    <nav class="nav">
      <a routerLink="/" routerLinkActive="active" [routerLinkActiveOptions]="{exact:true}" class="nav-link">
        ⚡ Dashboard
      </a>
      <a routerLink="/favors" routerLinkActive="active" class="nav-link">
        🤝 Favor Board
      </a>
      <a routerLink="/nodes" routerLinkActive="active" class="nav-link">
        🌐 Node Monitor
      </a>
    </nav>
    <router-outlet></router-outlet>
  `,
  styles: [`
    .nav {
      background: #0f172a;
      border-bottom: 1px solid #1e293b;
      padding: 0 24px;
      display: flex;
      gap: 4px;
    }
    .nav-link {
      display: inline-block;
      padding: 14px 18px;
      color: #64748b;
      text-decoration: none;
      font-size: 13px;
      font-weight: 600;
      border-bottom: 2px solid transparent;
      transition: all 0.2s;
      font-family: 'Inter', sans-serif;
    }
    .nav-link:hover { color: #e2e8f0; }
    .nav-link.active { color: #60a5fa; border-bottom-color: #60a5fa; }
  `]
})
export class AppComponent {}
