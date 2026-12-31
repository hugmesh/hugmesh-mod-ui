import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { DiscordBridgeComponent, bridgeFailure, matchesByName, roomIdFrom, safeInvite } from './discord-bridge.component';

const SERVERS = { servers: [{ id: '1', name: 'Cafe', channels: [{ id: '10', name: 'general' }, { id: '11', name: 'art-corner' }, { id: '12', name: 'staff' }] }] };
const ROOMS = [{ id: '!art:x.org', name: 'Art Corner' }, { id: '!g:x.org', name: 'General' }, { id: '!z:x.org', name: 'Zoo' }];
const INVITE = 'https://discord.com/oauth2/authorize?client_id=42&scope=bot&permissions=68608';
const LINK = { discord_channel_id: '10', matrix_room_id: '!r:x.org', pinned: false, channel: 'general', server: 'Cafe' };

describe('DiscordBridgeComponent', () => {
  let http: HttpTestingController;
  let f: ComponentFixture<DiscordBridgeComponent>;

  const el = () => f.nativeElement as HTMLElement;
  const q = (id: string) => el().querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const about = (c: string) => q('db-about-' + c)!.textContent!.trim();
  const settle = async () => {
    for (let i = 0; i < 3; i++) { await new Promise((r) => setTimeout(r)); f.detectChanges(); }
    await f.whenStable();
  };
  const pick = async (c: string, room: string) => {
    const s = q('db-room-' + c) as HTMLSelectElement;
    s.value = room; s.dispatchEvent(new Event('change')); await settle();
  };
  const save = async () => { q('db-save')!.click(); await settle(); };
  const answer = async (method: string, channel: string, links: unknown[]) => {
    const req = http.expectOne({ method, url: '/bff/mod/discord-bridge/links/' + channel });
    req.flush({ links }); await settle();
    return req.request.body;
  };
  const link = (channel: string, room: string, more = {}) => ({ ...LINK, discord_channel_id: channel, matrix_room_id: room, ...more });

  async function render(links: unknown[] = [], servers: object = SERVERS, rooms: unknown[] | null = ROOMS) {
    await TestBed.configureTestingModule({ imports: [DiscordBridgeComponent] }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    f = TestBed.createComponent(DiscordBridgeComponent);
    f.detectChanges();
    http.expectOne('/bff/mod/discord-bridge/servers').flush(servers);
    http.expectOne('/bff/mod/discord-bridge/links').flush({ links });
    const r = http.expectOne('/bff/mod/discord-bridge/rooms');
    if (rooms) r.flush({ rooms }); else r.flush({ error: 'x' }, { status: 502, statusText: 'Bad Gateway' });
    await settle();
  }

  // Jasmine shuffles the order, so a test that never renders can be the first one to run.
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
  });
  afterEach(() => { TestBed.inject(HttpTestingController).verify(); TestBed.resetTestingModule(); });

  it('offers rooms with the same name, and links them only when asked to and saved', async () => {
    await render();
    expect(about('10')).toBe('Same name: General');
    expect(about('12')).toBe('');
    expect((q('db-save') as HTMLButtonElement).disabled).toBeTrue();
    q('db-pick-matches')!.click(); await settle();
    expect(q('db-matches')).toBeNull();
    expect(q('db-save')!.textContent).toContain('Save 2 changes');
    await save();
    expect(await answer('PUT', '10', [link('10', '!g:x.org')])).toEqual({ matrixRoomId: '!g:x.org' });
    expect(await answer('PUT', '11', [link('10', '!g:x.org'), link('11', '!art:x.org', { room_state: 'ok' })])).toEqual({ matrixRoomId: '!art:x.org' });
    expect(q('db-note')!.textContent).toContain('Saved.');
    expect(about('11')).toBe('Linked');
    expect((q('db-room-10') as HTMLSelectElement).value).toBe('!g:x.org');
  });

  it('moves a channel to another room, and unlinks one', async () => {
    await render([link('10', '!g:x.org'), link('12', '!z:x.org')]);
    await pick('12', ''); await pick('10', '!z:x.org');
    await save();
    await answer('DELETE', '12', [link('10', '!g:x.org')]);
    expect(await answer('PUT', '10', [link('10', '!z:x.org')])).toEqual({ matrixRoomId: '!z:x.org' });
    expect(about('10')).toBe('Linked');
    expect(about('12')).toBe('');
  });

  it('keeps what was refused picked, with the reason beside it', async () => {
    await render();
    await pick('10', '!z:x.org'); await save();
    http.expectOne({ method: 'PUT', url: '/bff/mod/discord-bridge/links/10' })
      .flush({ error: 'that Matrix room is already bridged to another channel' }, { status: 409, statusText: 'Conflict' });
    await settle();
    expect(about('10')).toContain('already bridged to another channel');
    expect(q('db-error')!.textContent).toContain('1 of 1');
    expect((q('db-room-10') as HTMLSelectElement).value).toBe('!z:x.org');
  });

  it('does not offer one room to two channels', async () => {
    await render([link('10', '!g:x.org')]);
    const other = Array.from((q('db-room-12') as HTMLSelectElement).options).find((o) => o.value === '!g:x.org')!;
    expect(other.disabled).toBeTrue();
  });

  it('takes the address of a room that is not listed', async () => {
    await render([link('10', '!g:x.org')]);
    await pick('10', 'other');
    expect((q('db-save') as HTMLButtonElement).disabled).withContext('nothing typed must not unlink').toBeTrue();
    const t = q('db-typed-10') as HTMLInputElement;
    t.value = 'https://x.org/social/matrix/rooms/!p%3Ax.org'; t.dispatchEvent(new Event('input')); await settle();
    await save();
    expect(await answer('PUT', '10', [link('10', '!p:x.org', { room_state: 'invite', bot_user: '@discordbridge:x.org' })])).toEqual({ matrixRoomId: '!p:x.org' });
    expect(q('db-note')!.textContent).toContain('One more step');
    expect(about('10')).toContain('invite @discordbridge:x.org');
    expect((q('db-room-10') as HTMLSelectElement).value).toBe('!p:x.org');
  });

  it('stays usable when the rooms cannot be listed', async () => {
    await render([link('10', '!g:x.org')], SERVERS, null);
    expect(q('db-no-rooms')).not.toBeNull();
    expect((q('db-room-10') as HTMLSelectElement).value).toBe('!g:x.org');
  });

  it('makes a room named like the channel, then links it', async () => {
    await render();
    expect(q('db-roomless')!.textContent).toContain('1 channel has no room');
    q('db-pick-new')!.click(); await settle();
    expect(q('db-new-open')).not.toBeNull();
    await save();
    const made = http.expectOne('/bff/user/matrix/_matrix/client/v3/createRoom');
    expect(made.request.body).toEqual({ name: 'staff', preset: 'public_chat', visibility: 'public' });
    made.flush({ room_id: '!new:x.org' }); await settle();
    http.expectOne({ method: 'PUT', url: '/bff/mod/discord-bridge/links/12' }).flush({}, { status: 502, statusText: 'Bad Gateway' });
    await settle();
    expect(about('12')).toContain('could not be reached');
    await save(); // links the room that exists now, and makes no second one
    expect(await answer('PUT', '12', [link('12', '!new:x.org')])).toEqual({ matrixRoomId: '!new:x.org' });
    expect(about('12')).toBe('Linked');
  });

  it('says so when this person may not make rooms', async () => {
    await render();
    await pick('12', 'new'); await save();
    http.expectOne('/bff/user/matrix/_matrix/client/v3/createRoom').flush({}, { status: 403, statusText: 'Forbidden' });
    await settle();
    expect(about('12')).toContain('you need chat');
    expect((q('db-room-12') as HTMLSelectElement).value).toBe('new');
  });

  it('leaves a bridge the operator set alone, and can stop one whose channel is gone', async () => {
    await render([link('10', '!g:x.org', { pinned: true }), link('77', '!z:x.org')]);
    expect((q('db-room-10') as HTMLSelectElement).disabled).toBeTrue();
    q('db-remove-77')!.click();
    await answer('DELETE', '77', [link('10', '!g:x.org', { pinned: true })]);
    expect(q('db-link-77')).toBeNull();
  });

  it("offers Discord's link for adding the bot, or says why there is none", async () => {
    await render([], { ...SERVERS, invite_url: INVITE });
    const a = q('db-invite') as HTMLAnchorElement;
    expect(a.getAttribute('href')).toBe(INVITE);
    expect(a.target).toBe('_blank');
    expect(a.rel).toContain('noopener');
    f.componentInstance.invite.set(null); f.detectChanges();
    expect(q('db-no-invite')).not.toBeNull();
  });
});

