-- Previous release: auto-add is gated by the Active flag; admins toggle it.
-- name: sync_targets
-- params: pick:channel,team
SELECT ID FROM AccessControlPolicies WHERE Active AND Type = $1;

-- name: toggle_active
-- params: int:1:2000
UPDATE AccessControlPolicies SET Active = NOT Active WHERE ID = 'p' || lpad($1::text, 6, '0');
