-- The install a design code is for (worker.mjs): set when the admin sends it in a design message (POST /admin/messages,
-- style design, target { install }), and from then on only that install can redeem it. NULL: any install, as for every
-- code sent before this column, so a code already sent and not yet redeemed still works. Added 2026-12-11; applied by
-- Actions -> Deploy relay before the worker that uses it.
ALTER TABLE design_codes ADD COLUMN for_install TEXT;
