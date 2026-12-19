-- An install the admin marked "keep" (PATCH /admin/installs/<id>, worker.mjs "Cleanup"): the daily cleanup never deletes
-- it, however long Jarchi stays closed there. 1 / 0. Added 2026-12-20; applied by Actions -> Deploy relay before the
-- worker that uses it.
ALTER TABLE installs ADD COLUMN keep INTEGER NOT NULL DEFAULT 0;
