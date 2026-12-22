# Docs Publishing — Design Doc

**Status:** Implemented (v1) · **Owner:** platform · **Last updated:** 2026-06-11

A lightweight CMS for documentation that surfaces in the dashboard **Docs**
section. Admins author docs, flip a **publish** toggle, and published docs
appear to the right audience. Supports two scopes — **global product docs**
and **per-org docs** — reusing mnueron's existing org/role model.

---

## Why

Design docs and runbooks currently live only as repo markdown. We want them
(and org-authored guides) viewable in-product, editable by admins, with a
controlled publish step. We already have `org_members.role`
(`owner|admin|member`) and `mnu_` bearer auth, so this is a thin layer.

---

## Data model

New `docs` table (migration `server/migrations/0001_media_and_docs.sql`):

```sql
CREATE TABLE docs (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      UUID REFERENCES orgs(id) ON DELETE CASCADE,  -- NULL = global
  slug        TEXT NOT NULL,
  title       TEXT NOT NULL,
  body_md     TEXT NOT NULL DEFAULT '',
  category    TEXT,                                          -- design|runbook|guide
  visibility  TEXT NOT NULL DEFAULT 'draft'
              CHECK (visibility IN ('draft','internal','public')),
  created_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

Slug uniqueness uses two partial indexes (global vs per-org), because a plain
`UNIQUE(org_id, slug)` can't constrain rows where `org_id IS NULL`.

### Scopes

- **Global** (`org_id IS NULL`) — product documentation, authored by platform
  staff (owners/admins of the org named in `MNUERON_PLATFORM_ORG_ID`).
- **Per-org** (`org_id = <org>`) — an org's own docs, authored by that org's
  admins, visible to that org's users.

### Visibility (the "publish" toggle)

| Value | Who sees it |
|-------|-------------|
| `draft` | authors/admins of the scope only |
| `internal` | authenticated members of the scope |
| `public` | anyone (the public docs section) |

"Publish" = `PATCH /v1/docs/:id { visibility: 'public' }`.

---

## Why docs are NOT under RLS

The `memories` RLS policy keys on `org_id = current_setting('app.current_org_id')`.
Global docs have `org_id IS NULL`, which that predicate can't express. Rather
than bolt on a second policy, docs handlers run on `adminPool` with **explicit**
visibility + membership checks in application code. The trade-off: the checks
must stay correct in the handlers (there's no database backstop), so they're
centralized and small. See `server/index.ts` `/v1/docs*` routes.

---

## API

All under bearer auth. Role checks: per-org writes need org `admin|owner`;
global writes need platform admin.

```
GET    /v1/docs              # list docs visible to caller (no bodies)
GET    /v1/docs/:slug        # one doc with body_md (org doc shadows global)
POST   /v1/docs              # create { slug, title, body_md?, category?,
                             #          visibility?, scope?: 'org'|'global' }
PATCH  /v1/docs/:id          # update incl. visibility (publish)
DELETE /v1/docs/:id
```

`GET /v1/docs/:slug` resolves the caller's org doc first, then falls back to
the global doc of the same slug — so an org can override a global doc.

---

## Dashboard integration

The Docs section calls `GET /v1/docs`, groups by `scope` then `category`, and
renders `body_md` (from `GET /v1/docs/:slug`) as markdown. Admins get an
editor with a visibility dropdown; the "Publish" button sets `public`.

---

## Seeding the repo docs

The two markdown files already in the repo become global docs:

```bash
# pseudo-seed (run by an init script or by hand via the API)
POST /v1/docs { scope:'global', slug:'media-references-design',
                title:'Media References — Design', category:'design',
                visibility:'public', body_md:<docs/design/media-references.md> }
POST /v1/docs { scope:'global', slug:'media-references-runbook',
                title:'Media References — Runbook', category:'runbook',
                visibility:'public', body_md:<docs/runbooks/media-references.md> }
```

---

## Out of scope (v1)

- Rich text / WYSIWYG (markdown only for now).
- Versioning / history (the `updated_at` stamp is the only trail).
- Per-doc ACLs beyond the three visibility tiers.
- Full-text search across docs (add a `tsvector` later if needed).
