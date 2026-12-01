import path from 'node:path';
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';

const systemEnv = ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];
const modelEnv = {
  'codex-cli': ['OPENAI_API_KEY'],
  'agy-cli': ['GOOGLE_API_KEY', 'GEMINI_API_KEY'],
  'dsh-cli': ['DEEPSEEK_API_KEY'],
};

export async function prepareWorkspace({ root, id, type, config, privileged, env = process.env }) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('后端会话标识无效');
  await mkdir(root, { recursive: true, mode: 0o700 });
  const base = await realpath(root);
  const dir = path.join(base, id);
  const home = path.join(dir, 'home');
  const work = path.join(dir, 'work');
  const tmp = path.join(dir, 'tmp');
  for (const target of [dir, home, work, tmp]) {
    await mkdir(target, { recursive: true, mode: 0o700 });
    if (await realpath(target) !== target) throw new Error('后端隔离目录无效');
    await chmod(target, 0o700);
  }
  const names = [...systemEnv, ...(modelEnv[type] ?? [])];
  const childEnv = Object.fromEntries(names.filter((name) => typeof env[name] === 'string').map((name) => [name, env[name]]));
  Object.assign(childEnv, {
    HOME: home,
    TMPDIR: tmp,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    CODEX_HOME: path.join(home, '.codex'),
    DSH_HOME: path.join(home, '.dsh'),
    NO_COLOR: '1',
  });
  return { dir, home, tmp, cwd: privileged && config.cwd ? path.resolve(config.cwd) : work, env: childEnv };
}

export async function createTurnFiles(workspace) {
  const dir = await mkdtemp(path.join(workspace.tmp, 'turn-'));
  return {
    async write(name, value) {
      if (path.basename(name) !== name) throw new Error('后端文件名无效');
      const file = path.join(dir, name);
      await writeFile(file, value, { flag: constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, mode: 0o600 });
      return file;
    },
    close: () => rm(dir, { recursive: true, force: true }),
  };
}

export async function installTurnConfig(directory, name, value) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (await realpath(directory) !== directory) throw new Error('后端配置目录无效');
  const file = path.join(directory, name);
  const temporary = await mkdtemp(path.join(directory, '.turn-'));
  try {
    const pending = path.join(temporary, name);
    await writeFile(pending, value, { flag: constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, mode: 0o600 });
    await rename(pending, file);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  return () => rm(file, { force: true });
}

export async function seedCodexCredentials(directory, source) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (await realpath(directory) !== directory) throw new Error('后端认证目录无效');
  const input = await lstat(source);
  if (!input.isFile() || input.isSymbolicLink() || input.size > 1024 * 1024) throw new Error('Codex 认证文件无效');
  const file = path.join(directory, 'auth.json');
  try {
    const existing = await lstat(file);
    if (!existing.isFile() || existing.isSymbolicLink()) throw new Error('后端认证文件无效');
    if (existing.size === input.size && existing.mtimeMs >= input.mtimeMs) return;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const data = await readFile(source);
  const temporary = await mkdtemp(path.join(directory, '.auth-'));
  try {
    const pending = path.join(temporary, 'auth.json');
    await writeFile(pending, data, { flag: constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, mode: 0o600 });
    await rename(pending, file);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
