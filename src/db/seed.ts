import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { describeDatabaseConfig, loadPostgresConnectionConfig } from '../config/database.js';
import { loadEnvFileIfPresent } from '../env-file.js';
import { SqlExecutor } from './migrator.js';
export interface ReferenceSeedReport {
  target: string;
  seeded: true;
  counts: { suppliers: number; products: number; warehouses: number; supplierProducts: number; };
}
export async function seedTraceableReferenceData(executor: SqlExecutor): Promise<ReferenceSeedReport['counts']> {
  await executor.query('BEGIN');
  try {
    await executor.query(`
      INSERT INTO suppliers (supplier_id, supplier_code, name, status)
      VALUES
        ('sup_gvp_001', 'GVP-NORTH-01', 'Green Valley Produce', 'ACTIVE'),
        ('sup_sun_002', 'SUN-EAST-02', 'Sunrise Farms Cooperative', 'ACTIVE'),
        ('sup_riv_003', 'RIV-WEST-03', 'Riverbend Orchards', 'ACTIVE')
      ON CONFLICT (supplier_id) DO UPDATE SET
        supplier_code = EXCLUDED.supplier_code, name = EXCLUDED.name, status = EXCLUDED.status, updated_at = NOW()
    `);
    await executor.query(`
      INSERT INTO products (sku, name, default_unit, status)
      VALUES
        ('sku_tomato_roma_crate', 'Roma Tomatoes - Standard Crate', 'crates', 'ACTIVE'),
        ('sku_apple_gala_crate', 'Gala Apples - Standard Crate', 'crates', 'ACTIVE')
      ON CONFLICT (sku) DO UPDATE SET
        name = EXCLUDED.name, default_unit = EXCLUDED.default_unit, status = EXCLUDED.status, updated_at = NOW()
    `);
    await executor.query(`
      INSERT INTO warehouses (warehouse_id, warehouse_code, name, region_code, status)
      VALUES
        ('wh_ndc_014', 'NDC-NORTH-14', 'Northside Distribution Centre', 'NORTH-01', 'ACTIVE'),
        ('wh_sgc_021', 'SGC-SOUTH-21', 'Southgate Cold Storage', 'SOUTH-02', 'ACTIVE')
      ON CONFLICT (warehouse_id) DO UPDATE SET
        warehouse_code = EXCLUDED.warehouse_code, name = EXCLUDED.name, region_code = EXCLUDED.region_code, status = EXCLUDED.status, updated_at = NOW()
    `);
    await executor.query(`
      INSERT INTO supplier_products (membership_id, supplier_id, sku, status)
      VALUES
        ('spm_gvp_tomato_01', 'sup_gvp_001', 'sku_tomato_roma_crate', 'ACTIVE'),
        ('spm_sun_tomato_02', 'sup_sun_002', 'sku_tomato_roma_crate', 'ACTIVE'),
        ('spm_riv_apple_03', 'sup_riv_003', 'sku_apple_gala_crate', 'ACTIVE')
      ON CONFLICT (supplier_id, sku) DO UPDATE SET
        status = EXCLUDED.status, updated_at = NOW()
    `);
    await executor.query('COMMIT');
  } catch (err) {
    await executor.query('ROLLBACK');
    throw err;
  }
  const sup = await executor.query('SELECT COUNT(*)::int AS c FROM suppliers');
  const prod = await executor.query('SELECT COUNT(*)::int AS c FROM products');
  const wh = await executor.query('SELECT COUNT(*)::int AS c FROM warehouses');
  const sp = await executor.query('SELECT COUNT(*)::int AS c FROM supplier_products');
  return {
    suppliers: Number(sup.rows[0]?.c ?? 0),
    products: Number(prod.rows[0]?.c ?? 0),
    warehouses: Number(wh.rows[0]?.c ?? 0),
    supplierProducts: Number(sp.rows[0]?.c ?? 0),
  };
}
export async function runSeedCli(env: NodeJS.ProcessEnv = process.env): Promise<ReferenceSeedReport> {
  if (env === process.env) {
    const envFailure = loadEnvFileIfPresent();
    if (envFailure) throw new Error(JSON.stringify(envFailure));
  }
  const config = loadPostgresConnectionConfig(env);
  const target = describeDatabaseConfig(config);
  const client = new Client({
    host: config.host, port: config.port, database: config.database,
    user: config.user, password: config.password, ssl: config.ssl,
  });
  await client.connect();
  try {
    const counts = await seedTraceableReferenceData(client);
    const report: ReferenceSeedReport = { target, seeded: true, counts };
    console.log(JSON.stringify(report));
    return report;
  } finally {
    await client.end();
  }
}
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  runSeedCli().catch((err: unknown) => {
    console.error(`Seed failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
