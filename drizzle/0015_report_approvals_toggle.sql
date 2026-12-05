INSERT INTO "settings" ("key", "value")
VALUES ('report_approvals_enabled', 'true')
ON CONFLICT DO NOTHING;
