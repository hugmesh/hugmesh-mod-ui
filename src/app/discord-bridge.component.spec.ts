import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { DiscordBridgeComponent, bridgeFailure, roomIdFrom, safeInvite } from './discord-bridge.component';

const SERVERS = { servers: [{ id: '1', name: 'Cafe', channels: [{ id: '10', name: 'general' }] }] };
const INVITE = 'https://discord.com/oauth2/authorize?client_id=42&scope=bot&permissions=68608';
const LINK = { discord_channel_id: '10', matrix_room_id: '!r:x.org', pinned: false, channel: 'general', server: 'Cafe' };

describe('DiscordBridgeComponent', () => {
  let http: HttpTestingController;

  async function render(links: unknown[] = [], servers: object = SERVERS) {
    await TestBed.configureTestingModule({
      imports: [DiscordBridgeComponent],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    const f = TestBed.createComponent(DiscordBridgeComponent);
    f.detectChanges();
    http.expectOne('/bff/mod/discord-bridge/servers').flush(servers);
    http.expectOne('/bff/mod/discord-bridge/links').flush({ links });
    await f.whenStable();
    await new Promise((r) => setTimeout(r));
    f.detectChanges();
    return f;
  }

  // Jasmine shuffles the order, so a test that never renders can be the first one to run.
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
  });
  afterEach(() => { TestBed.inject(HttpTestingController).verify(); TestBed.resetTestingModule(); });

  it('says what still keeps a bridge from working', async () => {
    const f = await render([
      { ...LINK, room_state: 'invite', bot_user: '@discordbridge:example.org' },
      { ...LINK, discord_channel_id: '11', room_state: 'encrypted' },
      { ...LINK, discord_channel_id: '12', room_state: 'ok' },
      { ...LINK, discord_channel_id: '13' },
    ]);
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    const said = Array.from(el.querySelectorAll('.problem')).map((p) => p.textContent ?? '');
    expect(said.length).toBe(2);
    expect(said[0]).toContain('invite @discordbridge:example.org');
    expect(said[1]).toContain('encrypted');
  });

  it('takes a room id out of a pasted chat address', () => {
    for (const x of ['!r:x.org', ' !r:x.org ', 'https://x.org/matrix/rooms/!r:x.org', 'https://x.org/matrix/rooms/!r%3Ax.org/settings?a=1#b']) {
      expect(roomIdFrom(x)).toBe('!r:x.org');
    }
    expect(roomIdFrom('#general:x.org')).toBe('#general:x.org');
    expect(roomIdFrom('https://x.org/rooms/%E0')).toBe('https://x.org/rooms/%E0');
  });

  it('lists the servers channels and the bridges in force', async () => {
    const f = await render([LINK]);
    const el = f.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="db-link-10"]')!.textContent).toContain('!r:x.org');
    expect(el.querySelectorAll('option').length).toBe(2);
  });

  it("offers Discord's link for adding the bot, opened in a new tab", async () => {
    const f = await render([], { ...SERVERS, invite_url: INVITE });
    const a = (f.nativeElement as HTMLElement).querySelector('[data-testid="db-invite"]') as HTMLAnchorElement;
    expect(a.getAttribute('href')).toBe(INVITE);
    expect(a.target).toBe('_blank');
    expect(a.rel).toContain('noopener');
  });

  it('says so when the bot has not signed in yet, and still lists the servers', async () => {
    const f = await render([], { ...SERVERS, invite_url: null });
    const el = f.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="db-invite"]')).toBeNull();
    expect(el.querySelector('[data-testid="db-no-invite"]')).not.toBeNull();
    expect(el.querySelectorAll('option').length).toBe(2);
  });

  it('bridges a channel to a room and shows the new list', async () => {
    const f = await render();
    f.componentInstance.channelId = '10';
    f.componentInstance.roomId = ' !r:x.org ';
    const done = f.componentInstance.add();
    const req = http.expectOne('/bff/mod/discord-bridge/links');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ discordChannelId: '10', matrixRoomId: '!r:x.org' });
    req.flush({ links: [LINK] });
    await done;
    expect(f.componentInstance.links().length).toBe(1);
    expect(f.componentInstance.note()).toBe('Bridged.');
  });

  it('says what the bridge said when it refuses', async () => {
    const f = await render();
    f.componentInstance.channelId = '10';
    f.componentInstance.roomId = '!r:x.org';
    const done = f.componentInstance.add();
    http.expectOne('/bff/mod/discord-bridge/links').flush({ error: 'that channel is already linked' }, { status: 409, statusText: 'Conflict' });
    await done;
    expect(f.componentInstance.error()).toBe('That channel is already linked.');
  });

  it('stops a bridge, and offers no stop for one the operator pinned', async () => {
    const f = await render([LINK, { ...LINK, discord_channel_id: '11', pinned: true }]);
    const el = f.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="db-remove-11"]')).toBeNull();
    const done = f.componentInstance.remove(LINK as never);
    const req = http.expectOne('/bff/mod/discord-bridge/links/10');
    expect(req.request.method).toBe('DELETE');
    req.flush({ links: [] });
    await done;
    expect(f.componentInstance.links().length).toBe(0);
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
