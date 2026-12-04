import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { ModStepUpComponent } from './mfa/mod-step-up.component';
import { isStepUpRequiredError } from './mfa/step-up-error';
import { ModWriteError } from './mod-write-error';

/** What admin-bff's POST /bff/admin/members answers: the account made, and the generated password if there was one. */
interface Created {
  username: string;
  password: string | null;
  roles: string[];
  mustChangePassword: boolean;
}

/** One action waiting on a fresh MFA step-up; replayed exactly once when the challenge is satisfied. */
interface Pending {
  which: 'create' | 'role';
  run: () => Promise<void>;
}

/**
 * Moderator tools: add a member with a first password, and give or take a feature role.
 * Talks to admin-bff-api's /bff/admin/members/** (moderators, admins and superadmins; admin-bff decides which
 * roles each may hand out). A new member must change the password at first sign-in. A refusal that asks for a
 * fresh MFA opens the platform's challenge in place and repeats the same request once it is satisfied.
 */
@Component({
  selector: 'hug-member-tools',
  standalone: true,
  imports: [CommonModule, FormsModule, ModStepUpComponent],
  templateUrl: './member-tools.component.html',
})
export class MemberToolsComponent {
  private readonly http = inject(HttpClient);

  readonly allowed = signal<string[]>([]);
  readonly createError = signal('');
  readonly roleError = signal('');
  readonly roleDone = signal('');
  readonly created = signal<Created | null>(null);
  readonly pending = signal<Pending | null>(null);
  readonly busy = signal(false);

  username = '';
  email = '';
  password = '';
  chosen: Record<string, boolean> = {};
  roleUser = '';
  role = '';

  constructor() {
    void this.loadAllowed();
  }

  private async loadAllowed(): Promise<void> {
    const roles = await firstValueFrom(this.http.get<string[]>('/bff/admin/members/grantable-roles')).catch(
      () => [] as string[],
    );
    this.allowed.set(roles.filter((r) => r !== 'USER'));
    this.role = this.allowed()[0] ?? '';
  }

  async create(): Promise<void> {
    this.createError.set('');
    this.created.set(null);
    const roles = this.allowed().filter((r) => this.chosen[r]);
    const body = {
      username: this.username.trim(),
      email: this.email.trim() || null,
      password: this.password || null,
      roles,
    };
    await this.attempt('create', this.createError, async () => {
      const made = await firstValueFrom(this.http.post<Created>('/bff/admin/members', body));
      this.created.set(made);
      this.password = '';
    });
  }

  async change(grant: boolean): Promise<void> {
    this.roleError.set('');
    this.roleDone.set('');
    const user = encodeURIComponent(this.roleUser.trim().toLowerCase());
    const url = `/bff/admin/members/roles/${encodeURIComponent(this.role)}/${user}`;
    await this.attempt('role', this.roleError, async () => {
      await firstValueFrom(grant ? this.http.post(url, {}) : this.http.delete(url));
      this.roleDone.set(`${grant ? 'Gave' : 'Took'} ${this.role} ${grant ? 'to' : 'from'} ${this.roleUser.trim()}.`);
    });
  }

  private async attempt(which: Pending['which'], error: { set(v: string): void }, run: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    try {
      await run();
    } catch (e) {
      const err = ModWriteError.from(e);
      if (isStepUpRequiredError(err) && this.pending() === null) {
        this.pending.set({ which, run });
      } else {
        error.set(err.serverMessage ?? err.message);
      }
    } finally {
      this.busy.set(false);
    }
  }

  async stepUpSatisfied(): Promise<void> {
    const p = this.pending();
    this.pending.set(null);
    if (p) {
      await this.attempt(p.which, p.which === 'create' ? this.createError : this.roleError, p.run);
    }
  }

  stepUpDismissed(): void {
    this.pending.set(null);
  }
}
