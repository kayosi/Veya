-- Runs once, when the local Postgres volume is first created.
-- Creates a separate disposable database for integration tests.
CREATE DATABASE veya_test OWNER veya;
