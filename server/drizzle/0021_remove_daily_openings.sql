WITH deleted AS (
  DELETE FROM daily_plan_items WHERE kind = 'opening'
  RETURNING user_id, plan_date
)
UPDATE daily_plan_items i SET position = -i.position - 1
WHERE EXISTS (SELECT 1 FROM deleted d WHERE d.user_id = i.user_id AND d.plan_date = i.plan_date);
--> statement-breakpoint
WITH numbered AS (
  SELECT user_id, plan_date, position,
         row_number() OVER (PARTITION BY user_id, plan_date ORDER BY position DESC) - 1 AS new_position
  FROM daily_plan_items WHERE position < 0
)
UPDATE daily_plan_items i SET position = n.new_position
FROM numbered n
WHERE i.user_id = n.user_id AND i.plan_date = n.plan_date AND i.position = n.position;
--> statement-breakpoint
WITH cleaned AS (
  SELECT h.user_id, h.plan_date, h.session_id, h.plan_json::jsonb AS plan,
         COALESCE((
           SELECT jsonb_agg(jsonb_set(item, '{position}', to_jsonb(new_position)) ORDER BY new_position)
           FROM (
             SELECT item, row_number() OVER (ORDER BY ordinal) - 1 AS new_position
             FROM jsonb_array_elements(h.plan_json::jsonb->'items') WITH ORDINALITY AS entries(item, ordinal)
             WHERE item->>'kind' <> 'opening'
           ) kept
         ), '[]'::jsonb) AS items
  FROM daily_plan_session_history h
),
updated AS (
  SELECT *, (SELECT count(*) FROM jsonb_array_elements(items)) AS total,
         (SELECT count(*) FROM jsonb_array_elements(items) i WHERE i->>'completed' = 'true') AS completed,
         (SELECT count(*) FROM jsonb_array_elements(items) i WHERE i->>'result' = 'solved') AS solved,
         (SELECT count(*) FROM jsonb_array_elements(items) i WHERE i->>'result' = 'failed') AS failed
  FROM cleaned
)
UPDATE daily_plan_session_history h
SET plan_json = (
  (u.plan - 'openingAvailable' - 'openingIncluded' - 'openingError')
  || jsonb_build_object(
    'items', u.items,
    'settings', (u.plan->'settings') - 'openingEnabled' - 'openingCount',
    'counts', ((u.plan->'counts') - 'opening') || jsonb_build_object(
      'total', u.total, 'completed', u.completed, 'solved', u.solved, 'failed', u.failed
    )
  )
)::text
FROM updated u
WHERE h.user_id = u.user_id AND h.plan_date = u.plan_date AND h.session_id = u.session_id;
