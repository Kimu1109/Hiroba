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
  {
    id: "0002_m2",
    sql: `
      -- public URL of a board: /s/<slug>
      ALTER TABLE boards ADD COLUMN slug text UNIQUE
        CHECK (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$');

      -- history: full Yjs states (automatic every ~10 min of activity, or manual with a label)
      CREATE TABLE board_snapshots (
        id           text PRIMARY KEY,
        board_id     text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        state        bytea NOT NULL,
        widget_count integer NOT NULL,
        label        text,
        created_by   text REFERENCES users(id) ON DELETE SET NULL,  -- null = automatic
        created_at   timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX board_snapshots_board ON board_snapshots(board_id, created_at DESC);

      -- chat: one room per chat widget (room_id = widget id)
      CREATE TABLE chat_messages (
        id          text PRIMARY KEY,
        board_id    text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        room_id     text NOT NULL,
        user_id     text REFERENCES users(id) ON DELETE SET NULL,
        author_name text NOT NULL,
        body        text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
        created_at  timestamptz NOT NULL DEFAULT now(),
        deleted_at  timestamptz
      );
      CREATE INDEX chat_messages_room ON chat_messages(board_id, room_id, created_at DESC);

      -- calendar: one calendar per calendar widget (calendar_id = widget id).
      -- All-day events use the UTC date of starts_at / ends_at (ends_at exclusive).
      CREATE TABLE calendar_events (
        id          text PRIMARY KEY,
        board_id    text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        calendar_id text NOT NULL,
        title       text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
        starts_at   timestamptz NOT NULL,
        ends_at     timestamptz NOT NULL CHECK (ends_at >= starts_at),
        all_day     boolean NOT NULL DEFAULT false,
        note        text NOT NULL DEFAULT '' CHECK (char_length(note) <= 2000),
        created_by  text REFERENCES users(id) ON DELETE SET NULL,
        updated_by  text REFERENCES users(id) ON DELETE SET NULL,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        deleted_at  timestamptz
      );
      CREATE INDEX calendar_events_range ON calendar_events(board_id, calendar_id, starts_at) WHERE deleted_at IS NULL;

      -- instance-wide settings (e.g. topBoardId: the board shown at /)
      CREATE TABLE instance_settings (
        key        text PRIMARY KEY,
        value      jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
    `,
  },
];
