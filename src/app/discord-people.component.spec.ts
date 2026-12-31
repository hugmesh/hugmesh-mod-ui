import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { DiscordPeopleComponent } from './discord-people.component';
import { SessionService } from './session.service';

const B = '/bff/mod/discord-bridge/servers';
const VIEW = {
  can_roles: true, can_channels: true, more_people: false,
  grant_url: 'https://discord.com/oauth2/authorize?client_id=1&permissions=2&guild_id=1',
  roles: [{ id: '5', name: 'Owner', assignable: false, powerful: true }, { id: '6', name: 'Mods', assignable: true, powerful: true }, { id: '7', name: 'Artist', assignable: true, powerful: false }],
  people: [{ id: '20', name: 'Ada', username: 'ada1', roles: ['5'] }, { id: '21', name: 'Bo', username: 'bobo', roles: [] }],
  channels: [{ id: '30', name: 'general', topic: 'Hi', slowmode: 7, editable: true }, { id: '31', name: 'staff', topic: '', slowmode: 0, editable: false }],
};

describe('DiscordPeopleComponent', () => {
  let http: HttpTestingController;
  let f: ComponentFixture<DiscordPeopleComponent>;
  const q = (id: string) => f.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const settle = async () => {
    for (let i = 0; i < 3; i++) { await new Promise((r) => setTimeout(r)); f.detectChanges(); }
    await f.whenStable();
  };
  const press = async (row: string) => { q(row)!.querySelector<HTMLButtonElement>('.line button')!.click(); await settle(); };

  async function render(admin = false, view: object = VIEW, accounts: object[] | null = null) {
    TestBed.configureTestingModule({ imports: [DiscordPeopleComponent], providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    Object.defineProperty(TestBed.inject(SessionService), 'isAdmin', { value: () => admin });
    http = TestBed.inject(HttpTestingController);
    f = TestBed.createComponent(DiscordPeopleComponent);
    f.detectChanges();
    http.expectOne('/bff/user/discord/accounts').flush(accounts ?? {}, accounts ? {} : { status: 404, statusText: 'x' });
    http.expectOne(B).flush({ servers: [{ id: '1', name: 'Cafe' }] }); await settle();
    http.expectOne(`${B}/1/manage`).flush(view); await settle();
  }
  afterEach(() => http.verify());

  it('shows and finds the account here of somebody who linked their Discord account', async () => {
    await render(false, VIEW, [{ discordId: '21', username: 'here-too' }]);
    expect(q('dp-account-21')!.textContent).toContain('here-too');
    expect(q('dp-account-20')).toBeNull();
    f.componentInstance.search.set('here-to'); await settle();
    expect(q('dp-person-21')).not.toBeNull();
    expect(q('dp-person-20')).toBeNull();
  });

  it('gives a role at once and says so', async () => {
    await render();
    expect(q('dp-person-20')!.textContent).toContain('Owner');
    expect(q('dp-grant')).toBeNull();
    await press('dp-person-21');
    expect(q('dp-role-6')).withContext('power is for administrators').toBeNull();
    (q('dp-role-7') as HTMLInputElement).click();
    const req = http.expectOne(`${B}/1/people/21/roles/7`);
    expect([req.request.method, req.request.body]).toEqual(['PUT', { give: true }]);
    req.flush({ id: '21', roles: ['7'] }); await settle();
    expect(q('dp-note')!.textContent).toBe('Bo has the role Artist now.');
    expect(q('dp-person-21')!.querySelector('.about')!.textContent).toBe('Artist');
  });

  it('takes the tick back when Discord refuses, and gives the reason', async () => {
    await render(true);
    await press('dp-person-21');
    expect(q('dp-role-5')).withContext('above the bot').toBeNull();
    const box = q('dp-role-6') as HTMLInputElement;
    box.click();
    http.expectOne(`${B}/1/people/21/roles/6`).flush({ error: 'Discord refused the change' }, { status: 422, statusText: 'x' }); await settle();
    expect(box.checked).toBeFalse();
    expect(q('dp-note')!.textContent).toBe('Discord refused the change.');
  });

  it('sends only what changed in a channel, and keeps an unusual slow mode', async () => {
    await render();
    expect(q('dp-channel-31')!.querySelector('button')).toBeNull();
    await press('dp-channel-30');
    expect((q('dp-slow') as HTMLSelectElement).selectedOptions[0].textContent).toBe('7 seconds');
    expect((q('dp-save') as HTMLButtonElement).disabled).toBeTrue();
    const topic = q('dp-topic') as HTMLTextAreaElement;
    topic.value = 'Welcome'; topic.dispatchEvent(new Event('input')); await settle();
    q('dp-save')!.click();
    const req = http.expectOne(`${B}/1/channels/30`);
    expect(req.request.body).toEqual({ topic: 'Welcome' });
    req.flush({ ...VIEW.channels[0], topic: 'Welcome' }); await settle();
    expect(q('dp-note')!.textContent).toBe('Saved.');
    expect(q('dp-channel-30')!.querySelector('.about')!.textContent).toBe('Welcome');
  });

  it('shows how to allow the bot, only with a link to Discord itself', async () => {
    await render(false, { ...VIEW, can_roles: false });
    expect(q('dp-grant')!.textContent).toContain('may not change roles on');
    expect(q('dp-grant-link')!.getAttribute('href')).toBe(VIEW.grant_url);
    expect(q('dp-person-20')!.querySelector('button')).toBeNull();
    f.componentInstance.view.update((v) => v && { ...v, grant_url: 'https://evil.example/' }); await settle();
    expect(q('dp-grant-link')).toBeNull();
  });

  it('finds people by either name', async () => {
    await render();
    const s = q('dp-search') as HTMLInputElement;
    s.value = 'BOBO'; s.dispatchEvent(new Event('input')); await settle();
    expect(q('dp-count')!.textContent).toContain('1 person.');
    expect(q('dp-person-20')).toBeNull();
  });
});
