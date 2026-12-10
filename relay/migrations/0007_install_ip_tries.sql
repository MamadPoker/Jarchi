-- New installs asked for (worker.mjs POST /ping with an id not in installs yet) per source, in a window of an hour (ms
-- since 1970), for the cap on new installs from one address. Not the address: a hash of it keyed with ADMIN_KEY, like
-- admin_fails. Rows older than an hour are deleted at the next new install. Added 2026-12-11; applied by Actions ->
-- Deploy relay before the worker that uses it.
CREATE TABLE IF NOT EXISTS install_ip_tries (
  source TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  tries INTEGER NOT NULL
);
