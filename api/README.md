# Campaign Notes API

Manifest-driven Express API backed by SQLite. The domain manifest,
[../common/domainManifest.js](../common/domainManifest.js), defines entities,
fields, and relationships used by both routers.

## Install and run

From the workspace root:

```bash
npm install
npm --workspace api run start
```

From this directory, use `npm run start`. Run API tests with `npm run test`.
The default port is `3001`.

The database path is set by `DB_PATH` and defaults to `api/campaign.db`. Use
persistent storage for deployed databases.

## Data and deployment

From the API directory, validate seed data with `node scripts/validateSeed.js`.
Run `node scripts/seed.js` only in non-production environments; production
seeding requires `ALLOW_SEED=true`.

Create a consistent SQLite backup and prune old backups:

```bash
npm run backup
```

Copy backups to encrypted off-host storage and periodically verify they open as
separate SQLite databases.

Check or apply migrations:

```bash
npm run migrate -- status
npm run migrate -- latest
```

Before deploying, back up the database, stop or drain the old API, apply
migrations, start the new version, and verify `/health`. Migrations are
forward-only; recovery requires restoring a verified backup and deploying a
compatible application version.

Migration 12 moves entity long explanations and place establishments into
articles. It stops before changing data if pending entity proposals edit
those fields or a spell's old `description`; accept, reject, or revoke the
listed proposals before retrying. Existing spells receive `[Summary needed]`
as their short description; replace these placeholders after deployment.
Spell descriptions become required `details`.
Migration 13 adds independent article audit stamps. Existing article editors
cannot be determined reliably, so those stamps remain empty until edited.
Migration 14 moves non-empty legacy secret DM notes into private `Secret DM
Notes` articles and removes the old columns; empty or whitespace-only notes
are discarded.

## Offline campaign export

Create a multi-page offline wiki:

```bash
npm --workspace api run export:wiki -- /absolute/path/campaign-wiki
```

The destination must not already exist. Open `index.html` inside the generated
folder and keep the entire folder together when transferring it. Category
indexes are paginated and each entry and post has its own page, so the iPad
does not have to load the entire campaign at once. All links and styling are
local; no JavaScript, server, or internet connection is needed after export.
The best way to open a folder of linked HTML files on iOS 9 depends on the
installed apps: some document previews do not follow local links. Test the
transferred folder in an app that can browse local HTML files.

Create a self-contained HTML snapshot from the configured database:

```bash
npm --workspace api run export -- /absolute/path/campaign.html
```

To select a database or backup, add its path after the output path. The source
database must already use the current schema.

The export includes campaign entities, aliases, relationships and history, and
posts with author names. It excludes accounts, sessions, proposals, and audit
records. It is a read-only snapshot, not a backup, and must be regenerated to
include later changes.

Entity articles can be marked Private by a DM. Private articles are visible only
to DMs in the wiki, but are included in these DM exports.

## Configuration and authentication

For local development, create `.env` from the checked-in
[`.env.example`](.env.example). Configure
these variables before running outside local development:

- `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` are required in production.
- `ACCESS_TOKEN_TTL` defaults to `15m`; `REFRESH_TOKEN_TTL` to `30d`.
- `COOKIE_SECURE` should be `true` in production over HTTPS;
  `COOKIE_SAMESITE` defaults to `strict`.
- `REQUEST_BODY_LIMIT` defaults to `1mb`.
- `AUTH_RATE_LIMIT_WINDOW_MS` / `AUTH_RATE_LIMIT_MAX_REQUESTS` default to
  15 minutes / 10; `API_RATE_LIMIT_WINDOW_MS` / `API_RATE_LIMIT_MAX_REQUESTS`
  to 15 minutes / 300.
- `SHUTDOWN_TIMEOUT_MS` defaults to `30000`.

The API uses Helmet security headers, returns 413 for oversized request bodies,
and returns 429 with `Retry-After` when rate limited. Authentication requests
have a stricter per-IP limit. Rate limits are in-memory; multiple API processes
need shared storage.

On `SIGTERM` or `SIGINT`, the API stops accepting connections, waits up to
`SHUTDOWN_TIMEOUT_MS` for active requests, then closes SQLite. Configure the
process manager to send `SIGTERM` during deploys and restarts.

Default development credentials are defined in `scripts/seedUsers.defaults.js`.
Override them locally by copying `scripts/seedUsers.local.example.js` to
`scripts/seedUsers.local.js`. Change seeded passwords before using shared
environments.

## Routes

`GET /health` reports API health. Resource names and entity routes are derived
from the domain manifest.

### Generic data router

- `GET /api/data/resources` lists manifest resource keys.
- `GET /api/data/:resource` reads resource rows; query parameters filter by
  field values. `resource` is a manifest key such as `Item` or `Character`.

Use this router for table-shaped reads.

### Domain router

Entity routes support `POST /api/:entityRoute`, `GET /api/:entityRoute`,
`GET /api/:entityRoute/:id`, `PATCH /api/:entityRoute/:id`, and
`DELETE /api/:entityRoute/:id`. `GET /api/:entityRoute/:id/:relatedRoute`
loads associated records.

Entity creation, updates, and deletion require a DM access token. Players can
read and submit or amend proposals.

Players can submit a proposal with `POST /api/:entityRoute/:id/propose` and
amend their pending proposal with `PATCH` to the same route. Amendments merge
into the proposal; restoring every field withdraws it and releases the entity
lock. A changed or resolved proposal returns 409.

