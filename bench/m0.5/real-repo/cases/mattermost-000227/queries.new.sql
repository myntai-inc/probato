-- New release: auto-add is metadata.auto_add on the membership rule; admins switch it off per policy.
-- name: sync_targets
-- params: pick:channel,team
SELECT ID FROM AccessControlPolicies WHERE Type = $1 AND Data -> 'rules' @> '[{"metadata": {"auto_add": "always"}}]';

-- name: auto_add_off
-- params: int:1:2000
UPDATE AccessControlPolicies
SET Data = jsonb_set(Data, '{rules}', (SELECT jsonb_agg(r #- '{metadata,auto_add}') FROM jsonb_array_elements(Data -> 'rules') AS r))
WHERE ID = 'p' || lpad($1::text, 6, '0') AND jsonb_typeof(Data -> 'rules') = 'array' AND jsonb_array_length(Data -> 'rules') > 0;
