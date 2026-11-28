-- A nullable column with no default: a catalog-only change that linters accept.
-- It still needs an ACCESS EXCLUSIVE lock on accounts for a moment.
ALTER TABLE accounts ADD COLUMN referrer text;
