INSERT INTO events (account_id, kind, payload)
SELECT g % 50000, 'kind-' || (g % 17), md5(g::text) || md5((g * 7)::text)
FROM generate_series(1, 2000000) AS g;
ANALYZE events;
