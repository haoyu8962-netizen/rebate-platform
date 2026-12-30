import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { parseYamlLite } from '../../../../tools/lib/yaml-lite.ts';
import { asset, record, string } from '../staging/kit.ts';
import { bootstrap, marker, prod, put, read } from './kit.ts';

const script = 'pigsty/install.sh';
const packages =
  'etcd postgresql-18 postgresql-client-18 postgresql-18-pgvector patroni python3-etcd pgbackrest haproxy redis-server ' +
  'victoria-metrics victoria-logs vmutils alertmanager grafana grafana-victoriametrics-ds grafana-victorialogs-ds ' +
  'vector node-exporter pg-exporter pgbackrest-exporter redis-exporter';
const monitoring =
  'vmetrics vlogs vmalert alertmanager grafana-server vector node_exporter pg_exporter pgbackrest_exporter redis_exporter'.split(
    ' ',
  );
const services = monitoring.map((name) => `${name}.service`).join(' ');
const checksum = '64c272eb7bd125dadcac6ff453cd0d03e167974eaee94a52af19bd0988e3cbbc';
// Read when a test needs it: at load time a missing script would stop the whole file.
const reviewed = () =>
  /^MANIFEST_SHA256=([0-9a-f]{64})$/m.exec(asset(`infra/prod/${script}`))?.[1] ?? '';
const secrets = ['patroni_password', 'pg_admin_password', 'redis_password'];
// The real one is in the private repository; install.sh knows it by its checksum only.
const manifest = `all:
  vars:
    node_data: @DATA@
${secrets.map((name) => `    ${name}: @SECRET@`).join('\n')}
`;
const fresh = 'Inst etcd (3.7.5-1PGSTY)\nInst libllvm19 (1:19.1.1)\nConf etcd (3.7.5-1PGSTY)';

