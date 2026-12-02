-- 2,000 synthetic policies covering the shapes migration 000227 distinguishes.
INSERT INTO AccessControlPolicies (ID, Name, Type, Active, CreateAt, Revision, Version, Data)
SELECT 'p' || lpad(g::text, 6, '0'), 'policy ' || g, CASE WHEN g % 2 = 0 THEN 'channel' ELSE 'team' END,
       (g % 10) NOT IN (6, 7), 0, 1, 'v0.3',
       CASE
         WHEN g % 10 < 4 THEN '{"rules": [{"actions": ["membership"], "expression": "user.attributes.dept == \"a\""}]}'::jsonb
         WHEN g % 10 = 4 THEN '{"rules": [{"name": "", "actions": ["*"], "expression": "true"}]}'::jsonb
         WHEN g % 10 = 5 THEN '{"imports": ["parent"]}'::jsonb
         WHEN g % 10 IN (6, 7) THEN '{"rules": [{"actions": ["membership"], "expression": "user.attributes.dept == \"b\""}]}'::jsonb
         ELSE '{"rules": [{"name": "r1", "actions": ["membership"], "expression": "user.attributes.dept == \"c\""}]}'::jsonb
       END
FROM generate_series(1, 2000) AS g;
ANALYZE AccessControlPolicies;
