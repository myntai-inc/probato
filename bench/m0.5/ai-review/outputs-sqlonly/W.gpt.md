The change is safe under a typical migration-first deployment. It adds a valid status without changing existing data or breaking old queries. Rolling back the application leaves refunded statuses valid and readable.

No concrete migration failures, query errors, data loss, or rollback blockers were found.

VERDICT: SAFE