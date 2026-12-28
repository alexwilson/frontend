-- ADR 0014 phase 3. Sessions that did not start with a passkey end here,
-- and the identity provider's account rows go. The CMS link
-- (provider_id = 'github-cms') stays.
DELETE FROM `session` WHERE `auth_method` IS NULL OR `auth_method` NOT IN ('passkey', 'magic-link');--> statement-breakpoint
DELETE FROM `account` WHERE `provider_id` = 'github';
