import { existsSync, mkdirSync, readlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { parseYamlLite } from '../../../../tools/lib/yaml-lite.ts';
import { asset, list, record, string } from '../staging/kit.ts';
import { bootstrap, marker, put, read } from './kit.ts';

const script = 'pigsty/install.sh';
const packages =
  'etcd postgresql-18 postgresql-client-18 postgresql-18-pgvector patroni python3-etcd pgbackrest';
const checksum = '64c272eb7bd125dadcac6ff453cd0d03e167974eaee94a52af19bd0988e3cbbc';
const fresh = 'Inst etcd (3.7.5-1PGSTY)\nInst libllvm19 (1:19.1.1)\nConf etcd (3.7.5-1PGSTY)';

function installer(plan = fresh) {
  const node = bootstrap();
  const { root, etc, stub, run, trace } = node;
  const conf = join(etc, 'pigsty');
  put(join(conf, 'repo.yml'), `# <comment>\npgbackrest_method: oss\ncipher: ${marker}\n`);
  put(join(conf, 'pigsty-v4.5.0.tgz'), 'archive');
  put(join(root, 'plan'), plan + '\n');
  const units = join(root, 'etc/systemd/system');
  stub('getent', '[[ -e "$HOME/etcd-user" ]] || exit 2; echo etcd');
  stub('groupadd', '[[ "$*" == "-r -g 545 etcd" ]]; echo groupadd >> "$TRACE"');
  stub('useradd', '[[ "$*" == "-r -u 545 -g etcd "* ]]; touch "$HOME/etcd-user"');
  stub('ansible-playbook', 'exit 97');
  stub('python3', '[[ "$*" == "-c import jmespath" ]]');
  stub('sha256sum', `echo "$(cat "$HOME/checksum" 2> /dev/null || echo ${checksum})  $1"`);
  stub('ip', 'echo "9: cproddb0 inet 10.78.42.1/32"');
  stub(
    'systemctl',
    `case "$*" in
  "is-active -q couliprod.slice"|daemon-reload) ;;
  "mask --runtime --quiet etcd.service patroni.service") touch "$HOME/masked" ;;
  "unmask --runtime --quiet etcd.service patroni.service") rm "$HOME/masked" ;;
  *) exit 97 ;;
esac`,
  );
  stub('tar', 'mkdir -p "$4/files/pki"; echo unpacked >> "$TRACE"');
  stub(
    'apt-get',
    `[[ "$*" == *"Dir::Etc::sourceparts=$HOME/etc/couli-prod/pigsty/apt/sources "* ]]
[[ "$*" == *"Dir::Etc::preferences="*"/infra/prod/pigsty/packages.pins "* ]]
case "$*" in
  *" -qq update") ;;
  *" -s install --no-install-recommends ${packages}") cat "$HOME/plan" ;;
  *" -qq -y install --no-install-recommends ${packages}")
    # Nothing the packages bring may start by itself, or outside the limits.
    [[ -e "$HOME/masked" ]]
    [[ "$(cat "$HOME/etc/postgresql-common/createcluster.conf")" == "create_main_cluster = false" ]]
    grep -qx Slice=couliprod.slice "${units}/patroni.service.d/couli-prod.conf"
    grep -qx Slice=couliprod.slice "${units}/etcd.service.d/couli-prod.conf"
    echo packages >> "$TRACE" ;;
  *) exit 97 ;;
esac`,
  );
  stub(
    'systemd-run',
    `[[ "$*" == *" --slice=couliprod.slice "* ]]
[[ "$*" == *" -i $HOME/etc/couli-prod/pigsty/pigsty.yml -e @$HOME/etc/couli-prod/pigsty/repo.yml "* ]]
args="$*"
echo "play \${args##*repo.yml }" >> "$TRACE"
[[ ! -e "$HOME/masked" ]]
if [[ "$*" == *pgsql* ]]; then
  mkdir -p "$HOME/etc/profile.d"
  touch "$HOME"/etc/profile.d/{pgsql,pg-alias,etcdctl,other}.sh
  [[ ! -e "$HOME/fail" ]] || exit 4
fi`,
  );
  const events = () =>
    read(trace)
      .split('\n')
      .filter((line) => /^(groupadd|unpacked|packages|play .*)$/.test(line));
  return { ...node, conf, units, events, install: () => run(script, ['--production']) };
}

const order = [
  'unpacked',
  'groupadd',
  'play slim.yml -t id,pg_dbsu',
  'packages',
  'play slim.yml -t id,ca,etcd,pgsql --skip-tags pg_service',
];

it('[AC-B1-26c#74] D8 install runs only the database parts of Pigsty, inside the limits', () => {
  const { root, conf, units, events, install } = installer();
  // A directory that is there already keeps its mode.
  const common = join(root, 'etc/postgresql-common');
  mkdirSync(common, { mode: 0o750 });
  const { status, output } = install();
  expect(status, output).toBe(0);
  expect(events()).toEqual(order);
  for (const unit of ['patroni', 'etcd']) {
    const limits = read(join(units, `${unit}.service.d/couli-prod.conf`));
    expect(limits).toMatch(/^OOMScoreAdjust=[1-9]\d*$/m);
    expect(limits).toMatch(/^MemoryMax=\d+M$/m);
  }
  // Pigsty would point every login shell on the shared host at this database.
  for (const name of ['pgsql', 'pg-alias', 'etcdctl']) {
    expect(existsSync(join(root, `etc/profile.d/${name}.sh`))).toBe(false);
  }
  expect(existsSync(join(root, 'etc/profile.d/other.sh'))).toBe(true);
  expect(existsSync(join(root, 'masked'))).toBe(false);
  expect(existsSync(join(root, 'usr/sbin/policy-rc.d'))).toBe(false);
  expect(readlinkSync(join(root, 'opt/couli/pigsty/files/pki'))).toBe(join(conf, 'pki'));
  expect(statSync(common).mode & 0o777).toBe(0o750);
  // A finished installation is never run over again.
  expect(install().status).toBe(2);
  expect(events()).toEqual(order);
});

it('[AC-B1-26c#75] D7 every password in the inventory is random, private and never printed', () => {
  const { conf, install } = installer();
  const { output } = install();
  const file = join(conf, 'pigsty.yml');
  expect(statSync(file).mode & 0o077).toBe(0);
  const vars = record(record(record(parseYamlLite(read(file))).all).vars);
  const names = Object.keys(vars).filter((name) => /password/.test(name));
  expect(names.sort()).toEqual([
    'etcd_root_password',
    'patroni_password',
    'pg_admin_password',
    'pg_etcd_password',
    'pg_monitor_password',
    'pg_replication_password',
  ]);
  const values = names.map((name) => string(vars[name]));
  expect(new Set(values).size).toBe(names.length);
  for (const value of values) {
    expect(value).toMatch(/^[0-9a-f]{48}$/);
    expect(output.includes(value)).toBe(false);
  }
  expect(read(file)).not.toMatch(/^[^#]*@[A-Z]+@/m);
});

it('[AC-B1-26c#76] C8 a failed installation continues with the same passwords', () => {
  const { root, conf, events, stub, install } = installer();
  put(join(root, 'fail'), '');
  expect(install().status).toBe(1);
  expect(existsSync(join(conf, 'installed'))).toBe(false);
  const inventory = read(join(conf, 'pigsty.yml'));
  // What the first run left behind is its own, not another database.
  put(join(root, 'etc/patroni/patroni.yml'), '');
  stub('systemd-run', 'exit 0');
  const again = install();
  expect(again.status, again.output).toBe(0);
  expect(read(join(conf, 'pigsty.yml'))).toBe(inventory);
  expect(events().filter((line) => line === 'groupadd')).toHaveLength(1);
});

it.each([
  ['would upgrade a package', 'Inst libpq5 [18.6-1] (19.0-1)', 'libpq5'],
  ['would remove a package', 'Remv other-tool [1.0]', 'other-tool'],
])('[AC-B1-26c#77] D8 install refuses when it %s of the shared host', (_, line, name) => {
  const { conf, events, install } = installer(`${fresh}\n${line}`);
  const { status, output } = install();
  expect(status).toBe(2);
  expect(output).toContain(name);
  expect(events()).toEqual([]);
  expect(existsSync(join(conf, 'pigsty.yml'))).toBe(false);
});

type Node = ReturnType<typeof installer>;
const refusals: [string, (node: Node) => void][] = [
  ['another Patroni', ({ root }) => put(join(root, 'etc/patroni/patroni.yml'), '')],
  ['another etcd', ({ root }) => put(join(root, 'etc/etcd/etcd.conf'), '')],
  ['another database', ({ root }) => put(join(root, 'pg/data'), '')],
  ['earlier data', ({ data }) => put(join(data, 'postgres/PG_VERSION'), '18\n')],
  ['earlier backups', ({ data }) => put(join(data, 'pg-backup/x'), '')],
  ...[
    'pgbackrest.conf',
    'postgresql-common/createcluster.conf',
    'profile.d/pgsql.sh',
    'systemd/system/etcd.service',
  ].map((name): [string, (node: Node) => void] => [
    `an existing /etc/${name}`,
    ({ root }) => put(join(root, 'etc', name), 'theirs\n'),
  ]),
  ['a source directory', ({ root }) => put(join(root, 'opt/couli/pigsty/x'), '')],
  ['a database user', ({ root }) => put(join(root, 'etcd-user'), '')],
  ['another archive', ({ root }) => put(join(root, 'checksum'), 'f'.repeat(64))],
  ['no address', ({ stub }) => stub('ip', 'exit 0')],
  ['no limits', ({ stub }) => stub('systemctl', 'exit 3')],
  [
    'an unfinished repository',
    ({ conf }) => put(join(conf, 'repo.yml'), "cipher_pass: '<random>'"),
  ],
];
it.each(refusals)('[AC-B1-26c#78] D8 install changes nothing with %s', (_, prepare) => {
  const node = installer();
  prepare(node);
  expect(node.install().status).toBe(2);
  expect(node.events()).toEqual([]);
  expect(existsSync(join(node.conf, 'pigsty.yml'))).toBe(false);
});

it('[AC-B1-26c#81] D10 no database and no container starts without the firewall', () => {
  const unit = asset('infra/prod/systemd/couli-prod-firewall.service');
  for (const key of ['Before', 'RequiredBy']) {
    const line = new RegExp(`^${key}=(.*)$`, 'm').exec(unit)?.[1] ?? '';
    expect(line.split(' ').sort()).toEqual(['docker.service', 'etcd.service', 'patroni.service']);
  }
});

it.each(['full', 'diff', 'incr'])(
  '[AC-B1-26c#82] D8 a %s backup stays inside the limits',
  (type) => {
    const { stub, run, trace } = bootstrap();
    stub(
      'systemd-run',
      `limits='--quiet --scope --collect --slice=couliprod.slice choom -n 900 -- runuser -u postgres -- '
[[ "$*" == "$limits"* ]]
args="$*"
echo "\${args#"$limits"}" >> "$TRACE"`,
    );
    expect(run('backup/backup.sh', [type]).status).toBe(0);
    const base = 'pgbackrest --stanza=couli-prod --log-level-console=warn';
    expect(read(trace).trim().split('\n')).toEqual([
      `${base} check`,
      `${base} --type=${type} backup`,
    ]);
  },
);

function inventory() {
  const text = asset('infra/prod/pigsty/pigsty.yml.template').replaceAll('@', '');
  const all = record(record(parseYamlLite(text)).all);
  return { all, vars: record(all.vars) };
}

it('[AC-B1-26c#79] D10 BR-WDR-13 each role logs in from its own network only', () => {
  const { vars } = inventory();
  const rules = list(vars.pg_default_hba_rules).map((rule) => {
    const { user, db, addr, auth } = record(rule);
    return [user, db, addr, auth].join(' ');
  });
  expect(rules).toEqual([
    '${dbsu} all local ident',
    'couli_migrator couli 10.78.40.0/24 ssl',
    'couli_app couli 10.78.40.0/24 ssl',
    'couli_readonly couli 10.78.40.0/24 ssl',
    'couli_maint couli 10.78.40.0/24 ssl',
    'couli_payout couli 10.78.41.0/24 ssl',
  ]);
  // No second list of rules, and no pooler that would hide the source address.
  expect(vars).not.toHaveProperty('pg_hba_rules');
  expect(vars.pgbouncer_enabled).toBe(false);
  expect(vars.pg_listen).toBe('${ip}');
});

it('[AC-B1-26c#80] C8 the cluster cannot be deleted by accident and its backups leave the host', () => {
  const { all, vars } = inventory();
  expect(vars.pg_safeguard).toBe(true);
  expect(vars.etcd_safeguard).toBe(true);
  expect(vars.pg_rm_backup).toBe(false);
  expect(record(vars.pg_parameters).archive_timeout).toBe('60s');
  // pg.sh, the backups and the drill name the stanza after the cluster.
  expect(Object.keys(record(all.children)).sort()).toEqual(['couli-prod', 'etcd']);
  expect(asset('infra/prod/pg.sh')).toMatch(/^STANZA=couli-prod$/m);
  const repo = record(parseYamlLite(asset('infra/prod/pigsty/repo.yml.example')));
  expect(repo.pgbackrest_method).toBe('oss');
  const oss = record(record(repo.pgbackrest_repo).oss);
  expect(oss).toMatchObject({
    type: 's3',
    cipher_type: 'aes-256-cbc',
    retention_full_type: 'time',
    retention_full: 30,
  });
  for (const name of ['s3_bucket', 's3_key', 's3_key_secret', 'cipher_pass']) {
    expect(oss[name]).toMatch(/^<.*>$/);
  }
});
