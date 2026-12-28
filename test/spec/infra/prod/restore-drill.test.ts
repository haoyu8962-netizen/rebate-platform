import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { nodeFixture, put, read } from './kit.ts';

function drill(closed: boolean, difference = false, broken = false) {
  const { root, data, stub, run, trace } = nodeFixture();
  const copy = join(data, 'restore-drill');
  const invariants = join(root, 'invariants');
  const scope = difference ? 'global' : 'none';
  put(join(invariants, 'probe.sql'), `SELECT 'date_probe', 3, '${scope}';\n`);
  // Evaluate the script's aggregation on in-memory rows. The global min and max
  // both differ from the last day closed by the slower app.
  put(
    join(root, 'balances.cjs'),
    `const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(':memory:');
db.exec("ATTACH ':memory:' AS app; CREATE TABLE app.daily_balances(app_id, accounting_date)");
if (process.env.CLOSED === 'yes') {
  db.exec("INSERT INTO app.daily_balances VALUES ('a','2001-03-01'), ('a','2001-03-09'), ('b','2001-03-02'), ('b','2001-03-06')");
}
const rows = db.prepare(process.argv[2]).all();
for (const row of rows) process.stdout.write(Object.values(row).join('|') + '\\n');
db.close();`,
  );
  stub('df', 'echo 10000');
  stub('sleep', 'exit 97');
  // Freeze the host at noon UTC so the date in the SQL can be checked independently.
  stub(
    'date',
    `case "$*" in
  +%s) echo 946728000 ;;
  +%F|+%Y-%m-%d) echo 2000-01-01 ;;
  *yesterday*|*ago*) echo 1999-12-31 ;;
  *tomorrow*) echo 2000-01-02 ;;
  *) exit 97 ;;
esac`,
  );
  put(join(data, 'postgres/base'), '');
  stub(
    'systemctl',
    'case "$1" in is-active) exit 3 ;; stop) echo "stop $2" >> "$HOME/stopped" ;; esac',
  );
  stub('chown', '[[ "$*" == "postgres:postgres $COPY_DIR" ]]');
  // Neither the restore nor the copy may write to the production repository or listen on a port.
  stub(
    'systemd-run',
    `[[ "$*" == *" --slice=couliprod.slice -p User=postgres "* ]]
case "$*" in
  *" pgbackrest --stanza=couli-prod --pg1-path=$COPY_DIR --archive-mode=off "*" restore") echo restore >> "$TRACE" ;;
  *" --unit=couli-prod-drill "*" -D $COPY_DIR "*" -c archive_mode=off -c logging_collector=off -c log_destination=stderr -c listen_addresses= -c unix_socket_directories=$COPY_DIR "*) ;;
  *) exit 97 ;;
esac`,
  );
  stub(
    'runuser',
    `[[ "$*" == "-u postgres -- /usr/pgsql/bin/psql "*" -d couli"* ]]
sql="$(cat)"
if [[ "$*" != *" -h $COPY_DIR" ]]; then
  [[ "$sql" == *"app.ledger_entries"* ]]
  echo '2/1/3/1'
  exit
fi
case "$sql" in
  *pg_is_in_recovery*) echo t ;;
  *date_probe*)
    echo "$sql" >> "$TRACE"
    if [[ "$BROKEN" == yes ]]; then echo 'relation does not exist'; exit 3; fi
    echo 'date_probe|3|${scope}' ;;
  *app.daily_balances*)
    echo balances >> "$TRACE"
    "$NODE" --no-warnings "$HOME/balances.cjs" "$sql" ;;
  *app.ledger_entries*) echo '2/1/3/1' ;;
  *) exit 97 ;;
esac`,
  );
  const { status, output } = run('backup/restore-drill.sh', [], {
    COULI_INVARIANTS: invariants,
    COPY_DIR: copy,
    NODE: process.execPath,
    CLOSED: closed ? 'yes' : 'no',
    BROKEN: broken ? 'yes' : 'no',
  });
  const sql = read(trace);
  expect(sql).toMatch(/^restore\nbalances\n[\s\S]*date_probe/);
  if (!difference && !broken) expect(status, output).toBe(0);
  expect(existsSync(copy)).toBe(false);
  expect(read(join(root, 'stopped'))).toBe('stop couli-prod-drill\n');
  return { sql, output, status };
}

it('[AC-B1-26c#49] C15 invariants use the earliest per-app last close in the copy', () => {
  const { sql, output } = drill(true);
  expect(sql).toMatch(/set_config\(\s*'couli\.check_date',\s*'2001-03-06'/);
  expect(output.trim()).toMatch(/,invariants=1,passed$/);
});

it('[AC-B1-26c#50] C15 no closed date prevents a plain pass even with ledger rows', () => {
  const { sql, output } = drill(false);
  const date = /set_config\(\s*'couli\.check_date',\s*'(\d{4}-\d{2}-\d{2})'/.exec(sql);
  expect(date).not.toBeNull();
  expect(['1999-12-31', '2000-01-01', '2000-01-02']).not.toContain(date?.[1]);
  expect(output).toMatch(/daily balances cannot be verified/i);
  expect(output.trim()).toMatch(/,invariants=1,[^,\n]+$/);
  expect(output).not.toMatch(/,passed\s*$/m);
});

it.each([true, false])(
  '[AC-B1-26c#61] C15 an invariant difference fails the drill with closed date = %s',
  (closed) => {
    const { output, status } = drill(closed, true);
    expect(status).not.toBe(0);
    expect(output).not.toMatch(/,passed\b/m);
    expect(output.trim()).toMatch(/,invariants=1,failed$/);
  },
);

it('[AC-B1-26c#65] C15 an invariant that cannot run fails the drill', () => {
  const { output, status } = drill(true, false, true);
  expect(status).not.toBe(0);
  expect(output).not.toMatch(/,passed\b/m);
});

it.each(['directory', 'server'])(
  '[AC-B1-26c#73] C15 the drill leaves an existing %s alone',
  (what) => {
    const { data, stub, run } = nodeFixture();
    const file = join(data, 'restore-drill/PG_VERSION');
    if (what === 'directory') put(file, '18\n');
    stub(
      'systemctl',
      `[[ "$*" == "is-active -q couli-prod-drill" ]]; exit ${what === 'server' ? 0 : 3}`,
    );
    const invariants = join(data, 'invariants');
    put(join(invariants, 'probe.sql'), 'SELECT 1;\n');
    const { status } = run('backup/restore-drill.sh', [], { COULI_INVARIANTS: invariants });
    expect(status).toBe(2);
    if (what === 'directory') expect(read(file)).toBe('18\n');
  },
);

it('[AC-B1-26c#83] C15 a drill that loses the race leaves the winner alone', () => {
  const { data, stub, run } = nodeFixture();
  const file = join(data, 'restore-drill/PG_VERSION');
  put(join(data, 'postgres/base'), '');
  put(join(data, 'invariants/probe.sql'), 'SELECT 1;\n');
  stub('systemctl', '[[ "$*" == "is-active -q couli-prod-drill" ]]; exit 3');
  // The other drill starts between the check and the creation of the directory.
  stub(
    'df',
    'mkdir "$COULI_PROD_DATA/restore-drill"; echo 18 > "$COULI_PROD_DATA/restore-drill/PG_VERSION"; echo 10000',
  );
  const { status } = run('backup/restore-drill.sh', [], {
    COULI_INVARIANTS: join(data, 'invariants'),
  });
  expect(status).not.toBe(0);
  expect(read(file)).toBe('18\n');
});