function installer(plan = fresh) {
  const node = bootstrap();
  const { root, etc, stub, run, trace } = node;
  const conf = join(etc, 'pigsty');
  put(join(conf, 'repo.yml'), `# <comment>\npgbackrest_method: oss\ncipher: ${marker}\n`);
  put(join(conf, 'pigsty-v4.5.0.tgz'), 'archive');
  put(join(conf, 'pigsty.yml.template'), manifest);
  put(join(root, 'plan'), plan + '\n');
  const units = join(root, 'etc/systemd/system');
  stub('getent', '[[ -e "$HOME/user-$2" ]] || exit 2; echo "$2"');
  stub(
    'groupadd',
    `case "$*" in "-r -g 545 etcd") echo groupadd >> "$TRACE" ;; "-r infra") ;; *) exit 97 ;; esac`,
  );
  stub(
    'useradd',
    `[[ "$*" == "-r -u 545 -g etcd "* || "$*" == "-r -U -G infra "*" -s /usr/sbin/nologin "* ]]
touch "$HOME/user-\${!#}"`,
  );
  stub('ansible-playbook', 'exit 97');
  stub('python3', '[[ "$*" == "-c import jmespath, requests" ]]');
  stub(
    'sha256sum',
    `case "$1" in
  *.tgz) echo "$(cat "$HOME/checksum" 2> /dev/null || echo ${checksum})  $1" ;;
  */pigsty.yml|*/pigsty.yml.partial) exec /usr/bin/sha256sum "$1" ;;
  */pigsty.yml.template) echo "$(cat "$HOME/other-manifest" 2> /dev/null || echo ${reviewed()})  $1" ;;
  *) exit 97 ;;
esac`,
  );
  put(
    join(etc, 'firewall.env'),
    'WAN_IF=eth0\nWEB_USER=web\nSELF_IPS=192.0.2.1\nKMS_HOSTS=\nOSS_HOSTS=\nPAYOUT_HOSTS=\n',
  );
  stub('id', 'echo 900');
  stub('nft', '[[ "$1" != list || ! -e "$HOME/no-firewall" ]]');
  stub('ip', '[[ -e "$HOME/no-$5" ]] || echo "9: cproddb0 inet $5/32"');
  stub(
    'systemctl',
    `case "$*" in
  "is-active -q couliprod.slice"|daemon-reload) ;;
  "mask --quiet redis-server.service") touch "$HOME/redis-masked" ;;
  "mask --runtime --quiet etcd.service patroni.service haproxy.service ${services}") touch "$HOME/masked" ;;
  "unmask --runtime --quiet etcd.service patroni.service haproxy.service ${services}") rm "$HOME/masked" ;;
  "enable --now --quiet couli-prod-firewall.service") echo firewall >> "$TRACE" ;;
  "enable --quiet haproxy.service redis-prod-1-6379.service") ;;
  "restart haproxy.service redis-prod-1-6379.service") echo started >> "$TRACE" ;;
  "enable --quiet ${services}") ;;
  "restart ${services}") echo monitoring >> "$TRACE" ;;
  "is-active -q "*.service) [[ "$3" != "$(cat "$HOME/broken" 2> /dev/null)" ]] ;;
  *) exit 97 ;;
esac`,
  );
  stub('sleep', '');
  stub(
    'runuser',
    `[[ "$*" == "-u postgres -- pgbackrest --stanza=couli-prod check" ]]
echo checked >> "$TRACE"
[[ ! -e "$HOME/no-bucket" ]] || { echo '${marker}'; exit 39; }`,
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
    [[ -e "$HOME/masked" && -e "$HOME/redis-masked" ]]
    [[ "$(cat "$HOME/etc/postgresql-common/createcluster.conf")" == "create_main_cluster = false" ]]
    for unit in patroni etcd haproxy redis-prod-1-6379; do
      grep -qx Slice=couliprod.slice "${units}/$unit.service.d/couli-prod.conf"
    done
    for unit in ${monitoring.join(' ')}; do
      grep -qx Slice=couliprodmon.slice "${units}/$unit.service.d/couli-prod.conf"
    done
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
unexpected="$(cat "$HOME/unexpected" 2> /dev/null || true)"
case "$*" in
  *haproxy_config*)
    mkdir -p "$HOME/etc/haproxy"
    [[ "$unexpected" == haproxy.cfg ]] || printf '    bind *:9101  # default port\n' > "$HOME/etc/haproxy/haproxy.cfg"
    touch "$HOME/etc/haproxy/haproxy.cfg" ;;
  *redis_config*)
    mkdir -p "$HOME/etc/redis"
    [[ "$unexpected" == redis.conf ]] || echo 'appendfsync everysec' > "$HOME/etc/redis/redis-prod-1-6379.conf"
    touch "$HOME/etc/redis/redis-prod-1-6379.conf" ;;
  *vector_config*)
    mkdir -p "$HOME"/etc/{vector,couli-prod/pigsty/pki/{ca,infra}} "$HOME/infra/targets/ping"
    [[ "$unexpected" == node.yaml ]] || printf '    type: journald\n    since_now: false\n' > "$HOME/etc/vector/node.yaml"
    touch "$HOME/etc/vector/node.yaml" "$HOME"/etc/couli-prod/pigsty/pki/{ca/ca.crt,infra/infra-1.crt,infra/infra-1.key}
    printf '      %s\n' 'ca_file:   /etc/pki/ca.crt' 'cert_file: /etc/pki/infra.crt' 'key_file:  /etc/pki/infra.key' > "$HOME/infra/prometheus.yml" ;;
  *infra_dir*) mkdir -p "$HOME/data/couli-prod/infra" ;;
esac
if [[ "$*" == *"slim.yml "*pgsql* ]]; then
  mkdir -p "$HOME/etc/profile.d"
  touch "$HOME"/etc/profile.d/{pgsql,pg-alias,etcdctl,other}.sh
  [[ ! -e "$HOME/fail" ]] || exit 4
