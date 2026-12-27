-- Migration 002: Performance indexes for common Anganwadi queries

CREATE INDEX IF NOT EXISTS idx_children_centre_active ON children(centre_id, active) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_attendance_centre_date ON attendance(centre_id, att_date) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_attendance_child_date ON attendance(child_id, att_date);
CREATE INDEX IF NOT EXISTS idx_growth_child_date ON growth_entries(child_id, entry_date DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_growth_centre_status ON growth_entries(centre_id, status) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_visits_centre_date ON home_visits(centre_id, visit_date DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_visits_child_date ON home_visits(child_id, visit_date DESC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_centre_date ON activity_logs(centre_id, log_date DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_sync_log_centre_ts ON sync_log(centre_id, server_ts DESC);
CREATE INDEX IF NOT EXISTS idx_sync_log_conflict ON sync_log(conflict, server_ts DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
