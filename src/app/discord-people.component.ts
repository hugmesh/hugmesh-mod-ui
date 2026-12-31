import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { bridgeFailure, safeInvite } from './discord-bridge.component';
import { SessionService } from './session.service';

interface Role { id: string; name: string; assignable: boolean; powerful: boolean }
interface Person { id: string; name: string; username: string; roles: string[] }
interface Channel { id: string; name: string; topic: string; slowmode: number; editable: boolean }
interface View {
  can_roles: boolean; can_channels: boolean; grant_url: string | null; more_people: boolean;
  roles: Role[]; people: Person[]; channels: Channel[];
}
type Draft = Pick<Channel, 'name' | 'topic' | 'slowmode'>;

const BASE = '/bff/mod/discord-bridge/servers';
/** Discord's own steps for slow mode, in seconds. */
export const SLOW_MODES: readonly { seconds: number; label: string }[] = [
  { seconds: 0, label: 'Off' }, { seconds: 5, label: '5 seconds' }, { seconds: 10, label: '10 seconds' },
  { seconds: 15, label: '15 seconds' }, { seconds: 30, label: '30 seconds' }, { seconds: 60, label: '1 minute' },
  { seconds: 120, label: '2 minutes' }, { seconds: 300, label: '5 minutes' }, { seconds: 600, label: '10 minutes' },
  { seconds: 900, label: '15 minutes' }, { seconds: 1800, label: '30 minutes' }, { seconds: 3600, label: '1 hour' },
  { seconds: 7200, label: '2 hours' }, { seconds: 21600, label: '6 hours' },
];
const SHOWN = 25;

/**
 * The people of a Discord server with their roles, and its channels' settings (ROLE_MOD / ROLE_ADMIN, route-guarded).
 * A role changes at once, a channel when its "Save" is pressed. Nobody is messaged about either.
 */
