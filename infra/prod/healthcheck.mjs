// Container health check of the production processes (B1-26c): healthcheck.mjs http <port> | worker | payout
// Healthy only when the process is at least 30s old, has started once (until deploy.sh marks the
// release settled; /tmp/couli-starts is written by infra/staging/boot.mjs) and answers: /healthz for
// the HTTP entries, PostgreSQL (and Redis for worker) for the queue entries. Prints nothing.
import { existsSync, readFileSync } from 'node:fs';

const [kind, port] = process.argv.slice(2);
const stat = readFileSync('/proc/1/stat', 'utf8');
const startedAt = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]) / 100;
const age = Number(readFileSync('/proc/uptime', 'utf8').split(' ')[0]) - startedAt;
const starts = readFileSync('/tmp/couli-starts', 'utf8').trim().split('\n').length;

async function answers() {
  if (kind === 'http') {
    const url = `http://127.0.0.1:${port}/healthz`;
    return (await fetch(url, { signal: AbortSignal.timeout(4000) })).ok;
  }
  // Named after staging, but environment-neutral: it only uses the URLs handed to it.
  const probe = await import('/app/apps/api/dist/modules/health/staging-dependencies.js');
  const { DATABASE_URL: databaseUrl, REDIS_URL: redisUrl } = process.env;
  return probe.checkStagingDependencies(
    kind,
    kind === 'worker' ? { databaseUrl, redisUrl } : { databaseUrl },
  );
}

const stable = age >= 30 && (existsSync('/tmp/couli-settled') || starts === 1);
process.exit(stable && (await answers().catch(() => false)) === true ? 0 : 1);
