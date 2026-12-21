import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FastifyInstance } from 'fastify';
import { Client, Pool } from 'pg';
import { buildApp } from '../src/app.js';
import { loadEnvFileIfPresent } from '../src/env-file.js';
import { loadPostgresConnectionConfig } from '../src/config/database.js';
import { applyMigrations } from '../src/db/migrator.js';
import { createPostgresPool, PostgresPoolLike } from '../src/persistence/postgres-pool.js';
loadEnvFileIfPresent();
async function resolveReachablePostgresUrl(): Promise<string | null> {
  const candidates = [
    process.env.TEST_DATABASE_URL?.trim(),
    process.env.DATABASE_URL?.trim(),
    'postgresql://postgres:postgres@127.0.0.1:5432/postgres',
    'postgresql://postgres:postgres@localhost:5432/postgres',
  ].filter((u): u is string => Boolean(u) && !u.includes('://user:'));
  for (const url of candidates) {
    const client = new Client({ connectionString: url, connectionTimeoutMillis: 1500 });
    try {
      await client.connect();
      await client.query('SELECT 1');
      await client.end();
      return url;
    } catch {
      await client.end().catch(() => {});
    }
  }
  return null;
}
const livePgUrl = await resolveReachablePostgresUrl();const validPayload = {
  sourceMessageId: 'msg_gvp_20261209_901',
  sourceVersion: 'v1',
  supplierId: 'sup_gvp_001',
  warehouseId: 'wh_ndc_014',
  sku: 'sku_tomato_roma_crate',
  unit: 'crates',
  reportedQuantity: 240,
  submittedAt: '2026-12-09T11:00:00Z',
};
const apps: FastifyInstance[] = [];
afterEach(async () => { while (apps.length > 0) await apps.pop()!.close(); });
describe('Durable stock snapshot persistence and cross-process idempotency against migrated PostgreSQL', () => {
  it('refuses to accept stock snapshots when durable PostgreSQL persistence is not configured (503 DEPENDENCY_UNAVAILABLE)', async () => {
    const unconfiguredApp = buildApp({ config: { port: 3000, host: '0.0.0.0' } });
    apps.push(unconfiguredApp);
    const res = await unconfiguredApp.inject({
      method: 'POST',
      url: '/api/v1/stock-snapshots',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_unconfigured_001' },
      payload: validPayload,
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({
      error: {
        code: 'DEPENDENCY_UNAVAILABLE',
        message: 'Service dependency unavailable',
      },
    });
  });  it.skipIf(!livePgUrl)(
    'stores accepted snapshot with sourceMessageId, enforces cross-restart idempotency, and rejects inconsistent supplier-product identity in PostgreSQL',
    async () => {
      const pgConfig = loadPostgresConnectionConfig({ DATABASE_URL: livePgUrl! });
      const rawPool: Pool = createPostgresPool(pgConfig);
      const schemaName = `test_snap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const setupClient = await rawPool.connect();
      try {
        await setupClient.query(`CREATE SCHEMA "${schemaName}"`);
        await setupClient.query(`SET search_path TO "${schemaName}"`);
        await applyMigrations(setupClient, resolve('db/migrations'));
      } finally {
        setupClient.release();
      }
      const appPool: PostgresPoolLike & { connect: () => Promise<{ query: (sql: string, params?: unknown[]) => Promise<unknown>; release: () => void }> } = {
        async query(sql: string, params?: unknown[]) {
          const c = await rawPool.connect();
          try {
            await c.query(`SET search_path TO "${schemaName}"`);
            return await c.query(sql, params);
          } finally {
            c.release();
          }
        },
        async connect() {
          const c = await rawPool.connect();
          await c.query(`SET search_path TO "${schemaName}"`);
          return {
            query: (sql: string, params?: unknown[]) => c.query(sql, params),
            release: () => c.release(),
          };
        },
        async end() {},
      };
      try {
        // Verify migrated PostgreSQL schema constraints exist on stock_snapshots and idempotency_records
        const constraintsRes = (await appPool.query(
          `SELECT conname FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = $1 AND conname IN ('uq_snapshots_source_msg', 'fk_snapshots_membership', 'idempotency_records_pkey') ORDER BY conname`,
          [schemaName],
        )) as { rows: Array<{ conname: string }> };
        expect(constraintsRes.rows.map((r) => r.conname)).toEqual([
          'fk_snapshots_membership',
          'idempotency_records_pkey',
          'uq_snapshots_source_msg',
        ]);
        const beforeCountRes = (await appPool.query('SELECT COUNT(*)::int AS count FROM stock_snapshots')) as { rows: Array<{ count: number }> };
        const initialCount = Number(beforeCountRes.rows[0].count);
        // 1. Valid submission persists to stock_snapshots and returns exact sourceMessageId
        const app1 = buildApp({ dbPool: appPool });
        const createRes = await app1.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_live_pg_001' },
          payload: validPayload,
        });
        expect(createRes.statusCode).toBe(201);
        const created = createRes.json();
        expect(created.persisted).toBe(true);
        expect(created.persistenceMode).toBe('POSTGRES');
        expect(created.sourceMessageId).toBe(validPayload.sourceMessageId);
        await app1.close();
        // 2. Independently query stock_snapshots in PostgreSQL and compare source_message_id
        const dbRowRes = (await appPool.query(
          'SELECT snapshot_id, source_message_id, supplier_id, sku, reported_quantity FROM stock_snapshots WHERE snapshot_id = $1',
          [created.snapshotId],
        )) as { rows: Array<Record<string, unknown>> };
        expect(dbRowRes.rows).toHaveLength(1);
        expect(dbRowRes.rows[0]).toEqual({
          snapshot_id: created.snapshotId,
          source_message_id: validPayload.sourceMessageId,
          supplier_id: validPayload.supplierId,
          sku: validPayload.sku,
          reported_quantity: validPayload.reportedQuantity,
        });
        // 3. Restart / second instance: replay (200), key reuse conflict (409), inconsistent supplier-product FK (422), missing key (400)
        const app2 = buildApp({ dbPool: appPool });
        apps.push(app2);
        const replayRes = await app2.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_live_pg_001' },
          payload: validPayload,
        });
        expect(replayRes.statusCode).toBe(200);
        expect(replayRes.json().snapshotId).toBe(created.snapshotId);
        expect(replayRes.json().sourceMessageId).toBe(validPayload.sourceMessageId);
        const conflictRes = await app2.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_live_pg_001' },
          payload: { ...validPayload, reportedQuantity: 500 },
        });
        expect(conflictRes.statusCode).toBe(409);
        expect(conflictRes.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
        expect(conflictRes.body).not.toContain('idem_live_pg_001');
        // sup_riv_003 is linked only to sku_apple_gala_crate in 0002_seed_synthetic_domain.sql (enforced by fk_snapshots_membership)
        const inconsistentPairRes = await app2.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_live_pg_bad_pair' },
          payload: { ...validPayload, sourceMessageId: 'msg_live_pg_bad_pair', supplierId: 'sup_riv_003' },
        });
        expect(inconsistentPairRes.statusCode).toBe(422);
        expect(inconsistentPairRes.json().error.code).toBe('UNPROCESSABLE_ENTITY');
        const missingIdRes = await app2.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json' },
          payload: validPayload,
        });
        expect(missingIdRes.statusCode).toBe(400);
        expect(missingIdRes.json().error.code).toBe('VALIDATION_ERROR');
        // 3b. Subsequent read via GET /api/v1/stock-snapshots/:snapshotId returns persisted sourceMessageId; unknown ID returns 404
        const getRes = await app2.inject({
          method: 'GET',
          url: `/api/v1/stock-snapshots/${created.snapshotId}`,
        });
        expect(getRes.statusCode).toBe(200);
        expect(getRes.json()).toMatchObject({
          snapshotId: created.snapshotId,
          sourceMessageId: validPayload.sourceMessageId,
          supplierId: validPayload.supplierId,
          sku: validPayload.sku,
          reportedQuantity: validPayload.reportedQuantity,
          persisted: true,
          persistenceMode: 'POSTGRES',
        });
        const getMissingRes = await app2.inject({
          method: 'GET',
          url: '/api/v1/stock-snapshots/snap_does_not_exist_999',
        });
        expect(getMissingRes.statusCode).toBe(404);
        expect(getMissingRes.json().error.code).toBe('SNAPSHOT_NOT_FOUND');
        // 3c. Same supplier (sup_gvp_001) with a NEW Idempotency-Key but duplicate sourceMessageId is rejected by uq_snapshots_source_msg (409 CONFLICT)
        const dupSourceMsgRes = await app2.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_live_pg_dup_msg' },
          payload: validPayload,
        });
        expect(dupSourceMsgRes.statusCode).toBe(409);
        expect(dupSourceMsgRes.json().error.code).toBe('CONFLICT');
        // 3d. Distinct supplier (sup_sun_002) reporting the SAME sourceMessageId succeeds (201) because uniqueness is supplier-scoped
        const otherSupplierRes = await app2.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_live_pg_other_sup' },
          payload: { ...validPayload, supplierId: 'sup_sun_002', reportedQuantity: 150 },
        });
        expect(otherSupplierRes.statusCode).toBe(201);
        const otherCreated = otherSupplierRes.json();
        expect(otherCreated.sourceMessageId).toBe(validPayload.sourceMessageId);
        expect(otherCreated.supplierId).toBe('sup_sun_002');
        const getOtherRes = await app2.inject({
          method: 'GET',
          url: `/api/v1/stock-snapshots/${otherCreated.snapshotId}`,
        });
        expect(getOtherRes.statusCode).toBe(200);
        expect(getOtherRes.json().sourceMessageId).toBe(validPayload.sourceMessageId);
        // 3e. Excessively future submittedAt is accepted for follow-up review (ACCEPTED_REVIEW_REQUIRED / FUTURE_SNAPSHOT_TIMESTAMP)
        const futureSubmittedRes = await app2.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_live_pg_future_ts' },
          payload: { ...validPayload, sourceMessageId: 'msg_live_pg_future_ts', submittedAt: '2099-01-01T00:00:00Z' },
        });
        expect(futureSubmittedRes.statusCode).toBe(201);
        expect(futureSubmittedRes.json()).toMatchObject({
          status: 'ACCEPTED_REVIEW_REQUIRED',
          qualityReasonCode: 'FUTURE_SNAPSHOT_TIMESTAMP',
          submittedAt: '2099-01-01T00:00:00.000Z',
        });
        const colsRes = (await appPool.query(
          `SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'stock_snapshots' ORDER BY column_name`,
          [schemaName],
        )) as { rows: Array<{ column_name: string }> };
        expect(colsRes.rows.map((r) => r.column_name)).toEqual([
          'created_at',
          'quality_assessed_at',
      'quality_reason_code',
          'reported_quantity',
          'sku',
          'snapshot_id',
          'source_message_id',
          'source_version',
          'status',
          'submitted_at',
          'supplier_id',
          'unit',
          'updated_at',
          'warehouse_id',
        ]);
        // Direct database integrity checks (bypassing HTTP validation)
        await expect(
          appPool.query(
            `INSERT INTO stock_snapshots (snapshot_id, supplier_id, sku, source_message_id, source_version, warehouse_id, unit, reported_quantity, submitted_at)
             VALUES ('snap_direct_missing_sup', 'sup_missing_999', 'sku_tomato_roma_crate', 'msg_direct_1', 'v1', 'wh_ndc_014', 'crates', 10, '2026-12-09T11:00:00Z')`,
          ),
        ).rejects.toMatchObject({ code: '23503' });
        await expect(
          appPool.query(
            `INSERT INTO stock_snapshots (snapshot_id, supplier_id, sku, source_message_id, source_version, warehouse_id, unit, reported_quantity, submitted_at)
             VALUES ('snap_direct_missing_sku', 'sup_gvp_001', 'sku_missing_999', 'msg_direct_2', 'v1', 'wh_ndc_014', 'crates', 10, '2026-12-09T11:00:00Z')`,
          ),
        ).rejects.toMatchObject({ code: '23503' });
        await expect(
          appPool.query(
            `INSERT INTO stock_snapshots (snapshot_id, supplier_id, sku, source_message_id, source_version, warehouse_id, unit, reported_quantity, submitted_at)
             VALUES ('snap_direct_neg_qty', 'sup_gvp_001', 'sku_tomato_roma_crate', 'msg_direct_3', 'v1', 'wh_ndc_014', 'crates', -5, '2026-12-09T11:00:00Z')`,
          ),
        ).rejects.toMatchObject({ code: '23514' });

        // 4. Confirm exactly 2 new snapshot rows were created in PostgreSQL (sup_gvp_001 + sup_sun_002)
        const afterCountRes = (await appPool.query('SELECT COUNT(*)::int AS count FROM stock_snapshots')) as { rows: Array<{ count: number }> };
        expect(Number(afterCountRes.rows[0].count)).toBe(initialCount + 3);
      } finally {
        const cleanupClient = await rawPool.connect().catch(() => null);
        if (cleanupClient) {
          await cleanupClient.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`).catch(() => {});
          cleanupClient.release();
        }
        await rawPool.end();
      }
    },
  );

  it.skipIf(!livePgUrl)(
    'marks pre-0009 historical snapshots as NOT_ASSESSED with NULL assessed timestamp while assessing new submissions and retries',
    async () => {
      const pgConfig = loadPostgresConnectionConfig({ DATABASE_URL: livePgUrl! });
      const rawPool: Pool = createPostgresPool(pgConfig);
      const schemaName = `test_hist_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const setupClient = await rawPool.connect();
      try {
        await setupClient.query(`CREATE SCHEMA "${schemaName}"`);
        await setupClient.query(`SET search_path TO "${schemaName}"`);
        const pre0009Dir = await mkdtemp(join(tmpdir(), 'hl-pre0009-'));
        try {
          const allFiles = (await readdir(resolve('db/migrations'))).filter((f) => f.endsWith('.sql') && !f.startsWith('0009_') && !f.startsWith('0010_'));
          for (const f of allFiles) {
            await copyFile(join(resolve('db/migrations'), f), join(pre0009Dir, f));
          }
          await applyMigrations(setupClient, pre0009Dir, resolve('db/baseline/0001_initial_baseline.sql'));
        } finally {
          await rm(pre0009Dir, { recursive: true, force: true });
        }
        await setupClient.query(
          `INSERT INTO stock_snapshots (
            snapshot_id, supplier_id, sku, source_message_id, source_version,
            warehouse_id, unit, reported_quantity, submitted_at, status
          ) VALUES (
            'snap_legacy_pre_0009', 'sup_gvp_001', 'sku_tomato_roma_crate', 'msg_legacy_001', 'v1',
            'wh_ndc_014', 'crates', 85, '2026-12-01T08:00:00Z', 'PENDING_RECEIPT'
          )`,
        );
        await applyMigrations(setupClient, resolve('db/migrations'));
      } finally {
        setupClient.release();
      }
      const appPool: PostgresPoolLike & { connect: () => Promise<{ query: (sql: string, params?: unknown[]) => Promise<unknown>; release: () => void }> } = {
        async query(sql: string, params?: unknown[]) {
          const c = await rawPool.connect();
          try {
            await c.query(`SET search_path TO "${schemaName}"`);
            return await c.query(sql, params);
          } finally {
            c.release();
          }
        },
        async connect() {
          const c = await rawPool.connect();
          await c.query(`SET search_path TO "${schemaName}"`);
          return {
            query: (sql: string, params?: unknown[]) => c.query(sql, params),
            release: () => c.release(),
          };
        },
        async end() {},
      };
      try {
        const legacyRes = (await appPool.query(
          `SELECT snapshot_id, supplier_id, sku, source_message_id, reported_quantity, status, quality_reason_code, quality_assessed_at
           FROM stock_snapshots WHERE snapshot_id = 'snap_legacy_pre_0009'`,
        )) as { rows: Array<Record<string, unknown>> };
        expect(legacyRes.rows).toHaveLength(1);
        expect(legacyRes.rows[0]).toMatchObject({
          snapshot_id: 'snap_legacy_pre_0009',
          supplier_id: 'sup_gvp_001',
          sku: 'sku_tomato_roma_crate',
          source_message_id: 'msg_legacy_001',
          reported_quantity: 85,
          status: 'PENDING_RECEIPT',
          quality_reason_code: 'NOT_ASSESSED',
          quality_assessed_at: null,
        });
        const app = buildApp({
          dbPool: appPool,
          snapshotPolicy: { maxAgeMinutes: 1440 },
          now: () => new Date('2026-12-09T11:05:00Z'),
        });
        apps.push(app);
        const newPayload = {
          ...validPayload,
          sourceMessageId: 'msg_post_upgrade_001',
          submittedAt: '2026-12-09T11:00:00Z',
        };
        const firstRes = await app.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_post_upgrade_001' },
          payload: newPayload,
        });
        expect(firstRes.statusCode).toBe(201);
        const created = firstRes.json();
        expect(created.status).toBe('ACCEPTED_FOR_USE');
        expect(created.qualityReasonCode).toBe('WITHIN_STALE_THRESHOLD');
        expect(created.qualityAssessedAt).toBe('2026-12-09T11:05:00.000Z');
        const retryRes = await app.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_post_upgrade_001' },
          payload: newPayload,
        });
        expect(retryRes.statusCode).toBe(200);
        expect(retryRes.json()).toEqual(created);
        // 3. Supplier timestamp slightly ahead of service clock records actual assessment timestamp without altering submittedAt
        const skewedPayload = {
          ...validPayload,
          sourceMessageId: 'msg_clock_skew_001',
          submittedAt: '2026-12-09T11:06:30.000Z',
        };
        const skewRes = await app.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_clock_skew_001' },
          payload: skewedPayload,
        });
        expect(skewRes.statusCode).toBe(201);
        const skewCreated = skewRes.json();
        expect(skewCreated.status).toBe('ACCEPTED_FOR_USE');
        expect(skewCreated.qualityReasonCode).toBe('WITHIN_STALE_THRESHOLD');
        expect(skewCreated.submittedAt).toBe('2026-12-09T11:06:30.000Z');
        expect(skewCreated.qualityAssessedAt).toBe('2026-12-09T11:05:00.000Z');
        const skewRetryRes = await app.inject({
          method: 'POST',
          url: '/api/v1/stock-snapshots',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'idem_clock_skew_001' },
          payload: skewedPayload,
        });
        expect(skewRetryRes.statusCode).toBe(200);
        expect(skewRetryRes.json()).toEqual(skewCreated);
      } finally {
        const cleanupClient = await rawPool.connect().catch(() => null);
        if (cleanupClient) {
          await cleanupClient.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`).catch(() => {});
          cleanupClient.release();
        }
        await rawPool.end();
      }
    },
  );
  it.skipIf(!livePgUrl)(
    'installs table-scoped quality check constraints even when another schema has identically named constraints',
    async () => {
      const pgConfig = loadPostgresConnectionConfig({ DATABASE_URL: livePgUrl! });
      const rawPool: Pool = createPostgresPool(pgConfig);
      const decoySchema = `test_decoy_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const targetSchema = `test_scoped_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const setupClient = await rawPool.connect();
      try {
        await setupClient.query(`CREATE SCHEMA "${decoySchema}"`);
        await setupClient.query(
          `CREATE TABLE "${decoySchema}".unrelated_snapshots ( id INT PRIMARY KEY, CONSTRAINT chk_snapshots_quality_reason_code CHECK (id > 0), CONSTRAINT chk_snapshots_quality_status_reason_pair CHECK (id > 0) )`,
        );
        await setupClient.query(`CREATE SCHEMA "${targetSchema}"`);
        await setupClient.query(`SET search_path TO "${targetSchema}"`);
        await applyMigrations(setupClient, resolve('db/migrations'));
        const checkRes = (await setupClient.query(
          `SELECT c.conname FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace WHERE n.nspname = $1 AND t.relname = 'stock_snapshots' AND c.conname IN ( 'chk_snapshots_quality_reason_code', 'chk_snapshots_quality_status_reason_pair' ) ORDER BY c.conname`,
          [targetSchema],
        )) as { rows: Array<{ conname: string }> };
        expect(checkRes.rows.map((r) => r.conname)).toEqual([
          'chk_snapshots_quality_reason_code',
          'chk_snapshots_quality_status_reason_pair',
        ]);
        await expect(
          setupClient.query(
            `INSERT INTO stock_snapshots ( snapshot_id, supplier_id, sku, source_message_id, source_version, warehouse_id, unit, reported_quantity, submitted_at, status, quality_reason_code, quality_assessed_at ) VALUES ( 'snap_bad_pair', 'sup_gvp_001', 'sku_tomato_roma_crate', 'msg_bad_pair', 'v1', 'wh_ndc_014', 'crates', 10, '2026-12-09T11:00:00Z', 'ACCEPTED_FOR_USE', 'STALE_SNAPSHOT_SUBMISSION', '2026-12-09T11:01:00Z' )`,
          ),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(
          setupClient.query(
            `INSERT INTO stock_snapshots ( snapshot_id, supplier_id, sku, source_message_id, source_version, warehouse_id, unit, reported_quantity, submitted_at, status, quality_reason_code, quality_assessed_at ) VALUES ( 'snap_clock_skew_db', 'sup_gvp_001', 'sku_tomato_roma_crate', 'msg_clock_skew_db', 'v1', 'wh_ndc_014', 'crates', 10, '2026-12-09T11:02:00Z', 'ACCEPTED_FOR_USE', 'WITHIN_STALE_THRESHOLD', '2026-12-09T11:00:00Z' )`,
          ),
        ).resolves.toBeDefined();
        // Reject storing ACCEPTED_FOR_USE without a real quality assessment reason and timestamp (both at DB and repository levels)
        await expect(
          setupClient.query(
            `INSERT INTO stock_snapshots ( snapshot_id, supplier_id, sku, source_message_id, source_version, warehouse_id, unit, reported_quantity, submitted_at, status ) VALUES ( 'snap_unassessed_usable_db', 'sup_gvp_001', 'sku_tomato_roma_crate', 'msg_unassessed_usable_db', 'v1', 'wh_ndc_014', 'crates', 10, '2026-12-09T11:00:00Z', 'ACCEPTED_FOR_USE' )`,
          ),
        ).rejects.toMatchObject({ code: '23514' });
        const { PostgresExchangePersistence } = await import('../src/persistence/exchange-repository.js');
        const directRepo = new PostgresExchangePersistence({
          query: async (sql: string, params?: unknown[]) => {
            await setupClient.query(`SET search_path TO "${targetSchema}"`);
            return setupClient.query(sql, params);
          },
        });
        await expect(
          directRepo.snapshots.saveSnapshot({
            ...validPayload,
            sourceMessageId: 'msg_unassessed_repo',
          }),
        ).rejects.toMatchObject({ statusCode: 422, message: 'chk_snapshots_quality_status_reason_pair' });
      } finally {
        await setupClient.query(`DROP SCHEMA IF EXISTS "${targetSchema}" CASCADE`).catch(() => {});
        await setupClient.query(`DROP SCHEMA IF EXISTS "${decoySchema}" CASCADE`).catch(() => {});
        setupClient.release();
        await rawPool.end();
      }
    },
  );
});
