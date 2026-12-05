INSERT INTO "settings" ("key", "value")
VALUES ('report_disable_late_submission', 'false')
ON CONFLICT DO NOTHING;
