import { Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';

interface Channel { id: string; name: string }
interface Server { id: string; name: string; channels: Channel[] }
type RoomState = 'ok' | 'invite' | 'encrypted' | 'unreachable';
interface Link {
  discord_channel_id: string; matrix_room_id: string; pinned: boolean; channel: string | null; server: string | null;
  room_state?: RoomState | null; bot_user?: string | null;
}

const BASE = '/bff/mod/discord-bridge';
const INVITE_PREFIX = 'https://discord.com/oauth2/authorize?';

/** The bridge's link for adding its bot to a server, kept only when it is Discord's own authorize page. */
export function safeInvite(url: unknown): string | null {
  return typeof url === 'string' && url.startsWith(INVITE_PREFIX) && !/\s/.test(url) ? url : null;
}

/** The room id in what was typed: the id itself, or the address of the room's page in the chat. */
export function roomIdFrom(text: string): string {
  const typed = text.trim();
  const m = /\/rooms\/([^/?#]+)/.exec(typed);
  if (!m) return typed;
  try { return decodeURIComponent(m[1]); } catch { return typed; }
}

/** What still keeps a bridge from working, in plain words; null when nothing does (or an older bridge does not say). */
export function roomProblem(l: Link): string | null {
  switch (l.room_state) {
    case 'invite': return `Not working yet: invite ${l.bot_user ?? 'the bridge bot'} to this Matrix room. It joins by itself.`;
    case 'encrypted': return 'Not working: this room is encrypted, so the bot cannot read it. Use a room without encryption.';
    case 'unreachable': return 'The chat server did not answer. Reload this page in a moment.';
    default: return null;
  }
}

/** Plain words for a failed bridge call; the bridge's own sentence wins when it sent one. */
export function bridgeFailure(err: unknown): string {
  const e = err as HttpErrorResponse;
  const said = (e?.error as { error?: string } | null)?.error;
  if (e?.status === 503) return 'The Discord bridge is not set up on this mesh yet.';
  if (e?.status === 502) return 'The Discord bridge could not be reached. Try again in a moment.';
  if (e?.status === 401 || e?.status === 403) return 'You need to be a moderator to manage bridges.';
  if (said) return said.charAt(0).toUpperCase() + said.slice(1) + '.';
  return 'That did not work. Try again.';
}

/**
 * Bridge Discord channels to Matrix rooms (ROLE_MOD / ROLE_ADMIN, route-guarded). One Discord channel is linked to
 * one Matrix room; several links can be in force at once. The bridge bot has to be in the Discord server first,
 * which is what makes its channels appear in the list; the page offers Discord's own link for adding it.
 */
@Component({
  selector: 'hug-discord-bridge',
  standalone: true,
  imports: [FormsModule],
  template: `
    <section class="hug-discord-bridge" data-testid="discord-bridge-view" aria-labelledby="db-heading">
      <h2 id="db-heading">Discord bridges</h2>
      <p class="intro">
        Link a Discord channel to a Matrix room and their messages flow both ways. Add the bridge bot to the Discord
        server first; its text channels then show up below. A channel can be linked to one room.
      </p>

      @if (error()) { <p class="note error" role="alert" data-testid="db-error">{{ error() }}</p> }
      @if (note()) { <p class="note" role="status" data-testid="db-note">{{ note() }}</p> }

      <h3 id="db-bot-heading">Add the bot to a Discord server</h3>
      @if (invite()) {
        <p>
          <a [href]="invite()" target="_blank" rel="noopener noreferrer" data-testid="db-invite">Add the bridge bot to a Discord server</a>
          (opens Discord). You need the Manage Server permission there. The bot asks only to see channels, read their
          history and send messages. Come back and reload this page once it has joined.
        </p>
      } @else if (loaded() && !error()) {
        <p data-testid="db-no-invite">The bridge bot has not signed in to Discord yet, so there is no link to add it.</p>
      }

      <h3 id="db-add-heading">Link a channel</h3>
      @if (servers().length === 0 && loaded()) {
        <p data-testid="db-no-servers">The bot has not joined any Discord server yet.</p>
      } @else {
        <form (ngSubmit)="add()" aria-labelledby="db-add-heading">
          <label for="db-channel">Discord channel</label>
          <select id="db-channel" name="channel" [(ngModel)]="channelId" data-testid="db-channel">
            <option value="">Pick a channel</option>
            @for (s of servers(); track s.id) {
              <optgroup [label]="s.name">
                @for (c of s.channels; track c.id) { <option [value]="c.id">#{{ c.name }}</option> }
              </optgroup>
            }
          </select>
          <label for="db-room">Matrix room</label>
          <input id="db-room" name="room" [(ngModel)]="roomId" placeholder="!room:example.org" data-testid="db-room"
                 aria-describedby="db-room-help" autocomplete="off" />
          <p class="help" id="db-room-help">The address of the room's page in the chat (it contains /rooms/), or the room's id, which starts with an exclamation mark.</p>
          <button type="submit" data-testid="db-add" [disabled]="busy() || !channelId || !roomId.trim()">Bridge them</button>
        </form>
      }

      <h3 id="db-links-heading">Bridges in force</h3>
      @if (links().length === 0) {
        <p data-testid="db-no-links">Nothing is bridged yet.</p>
      } @else {
        <ul class="links" aria-labelledby="db-links-heading">
          @for (l of links(); track l.discord_channel_id) {
            <li [attr.data-testid]="'db-link-' + l.discord_channel_id">
              <span>{{ l.server ?? 'Discord' }} <strong>#{{ l.channel ?? l.discord_channel_id }}</strong>
                ↔ <code>{{ l.matrix_room_id }}</code>@if (l.pinned) { <em> (set by the operator)</em> }</span>
              @if (problem(l); as p) { <p class="problem" [attr.data-testid]="'db-problem-' + l.discord_channel_id">{{ p }}</p> }
              @if (!l.pinned) {
                <button type="button" (click)="remove(l)" [disabled]="busy()" [attr.data-testid]="'db-remove-' + l.discord_channel_id">Stop bridging</button>
              }
            </li>
          }
        </ul>
      }
    </section>
  `,
  styles: [`
    form { display: grid; gap: .4rem; max-width: 34rem; }
    .links { list-style: none; padding: 0; display: grid; gap: .5rem; }
    .links li { display: flex; gap: .8rem; align-items: center; flex-wrap: wrap; }
    .note.error { color: #b00020; }
    .links .problem { margin: 0; flex-basis: 100%; order: 1; }
    .help { margin: 0; font-size: .85rem; }
  `],
})
export class DiscordBridgeComponent implements OnInit {
  private readonly http = inject(HttpClient);

  readonly servers = signal<Server[]>([]);
  readonly links = signal<Link[]>([]);
  readonly invite = signal<string | null>(null);
  readonly loaded = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly note = signal('');
  readonly problem = roomProblem;
  channelId = '';
  roomId = '';

  async ngOnInit(): Promise<void> {
    try {
      const [s, l] = await Promise.all([
        firstValueFrom(this.http.get<{ servers: Server[]; invite_url?: string | null }>(`${BASE}/servers`)),
        firstValueFrom(this.http.get<{ links: Link[] }>(`${BASE}/links`)),
      ]);
      this.servers.set(s.servers ?? []);
      this.invite.set(safeInvite(s.invite_url));
      this.links.set(l.links ?? []);
    } catch (e) {
      this.error.set(bridgeFailure(e));
    } finally {
      this.loaded.set(true);
    }
  }

  async add(): Promise<void> {
    if (this.busy() || !this.channelId || !this.roomId.trim()) return;
    this.busy.set(true);
    this.error.set('');
    this.note.set('');
    try {
      const r = await firstValueFrom(this.http.post<{ links: Link[] }>(`${BASE}/links`,
        { discordChannelId: this.channelId, matrixRoomId: roomIdFrom(this.roomId) }));
      this.links.set(r.links ?? []);
      const added = r.links?.find((l) => l.discord_channel_id === this.channelId);
      this.note.set(added && roomProblem(added) ? 'Bridge saved. One more step is needed, see below.' : 'Bridged.');
      this.channelId = '';
      this.roomId = '';
    } catch (e) {
      this.error.set(bridgeFailure(e));
    } finally {
      this.busy.set(false);
    }
  }

  async remove(l: Link): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.note.set('');
    try {
      const r = await firstValueFrom(this.http.delete<{ links: Link[] }>(`${BASE}/links/${l.discord_channel_id}`));
      this.links.set(r.links ?? []);
      this.note.set('Stopped bridging that channel.');
    } catch (e) {
      this.error.set(bridgeFailure(e));
    } finally {
      this.busy.set(false);
    }
  }
}