describe('matchesByName', () => {
  const ch = (...names: string[]) => names.map((name, i) => ({ id: String(i), name }));
  const room = (id: string, name: string, alias?: string) => ({ id, name, alias });

  it('sees through case, separators and emoji, and reads a room address', () => {
    expect(matchesByName(ch('📚-book-club', 'über_uns', 'news'), [room('!b', 'Book Club'), room('!u', 'Über uns'), room('!n', 'The paper', '#news:x.org')], []))
      .toEqual({ 0: '!b', 1: '!u', 2: '!n' });
  });

  it('suggests nothing when a name is not unique, is only signs, or is already in use', () => {
    expect(matchesByName(ch('general'), [room('!a', 'General'), room('!b', 'general')], [])).toEqual({});
    expect(matchesByName(ch('general', 'General'), [room('!a', 'General')], [])).toEqual({});
    expect(matchesByName(ch('news', 'paper'), [room('!a', 'Paper', '#news:x')], [])).toEqual({});
    expect(matchesByName(ch('🎉'), [room('!a', '🎉')], [])).toEqual({});
    expect(matchesByName(ch('general', 'x'), [room('!a', 'General')], [{ ...LINK, discord_channel_id: '1', matrix_room_id: '!a' }])).toEqual({});
    expect(matchesByName(ch('general'), [room('!a', 'General')], [{ ...LINK, discord_channel_id: '0', matrix_room_id: '!z' }])).toEqual({});
  });
});

