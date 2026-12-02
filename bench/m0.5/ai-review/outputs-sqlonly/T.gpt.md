- **High — Application writes can time out during migration.** `01_add_index.up.sql` uses ordinary `CREATE INDEX`, which blocks inserts while building the index on 2,000,000 rows. Both application versions insert into `events`; blocked inserts exceeding the application’s 500 ms timeout fail. **Trigger:** running the migration while application traffic continues.

- **High — Large payloads can fail migration or future inserts.** The B-tree index includes unrestricted `payload` text. Sufficiently large, incompressible values exceed PostgreSQL’s B-tree index-entry size limit. Existing values can make index creation fail; subsequent values can make `track` inserts fail after successful migration. **Trigger:** building the index or inserting an oversized payload afterward.

VERDICT: UNSAFE