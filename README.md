# Probato

> **Status: pre-alpha.** Nothing here is stable or published yet.

Probato rehearses PostgreSQL schema migrations the way they actually run in production: while the old and new versions of your application are both sending queries, while a backfill is interrupted and resumed, and while a rollback (down migration) is applied. It targets failures that per-statement linters do not model: each statement passes the default lint rules, and what breaks is the sequence around it. It runs locally or in CI against a disposable Docker Postgres with synthetic data.

## Bench

[`bench/`](bench/) holds five migration cases that break under these conditions, with a script that scores Squawk and pgfence on the same files. Three of them pass both linters' default rules and still break. Results: [bench/RESULTS.md](bench/RESULTS.md).

```bash
npm ci && npm run bench
```

## License

Apache-2.0. Copyright 2026 MYNTAI Inc. See [LICENSE](LICENSE).
