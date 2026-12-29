import { spawn } from 'node:child_process';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const sourceDirectories = [
  fileURLToPath(new URL('../server/', import.meta.url)),
  fileURLToPath(new URL('../shared/', import.meta.url)),
];
let child;
let restartTimer;
let restarting = false;
let stopping = false;
let checking = false;

const snapshot = async () => {
  const files = new Map();
  const visit = async directory => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile() && entry.name.endsWith('.ts')) {
        const file = await stat(path);
        files.set(path, `${file.mtimeMs}:${file.size}`);
      }
    }
  };
  for (const directory of sourceDirectories) await visit(directory);
  return files;
};

let previousSnapshot = await snapshot();

const start = () => {
  child = spawn(process.execPath, ['--env-file-if-exists=.env', 'server/index.ts', '--dev'], {
    stdio: 'inherit',
  });
  child.on('error', error => {
    console.error(error);
    process.exit(1);
  });
  child.on('exit', (code, signal) => {
    if (restarting || stopping) return;
    clearInterval(poll);
    process.exit(code ?? (signal ? 1 : 0));
  });
};

const restart = () => {
  if (!child || restarting || stopping) return;
  restarting = true;
  const previous = child;
  previous.once('exit', () => {
    if (stopping) return;
    start();
    restarting = false;
  });
  previous.kill('SIGTERM');
};

const poll = setInterval(async () => {
  if (checking || stopping) return;
  checking = true;
  try {
    const nextSnapshot = await snapshot();
    const changed =
      nextSnapshot.size !== previousSnapshot.size ||
      [...nextSnapshot].some(([path, state]) => previousSnapshot.get(path) !== state);
    previousSnapshot = nextSnapshot;
    if (changed) {
      console.log('Server source changed; restarting development server');
      clearTimeout(restartTimer);
      restartTimer = setTimeout(restart, 150);
    }
  } catch (error) {
    console.error('Unable to inspect server source files', error);
  } finally {
    checking = false;
  }
}, 750);

const stop = signal => {
  stopping = true;
  clearInterval(poll);
  clearTimeout(restartTimer);
  child?.kill(signal);
};

process.once('SIGINT', () => stop('SIGINT'));
process.once('SIGTERM', () => stop('SIGTERM'));
start();
