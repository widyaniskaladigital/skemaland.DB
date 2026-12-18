import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import type { DbEngine, DriverInfo } from '../src/types/db.ts';

const execFileAsync = promisify(execFile);

const DATA_DIR = path.resolve(process.cwd(), 'data');
export const DRIVERS_DIR = path.join(DATA_DIR, 'drivers');
const DRIVERS_PKG_JSON = path.join(DRIVERS_DIR, 'package.json');
const DRIVERS_MANIFEST = path.join(DRIVERS_DIR, 'installed.json');

export function ensureDriversDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DRIVERS_DIR)) fs.mkdirSync(DRIVERS_DIR, { recursive: true });
  if (!fs.existsSync(DRIVERS_PKG_JSON)) {
    fs.writeFileSync(
      DRIVERS_PKG_JSON,
      JSON.stringify({ name: 'skemalens-drivers', private: true, dependencies: {} }, null, 2),
    );
  }
}

type DriverDefinition = Omit<DriverInfo, 'installed'>;

export const DRIVER_CATALOG: DriverDefinition[] = [
  {
    id: 'sqlite',
    name: 'SQLite',
    engine: 'sqlite',
    mode: 'sql',
    adapter: 'sqlite',
    categories: ['Popular', 'SQL', 'Embedded', 'Files'],
    defaultPort: 0,
    description: 'Database SQLite lokal (.db / .sqlite) bawaan runtime tanpa unduhan tambahan.',
    sizeHint: 'Bawaan (0 MB)',
    builtIn: true,
    score: 100,
    supportsUri: false,
    placeholderUri: 'database.db',
    accentColor: '#0284c7',
  },
  {
    id: 'postgres',
    name: 'PostgreSQL',
    engine: 'postgres',
    mode: 'sql',
    adapter: 'postgres',
    npmPackage: 'pg',
    version: '^8.20.0',
    categories: ['Popular', 'SQL'],
    defaultPort: 5432,
    description: 'Driver node-postgres (pg) untuk daftar seluruh database, tabel, view, function & trigger.',
    sizeHint: '~1.4 MB',
    builtIn: false,
    score: 99,
    supportsUri: true,
    placeholderUri: 'postgresql://user:password@host:5432',
    accentColor: '#336791',
  },
  {
    id: 'mysql',
    name: 'MySQL',
    engine: 'mysql',
    mode: 'sql',
    adapter: 'mysql',
    npmPackage: 'mysql2',
    version: '^3.14.0',
    categories: ['Popular', 'SQL'],
    defaultPort: 3306,
    description: 'Driver mysql2 untuk inspeksi daftar database, tabel, stored procedure, view & trigger.',
    sizeHint: '~2.1 MB',
    builtIn: false,
    score: 97,
    supportsUri: true,
    placeholderUri: 'mysql://user:password@host:3306',
    accentColor: '#00758f',
  },
  {
    id: 'mariadb',
    name: 'MariaDB',
    engine: 'mariadb',
    mode: 'sql',
    adapter: 'mysql',
    npmPackage: 'mysql2',
    version: '^3.14.0',
    categories: ['Popular', 'SQL'],
    defaultPort: 3306,
    description: 'Driver protokol MariaDB/MySQL untuk eksplorasi skema multi-database & routine.',
    sizeHint: '~2.1 MB',
    builtIn: false,
    score: 94,
    supportsUri: true,
    placeholderUri: 'mysql://user:password@host:3306',
    accentColor: '#c0765a',
  },
  {
    id: 'mongodb',
    name: 'MongoDB',
    engine: 'mongodb',
    mode: 'nosql',
    adapter: 'mongodb',
    npmPackage: 'mongodb',
    version: '^6.16.0',
    categories: ['Popular', 'NoSQL'],
    defaultPort: 27017,
    description: 'Driver resmi MongoDB untuk daftar database, koleksi, $jsonSchema validator & index.',
    sizeHint: '~5.8 MB',
    builtIn: false,
    score: 96,
    supportsUri: true,
    placeholderUri: 'mongodb://user:password@host:27017',
    accentColor: '#00684a',
  },
  {
    id: 'redis',
    name: 'Redis',
    engine: 'redis',
    mode: 'nosql',
    adapter: 'redis',
    npmPackage: 'redis',
    version: '^4.7.0',
    categories: ['Popular', 'NoSQL', 'Timeseries'],
    defaultPort: 6379,
    description: 'Driver Redis untuk membaca keyspace DB0..DBN, hash, string, list & stream.',
    sizeHint: '~1.9 MB',
    builtIn: false,
    score: 92,
    supportsUri: true,
    placeholderUri: 'redis://default:password@host:6379',
    accentColor: '#dc382d',
  },
  {
    id: 'clickhouse',
    name: 'ClickHouse',
    engine: 'clickhouse',
    mode: 'sql',
    adapter: 'clickhouse',
    npmPackage: '@clickhouse/client',
    version: '^1.11.0',
    categories: ['Analytical', 'SQL', 'Timeseries'],
    defaultPort: 8123,
    description: 'Driver HTTP ClickHouse untuk analitik kolom skala besar & multi-database.',
    sizeHint: '~1.2 MB',
    builtIn: false,
    score: 88,
    supportsUri: true,
    placeholderUri: 'http://default:password@host:8123',
    accentColor: '#eab308',
  },
  {
    id: 'cockroachdb',
    name: 'CockroachDB',
    engine: 'cockroachdb',
    mode: 'sql',
    adapter: 'postgres',
    npmPackage: 'pg',
    version: '^8.20.0',
    categories: ['SQL', 'Analytical'],
    defaultPort: 26257,
    description: 'Driver SQL terdistribusi kompatibel PostgreSQL (wire protocol pg).',
    sizeHint: '~1.4 MB',
    builtIn: false,
    score: 86,
    supportsUri: true,
    placeholderUri: 'postgresql://user:password@host:26257',
    accentColor: '#6933ff',
  },
  {
    id: 'timescaledb',
    name: 'TimescaleDB',
    engine: 'timescaledb',
    mode: 'sql',
    adapter: 'postgres',
    npmPackage: 'pg',
    version: '^8.20.0',
    categories: ['Timeseries', 'SQL'],
    defaultPort: 5432,
    description: 'Ekstensi time-series di atas PostgreSQL menggunakan driver pg.',
    sizeHint: '~1.4 MB',
    builtIn: false,
    score: 84,
    supportsUri: true,
    placeholderUri: 'postgresql://user:password@host:5432',
    accentColor: '#f59e0b',
  },
  {
    id: 'tidb',
    name: 'TiDB',
    engine: 'tidb',
    mode: 'sql',
    adapter: 'mysql',
    npmPackage: 'mysql2',
    version: '^3.14.0',
    categories: ['SQL', 'Analytical'],
    defaultPort: 4000,
    description: 'Database HTAP terdistribusi kompatibel MySQL menggunakan driver mysql2.',
    sizeHint: '~2.1 MB',
    builtIn: false,
    score: 82,
    supportsUri: true,
    placeholderUri: 'mysql://root@host:4000',
    accentColor: '#e11d48',
  },
  {
    id: 'files',
    name: 'CSV / JSON Files',
    engine: 'files',
    mode: 'sql',
    adapter: 'files',
    categories: ['Files', 'Embedded'],
    defaultPort: 0,
    description: 'Impor file CSV, JSON, atau dump SQL lokal langsung sebagai tabel/koleksi.',
    sizeHint: 'Bawaan (0 MB)',
    builtIn: true,
    score: 80,
    supportsUri: false,
    placeholderUri: 'Impor file lokal',
    accentColor: '#475569',
  },
];

