-- A sign-in also updates last_seen_at. Only an accepted final usage batch
-- marks a sync complete. Store a short reason, never the failed payload.
ALTER TABLE machines ADD COLUMN last_synced_at TEXT;
ALTER TABLE machines ADD COLUMN sync_issue TEXT;
