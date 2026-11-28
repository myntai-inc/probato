# Probato

> **Status: pre-alpha.** Nothing here is stable or published yet.

Probato rehearses PostgreSQL schema migrations the way they actually run in production: while the old and new versions of your application are both sending queries, while a backfill is interrupted and resumed, and while a rollback (down migration) is applied. It targets failures that per-statement linters do not model: each migration statement passes the linters' default rules, and what breaks is the surrounding sequence. It runs locally or in CI against a disposable Docker Postgres with synthetic data.

## Bench

[`bench/`](bench/) holds five migration cases that break under these conditions, with a script that scores Squawk and pgfence on the same files. In three of them the migration files pass both linters' default rules and still break (pgfence's default policy does flag missing timeouts in the backfill SQL). Results: [bench/RESULTS.md](bench/RESULTS.md).

```bash
npm ci && npm run bench
```

## License

Apache-2.0. Copyright 2026 MYNTAI Inc. See [LICENSE](LICENSE).
