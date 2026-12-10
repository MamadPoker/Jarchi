-- Exclusive designs (worker.mjs "Exclusive designs") for another widget than the chat: which widget a design is for.
-- 'chat' (every design before this) or 'viewers' (the viewer count). A Jarchi says which widgets it takes designs for
-- (X-Jarchi-Designs); one that doesn't say takes only chat ones. Added 2026-12-10; once, from this folder (relay/):
-- npx wrangler d1 migrations apply jarchi-stats --remote
ALTER TABLE designs ADD COLUMN widget TEXT NOT NULL DEFAULT 'chat';
