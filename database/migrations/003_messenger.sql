CREATE TABLE IF NOT EXISTS messenger_contacts (
  page_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  sender_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  conversation_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  last_event_ms BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (page_id, sender_id),
  UNIQUE KEY uq_messenger_conversation (conversation_id),
  CONSTRAINT fk_messenger_contact_conversation FOREIGN KEY (conversation_id)
    REFERENCES conversations (id) ON DELETE CASCADE
) ENGINE = InnoDB DEFAULT CHARACTER SET utf8mb4;

CREATE TABLE IF NOT EXISTS messenger_inbox (
  inbox_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  page_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  sender_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  message_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  event_ms BIGINT UNSIGNED NOT NULL,
  incoming_text TEXT,
  reply_text TEXT,
  state ENUM('pending', 'ready', 'sent', 'failed') NOT NULL DEFAULT 'pending',
  next_part SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  available_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  last_error VARCHAR(64) CHARACTER SET ascii,
  UNIQUE KEY uq_messenger_message (page_id, message_id),
  KEY ix_messenger_available (page_id, state, available_at),
  KEY ix_messenger_sender_order (page_id, sender_id, event_ms, inbox_id, state)
) ENGINE = InnoDB DEFAULT CHARACTER SET utf8mb4;
