# Probato

> **Status: pre-alpha.** Nothing here is stable or published yet.

Probato rehearses PostgreSQL schema migrations the way they actually run in production: while the old and new versions of your application are both sending queries, while a backfill is interrupted and resumed, and while a rollback (down migration) is applied. It targets the failures that per-statement linters cannot see, because every statement is fine on its own and only the sequence breaks. It runs locally or in CI against a disposable Docker Postgres with synthetic data.

## License

Apache-2.0. Copyright 2026 MYNTAI Inc. See [LICENSE](LICENSE).
