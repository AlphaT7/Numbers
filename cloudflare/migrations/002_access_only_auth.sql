ALTER TABLE users DROP COLUMN password_hash;
DROP TABLE IF EXISTS login_attempts;
DROP TABLE IF EXISTS passkeys;
DROP TABLE IF EXISTS challenges;
