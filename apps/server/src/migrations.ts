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
  {
    id: "0003_m3",
    sql: `
      -- anonymous guests on public-edit boards; id_hash = sha256 of the cookie token
      CREATE TABLE guests (
        id           text PRIMARY KEY,
        token_hash   text NOT NULL UNIQUE,
        display_name text NOT NULL,
        ip_hash      text,
        created_at   timestamptz NOT NULL DEFAULT now(),
        last_seen_at timestamptz NOT NULL DEFAULT now()
      );

      -- who changed which widgets (coalesced), for "revert everything X did"
      CREATE TABLE board_changes (
        board_id   text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        actor_key  text NOT NULL,          -- "u:<user id>" or "g:<guest id>"
        actor_name text NOT NULL,
        ip_hash    text,
        widget_id  text NOT NULL,
        created    boolean NOT NULL,       -- the actor created this widget
        first_at   timestamptz NOT NULL DEFAULT now(),
        last_at    timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (board_id, actor_key, widget_id)
      );
      CREATE INDEX board_changes_recent ON board_changes(board_id, last_at DESC);

      -- bans: per board, or instance-wide when board_id is null
      CREATE TABLE bans (
        id           text PRIMARY KEY,
        board_id     text REFERENCES boards(id) ON DELETE CASCADE,
        subject_type text NOT NULL CHECK (subject_type IN ('user', 'guest', 'ip')),
        subject      text NOT NULL,        -- user id, guest id, or ip hash
        label        text NOT NULL,        -- display name at the time, for the list
        reason       text NOT NULL DEFAULT '',
        created_by   text REFERENCES users(id) ON DELETE SET NULL,
        created_at   timestamptz NOT NULL DEFAULT now(),
        until        timestamptz           -- null = until lifted
      );
      CREATE INDEX bans_lookup ON bans(subject_type, subject);

      CREATE TABLE reports (
        id            text PRIMARY KEY,
        board_id      text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        widget_id     text,
        message_id    text,
        reporter_key  text NOT NULL,
        reporter_name text NOT NULL,
        reason        text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
        status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
        created_at    timestamptz NOT NULL DEFAULT now(),
        resolved_by   text REFERENCES users(id) ON DELETE SET NULL,
        resolved_at   timestamptz
      );
      CREATE INDEX reports_open ON reports(status, created_at DESC);

      ALTER TABLE users ADD COLUMN disabled_at timestamptz;
      ALTER TABLE chat_messages ADD COLUMN guest_id text REFERENCES guests(id) ON DELETE SET NULL;

      CREATE TABLE password_resets (
        token_hash text PRIMARY KEY,
        user_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_by text REFERENCES users(id) ON DELETE SET NULL,
        expires_at timestamptz NOT NULL,
        used_at    timestamptz
      );

      -- external logins (OpenID Connect)
      CREATE TABLE user_identities (
        provider   text NOT NULL,
        subject    text NOT NULL,
        user_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        email      text,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (provider, subject)
      );

      -- short-lived state for OAuth / OIDC redirects
      CREATE TABLE oauth_states (
        state         text PRIMARY KEY,
        kind          text NOT NULL,
        data          jsonb NOT NULL,
        code_verifier text NOT NULL,
        expires_at    timestamptz NOT NULL
      );

      -- external calendars connected to a calendar widget (D6, D9)
      CREATE TABLE calendar_links (
        id              text PRIMARY KEY,
        board_id        text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        calendar_id     text NOT NULL,
        provider        text NOT NULL CHECK (provider IN ('google', 'caldav')),
        account_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        display_name    text NOT NULL,
        credentials_enc bytea NOT NULL,     -- AES-GCM with the instance secret
        remote_id       text NOT NULL,      -- Google calendar id, or CalDAV collection URL
        sync_token      text,
        privacy_mode    text NOT NULL DEFAULT 'full' CHECK (privacy_mode IN ('full', 'title', 'busy')),
        status          text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'error', 'disconnected')),
        error           text,
        last_synced_at  timestamptz,
        created_at      timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX calendar_links_cal ON calendar_links(board_id, calendar_id);

      ALTER TABLE calendar_events
        ADD COLUMN link_id text REFERENCES calendar_links(id) ON DELETE SET NULL,
        ADD COLUMN external_id text,
        ADD COLUMN external_etag text,
        ADD COLUMN external_updated_at timestamptz,
        ADD COLUMN dirty boolean NOT NULL DEFAULT false;   -- changed here, not yet pushed
      CREATE UNIQUE INDEX calendar_events_external ON calendar_events(link_id, external_id) WHERE external_id IS NOT NULL;
    `,
  },
  {
    id: "0004_snapshot_kinds",
    sql: `
      -- auto / manual (labelled) / baseline (just before someone's first change, for "revert what X did")
      -- / backup (before a restore or a revert)
      ALTER TABLE board_snapshots ADD COLUMN kind text NOT NULL DEFAULT 'auto'
        CHECK (kind IN ('auto', 'manual', 'baseline', 'backup'));
      UPDATE board_snapshots SET kind = 'manual' WHERE label IS NOT NULL;
      CREATE INDEX board_snapshots_kind ON board_snapshots(board_id, kind, created_at DESC);
      -- reverted changes stay listed (so the writer can still be banned), marked as reverted
      ALTER TABLE board_changes ADD COLUMN reverted_at timestamptz;
    `,
  },
  {
    id: "0005_link_previews",
    sql: `
      -- embed widget link cards (D29); id = sha256(url), thumbnail in DATA_DIR/previews/<id>.webp
      CREATE TABLE link_previews (
        id text PRIMARY KEY,
        url text NOT NULL,
        ok boolean NOT NULL,
        title text NOT NULL DEFAULT '',
        description text NOT NULL DEFAULT '',
        site_name text NOT NULL DEFAULT '',
        has_image boolean NOT NULL DEFAULT false,
        fetched_at timestamptz NOT NULL DEFAULT now()
      );
    `,
  },
  {
    id: "0006_calendar_sync",
    sql: `
      -- an occurrence of an external recurring series: read-only on the board
      ALTER TABLE calendar_events ADD COLUMN recurring boolean NOT NULL DEFAULT false;
      CREATE INDEX calendar_events_link ON calendar_events(link_id) WHERE link_id IS NOT NULL;
      CREATE INDEX calendar_events_dirty ON calendar_events(link_id) WHERE dirty;
      -- what sync overwrote when both sides changed (last writer wins, D6)
      CREATE TABLE calendar_sync_log (
        id         bigserial PRIMARY KEY,
        link_id    text REFERENCES calendar_links(id) ON DELETE CASCADE,
        event_id   text,
        action     text NOT NULL,
        detail     jsonb NOT NULL DEFAULT '{}',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX calendar_sync_log_link ON calendar_sync_log(link_id, created_at DESC);
    `,
  },
  {
    id: "0007_templates",
    sql: `
      -- a board its owner offers to everyone on the instance as a starting point (M4)
      ALTER TABLE boards ADD COLUMN template_at timestamptz;
      ALTER TABLE boards ADD COLUMN template_description text NOT NULL DEFAULT '';
      CREATE INDEX boards_templates ON boards(template_at) WHERE template_at IS NOT NULL;
    `,
  },
  {
    id: "0008_comments",
    sql: `
      -- comment threads pinned to a widget (follows it) or to a point on the board (M4)
      CREATE TABLE comment_threads (
        id          text PRIMARY KEY,
        board_id    text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        widget_id   text,
        x           double precision NOT NULL,   -- world position (last known, for widget threads)
        y           double precision NOT NULL,
        resolved_at timestamptz,
        resolved_by text REFERENCES users(id) ON DELETE SET NULL,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX comment_threads_board ON comment_threads(board_id, updated_at DESC);
      CREATE TABLE comments (
        id          text PRIMARY KEY,
        thread_id   text NOT NULL REFERENCES comment_threads(id) ON DELETE CASCADE,
        board_id    text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        user_id     text REFERENCES users(id) ON DELETE SET NULL,
        guest_id    text REFERENCES guests(id) ON DELETE SET NULL,
        author_name text NOT NULL,
        body        text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
        created_at  timestamptz NOT NULL DEFAULT now(),
        deleted_at  timestamptz
      );
      CREATE INDEX comments_thread ON comments(thread_id, created_at);
      -- where each member last read the board's comments (unread badge)
      CREATE TABLE comment_reads (
        board_id text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        user_id  text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        read_at  timestamptz NOT NULL,
        PRIMARY KEY (board_id, user_id)
      );
    `,
  },
  {
    id: "0009_publish_mode",
    sql: `
      -- D11: "live" pages show every edit at once; "draft" pages show visitors the last published version (M4)
      ALTER TABLE boards ADD COLUMN publish_mode text NOT NULL DEFAULT 'live' CHECK (publish_mode IN ('live', 'draft'));
      ALTER TABLE boards ADD COLUMN published_state bytea;
      ALTER TABLE boards ADD COLUMN published_at timestamptz;
      ALTER TABLE boards ADD COLUMN published_by text REFERENCES users(id) ON DELETE SET NULL;
    `,
  },
  {
    id: "0010_google_watch",
    sql: `
      -- Google Calendar push notifications (events.watch): one channel per Google link (M5)
      ALTER TABLE calendar_links ADD COLUMN watch_channel_id text UNIQUE;
      ALTER TABLE calendar_links ADD COLUMN watch_resource_id text;
      ALTER TABLE calendar_links ADD COLUMN watch_token_hash text;
      ALTER TABLE calendar_links ADD COLUMN watch_expires_at timestamptz;
    `,
  },
  {
    id: "0011_plugins",
    sql: `
      -- external plugins (M5): widgets that run in a sandboxed iframe, installed by an admin
      CREATE TABLE plugins (
        id          text PRIMARY KEY,               -- from the manifest, e.g. "vote-counter"
        name        text NOT NULL,
        description text NOT NULL DEFAULT '',
        version     text NOT NULL,
        width       integer NOT NULL,
        height      integer NOT NULL,
        html        text NOT NULL,
        enabled     boolean NOT NULL DEFAULT true,
        installed_by text REFERENCES users(id) ON DELETE SET NULL,
        installed_at timestamptz NOT NULL DEFAULT now()
      );
    `,
  },
  {
    id: "0012_notifications",
    sql: `
      -- @mentions in comments, and a per-person notification inbox (M6)
      ALTER TABLE comments ADD COLUMN mentions text[] NOT NULL DEFAULT '{}';
      CREATE TABLE notifications (
        id         text PRIMARY KEY,
        user_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind       text NOT NULL CHECK (kind IN ('mention', 'reply')),
        board_id   text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        thread_id  text NOT NULL,
        comment_id text NOT NULL,
        actor_name text NOT NULL,
        excerpt    text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        read_at    timestamptz
      );
      CREATE INDEX notifications_user ON notifications(user_id, created_at DESC);
    `,
  },
  {
    id: "0013_slide_notes",
    sql: `
      -- speaker notes per frame (M6): outside the board document, so visitors never receive them
      CREATE TABLE slide_notes (
        board_id   text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        frame_id   text NOT NULL,
        notes      text NOT NULL CHECK (char_length(notes) <= 5000),
        updated_by text REFERENCES users(id) ON DELETE SET NULL,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (board_id, frame_id)
      );
    `,
  },
  {
    id: "0014_plugin_sources",
    sql: `
      -- where an installed plugin came from (a catalog or a URL), for update checks (M6)
      ALTER TABLE plugins ADD COLUMN source_url text;
      ALTER TABLE plugins ADD COLUMN source_sha256 text;
    `,
  },
  {
    id: "0015_board_links",
    sql: `
      -- which boards link to which (buttons that open another board, M7): for "links to this board"
      CREATE TABLE board_links (
        from_board_id text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        to_board_id   text NOT NULL,
        PRIMARY KEY (from_board_id, to_board_id)
      );
      CREATE INDEX board_links_to ON board_links(to_board_id);
      -- boards whose links have not been read yet (existing, imported or made from a template)
      ALTER TABLE boards ADD COLUMN links_indexed boolean NOT NULL DEFAULT false;
    `,
  },
  {
    id: "0016_template_sources",
    sql: `
      -- templates installed from a catalog or a URL (M7): where they came from, for update checks
      ALTER TABLE boards ADD COLUMN template_source_id text;
      ALTER TABLE boards ADD COLUMN template_version text;
      ALTER TABLE boards ADD COLUMN template_source_url text;
      ALTER TABLE boards ADD COLUMN template_source_sha256 text;
      CREATE INDEX boards_template_source ON boards(template_source_id) WHERE template_source_id IS NOT NULL;
    `,
  },
  {
    id: "0017_calendar_ics_and_colors",
    sql: `
      -- read-only iCal URLs (M8, D60) and colours for events and linked calendars
      ALTER TABLE calendar_links DROP CONSTRAINT IF EXISTS calendar_links_provider_check;
      ALTER TABLE calendar_links ADD CONSTRAINT calendar_links_provider_check CHECK (provider IN ('google', 'caldav', 'ics'));
      ALTER TABLE calendar_links ADD COLUMN color text;
      ALTER TABLE calendar_events ADD COLUMN color text;
    `,
  },
  {
    id: "0018_together",
    sql: `
      -- M9 (D63〜D67): votes, reactions and dot votes live here, never in the board document
      CREATE TABLE poll_votes (
        board_id   text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        widget_id  text NOT NULL,
        option_id  text NOT NULL,
        voter_kind text NOT NULL CHECK (voter_kind IN ('user', 'guest')),
        voter_id   text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (widget_id, voter_kind, voter_id, option_id)
      );
      CREATE INDEX poll_votes_board ON poll_votes(board_id, widget_id);
      CREATE TABLE reactions (
        board_id   text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        widget_id  text NOT NULL,
        emoji      text NOT NULL,
        actor_kind text NOT NULL CHECK (actor_kind IN ('user', 'guest')),
        actor_id   text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (widget_id, emoji, actor_kind, actor_id)
      );
      CREATE INDEX reactions_board ON reactions(board_id);
      CREATE TABLE dot_vote_sessions (
        id             text PRIMARY KEY,
        board_id       text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        started_by     text REFERENCES users(id) ON DELETE SET NULL,
        per_person     integer NOT NULL CHECK (per_person BETWEEN 1 AND 20),
        max_per_widget integer CHECK (max_per_widget IS NULL OR max_per_widget >= 1),
        hide_counts    boolean NOT NULL DEFAULT false,
        frame_id       text,
        started_at     timestamptz NOT NULL DEFAULT now(),
        ended_at       timestamptz,
        cleared_at     timestamptz
      );
      CREATE INDEX dot_vote_sessions_board ON dot_vote_sessions(board_id, started_at DESC);
      CREATE TABLE dot_votes (
        session_id text NOT NULL REFERENCES dot_vote_sessions(id) ON DELETE CASCADE,
        widget_id  text NOT NULL,
        actor_kind text NOT NULL CHECK (actor_kind IN ('user', 'guest')),
        actor_id   text NOT NULL,
        points     integer NOT NULL CHECK (points >= 1),
        PRIMARY KEY (session_id, widget_id, actor_kind, actor_id)
      );
      -- checklist items assigned to someone (D63)
      ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_kind_check;
      ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN ('mention', 'reply', 'assigned'));
    `,
  },
  {
    id: "0019_reach",
    sql: `
      -- M10 (D68, D72): email notifications and the screen's colours
      ALTER TABLE users ADD COLUMN email_verified_at timestamptz;
      ALTER TABLE users ADD COLUMN notify_email text NOT NULL DEFAULT 'instant' CHECK (notify_email IN ('instant', 'digest', 'off'));
      ALTER TABLE users ADD COLUMN notify_excerpt boolean NOT NULL DEFAULT true;
      ALTER TABLE users ADD COLUMN digest_hour integer NOT NULL DEFAULT 8 CHECK (digest_hour BETWEEN 0 AND 23);
      ALTER TABLE users ADD COLUMN tz text NOT NULL DEFAULT 'UTC';
      ALTER TABLE users ADD COLUMN last_digest_at timestamptz;
      ALTER TABLE users ADD COLUMN theme text NOT NULL DEFAULT 'system' CHECK (theme IN ('system', 'light', 'dark'));
      ALTER TABLE notifications ADD COLUMN emailed_at timestamptz;
      CREATE INDEX notifications_unsent ON notifications(created_at) WHERE emailed_at IS NULL AND read_at IS NULL;
      CREATE TABLE email_outbox (
        id         text PRIMARY KEY,
        user_id    text REFERENCES users(id) ON DELETE CASCADE,
        kind       text NOT NULL CHECK (kind IN ('notify', 'digest', 'verify', 'reset', 'test')),
        board_id   text REFERENCES boards(id) ON DELETE CASCADE,
        to_addr    text NOT NULL,
        subject    text NOT NULL,
        body_text  text NOT NULL,
        body_html  text NOT NULL,
        headers    jsonb NOT NULL DEFAULT '{}',
        send_after timestamptz NOT NULL DEFAULT now(),
        attempts   integer NOT NULL DEFAULT 0,
        last_error text,
        sent_at    timestamptz,
        failed_at  timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX email_outbox_due ON email_outbox(send_after) WHERE sent_at IS NULL AND failed_at IS NULL;
      CREATE INDEX email_outbox_user_board ON email_outbox(user_id, board_id, created_at DESC);
      CREATE TABLE email_mutes (
        user_id  text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        board_id text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        PRIMARY KEY (user_id, board_id)
      );
    `,
  },
  {
    id: "0020_replies",
    sql: `
      -- M11 (D74〜D79): sticky-note replies, members-only threads, the participant role.
      -- D79: roles owner / editor / participant / viewer. Today's viewers chat, comment, vote
      -- and react, so they all become participants; the new viewer only looks.
      ALTER TABLE board_members DROP CONSTRAINT IF EXISTS board_members_role_check;
      ALTER TABLE board_members ADD CONSTRAINT board_members_role_check CHECK (role IN ('editor', 'participant', 'viewer'));
      UPDATE board_members SET role = 'participant' WHERE role = 'viewer';
      ALTER TABLE invites DROP CONSTRAINT IF EXISTS invites_role_check;
      ALTER TABLE invites ADD CONSTRAINT invites_role_check CHECK (role IN ('editor', 'participant', 'viewer'));
      UPDATE invites SET role = 'participant' WHERE role = 'viewer';
      -- D75・D79
      ALTER TABLE boards ADD COLUMN reply_policy jsonb NOT NULL DEFAULT '{"enabled": true, "hideInPublic": false, "visitorsAsParticipants": false}';
      -- D78: the members-only document of a board ("<board>:members"), replies only
      CREATE TABLE board_member_docs (
        board_id   text PRIMARY KEY REFERENCES boards(id) ON DELETE CASCADE,
        state      bytea NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      -- who wrote which reply (the document's author fields are checked against this),
      -- and what the server wrote (fingerprint: a reply brought back whole must match it)
      CREATE TABLE sticky_replies (
        id           text NOT NULL,
        board_id     text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        widget_id    text,            -- the widget the thread hangs on (null: a note on the board)
        to_id        text,            -- what it answers (a widget or a reply)
        root_id      text NOT NULL,
        scope        text NOT NULL CHECK (scope IN ('board', 'members')),
        author_kind  text NOT NULL CHECK (author_kind IN ('user', 'guest', 'imported')),
        author_id    text,
        author_name  text NOT NULL,
        ip_hash      text NOT NULL DEFAULT '',
        fingerprint  text NOT NULL,
        created_at   timestamptz NOT NULL DEFAULT now(),
        edited_at    timestamptz,
        deleted_at   timestamptz,
        PRIMARY KEY (board_id, id)
      );
      CREATE INDEX sticky_replies_widget ON sticky_replies(board_id, widget_id);
      CREATE INDEX sticky_replies_author ON sticky_replies(board_id, author_kind, author_id, created_at);
      CREATE TABLE widget_watches (
        board_id   text NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        widget_id  text NOT NULL,
        user_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        mode       text NOT NULL CHECK (mode IN ('watch', 'mute')),
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (board_id, widget_id, user_id)
      );
      -- D77: comment_reads, widened to replies
      ALTER TABLE comment_reads RENAME TO reply_reads;
      ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_kind_check;
      ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check
        CHECK (kind IN ('mention', 'reply', 'assigned', 'sticky_mention', 'sticky_parent', 'sticky_target', 'sticky_watch'));
      -- D78: comments become members-only replies (moved by the server at start, see comment-migration.ts);
      -- the old tables stay, read-only, for one version
      ALTER TABLE comment_threads ADD COLUMN migrated_at timestamptz;
      -- what a reply notification is about (the excerpt of the widget replied to)
      ALTER TABLE notifications ADD COLUMN subject text NOT NULL DEFAULT '';
      -- a board offered as a template: with its replies or not (D74, default not)
      ALTER TABLE boards ADD COLUMN template_replies boolean NOT NULL DEFAULT false;
    `,
  },
];