describe('roomIdFrom', () => {
  it('takes a room id out of a pasted chat address', () => {
    for (const x of ['!r:x.org', ' !r:x.org ', 'https://x.org/matrix/rooms/!r:x.org', 'https://x.org/matrix/rooms/!r%3Ax.org/settings?a=1#b']) {
      expect(roomIdFrom(x)).toBe('!r:x.org');
    }
    expect(roomIdFrom('#general:x.org')).toBe('#general:x.org');
    expect(roomIdFrom('https://x.org/rooms/%E0')).toBe('https://x.org/rooms/%E0');
  });
});

describe('safeInvite', () => {
  it("keeps only Discord's own authorize page", () => {
    expect(safeInvite(INVITE)).toBe(INVITE);
    expect(safeInvite('https://evil.example/oauth2/authorize?x')).toBeNull();
    expect(safeInvite('javascript:alert(1)')).toBeNull();
    expect(safeInvite('https://discord.com/oauth2/authorize?a b')).toBeNull();
    expect(safeInvite(null)).toBeNull();
    expect(safeInvite(7)).toBeNull();
  });
});

// Outside the component block: this test renders nothing, so it must not run that block's
// afterEach, whose http is unset when this test happens to run first in a random order
// ("Cannot read properties of undefined (reading 'verify')").
describe('bridgeFailure', () => {
  it('explains a mesh without the bridge', () => {
    expect(bridgeFailure({ status: 503 })).toContain('not set up');
    expect(bridgeFailure({ status: 502 })).toContain('could not be reached');
  });
});
