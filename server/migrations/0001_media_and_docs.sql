-- =============================================================================
-- Migration 0001 — Media references + Docs publishing
--
-- Additive and backward compatible. Safe to run against an existing
-- mnueron hosted database. Pairs with:
--   docs/design/media-references.md
--   docs/design/docs-publishing.md
--
-- Run:  psql $ADMIN_DATABASE_URL -f server/migrations/0001_media_and_docs.sql
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Media references on memories
--    We persist a *reference* (provider + stable object key), never bytes.
--    A viewable URL is minted on read via POST /v1/media/resolve.
-- -----------------------------------------------------------------------------

ALTER TABLE memories
  ADD COLUMN IF NOT EXISTS media JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Fast "has media" / provider / type filters.
CREATE INDEX IF NOT EXISTS idx_memories_media_gin ON memories USING GIN (media);

-- Fast per-end-user recall (the ORG's own end users, carried in metadata).
CREATE INDEX IF NOT EXISTS idx_memories_end_user
  ON memories ((metadata->>'end_user_id'));

-- Optional: scoped tokens that pin a single end user server-side, so a
-- client backend proxying many users cannot leak across its own users.
ALTER TABLE api_tokens
  ADD COLUMN IF NOT EXISTS scope_end_user_id TEXT;

-- Backfill: lift any legacy { metadata.image_url } into the media array.
UPDATE memories
SET media = jsonb_build_array(jsonb_build_object(
      'type','image','provider','unknown',
      'ref', jsonb_build_object('kind','https','url', metadata->>'image_url')))
WHERE metadata ? 'image_url'
  AND media = '[]'::jsonb;

-- -----------------------------------------------------------------------------
-- 2. Docs publishing
--    Admin-authored documents that surface in the dashboard "Docs" section.
--    Two scopes:
--      * GLOBAL product docs  → org_id IS NULL (authored by platform staff)
--      * PER-ORG docs         → org_id = <org> (authored by that org's admins)
--    Visibility:
--      * draft     → visible only to authors/admins
--      * internal  → visible to authenticated members of the scope
--      * public    → visible to anyone (rendered in the public docs section)
--
--    NOTE: docs are intentionally NOT under org RLS, because global docs have
--    a NULL org_id which RLS-by-org cannot express. Access is enforced in the
--    application layer with explicit visibility + membership checks, always
--    via the admin pool. Keep those checks in sync with the route handlers.
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS docs (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id      UUID REFERENCES orgs(id) ON DELETE CASCADE,   -- NULL = global
    slug        TEXT NOT NULL,
    title       TEXT NOT NULL,
    body_md     TEXT NOT NULL DEFAULT '',
    category    TEXT,                                          -- 'design'|'runbook'|'guide'|...
    visibility  TEXT NOT NULL DEFAULT 'draft'                  -- 'draft'|'internal'|'public'
                CHECK (visibility IN ('draft','internal','public')),
    created_by  UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Slug uniqueness: separate partial indexes because NULL org_id can't use a
-- plain UNIQUE(org_id, slug) (NULLs are distinct in Postgres).
CREATE UNIQUE INDEX IF NOT EXISTS uq_docs_global_slug
    ON docs(slug) WHERE org_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_docs_org_slug
    ON docs(org_id, slug) WHERE org_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_docs_org        ON docs(org_id);
CREATE INDEX IF NOT EXISTS idx_docs_visibility ON docs(visibility);
