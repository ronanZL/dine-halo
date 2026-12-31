import { later } from './later.ts'
import { sql } from './harness.ts'

// Test-only: restore the 011 shape before simulating an older migration failure.
// These fixtures contain one check per order and no repeated table assignments.
export function restoreQualityFixture() {
  sql(`
    BEGIN IMMEDIATE;
    ${later} DROP TABLE m7_ops;
    DROP TABLE m7_config;
    DELETE FROM kysely_migration WHERE name='021_payments';
    DROP TABLE kitchen_events;
    DROP TABLE kitchen_carry;
    DROP TABLE kitchen_handoffs;
    DROP TABLE kitchen_attempts;
    DROP TABLE kitchen_jobs;
    DROP TABLE kitchen_work;
    DROP TABLE kitchen_config;
    DELETE FROM kysely_migration WHERE name='020_dispatch';
    DROP TABLE kitchen_legacy;
    DELETE FROM kysely_migration WHERE name='019_kitchen';
    DROP TABLE identity_audit;
    DROP TABLE identity_receipts;
    DROP TABLE identity_pairs;
    DROP TABLE identity_reserved;
    DROP TABLE identity_sessions;
    DROP TABLE identity_devices;
    DROP TABLE employees;
    DROP TABLE identity_config;
    DELETE FROM kysely_migration WHERE name='018_identity';
    DROP TABLE paid_notes;
    DROP TABLE cash_settings;
    DROP TABLE split_quotes;
    DROP TABLE pending_bills;
    DROP TABLE paid_lines;
    DROP TABLE paid_bills;
    DROP TABLE settlements;
    DELETE FROM kysely_migration WHERE name='017_settlements';
    DROP TABLE split_orders;
    DROP TABLE split_plans;
    DROP TABLE split_bills;
    DROP TABLE split_policy;
    DELETE FROM kysely_migration WHERE name='016_splits';
    DROP TABLE shared_portions;
    DROP TABLE vacancies;
    DROP TABLE group_members;
    DROP TABLE dining_groups;
    DELETE FROM kysely_migration WHERE name='015_groups';
    DROP TABLE ticket_service;
    DROP TABLE task_service;
    DROP TABLE payment_service;
    DROP TABLE portion_service;
    DROP TABLE service_origins;
    DROP TABLE service_policy;
    DELETE FROM kysely_migration WHERE name='014_service';
    DROP TABLE dining_sessions;
    DROP TABLE dining_policy;
    DELETE FROM kysely_migration WHERE name='013_floor';
    DROP TABLE payment_allocations;
    DROP TABLE check_allocations;
    ALTER TABLE payments RENAME TO fixture_payments;
    ALTER TABLE checks RENAME TO fixture_checks;
    CREATE TABLE checks(
      id TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE REFERENCES orders,
      due INTEGER NOT NULL CHECK(due>=0), status TEXT NOT NULL CHECK(status IN ('open','paid','cancelled')),
      CHECK(status!='cancelled' OR due=0)) STRICT;
    CREATE TABLE payments(
      id TEXT PRIMARY KEY, check_id TEXT NOT NULL UNIQUE REFERENCES checks, method TEXT NOT NULL CHECK(method='cash'),
      tendered INTEGER NOT NULL, paid INTEGER NOT NULL CHECK(paid>=0),
      change INTEGER NOT NULL CHECK(change>=0 AND tendered=paid+change), at TEXT NOT NULL) STRICT;
    INSERT INTO checks SELECT id,order_id,due,status FROM fixture_checks ORDER BY rowid;
    INSERT INTO payments SELECT id,check_id,method,tendered,paid,change,at FROM fixture_payments ORDER BY rowid;
    DROP TABLE fixture_payments;
    DROP TABLE fixture_checks;
    ALTER TABLE assignments RENAME TO fixture_assignments;
    CREATE TABLE assignments(
      session_id TEXT NOT NULL REFERENCES sessions, table_id TEXT NOT NULL REFERENCES tables,
      released TEXT, PRIMARY KEY(session_id,table_id));
    INSERT INTO assignments SELECT session_id,table_id,released FROM fixture_assignments ORDER BY id;
    DROP TABLE fixture_assignments;
    CREATE UNIQUE INDEX one_active_table ON assignments(table_id) WHERE released IS NULL;
    DELETE FROM kysely_migration WHERE name='012_foundation';
    COMMIT;
  `)
}
