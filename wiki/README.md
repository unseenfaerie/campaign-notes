# Campaign Notes Wiki Frontend

Vue 3 + TypeScript frontend for browsing manifest-driven campaign data from the API.

## Features

- Login flow against auth endpoints:
	- POST /api/auth/token
	- POST /api/auth/refresh
	- GET /api/auth/me
	- POST /api/auth/logout
- Access token storage in localStorage.
- Automatic Bearer auth header on API content requests.
- Left navigation for entity routes.
- The first navigation item links to the current character, when there is one.
  When other identities are available, use the adjacent arrow to switch characters
  or, for DMs, to Omniscient.
- The DM's Proposal Inbox navigation shows a pending count, refreshed on navigation,
  after review, when returning to the tab, and every minute while the tab is visible.
- Generic entity list pages for each route, alphabetized without a leading "The".
- Generic entity detail page using GET /api/:entityRoute/:id/full.
- Edit entity core data separately from its name, aliases, short description,
  and DM notes using the pencils beside core data and the entity name. Each
  article has its own pencil to edit its title and text, reorder it, or remove
  it; use Add article to create one. Save or cancel before editing another.
  Spell details have a separate pencil. Players can keep amending their own
  pending entity proposal until it is reviewed; restoring all proposed fields
  to their accepted values withdraws the proposal.
- Expository fields appear in expanded, collapsible article sections beneath
  the required short description. On wider screens,
  articles flow alongside core data and use the full width below it.
- DMs can add or remove aliases in the name editor. Alias changes are saved
  with the form; if a save partially fails, already saved changes are retained.
- Flat, collapsible Related sections for each entity type, expanded by default, with
  support for simple and metadata-bearing connections. Click a related record's
  heading or its triangle to toggle its details; its name remains a link.
  Manifest-defined relationship types, roles, and directional labels appear beside
  the name without field labels.
  In the domain manifest, a relation's `heading` can specify a string payload
  `field`, or fixed `labels`. The labels follow member
  order: index 0 is the view from the first member, index 1 from the second.
  Field-based labels are omitted for locked records and follow the proposal-view toggle.
- Use the article controls in the page header to expand or collapse all exposition
  and related articles, including individual relationship details.
- Relation details and timelines use pencil controls next to their headings for editing.
  On devices with a mouse, heading pencils appear when hovering over the heading
  or focusing its controls; they remain visible on touch devices.
- Character, deity, item, organization and place connections that previously
  required historical dates now have an optional timeline. DMs can add,
  reorder and remove entries and add or change dates later. Players can propose
  the same timeline edits for DM review. Use Add Date to open an optional date
  picker and Save or Delete to finish editing that date. Use the pencils to edit
  existing descriptions and dates, and drag entry
  handles (or use the arrow keys) to reorder. Entries appear as
  nodes on a vertical timeline, with dates shown when present. Character-to-character
  relationships are independent and always run from their origin to their target.
  Players can propose article and timeline edits to their own outgoing character
  relationships, including those targeting another player's character.
- DMs can create and manage relations from either member's detail page, including incoming
  relations, and set visibility direction for other connection types.
  New relations default to outward from the current page.
- Detail pages group outgoing and bidirectional connections by related entity type. DMs see
  incoming-only connections in separate sections marked Incoming; players see only outgoing
  connections.
- DMs manage class information in standard class articles. Character/class
  connections show the level in their headings, while character core data shows
  alphabetically aligned class names and levels. Only DMs edit class definitions
  and character/class connections.

## Environment

Create wiki/.env.local when you need a non-default API URL:

VITE_API_BASE_URL=http://localhost:3001/api

Default if not provided: http://localhost:3001/api

## Scripts

From workspace root:

- npm run api:start
- npm run wiki:start
- npm run wiki:build

Or from wiki directly:

- npm run dev
- npm run build
- npm run preview

## Route Map

- /login
- /:entityRoute
- /:entityRoute/:id

All routes except /login require auth.
