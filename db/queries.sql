-- SevaAngan Example Analytical Queries (SQLite)

-- 1. Today's attendance for a specific centre
SELECT c.name_en, c.name_hi, a.att_date, a.present
FROM children c
LEFT JOIN attendance a
  ON a.child_id = c.id AND a.att_date = date('now') AND a.deleted_at IS NULL
WHERE c.centre_id = ? AND c.deleted_at IS NULL AND c.active = 1
ORDER BY c.name_en;

-- 2. Children currently flagged underweight, severely underweight, or weight dropped
SELECT c.id, c.name_en, c.name_hi, g.weight_kg, g.height_cm, g.status, g.drop_kg, g.entry_date
FROM children c
JOIN growth_entries g ON g.id = (
  SELECT id FROM growth_entries
  WHERE child_id = c.id AND deleted_at IS NULL
  ORDER BY entry_date DESC, updated_at DESC
  LIMIT 1
)
WHERE c.centre_id = ? AND c.deleted_at IS NULL AND c.active = 1
  AND g.status IN ('severe', 'under', 'watch')
ORDER BY CASE g.status WHEN 'severe' THEN 1 WHEN 'under' THEN 2 ELSE 3 END, c.name_en;

-- 3. Children needing a home visit (underweight/drop OR absent >= 3 of last 5 school days)
WITH last5 AS (
  SELECT DISTINCT att_date FROM attendance
  WHERE centre_id = ? AND deleted_at IS NULL
  ORDER BY att_date DESC LIMIT 5
),
abs_counts AS (
  SELECT child_id, SUM(CASE WHEN present = 0 THEN 1 ELSE 0 END) AS absent_days
  FROM attendance
  WHERE centre_id = ? AND att_date IN (SELECT att_date FROM last5) AND deleted_at IS NULL
  GROUP BY child_id
)
SELECT c.name_en, c.name_hi, COALESCE(ac.absent_days, 0) AS absent_days, g.status
FROM children c
LEFT JOIN abs_counts ac ON ac.child_id = c.id
LEFT JOIN growth_entries g ON g.id = (
  SELECT id FROM growth_entries WHERE child_id = c.id AND deleted_at IS NULL
  ORDER BY entry_date DESC LIMIT 1
)
WHERE c.centre_id = ? AND c.deleted_at IS NULL AND c.active = 1
  AND (COALESCE(ac.absent_days, 0) >= 3 OR g.status IN ('severe', 'under', 'watch'));

-- 4. Monthly report summary numbers (last 30 days)
SELECT
  (SELECT COUNT(*) FROM children WHERE centre_id = ? AND deleted_at IS NULL AND active = 1) AS registered,
  (SELECT COUNT(DISTINCT att_date) FROM attendance WHERE centre_id = ? AND att_date >= date('now', '-29 days') AND deleted_at IS NULL) AS att_days,
  (SELECT ROUND(100.0 * AVG(present), 0) FROM attendance WHERE centre_id = ? AND att_date >= date('now', '-29 days') AND deleted_at IS NULL) AS avg_att_pct,
  (SELECT COUNT(DISTINCT child_id) FROM growth_entries WHERE centre_id = ? AND entry_date >= date('now', '-29 days') AND deleted_at IS NULL) AS weighed_count,
  (SELECT COUNT(*) FROM home_visits WHERE centre_id = ? AND visit_date >= date('now', '-29 days') AND deleted_at IS NULL) AS visits_count,
  (SELECT COUNT(DISTINCT log_date) FROM activity_logs WHERE centre_id = ? AND log_date >= date('now', '-29 days') AND done = 1 AND deleted_at IS NULL) AS activity_days;

-- 5. Supervisor coverage across assigned centres
SELECT
  ct.id, ct.code, ct.name_en, ct.name_hi,
  COUNT(DISTINCT c.id) AS children_count,
  COUNT(DISTINCT CASE WHEN g.entry_date >= date('now', '-29 days') THEN c.id END) AS weighed_30d,
  ROUND(100.0 * COUNT(DISTINCT CASE WHEN g.entry_date >= date('now', '-29 days') THEN c.id END) / MAX(1, COUNT(DISTINCT c.id)), 0) AS coverage_pct
FROM centres ct
JOIN user_centres uc ON uc.centre_id = ct.id AND uc.user_id = ?
LEFT JOIN children c ON c.centre_id = ct.id AND c.deleted_at IS NULL AND c.active = 1
LEFT JOIN growth_entries g ON g.child_id = c.id AND g.deleted_at IS NULL
WHERE ct.deleted_at IS NULL
GROUP BY ct.id
ORDER BY ct.code;
