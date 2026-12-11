import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { loadDatabaseConfig } from '../src/config/database.js';
import { applyMigrations } from '../src/db/migrator.js';
import { runSeedCli, seedTraceableReferenceData } from '../src/db/seed.js';
import { assertSafeTestResetTarget } from '../src/db/seed-verification.js';
describe('Traceable Reference Data Schema, Idempotent Seeding & Integrity Constraints (0007)', () => {
  const canRunLivePg =
    Boolean(process.env.DATABASE_URL?.trim()) && process.env.TEST_DB_RESET === 'true';
  it.skipIf(!canRunLivePg)(
    'runs db:seed idempotently and rejects duplicate business identifiers, missing required values, and broken references',
    async () => {
      const config = loadDatabaseConfig(process.env);
      const migrationsDir = resolve(process.cwd(), 'db/migrations');
      const client = new Client({ connectionString: config.connectionString });
      assertSafeTestResetTarget(config, process.env, { host: client.host, database: client.database });
      await client.connect();
      try {
        await client.query('DROP SCHEMA IF EXISTS public CASCADE');
        await client.query('CREATE SCHEMA public');
        await client.query('GRANT ALL ON SCHEMA public TO CURRENT_USER');
        await applyMigrations(client, migrationsDir);
        const firstReport = await runSeedCli({ DATABASE_URL: config.connectionString });
        const secondCounts = await seedTraceableReferenceData(client);
        expect(firstReport.counts).toEqual({
          suppliers: 3, products: 2, warehouses: 2, supplierProducts: 3,
        });
        expect(secondCounts).toEqual(firstReport.counts);
        const idxRes = await client.query(
          "SELECT indexname FROM pg_indexes WHERE tablename = 'warehouses' AND indexname = 'idx_warehouses_status_code'",
        );
        expect(idxRes.rows).toHaveLength(1);
        await expect(
          client.query("INSERT INTO warehouses (warehouse_id, warehouse_code, name, region_code) VALUES ('wh_dup_999', 'NDC-NORTH-14', 'Duplicate Code Warehouse', 'NORTH-01')"),
        ).rejects.toMatchObject({ code: '23505' });
        await expect(
          client.query("INSERT INTO suppliers (supplier_id, supplier_code, name) VALUES ('sup_dup_999', 'GVP-NORTH-01', 'Duplicate Code Supplier')"),
        ).rejects.toMatchObject({ code: '23505' });
        await expect(
          client.query("INSERT INTO warehouses (warehouse_id, warehouse_code, name, region_code) VALUES ('wh_null_999', 'NDC-NULL-99', NULL, 'NORTH-01')"),
        ).rejects.toMatchObject({ code: '23502' });
        await expect(
          client.query("INSERT INTO warehouses (warehouse_id, warehouse_code, name, region_code) VALUES ('wh_blank_999', '   ', 'Blank Code', 'NORTH-01')"),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(
          client.query("INSERT INTO stock_snapshots (snapshot_id, supplier_id, sku, source_message_id, source_version, warehouse_id, unit, reported_quantity, submitted_at) VALUES ('snap_bad_wh', 'sup_gvp_001', 'sku_tomato_roma_crate', 'msg_bad_wh', '1.0', 'wh_unknown_999', 'crates', 100, '2026-12-10T08:00:00Z')"),
        ).rejects.toMatchObject({ code: '23503', constraint: 'fk_stock_snapshots_warehouse' });
        await expect(
          client.query("INSERT INTO warehouse_receipts (receipt_id, snapshot_id, supplier_id, sku, source_message_id, external_receipt_ref, warehouse_id, unit, received_quantity, received_at) VALUES ('rcpt_bad_wh', 'snap_20261209_0042', 'sup_gvp_001', 'sku_tomato_roma_crate', 'msg_rcpt_bad_wh', 'ext_bad_wh', 'wh_unknown_999', 'crates', 95, '2026-12-10T09:00:00Z')"),
        ).rejects.toMatchObject({ code: '23503', constraint: 'fk_warehouse_receipts_warehouse' });
      } finally {
        await client.end();
      }
    },
  );
});