fi`,
  );
  const events = () =>
    read(trace)
      .split('\n')
      .filter((line) =>
        /^(groupadd|unpacked|packages|firewall|started|checked|monitoring|play .*)$/.test(line),
      )
      .map((line) => line.replace(/ -e \{.*/, ''));
  return { ...node, conf, units, events, install: () => run(script, ['--production']) };
}

const order = [
  'unpacked',
  'groupadd',
  'play slim.yml -t id,pg_dbsu',
  'packages',
  'firewall',
  'play infra.yml -t id,infra_dir --skip-tags infra_dir_link',
  'play slim.yml -t id,ca,etcd,pgsql --skip-tags pg_service',
  'play slim.yml -t id,haproxy_install,haproxy_config,pg_service_config --skip-tags haproxy_reload',
  'play redis.yml -t redis_dir,redis_config',
  'started',
  'checked',
  'play infra.yml -t id,infra_cert_issue,vmetrics,vlogs,vmalert,alertmanager,grafana,node_exporter,vector_config,node_register,infra_register --skip-tags add_ds',
  'play pgsql.yml -t id,pg_exporter,pgbackrest_exporter,pg_register --skip-tags add_ds',
  'play redis.yml -t redis_exporter,redis_register',
  'monitoring',
];

it('[AC-B1-26c#74] D8 install runs only the parts of Pigsty that are needed, inside the limits', () => {
  const { root, conf, units, events, install } = installer();
  // A directory that is there already keeps its mode.
  const common = join(root, 'etc/postgresql-common');
  mkdirSync(common);
  chmodSync(common, 0o750);
  const { status, output } = install();
  expect(status, output).toBe(0);
  expect(events()).toEqual(order);
  for (const unit of ['patroni', 'etcd', 'haproxy', 'redis-prod-1-6379']) {
    const limits = read(join(units, `${unit}.service.d/couli-prod.conf`));
    expect(limits).toMatch(/^OOMScoreAdjust=[1-9]\d*$/m);
    expect(limits).toMatch(/^MemoryMax=\d+M$/m);
  }
  // The monitoring goes before the database, and never listens without the firewall.
  for (const unit of monitoring) {
    const limits = read(join(units, `${unit}.service.d/couli-prod.conf`));
    expect(limits).toMatch(/^OOMScoreAdjust=900$/m);
    expect(limits).toMatch(/^Requires=couli-prod-firewall\.service$/m);
    expect(limits).toMatch(/^After=couli-prod-firewall\.service$/m);
  }
  expect(read(join(units, 'grafana-server.service.d/couli-prod.conf'))).toMatch(
    /^Environment=GF_AUTH_ANONYMOUS_ENABLED=false$/m,
  );
  // Staging's directory of certificates is not touched, and the other systems' logs are not read.
  expect(existsSync(join(root, 'etc/pki'))).toBe(false);
  expect(read(join(root, 'infra/prometheus.yml'))).not.toContain('/etc/pki');
  expect(read(join(root, 'etc/vector/node.yaml'))).toMatch(
    /^ {4}include_units: \[.*\bpatroni,.*\]$/m,
  );
  // The statistics page on this host only, and a confirmed Redis write survives a crash.
  expect(read(join(root, 'etc/haproxy/haproxy.cfg'))).toMatch(/^ *bind 10\.78\.42\.1:9101 /m);
  expect(read(join(root, 'etc/haproxy/haproxy.cfg'))).not.toContain('*:');
  expect(read(join(root, 'etc/redis/redis-prod-1-6379.conf'))).toBe('appendfsync always\n');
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
  expect(existsSync(file)).toBe(true);
  expect(statSync(file).mode & 0o077).toBe(0);
  const vars = record(record(record(parseYamlLite(read(file))).all).vars);
  const names = Object.keys(vars).filter((name) => /password/.test(name));
  expect(names.sort()).toEqual(secrets);
  const values = names.map((name) => string(vars[name]));
  expect(new Set(values).size).toBe(names.length);
  for (const value of values) {
    expect(value).toMatch(/^[0-9a-f]{48}$/);
    expect(output.includes(value)).toBe(false);
  }
  expect(read(file)).not.toMatch(/^[^#]*@[A-Z]+@/m);
});

it('[AC-B1-26c#76] C8 a failed installation continues with the same passwords', () => {
  const { root, conf, events, install } = installer();
  put(join(root, 'fail'), '');
  expect(install().status).toBe(1);
  expect(existsSync(join(conf, 'installed'))).toBe(false);
  const inventory = read(join(conf, 'pigsty.yml'));
  // What the first run left behind is its own, not another database.
  put(join(root, 'etc/patroni/patroni.yml'), '');
  rmSync(join(root, 'fail'));
  const again = install();
  expect(again.status, again.output).toBe(0);
  expect(read(join(conf, 'pigsty.yml'))).toBe(inventory);
  expect(events().filter((line) => line === 'groupadd')).toHaveLength(1);
});

it('[AC-B1-26c#88] P7 nothing listens when the firewall is not loaded', () => {
  const { root, events, install } = installer();
  put(join(root, 'no-firewall'), '');
  expect(install().status).toBe(1);
  expect(events().at(-1)).toBe('firewall');
});

it('[AC-B1-26c#89] P9 a retry refuses an inventory changed since it was written', () => {
  const { root, conf, events, install } = installer();
  put(join(root, 'no-bucket'), '');
  expect(install().status).toBe(1);
  const file = join(conf, 'pigsty.yml');
  put(file, read(file) + '    redis_mem_policy: allkeys-lru\n');
  const before = events();
  expect(install().status).toBe(2);
  expect(events()).toEqual(before);
});

it('[AC-B1-26c#87] C8 the installation is not finished before the bucket takes the log', () => {
  const { root, conf, install } = installer();
  put(join(root, 'no-bucket'), '');
  const { status, output } = install();
  expect(status).toBe(1);
  expect(output).toContain('repo.yml');
  expect(existsSync(join(conf, 'installed'))).toBe(false);
  rmSync(join(root, 'no-bucket'));
  expect(install().status).toBe(0);
  expect(existsSync(join(conf, 'installed'))).toBe(true);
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
    'haproxy/haproxy.cfg',
    'redis/redis.conf',
    'systemd/system/redis-server.service',
  ].map((name): [string, (node: Node) => void] => [
    `an existing /etc/${name}`,
    ({ root }) => put(join(root, 'etc', name), 'theirs\n'),
  ]),
  ['a source directory', ({ root }) => put(join(root, 'opt/couli/pigsty/x'), '')],
  ['another monitoring', ({ root }) => put(join(root, 'etc/systemd/system/vmetrics.service'), '')],
  ['another Grafana', ({ root }) => put(join(root, 'etc/grafana/grafana.ini'), '')],
  ['a database user', ({ stub }) => stub('getent', '[[ "$*" == *" etcd "* ]]; echo etcd')],
  ['a monitoring user', ({ stub }) => stub('getent', '[[ "$*" == *grafana* ]]; echo grafana')],
  ['a proxy user', ({ stub }) => stub('getent', '[[ "$*" == *haproxy* ]]; echo haproxy')],
  ['no firewall settings', ({ etc }) => rmSync(join(etc, 'firewall.env'))],
  ['another inventory', ({ root }) => put(join(root, 'other-manifest'), 'f'.repeat(64))],
  ['another archive', ({ root }) => put(join(root, 'checksum'), 'f'.repeat(64))],
  ['no database address', ({ root }) => put(join(root, 'no-10.78.42.1'), '')],
  ['no payout address', ({ root }) => put(join(root, 'no-10.78.42.2'), '')],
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
    expect(line.split(' ').sort()).toEqual([
      'docker.service',
      'etcd.service',
      'haproxy.service',
      'patroni.service',
      'redis-prod-1-6379.service',
    ]);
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

it('[AC-B1-26c#80] C8 the backups leave the host, encrypted', () => {
  // pg.sh, the backups and the drill name the stanza after the cluster in the inventory.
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

it.each([
  ['haproxy.cfg', 'the statistics page'],
  ['redis.conf', 'lasting writes'],
])('[AC-B1-26c#84] D10/C8 nothing starts when %s cannot be corrected for %s', (file) => {
  const { root, conf, events, install } = installer();
  put(join(root, 'unexpected'), file);
  expect(install().status).toBe(1);
  expect(events()).not.toContain('started');
  expect(existsSync(join(conf, 'installed'))).toBe(false);
});

it('[AC-B1-26c#90] D8 the monitoring is not started when it would read the logs of others', () => {
  const { root, conf, events, install } = installer();
  put(join(root, 'unexpected'), 'node.yaml');
  expect(install().status).toBe(1);
  expect(events()).not.toContain('monitoring');
  expect(existsSync(join(conf, 'installed'))).toBe(false);
});

it('[AC-B1-26c#95] D8 the metrics of the host leave out the disks and interfaces of the other systems', () => {
  const { root, trace, install } = installer();
  expect(install().status).toBe(0);
  const [given = ''] = /(?<=node_exporter\S* .* -e )\{.*\}$/m.exec(read(trace)) ?? [];
  expect(given).not.toBe('');
  const [, options = ''] = Object.entries(JSON.parse(given) as Record<string, string>).flat();
  // Only what is named: the defaults read every disk, mount and interface.
  const flags = options.split(' ');
  expect(flags[0]).toBe('--collector.disable-defaults');
  const allowed = ['cpu', 'loadavg', 'meminfo', 'stat', 'vmstat', 'time', 'uname'];
  const limited = ['filesystem', 'netdev'];
  const value = (name: string) =>
    new RegExp(flags.find((flag) => flag.startsWith(`${name}=`))?.slice(name.length + 1) ?? '(?!)');
  expect(
    flags
      .slice(1)
      .filter((flag) => !flag.includes('='))
      .sort(),
  ).toEqual([...allowed, ...limited].map((name) => `--collector.${name}`).sort());
  const mounts = value('--collector.filesystem.mount-points-include');
  const own = join(root, 'data/couli-prod');
  for (const path of ['/', own]) expect(mounts.test(path), path).toBe(true);
  for (const path of ['/data', '/data/erp', `${own}-other`, '/srv']) {
    expect(mounts.test(path), path).toBe(false);
  }
  const devices = value('--collector.netdev.device-include');
  for (const name of ['cprod-app', 'cprod-pay', 'cproddb0']) expect(devices.test(name)).toBe(true);
  for (const name of ['eth0', 'docker0', 'br-1a2b', 'xcprod'])
    expect(devices.test(name)).toBe(false);
});

it.each(monitoring)('[AC-B1-26c#91] C8 not finished when %s did not start', (unit) => {
  const { root, conf, install } = installer();
  put(join(root, 'broken'), `${unit}.service`);
  const { status, output } = install();
  expect(status).toBe(1);
  expect(output).toContain(unit);
  expect(existsSync(join(conf, 'installed'))).toBe(false);
});

it('[AC-B1-26c#92] D8 the monitoring has a limit of its own, outside the one of the database', () => {
  const slice = asset('infra/prod/systemd/couliprodmon.slice');
  expect(slice).toMatch(/^MemoryMax=1200M$/m);
  expect(slice).toMatch(/^MemorySwapMax=0$/m);
  // Near the limit one part is ended; a soft limit would hold up all of them.
  expect(slice).not.toMatch(/^MemoryHigh=/m);
});

it('[AC-B1-26c#85] ADR-0002 the inventory is not in the public repository', () => {
  expect(existsSync(join(prod, 'pigsty'))).toBe(true);
  expect(readdirSync(join(prod, 'pigsty')).sort()).toEqual([
    'install.sh',
    'keys',
    'packages.pins',
    'repo.yml.example',
  ]);
  // What it takes instead is named by its checksum.
  expect(read(join(prod, 'pigsty/install.sh'))).toMatch(/^MANIFEST_SHA256=[0-9a-f]{64}$/m);
});