function isPackageInstalledInDriversDir(npmPackage?: string): boolean {
  if (!npmPackage) return true;
  const parts = npmPackage.split('/');
  const pkgPath = path.join(DRIVERS_DIR, 'node_modules', ...parts, 'package.json');
  return fs.existsSync(pkgPath);
}

function readManifest(): Record<string, { installedAt: string; npmPackage: string }> {
  try {
    if (fs.existsSync(DRIVERS_MANIFEST)) {
      return JSON.parse(fs.readFileSync(DRIVERS_MANIFEST, 'utf8')) as Record<
        string,
        { installedAt: string; npmPackage: string }
      >;
    }
  } catch {
    // ignore corrupt manifest
  }
  return {};
}

function writeManifest(manifest: Record<string, { installedAt: string; npmPackage: string }>) {
  ensureDriversDir();
  fs.writeFileSync(DRIVERS_MANIFEST, JSON.stringify(manifest, null, 2));
}

export function getDriverDefinition(engine: DbEngine): DriverDefinition {
  const def = DRIVER_CATALOG.find((d) => d.id === engine);
  if (!def) {
    throw new Error(`Driver "${engine}" tidak terdaftar pada katalog resmi SkemaLens.`);
  }
  return def;
}

export function listDrivers(): DriverInfo[] {
  ensureDriversDir();
  return DRIVER_CATALOG.map((def) => ({
    ...def,
    installed: def.builtIn || isPackageInstalledInDriversDir(def.npmPackage),
  }));
}

