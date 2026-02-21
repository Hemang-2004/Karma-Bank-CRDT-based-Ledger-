import { NgModule } from '@angular/core';
import { BrowserModule } from '@angular/platform-browser';
import { BrowserAnimationsModule } from '@angular/platform-browser/animations';
import { HttpClientModule } from '@angular/common/http';
import { ReactiveFormsModule, FormsModule } from '@angular/forms';
import { RouterModule, Routes } from '@angular/router';

import { AppComponent } from './app.component';
import { DashboardComponent } from './components/dashboard/dashboard.component';
import { NodeMonitorComponent } from './components/node-monitor/node-monitor.component';
import { FavorBoardComponent } from './components/favor-board/favor-board.component';
import { KarmaWalletComponent } from './components/karma-wallet/karma-wallet.component';

const routes: Routes = [
  { path: '', component: DashboardComponent },
  { path: 'favors', component: FavorBoardComponent },
  { path: 'wallet', component: KarmaWalletComponent },
  { path: 'nodes', component: NodeMonitorComponent },
  { path: '**', redirectTo: '' }
];

@NgModule({
  declarations: [
    AppComponent,
    DashboardComponent,
    NodeMonitorComponent,
    FavorBoardComponent,
    KarmaWalletComponent,
  ],
  imports: [
    BrowserModule,
    BrowserAnimationsModule,
    HttpClientModule,
    ReactiveFormsModule,
    FormsModule,
    RouterModule.forRoot(routes),
  ],
  bootstrap: [AppComponent]
})
export class AppModule {}
