/**
 * Schema migrations, applied in order and never edited once released.
 * Add a new entry to change the schema.
 */
export const MIGRATIONS: { id: string; sql: string }[] = [
  {
    id: "0001_init",
    sql: `
      CREATE TABLE users (
        id            text PRIMARY KEY,
        email         text NOT NULL UNIQUE,
        display_name  text NOT NULL,
        password_hash text NOT NULL,
        is_admin      boolean NOT NULL DEFAULT false,
        created_at    timestamptz NOT NULL DEFAULT now()
      );

      -- id_hash = sha256 of the cookie token; the token itself is never stored
      CREATE TABLE sessions (
        id_hash      text PRIMARY KEY,
        user_id      text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at   timestamptz NOT NULL DEFAULT now(),
        expires_at   timestamptz NOT NULL,
        user_agent   text
      );
      CREATE INDEX sessions_user ON sessions(user_id);

      CREATE TABLE boards (
        id           text PRIMARY KEY,
        owner_id     text NOT NULL REFERENCES users(id),
        title        text NOT NULL,
        visibility   text NOT NULL DEFAULT 'private'
                     CHECK (visibility IN ('private', 'team', 'link', 'public-view', 'public-edit')),
        guest_policy jsonb,
        created_at   timestamptz NOT NULL DEFAULT now(),
        updated_at   timestamptz NOT NULL DEFAULT now(),
        deleted_at   timestamptz
      );
      CREATE INDEX boards_owner ON boards(owner_id) WHERE deleted_at IS NULL;

      CREATE TABLE board_members (
        board_id   text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        user_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role       text NOT NULL CHECK (role IN ('editor', 'viewer')),
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (board_id, user_id)
      );
      CREATE INDEX board_members_user ON board_members(user_id);

      -- invite links; token_hash = sha256 of the token in the URL
      CREATE TABLE invites (
        id          text PRIMARY KEY,
        token_hash  text NOT NULL UNIQUE,
        board_id    text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        role        text NOT NULL CHECK (role IN ('editor', 'viewer')),
        created_by  text NOT NULL REFERENCES users(id),
        created_at  timestamptz NOT NULL DEFAULT now(),
        revoked_at  timestamptz
      );

      -- latest Yjs state per board (snapshots / history come in M2)
      CREATE TABLE board_docs (
        board_id   text PRIMARY KEY REFERENCES boards(id) ON DELETE CASCADE,
        state      bytea NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE assets (
        hash        text PRIMARY KEY,
        mime        text NOT NULL,
        size        integer NOT NULL,
        width       integer NOT NULL,
        height      integer NOT NULL,
        uploaded_by text REFERENCES users(id) ON DELETE SET NULL,
        created_at  timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE board_assets (
        board_id   text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        hash       text NOT NULL REFERENCES assets(hash),
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (board_id, hash)
      );
    `,
  },
];