export async function installDriver(engine: DbEngine): Promise<DriverInfo> {
  const def = getDriverDefinition(engine);
  if (def.builtIn || !def.npmPackage) {
    return { ...def, installed: true };
  }

  ensureDriversDir();

  if (!isPackageInstalledInDriversDir(def.npmPackage)) {
    const pkgSpec = def.version ? `${def.npmPackage}@${def.version}` : def.npmPackage;
    await execFileAsync(
      'npm',
      ['install', '--prefix', DRIVERS_DIR, '--no-save', '--omit=dev', pkgSpec],
      { timeout: 90000 },
    );
  }

  const manifest = readManifest();
  manifest[def.npmPackage] = {
    installedAt: new Date().toISOString(),
    npmPackage: def.npmPackage,
  };
  writeManifest(manifest);

  return {
    ...def,
    installed: isPackageInstalledInDriversDir(def.npmPackage),
  };
}

export async function uninstallDriver(engine: DbEngine): Promise<DriverInfo> {
  const def = getDriverDefinition(engine);
  if (def.builtIn || !def.npmPackage) {
    throw new Error(`Driver bawaan "${def.name}" tidak dapat dihapus.`);
  }

  ensureDriversDir();
  if (isPackageInstalledInDriversDir(def.npmPackage)) {
    await execFileAsync(
      'npm',
      ['uninstall', '--prefix', DRIVERS_DIR, '--no-save', def.npmPackage],
      { timeout: 45000 },
    );
  }

  const manifest = readManifest();
  delete manifest[def.npmPackage];
  writeManifest(manifest);

  return {
    ...def,
    installed: isPackageInstalledInDriversDir(def.npmPackage),
  };
}

export function loadDriverModule<T = unknown>(engine: DbEngine, subImport?: string): T {
  const def = getDriverDefinition(engine);
  if (def.builtIn || !def.npmPackage) {
    throw new Error(`Driver "${def.name}" adalah runtime bawaan.`);
  }

  if (!isPackageInstalledInDriversDir(def.npmPackage)) {
    throw new Error(
      `Driver "${def.name}" (${def.npmPackage}) belum diunduh. Silakan unduh driver terlebih dahulu melalui menu Koneksi Database.`,
    );
  }

  ensureDriversDir();
  const scopedRequire = createRequire(DRIVERS_PKG_JSON);
  const target = subImport ? `${def.npmPackage}/${subImport}` : def.npmPackage;
  return scopedRequire(target) as T;
}