`GET /api/:entityRoute/:id/full` includes ordered entity `articles` as
`{ id, title, body, last_edited_by, last_edited_at }` objects when the entity is fully visible. DMs replace
the collection with `PATCH /api/:entityRoute/:id/articles`; players can
propose an `articles` replacement in the entity proposal. Write objects contain
only `id`, `title`, and `body`; audit fields are server-managed. Creating or
changing an article's title or body credits its editor (or the proposer on
approval); reordering does not change stamps. Article-only edits do not change
the entity's core stamp. IDs must be unique
and remain stable when an article is edited or moved. Articles inherit their
parent's visibility; per-article secrecy is not implemented. Aliases do not
have articles or summaries. The canonical articles are individual database
rows; pending proposals use the existing proposal snapshot format.

Relation records use a DM-controlled `visibility_direction` of
`first_to_second`, `second_to_first`, or `both`, relative to manifest member
order, except character/character relationships, which always run from the
origin to the target. Other new records default outward from the entity used to create them.
Migration 6 sets existing records to `both` for review. Players traverse
permitted directions within their viewing character's intelligence-based hop
limit; detail pages show outgoing relations only when targets are visible or
locked. Public entities remain independently visible. DMs can see and edit
both directions. Direction cannot be proposed.
Players can propose article and timeline edits to a visible outgoing
character/character relationship originating from any of their own characters,
including when its target belongs to another player. This does not grant edit
access to the target character or its outgoing relationships.

Place containment is a simple self-relation with `child_id` as member 0 and
`parent_id` as member 1. Create it from either place with
`POST /api/places/:id/places?anchorMemberIndex=0` (the current place is the
child) or `anchorMemberIndex=1` (the current place is the parent). A place has
at most one parent, and containment cannot form a cycle. Core Data Parent and
Children links come from visible containment relations. Migration 8 moves
existing parent fields into bidirectional relations; review their visibility.
Resolve pending Place parent proposals before migrating. Creating a place and
assigning its parent are separate operations.

Event sequence is a simple self-relation with `earlier_id` as member 0 and
`later_id` as member 1. Create it from either event with
`POST /api/events/:id/events?anchorMemberIndex=0` (the current event is earlier)
or `anchorMemberIndex=1` (the current event is later). Events can have multiple
previous and next events, but sequences cannot form cycles. Core Data lists
visible direct previous and next relations. Migration 9 merges existing previous
and next fields into bidirectional relations; review their visibility. It rejects
missing references or cycles and requires pending Event order proposals to be
resolved first. Creating an event and linking its sequence are separate operations.

For self-relations, expanded records include `relationAnchorIndex`. Pass it as
`anchorMemberIndex` when operating on that record from the displayed page.

Character/deity, character/item, character/organization, character/place and
character/character connections have optional ordered timelines. A connection
requires no dates; its `timeline` is an array of `{ id, description, date }`
entries, where `date` is a canonical lore date or null. Array order is the
display order, regardless of dates. DMs can replace the timeline with a PATCH
to the relation endpoint; players can propose timeline replacements with POST
to the relation's `/propose` endpoint for DM review. A timeline inherits its
connection's visibility direction and proposal restrictions.

There is one connection per pair for the first four types. Character/character
connections are ordered: A's perspective on B and B's perspective on A are
independent records. `anchorMemberIndex` selects which record is being edited
when both are visible from a character page. A relationship only grants player
visibility from its origin; DMs can view the incoming relationship at its target.

Migration 10 merges existing historical rows by pair (and by perspective for
characters), choosing the latest start record's top-level metadata. It converts
start and end dates into separate timeline entries and retains each start
record's description and explanation. Resolve pending historical relation
proposals before migrating. Migration stops if a pair's historical rows have
different visibility directions: review and align them before retrying so
previously hidden history is not exposed.

Migration 11 changes bidirectional character relationships to origin-to-target.
It stops for reverse-only or invalid visibility directions; review those
records before retrying, because automatically reversing their visibility could
expose previously hidden information.

### Authentication and admin routers

Authentication routes:

- `POST /api/auth/token` authenticates and issues an access token and refresh
  cookie.
- `POST /api/auth/refresh` rotates the refresh token.
- `POST /api/auth/logout` revokes the refresh session.
- `GET /api/auth/me` returns the authenticated principal.

Admin routes require an access token. Users can update their own username and
password. DM-only routes manage users, character-user anchors, and refresh
sessions:

- `PATCH /api/admin/me/username` and `PATCH /api/admin/me/password` update the
  current user.
- `GET /api/admin/users`, `POST /api/admin/users`,
  `PATCH /api/admin/users/:userId`, and `DELETE /api/admin/users/:userId`.
- `GET /api/admin/anchors/characters`.
- `GET /api/admin/users/:userId/anchors/characters`;
  `PUT` and `DELETE /api/admin/users/:userId/anchors/characters/:characterId`.
- `POST /api/admin/users/:userId/revoke-sessions`.

## Errors and domain changes

Common status codes: 400 for invalid input, 404 for unknown routes or records,
409 for constraint conflicts, and 500 for unexpected errors. Error responses
have the shape `{ "error": "message" }`.

Data fields and required values come from the manifest, so resource-specific
routes are not needed. Update
[../common/domainManifest.js](../common/domainManifest.js) to change entities,
fields, or relationships.
