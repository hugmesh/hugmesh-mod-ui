import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { MemberToolsComponent } from './member-tools.component';

describe('MemberToolsComponent', () => {
  let fixture: ComponentFixture<MemberToolsComponent>;
  let http: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [MemberToolsComponent],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(MemberToolsComponent);
    fixture.detectChanges();
    http.expectOne('/bff/admin/members/grantable-roles').flush(['USER', 'MATRIX', 'FORUM']);
    await fixture.whenStable();
    fixture.detectChanges();
  });

  afterEach(() => http.verify());

  it('offers only the roles the server says the caller may hand out (never USER)', () => {
    fixture.detectChanges();
    expect(fixture.componentInstance.allowed()).toEqual(['MATRIX', 'FORUM']);
    expect(fixture.nativeElement.querySelector('fieldset')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="mt-role-MATRIX"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="mt-role-USER"]')).toBeNull();
  });

  it('creates a member and shows a generated password once', async () => {
    const c = fixture.componentInstance;
    c.username = 'new-member';
    c.chosen['FORUM'] = true;
    const done = c.create();
    const req = http.expectOne('/bff/admin/members');
    expect(req.request.body.roles).toEqual(['FORUM']);
    req.flush({ username: 'new-member', password: 'GeneratedPw123456', roles: ['USER', 'FORUM'], mustChangePassword: true });
    await done;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="mt-generated"]').textContent).toContain('GeneratedPw123456');
  });

  it('shows the server sentence when a role change is refused', async () => {
    const c = fixture.componentInstance;
    c.roleUser = 'someone';
    c.role = 'MATRIX';
    const done = c.change(true);
    http.expectOne('/bff/admin/members/roles/MATRIX/someone').flush({ error: 'you may not change the role MATRIX' }, { status: 400, statusText: 'Bad Request' });
    await done;
    expect(c.roleError()).toContain('you may not change');
  });

  it('opens the MFA challenge on a step-up refusal and repeats the request once', async () => {
    const c = fixture.componentInstance;
    c.roleUser = 'someone';
    c.role = 'MATRIX';
    const done = c.change(true);
    http.expectOne('/bff/admin/members/roles/MATRIX/someone').flush(
      { error: 'role change requires step-up re-authentication' },
      { status: 403, statusText: 'Forbidden', headers: { 'X-Step-Up-Required': 'X-MemberCreate-StepUp' } },
    );
    await done;
    expect(c.pending()?.which).toBe('role');
    const again = c.stepUpSatisfied();
    http.expectOne('/bff/admin/members/roles/MATRIX/someone').flush({});
    await again;
    expect(c.pending()).toBeNull();
    expect(c.roleDone()).toContain('Gave MATRIX');
  });
});
