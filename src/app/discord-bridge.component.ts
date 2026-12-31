import { Component, OnInit, computed, inject, signal } from '@angular/core';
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

export interface Room { id: string; name: string; alias?: string | null; joined?: boolean }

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

/** The same name written two ways: "book-club", "📚 Book Club" and "Book_Club" are one name here. */
function plainName(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * The room with the channel's name, for each channel that has none yet: channel id -> room id. A room counts by its
 * name or by its address. When two channels or two rooms share a name nothing is suggested: a person has to decide.
 */
export function matchesByName(channels: Channel[], rooms: Room[], links: Link[]): Record<string, string> {
  const linked = new Set(links.map((l) => l.discord_channel_id));
  const taken = new Set(links.map((l) => l.matrix_room_id));
  const out: Record<string, string> = {};
  for (const c of channels) {
    const name = plainName(c.name);
    if (!name || linked.has(c.id) || channels.some((o) => o.id !== c.id && plainName(o.name) === name)) continue;
    const same = rooms.filter((r) => [r.name, /^#([^:]*)/.exec(r.alias ?? '')?.[1] ?? ''].some((n) => plainName(n) === name));
    if (same.length === 1 && !taken.has(same[0].id)) out[c.id] = same[0].id;
  }
  // One room can answer to two channels: once by its name and once by its address.
  const picked = Object.values(out);
  return Object.fromEntries(Object.entries(out).filter(([, r]) => picked.filter((x) => x === r).length === 1));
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

/** The choice in the room list for a room that is not in it. */
const OTHER = 'other';
/** The choice for a room that is made at "Save", named like the channel. */
const NEW = 'new';
/** The person's own chat session: whoever makes a room here is its owner, not the bot. */
const CREATE_ROOM = '/bff/user/matrix/_matrix/client/v3/createRoom';

/** Plain words for a room that could not be made. */
export function roomFailure(err: unknown): string {
  const status = (err as HttpErrorResponse)?.status;
  return status === 401 || status === 403
    ? 'The room was not made: you need chat on this mesh to make rooms.'
    : 'The chat server did not make the room. Try again in a moment.';
}

/**
 * Bridge Discord channels to Matrix rooms (ROLE_MOD / ROLE_ADMIN, route-guarded): one row per channel with the room
 * it goes to. Rooms with a channel's name are offered, never linked without a person asking for it, because a
 * bridge shows each side's messages to the other. Nothing changes until "Save".
 */
@Component({
  selector: 'hug-discord-bridge',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './discord-bridge.component.html',
  styleUrl: './discord-bridge.component.scss',
})
export class DiscordBridgeComponent implements OnInit {
  private readonly http = inject(HttpClient);

  readonly servers = signal<Server[]>([]);
  readonly rooms = signal<Room[]>([]);
  readonly roomsKnown = signal(true);
  readonly links = signal<Link[]>([]);
  readonly invite = signal<string | null>(null);
  readonly loaded = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly note = signal('');
  /** What a person chose and has not saved: channel id -> room id, '' for none, OTHER for a typed room, NEW for one to make. */
  readonly chosen = signal<Record<string, string>>({});
  readonly typed = signal<Record<string, string>>({});
  readonly refused = signal<Record<string, string>>({});
  readonly problem = roomProblem;
  readonly OTHER = OTHER;
  readonly NEW = NEW;

  readonly channels = computed(() => this.servers().flatMap((s) => s.channels));
  readonly byChannel = computed(() => new Map(this.links().map((l) => [l.discord_channel_id, l])));
  readonly matches = computed(() => matchesByName(this.channels(), this.rooms(), this.links()));
  /** Matches that are not picked yet. */
  readonly open = computed(() => Object.keys(this.matches()).filter((c) => !this.value(c)));
  /** Channels with no room, none picked, and none with their name. */
  readonly roomless = computed(() => this.channels().filter((c) => !this.value(c.id) && !this.matches()[c.id]).map((c) => c.id));
  readonly making = computed(() => this.channels().some((c) => this.value(c.id) === NEW));
  readonly changes = computed(() => this.channels().filter((c) => this.changed(c.id)));
  /** Bridges whose channel the bot no longer sees: they have no row, and can still be stopped. */
  readonly orphans = computed(() => {
    const seen = new Set(this.channels().map((c) => c.id));
    return this.links().filter((l) => !seen.has(l.discord_channel_id));
  });

  async ngOnInit(): Promise<void> {
    try {
      const [s, l, r] = await Promise.all([
        firstValueFrom(this.http.get<{ servers: Server[]; invite_url?: string | null }>(`${BASE}/servers`)),
        firstValueFrom(this.http.get<{ links: Link[] }>(`${BASE}/links`)),
        firstValueFrom(this.http.get<{ rooms: Room[] }>(`${BASE}/rooms`)).catch(() => null), // still usable without it
      ]);
      this.servers.set(s.servers ?? []);
      this.invite.set(safeInvite(s.invite_url));
      this.links.set(l.links ?? []);
      this.roomsKnown.set(!!r);
      this.rooms.set(r?.rooms ?? []);
    } catch (e) {
      this.error.set(bridgeFailure(e));
    } finally {
      this.loaded.set(true);
    }
  }

  /** The room a channel has now, or the one chosen for it. */
  value(channelId: string): string {
    return this.chosen()[channelId] ?? this.byChannel().get(channelId)?.matrix_room_id ?? '';
  }

  /** The room id a row stands for, with a typed room read out of its text. */
  private target(channelId: string): string {
    const v = this.value(channelId);
    return v === OTHER ? roomIdFrom(this.typed()[channelId] ?? '') : v;
  }

  changed(channelId: string): boolean {
    if (this.value(channelId) === OTHER && !this.target(channelId)) return false; // nothing typed yet
    return (this.byChannel().get(channelId)?.matrix_room_id ?? '') !== this.target(channelId);
  }

  choose(channelId: string, room: string): void {
    this.chosen.update((c) => ({ ...c, [channelId]: room }));
    this.refused.update((r) => ({ ...r, [channelId]: '' }));
    this.note.set('');
  }

  type(channelId: string, text: string): void {
    this.typed.update((t) => ({ ...t, [channelId]: text }));
  }

  pickMatches(): void {
    for (const c of this.open()) this.choose(c, this.matches()[c]);
  }

  pickNew(): void {
    for (const c of this.roomless()) this.choose(c, NEW);
  }

  /** Another row has this room, so it cannot be picked here. */
  takenElsewhere(roomId: string, channelId: string): boolean {
    return roomId !== NEW && this.channels().some((c) => c.id !== channelId && this.value(c.id) === roomId)
      || this.orphans().some((l) => l.matrix_room_id === roomId);
  }

  roomName(id: string): string {
    const r = this.rooms().find((x) => x.id === id);
    return r ? this.label(r) : id;
  }

  /** The room's name, with its address when another room has the same name. */
  label(r: Room): string {
    return this.rooms().filter((x) => x.name === r.name).length > 1 ? `${r.name} (${r.alias ?? r.id})` : r.name;
  }

  async save(): Promise<void> {
    if (this.busy()) return;
    const todo = this.changes().map((c) => ({ channel: c, room: this.target(c.id) }));
    this.refused.set({});
    this.error.set('');
    this.note.set('');
    if (!todo.length) return;
    this.busy.set(true);
    const failed: Record<string, string> = {};
    const attempt = async (id: string, work: () => Promise<{ links: Link[] }>) => {
      try { this.links.set((await work()).links ?? []); return true; } catch (e) { failed[id] = bridgeFailure(e); return false; }
    };
    const stop = (id: string) => attempt(id, () => firstValueFrom(this.http.delete<{ links: Link[] }>(`${BASE}/links/${id}`)));
    try {
      // First free what is given up, or what another row takes over (two channels that swap rooms).
      const wanted = new Set(todo.map((t) => t.room));
      for (const t of todo) {
        const now = this.byChannel().get(t.channel.id)?.matrix_room_id;
        if (now && (!t.room || wanted.has(now))) await stop(t.channel.id);
      }
      for (const t of todo) {
        if (!t.room || failed[t.channel.id]) continue;
        if (t.room === NEW) {
          const made = await this.makeRoom(t.channel).catch((e) => { failed[t.channel.id] = roomFailure(e); return ''; });
          if (!made) continue;
          t.room = made;
          this.choose(t.channel.id, made); // if linking fails now, saving again does not make a second room
        }
        await attempt(t.channel.id, () => firstValueFrom(
          this.http.put<{ links: Link[] }>(`${BASE}/links/${t.channel.id}`, { matrixRoomId: t.room })));
      }
      // What was saved is no longer a choice; what failed stays picked, with its reason in the row.
      const done = todo.filter((t) => !failed[t.channel.id]).map((t) => t.channel.id);
      this.chosen.update((c) => Object.fromEntries(Object.entries(c).filter(([id]) => !done.includes(id))));
      this.refused.set(failed);
      const bad = todo.length - done.length;
      if (bad) this.error.set(`${bad} of ${todo.length} changes could not be saved. The reason is next to each channel.`);
      else if (this.links().some((l) => done.includes(l.discord_channel_id) && roomProblem(l))) this.note.set('Saved. One more step is needed, see below.');
      else this.note.set('Saved.');
    } finally {
      this.busy.set(false);
    }
  }

  private async makeRoom(c: Channel): Promise<string> {
    const { room_id } = await firstValueFrom(this.http.post<{ room_id: string }>(CREATE_ROOM,
      { name: c.name, preset: 'public_chat', visibility: 'public' }));
    this.rooms.update((all) => [...all, { id: room_id, name: c.name, joined: false }]);
    return room_id;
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
