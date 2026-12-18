# MULTIUSER-SITUATIONAL coverage — a moderator acting OVER A USER through the
# whole (deliberately narrow) toolkit, and the escalation chain the role is built
# around: a mod RECOMMENDS / REFERS up to an admin; a mod never decides directly.
#
# Each write hits the live mod-bff and returns the honest 202 "pending reconcile"
# envelope (ban/lock) or a queue row (recommend) — surfaced as a polite
# role=status note, never a synthetic synchronous success.
#
# @cluster — ships dark; config filters `not @cluster` so no live stack is
# needed. Compiles + discovers offline.
@cluster @mod-ui @multiuser
Feature: A moderator acts over a user — recommend, refer, ban, lock, block
  As a moderator
  I want to triage and act on a user through my narrow toolkit
  So abuse is handled while removal decisions still escalate to an admin

  Scenario: a moderator recommends a user-removal up to an admin (mod recommends, admin decides)
    Given "e2e-mod" has a seeded session
    When "e2e-mod" navigates to "/mod/console"
    And "e2e-mod" recommends "user-removal" of "@spammer:domain-a.example"
    Then "e2e-mod" sees the recommend success note

  Scenario: a moderator recommends an instance-block up to an admin
    Given "e2e-mod" has a seeded session
    When "e2e-mod" navigates to "/mod/console"
    And "e2e-mod" recommends "instance-block" of "evil.example"
    Then "e2e-mod" sees the recommend success note

  Scenario: a moderator refers an existing queue request up to an admin (the only removal path)
    Given "e2e-mod" has a seeded session
    When "e2e-mod" navigates to "/mod/console"
    And "e2e-mod" refers queue request "1" up to an admin
    Then "e2e-mod" sees the moderation queue table

  Scenario: a moderator bans a plain user from matrix access (pending reconcile)
    Given "e2e-mod" has a seeded session
    When "e2e-mod" navigates to "/mod/console"
    And "e2e-mod" bans "e2e-user" on "matrix"
    Then "e2e-mod" sees the ban accepted note

  # ── Ban variants: timed vs permanent, and the lift (the restore half) ──────
  # Both variants surface the same "Ban accepted" note, so each scenario also
  # pins the request the console ACTUALLY submitted (captured around the real
  # click): ttlSeconds present = timed, ttlSeconds omitted = permanent. These
  # write scenarios log in for real — the accepted note only renders on a 2xx
  # from the mod-bff, which needs the HttpOnly bff_ cookie only login mints.
  Scenario: a moderator issues a TIMED ban via the real TTL control (pending reconcile)
    Given "e2e-mod" is logged in
    When "e2e-mod" navigates to "/mod/console"
    And "e2e-mod" bans "e2e-user" on "matrix" with a TTL of "3600" seconds
    Then "e2e-mod" sees the ban note containing "Ban accepted"
    And the submitted ban carried a TTL of 3600 seconds

  Scenario: a moderator issues a PERMANENT ban (TTL left blank) and then lifts it
    Given "e2e-mod" is logged in
    When "e2e-mod" navigates to "/mod/console"
    And "e2e-mod" bans "e2e-user" on "matrix" with the TTL left blank
    Then "e2e-mod" sees the ban note containing "Ban accepted"
    And the submitted ban carried no TTL and is permanent
    When "e2e-mod" lifts the ban for "e2e-user" on "matrix"
    Then "e2e-mod" sees the ban note containing "Lift accepted"

  Scenario: a moderator bans a plain user from mastodon access (mastodon-platform ALLOW)
    Given "e2e-mod" is logged in
    When "e2e-mod" navigates to "/mod/console"
    And "e2e-mod" bans "e2e-user" on "mastodon" with a TTL of "60" seconds
    Then "e2e-mod" sees the ban note containing "Ban accepted"
    And the submitted ban carried a TTL of 60 seconds

  # ── Profile-platform ban ALLOW: the one banPlatforms variant with no accepted
  #    envelope anywhere (the only profile scenario elsewhere is a mod-bans-admin
  #    DENY). Bans the plain user's profile/account role, honest 202 accepted note.
  Scenario: a moderator bans a plain user's profile role (profile-platform ALLOW)
    Given "e2e-mod" is logged in
    When "e2e-mod" navigates to "/mod/console"
    And "e2e-mod" bans "e2e-user" on "profile" with a TTL of "60" seconds
    Then "e2e-mod" sees the ban note containing "Ban accepted"
    And the submitted ban carried a TTL of 60 seconds
    When "e2e-mod" lifts the ban for "e2e-user" on "profile"
    Then "e2e-mod" sees the ban note containing "Lift accepted"

  # ── An ADMIN also performs the mod writes (mod OR admin ALLOW, not view-only) ──
  Scenario: an admin performs a ban and a lift through the console (admin write ALLOW)
    Given "e2e-admin" is logged in
    When "e2e-admin" navigates to "/mod/console"
    And "e2e-admin" bans "e2e-user" on "matrix" with a TTL of "60" seconds
    Then "e2e-admin" sees the ban note containing "Ban accepted"
    When "e2e-admin" lifts the ban for "e2e-user" on "matrix"
    Then "e2e-admin" sees the ban note containing "Lift accepted"

  Scenario: a moderator forces a plain user local-only via domain-lock (pending reconcile)
    Given "e2e-mod" has a seeded session
    When "e2e-mod" navigates to "/mod/console"
    And "e2e-mod" domain-locks "e2e-user"
    Then "e2e-mod" sees the domain-lock accepted note

  Scenario: a moderator applies a server-wide user block (locally audited)
    Given "e2e-mod" has a seeded session
    When "e2e-mod" navigates to "/mod/console"
    And "e2e-mod" blocks "@spammer:evil.example" at "user" scope
    Then "e2e-mod" sees the block recorded note

  Scenario: the queue row exposes refer (wired) but not decide (admin-only) for the same request
    Given "e2e-mod" has a seeded session
    When "e2e-mod" navigates to "/mod/console"
    Then the per-row refer control for request "1" is enabled
    And the per-row decide control for request "1" is disabled

  # Strengthened from a near-vacuous "the table stays visible" check to the
  # captured scoped-GET oracle the findings filter already has: selecting the
  # filter must fire GET /bff/mod/moderation?status=self-silence-appeal (the
  # outbound reload is observable regardless of the response, so a seeded session
  # suffices — it proves applyStatusFilter() re-queried the chosen scope).
  Scenario: narrowing the queue to self-silence appeals reloads the queue scoped to that status
    Given "e2e-mod" has a seeded session
    When "e2e-mod" navigates to "/mod/console"
    And "e2e-mod" filters the queue by "self-silence-appeal" capturing the reload
    Then the moderation queue reload was scoped to the "self-silence-appeal" status

  # ── Audit-trail 'mine' filter: the BFF-supported GET /bff/mod/audit?mine option
  #    the console now exposes as a checkbox (previously generated-but-dead). Same
  #    captured scoped-GET oracle as the queue/findings filters — the outbound GET
  #    is observable regardless of the response, so a seeded session suffices to
  #    prove applyAuditFilter() re-queried the mine-scoped trail.
  Scenario: toggling "only my own actions" reloads the audit trail scoped to mine
    Given "e2e-mod" has a seeded session
    When "e2e-mod" navigates to "/mod/console"
    And "e2e-mod" filters the audit trail to only their own actions capturing the reload
    Then the audit trail reload was scoped to only my own actions