@Component({
  selector: 'hug-discord-people',
  standalone: true,
  imports: [FormsModule, RouterLink],
  templateUrl: './discord-people.component.html',
  styleUrl: './discord-people.component.scss',
})
export class DiscordPeopleComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly session = inject(SessionService);

  readonly servers = signal<{ id: string; name: string }[]>([]);
  readonly server = signal('');
  readonly view = signal<View | null>(null);
  readonly loaded = signal(false);
  readonly error = signal('');
  readonly search = signal('');
  /** The person or channel that is open for changes. */
  readonly openId = signal('');
  /** What is being changed now: only one thing at a time. */
  readonly busy = signal('');
  readonly note = signal<{ id: string; text: string; bad: boolean } | null>(null);
  readonly draft = signal<Draft>({ name: '', topic: '', slowmode: 0 });

  /** Discord id to the account here, for people who linked their Discord account. Empty when that cannot be read. */
  readonly accounts = signal<Record<string, string>>({});

  readonly grant = computed(() => safeInvite(this.view()?.grant_url));
  readonly found = computed(() => {
    const words = this.search().trim().toLowerCase();
    return (this.view()?.people ?? []).filter((p) => !words || `${p.name} ${p.username} ${this.accounts()[p.id] ?? ''}`.toLowerCase().includes(words));
  });
  readonly people = computed(() => this.found().slice(0, SHOWN));
  /** What this moderator may give: the server lets the bot, and power over others is for administrators. */
  readonly roles = computed(() => {
    const admin = this.session.isAdmin();
    return (this.view()?.roles ?? []).filter((r) => r.assignable && (admin || !r.powerful));
  });

  async ngOnInit(): Promise<void> {
    void this.loadAccounts();
    try {
      const { servers } = await firstValueFrom(this.http.get<{ servers: { id: string; name: string }[] }>(BASE));
      this.servers.set(servers ?? []);
      if (servers?.length) await this.show(servers[0].id);
    } catch (e) {
      this.error.set(bridgeFailure(e));
    } finally {
      this.loaded.set(true);
    }
  }

  private async loadAccounts(): Promise<void> {
    try {
      const all = await firstValueFrom(this.http.get<{ discordId: string; username: string }[]>('/bff/user/discord/accounts'));
      this.accounts.set(Object.fromEntries((all ?? []).map((a) => [a.discordId, a.username])));
    } catch {
      this.accounts.set({});
    }
  }

  async show(server: string): Promise<void> {
    this.server.set(server);
    this.view.set(null);
    this.error.set('');
    this.openId.set('');
    this.note.set(null);
    try {
      const view = await firstValueFrom(this.http.get<View>(`${BASE}/${server}/manage`));
      if (this.server() === server) this.view.set(view);
    } catch (e) {
      if (this.server() === server) this.error.set(bridgeFailure(e));
    }
  }

  namesOf(p: Person): string {
    const names = (this.view()?.roles ?? []).filter((r) => p.roles.includes(r.id)).map((r) => r.name);
    return names.length ? names.join(', ') : 'No roles';
  }

  /** The steps, and the channel's own value when it is none of them. */
  slowModes(now: number) {
    return SLOW_MODES.some((s) => s.seconds === now) ? SLOW_MODES : [...SLOW_MODES, { seconds: now, label: `${now} seconds` }];
  }

  toggle(id: string, channel?: Channel): void {
    this.openId.update((o) => (o === id ? '' : id));
    this.note.set(null);
    if (channel) this.draft.set({ name: channel.name, topic: channel.topic, slowmode: channel.slowmode });
  }

  edit(change: Partial<Draft>): void {
    this.draft.update((d) => ({ ...d, ...change }));
  }

  /** Only what differs, so that a change somebody else made meanwhile stays. */
  changes(c: Channel): Partial<Draft> {
    const d = this.draft();
    return {
      ...(d.name.trim() && d.name.trim() !== c.name ? { name: d.name.trim() } : {}),
      ...(d.topic !== c.topic ? { topic: d.topic } : {}),
      ...(+d.slowmode !== c.slowmode ? { slowmode: +d.slowmode } : {}),
    };
  }

  changed(c: Channel): boolean {
    return Object.keys(this.changes(c)).length > 0;
  }

  async setRole(p: Person, r: Role, box: HTMLInputElement): Promise<void> {
    const give = box.checked;
    const done = await this.change(p.id, async (server) => {
      const now = await firstValueFrom(this.http.put<{ roles: string[] }>(`${BASE}/${server}/people/${p.id}/roles/${r.id}`, { give }));
      this.patch(server, (v) => ({ ...v, people: v.people.map((x) => (x.id === p.id ? { ...x, roles: now.roles } : x)) }));
      return give ? `${p.name} has the role ${r.name} now.` : `${p.name} no longer has the role ${r.name}.`;
    });
    if (!done) box.checked = !give;
  }

  async saveChannel(c: Channel): Promise<void> {
    await this.change(c.id, async (server) => {
      const now = await firstValueFrom(this.http.put<Channel>(`${BASE}/${server}/channels/${c.id}`, this.changes(c)));
      this.patch(server, (v) => ({ ...v, channels: v.channels.map((x) => (x.id === c.id ? { ...x, ...now } : x)) }));
      this.draft.set({ name: now.name, topic: now.topic, slowmode: now.slowmode });
      return 'Saved.';
    });
  }

  private patch(server: string, how: (v: View) => View): void {
    if (this.server() === server) this.view.update((v) => v && how(v));
  }

  private async change(id: string, work: (server: string) => Promise<string>): Promise<boolean> {
    if (this.busy()) return false;
    this.busy.set(id);
    this.note.set(null);
    try {
      this.note.set({ id, text: await work(this.server()), bad: false });
      return true;
    } catch (e) {
      this.note.set({ id, text: bridgeFailure(e), bad: true });
      return false;
    } finally {
      this.busy.set('');
    }
  }
}
