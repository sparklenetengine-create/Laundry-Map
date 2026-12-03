import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createConnection } from 'node:net';

const errors = [];
const expectedNode = readFileSync('.nvmrc', 'utf8').trim();
const packageManager = JSON.parse(readFileSync('package.json', 'utf8')).packageManager;
const expectedNpm = packageManager?.match(/^npm@(.+)$/)?.[1];
const actualNpm = execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim();

if (process.versions.node !== expectedNode) {
  errors.push(`Node.js ${expectedNode} is required (found ${process.versions.node}).`);
}
if (actualNpm !== expectedNpm) {
  errors.push(`npm ${expectedNpm} is required (found ${actualNpm}).`);
}

const requiredVariables = ['DATABASE_URL', 'REDIS_URL', 'NEXT_PUBLIC_API_URL'];
for (const name of requiredVariables) {
  if (!process.env[name]) errors.push(`${name} is required; check the Compose environment configuration.`);
}

function checkService(name, value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    errors.push(`${name} must be a valid service URL.`);
    return Promise.resolve();
  }

  const port = Number(url.port) || (url.protocol === 'redis:' ? 6379 : 5432);
  return new Promise((resolve) => {
    const socket = createConnection({ host: url.hostname, port });
    const timeout = setTimeout(() => socket.destroy(new Error('connection timed out')), 2500);
    socket.once('connect', () => {
      clearTimeout(timeout);
      socket.destroy();
      console.info(`${name}: ready`);
      resolve();
    });
    socket.once('error', (error) => {
      clearTimeout(timeout);
      errors.push(`${name} is not reachable at ${url.hostname}:${port} (${error.message}).`);
      resolve();
    });
  });
}

if (process.env.DATABASE_URL) await checkService('PostgreSQL', process.env.DATABASE_URL);
if (process.env.REDIS_URL) await checkService('Redis', process.env.REDIS_URL);

if (errors.length > 0) {
  for (const error of errors) console.error(error);
  process.exitCode = 1;
} else {
  console.info(`Development toolchain ready: Node.js ${expectedNode}, npm ${expectedNpm}.`);
}
