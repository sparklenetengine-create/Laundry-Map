import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';

const child = spawn('npm', ['run', 'dev:workspaces'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    JWT_SECRET: process.env.JWT_SECRET ?? randomBytes(32).toString('base64url'),
    OTP_ENCRYPTION_KEY: process.env.OTP_ENCRYPTION_KEY ?? randomBytes(32).toString('base64url'),
  },
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}

child.on('error', (error) => {
  console.error(`Unable to start development workspaces: ${error.message}`);
  process.exitCode = 1;
});

child.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
