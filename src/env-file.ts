/** Oldest Node.js release that provides process.loadEnvFile(). */
export const MIN_NODE_VERSION = '20.12';
export interface EnvFileFailure {
  level: number;
  time: number;
  msg: string;
  nodeVersion: string;
  required?: string;
  code?: string;
}
type EnvFileLoader = () => void;
const defaultLoader: EnvFileLoader | null =
  typeof process.loadEnvFile === 'function' ? () => process.loadEnvFile() : null;
/**
 * Loads .env into process.env for local development.
 * - A missing .env file is fine (production sets variables directly): returns null.
 * - An unsupported Node.js version or an unreadable file is NOT ignored: returns a
 *   safe failure record (no file contents, no setting values) for startup to report.
 * Real environment variables always win over values in .env.
 */
export function loadEnvFileIfPresent(
  loader: EnvFileLoader | null = defaultLoader,
  nodeVersion: string = process.version,
): EnvFileFailure | null {
  if (!loader) {
    return {
      level: 50,
      time: Date.now(),
      msg: 'Startup aborted: unsupported Node.js version, cannot load .env',
      nodeVersion,
      required: `>=${MIN_NODE_VERSION}`,
    };
  }
  try {
    loader();
    return null;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      return null; // no .env file: rely on the process environment
    }
    return {
      level: 50,
      time: Date.now(),
      msg: 'Startup aborted: could not read .env file',
      nodeVersion,
      code,
    };
  }
}