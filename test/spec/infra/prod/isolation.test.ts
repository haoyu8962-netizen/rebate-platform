import { isIPv4 } from 'node:net';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { parseYamlLite } from '../../../../tools/lib/yaml-lite.ts';
import {
  ENTRIES,
  asset,
  envFiles,
  environment,
  list,
  noInlineCredentials,
  record,
  string,
} from '../staging/kit.ts';
import { initialised, marker, nodeFixture, put, read } from './kit.ts';

type MapValue = Record<string, unknown>;

function compose(name: string) {
  const doc = record(parseYamlLite(asset(`infra/${name}/compose.yaml`)));
  const project = string(doc.name);
  const networks = record(doc.networks ?? { default: {} });
  const networkNames = Object.entries(networks).map(([key, value]) =>
    string(record(value).name ?? `${project}_${key}`),
  );
  const services = record(doc.services);
  const all = Object.values(services).map(record);
  const ports = all.flatMap((service) =>
    list(service.ports ?? []).map((port) => {
      const host = typeof port === 'string' ? port.split(':').at(-2) : record(port).published;
      return string(host).replace(/^\$\{\w+:-(\d+)\}$/, '$1');
    }),
  );
  const files = all.flatMap((service) => {
    const env = service.env_file ? envFiles(service.env_file) : [];
    const sources = list(service.volumes ?? []).map((mount) => {
      if (typeof mount !== 'string') return string(record(mount).source);
      return string(mount.split(':/')[0]);
    });
    return [...env, ...sources].map(nodePath);
  });
  return { project, networks, networkNames, services, all, ports, files };
}

function nodePath(path: string) {
  return path.replace('${COULI_PROD_ROOT:-}', '');
}

function uid(service: MapValue) {
  // Staging inherits the image's uid and the host's couli.slice.
  return String(service.user ?? '1000').split(':')[0];
}

function range(cidr: string) {
  const [address = '', prefix = ''] = cidr.split('/');
  expect(isIPv4(address)).toBe(true);
  expect(prefix).toMatch(/^(?:[0-9]|[12][0-9]|3[0-2])$/);
  const ip = address.split('.').reduce((n, octet) => n * 256 + Number(octet), 0);
  const size = 2 ** (32 - Number(prefix));
  const start = Math.floor(ip / size) * size;
  return { start, end: start + size };
}

function subnets(networks: MapValue) {
  return Object.values(networks).flatMap((network) => {
    const ipam = record(record(network).ipam ?? {});
    const config = list(ipam.config ?? []);
    return config.map((item) => string(record(item).subnet));
  });
}

it('[AC-B1-26c#23] D8 both prod projects isolate host resources from staging', () => {
  const staging = compose('staging');
  const app = compose('prod');
  // init-node.sh creates the networks; the project only joins them.
  const { networks } = initialised();
  expect(app.networkNames.sort()).toEqual(networks.map((network) => network.name).sort());
  for (const network of Object.values(app.networks)) {
    expect(record(network).external).toBe(true);
  }
  const slices = staging.all.map((service) => String(service.cgroup_parent ?? 'couli.slice'));
  for (const stack of [app]) {
    expect([staging.project, 'couli-data']).not.toContain(stack.project);
    for (const network of stack.networkNames) expect(staging.networkNames).not.toContain(network);
    for (const port of stack.ports) {
      expect(port).toMatch(/^\d+$/);
      expect(staging.ports).not.toContain(port);
    }
    for (const path of stack.files) {
      expect(path).toMatch(/^\/(?:etc|data)\/couli-prod\//);
      expect(staging.files).not.toContain(path);
    }
    for (const service of stack.all) {
      const slice = string(service.cgroup_parent);
      expect(slices).not.toContain(slice);
      expect(slice).not.toMatch(/^couli-/);
      expect(uid(service)).toMatch(/^[1-9]\d*$/);
      expect(staging.all.map(uid)).not.toContain(uid(service));
    }
  }
  // Staging uses the host's default allocation (infra/prod/README.md §2).
  const stagingRanges = ['10.78.16.0/24', ...subnets(staging.networks)].map(range);
  const prodRanges = networks.map((network) => network.subnet);
  expect(prodRanges).toEqual(['10.78.40.0/24', '10.78.41.0/24']);
  for (const subnet of [...prodRanges, '10.78.42.1/32', '10.78.42.2/32']) {
    expect(subnet).not.toBe('10.78.16.0/24');
    const prod = range(subnet);
    for (const stage of stagingRanges) {
      expect(prod.end <= stage.start || stage.end <= prod.start, subnet).toBe(true);
    }
  }
});

it('[AC-B1-26c#24] C1/C2/D1/D2/D10 isolate secrets and use the retained prod image', () => {
  const { services } = compose('prod');
  noInlineCredentials(asset('infra/prod/compose.yaml'));
  expect(Object.keys(services).sort()).toEqual([...ENTRIES].sort());
  const payoutUid = uid(record(services.payout));
  for (const name of ENTRIES) {
    const service = record(services[name]);
    const pay = name === 'payout';
    expect(string(service.image)).toMatch(/^couli-prod-api:\$\{COULI_API_TAG(?::\?[^}]*)?\}$/);
    expect(uid(service) === payoutUid).toBe(pay);
    const env = environment(service.environment);
    expect(env.APP_ENV).toBe('prod');
    expect(env).not.toHaveProperty('ADMIN_TOKEN_SIGNING_KEY');
    const base = '/etc/couli-prod/';
    const paths = [base + (pay ? 'payout.env' : 'app.env')];
    if (name === 'admin') paths.push(base + 'admin.env');
    expect(envFiles(service.env_file).map(nodePath)).toEqual(paths);
    const mounts = list(service.volumes).map(record);
    const sources = mounts.map((mount) => {
      expect(mount.read_only).toBe(true);
      const source = nodePath(string(mount.source));
      expect(source).not.toMatch(/\/admin\.env$/);
      return source;
    });
    const secret = mounts.find((mount) => mount.target === '/run/couli-secrets');
    expect(nodePath(string(secret?.source))).toBe(base + (pay ? 'secrets-payout' : 'secrets-app'));
    if (pay) {
      expect(sources.sort()).toEqual(
        ['keys-payout', 'pki/ca.crt', 'secrets-payout'].map((path) => base + path),
      );
      expect(JSON.stringify(env)).not.toMatch(/redis|jwt|config.sign|admin.token/i);
      expect(service.secrets ?? []).toEqual([]);
      expect(service.volumes_from ?? []).toEqual([]);
    } else {
      for (const source of sources) expect(source).not.toMatch(/\/(?:keys|secrets)-payout\b/);
    }
  }
});

it('[AC-B1-26c#25] D10 BR-WDR-13 one unpublished payout is alone on its bridge', () => {
  const app = compose('prod');
  const pay = record(app.services.payout);
  expect(pay.ports ?? []).toEqual([]);
  expect(pay.network_mode).toBeUndefined();
  expect(pay.scale ?? 1).toBe(1);
  expect(record(pay.deploy ?? {}).replicas ?? 1).toBe(1);
  const networks = record(pay.networks);
  expect(Object.keys(networks)).toEqual(['payout']);
  expect(record(networks.payout).ipv4_address).toBe('10.78.41.20');
  expect(record(app.networks.payout).name).toBe('couli-prod-payout');
  expect(initialised().networks.map(({ name, bridge }) => [name, bridge])).toEqual([
    ['couli-prod-app', 'cprod-app'],
    ['couli-prod-payout', 'cprod-pay'],
  ]);
  for (const [key, value] of Object.entries(app.services)) {
    const attached = record(value).networks;
    const names = Array.isArray(attached) ? attached : Object.keys(record(attached));
    expect(names.includes('payout')).toBe(key === 'payout');
  }
});

function firewall(gateway = '', kms = '', oss = '') {
  const { stub, etc, run, trace } = nodeFixture();
  put(
    join(etc, 'firewall.env'),
    `WAN_IF=eth0
WEB_USER=fixture
SELF_IPS=192.0.2.1
KMS_HOSTS=${kms}
OSS_HOSTS=${oss}
PAYOUT_HOSTS=${gateway}
`,
  );
  stub(
    'id',
    'case "$*" in "-u fixture") echo 900 ;; "-u postgres") echo 901 ;; "-u etcd") echo 902 ;; "-u haproxy") echo 903 ;; "-u redis") echo 904 ;; "-u victoria") echo 905 ;; "-u prometheus") echo 906 ;; "-u grafana") echo 907 ;; *) exit 97 ;; esac',
  );
  stub(
    'getent',
    `[[ "$1" == ahostsv4 ]]
echo "resolve $2" >> "$TRACE"
echo "100.100.100.200 STREAM $2"
echo "192.0.2.9 STREAM $2"`,
  );
  stub('nft', 'echo "$*" >> "$TRACE"');
  return (mode: string) => {
    const result = run('firewall/firewall.sh', [mode]);
    return { ...result, calls: read(trace) };
  };
}

it('[AC-B1-26c#26] D10 rendered firewall limits payout to gateway, KMS and DNS then drops', () => {
  const { status, output } = firewall()('render');
  expect(status).toBe(0);
  const rules = output.replace(/#.*$/gm, '');
  expect(rules).toContain('iifname "cprod-*" counter drop');
  expect(rules).toContain('oifname "cprod-*" counter drop');
  expect(rules).toContain('iifname "cprod-pay" jump from_payout');
  const input = /chain input \{([\s\S]*?)\n\s*\}/.exec(rules);
  expect(
    string(input?.[1])
      .trim()
      .split(/\s*\n\s*/),
  ).toEqual([
    'type filter hook input priority filter - 10; policy accept;',
    'iifname "cprod-*" ct state established,related accept',
    'iifname "cprod-app" ip daddr 10.78.42.1 tcp dport { 5433, 5434, 6379 } accept',
    'iifname "cprod-pay" ip daddr 10.78.42.2 tcp dport 5433 accept',
    'iifname "cprod-*" counter drop',
    'iifname != "lo" ip daddr { 10.78.42.1, 10.78.42.2 } counter drop',
    'iifname != "lo" tcp dport { 3000, 8428, 8686, 8880, 9059, 9100, 9121, 9428, 9598, 9630, 9854 } counter drop',
  ]);
  const local = /chain output \{([\s\S]*?)\n\s*\}/.exec(rules);
  expect(
    string(local?.[1])
      .trim()
      .split(/\s*\n\s*/),
  ).toEqual([
    'type filter hook output priority filter - 10; policy accept;',
    'oifname "cprod-*" ct state established,related accept',
    'oifname "cprod-*" meta skuid != 0 counter drop',
    'oifname "lo" tcp dport { 3200, 3201, 3202 } meta skuid != { 0, 900 } counter drop',
    'oifname "lo" tcp dport { 9561, 9562, 9563 } meta skuid != 0 counter drop',
    'oifname "lo" tcp dport { 2379, 8008 } meta skuid 905 accept',
    'oifname "lo" ip daddr 10.78.42.1 tcp dport 6379 meta skuid 906 accept',
    'oifname "lo" tcp dport { 2379, 2380, 5432, 8008 } meta skuid != { 0, 901, 902, 903 } counter drop',
    'oifname "lo" ip daddr { 10.78.42.1, 10.78.42.2 } tcp dport { 5433, 5434, 6379 } meta skuid != 0 counter drop',
    'oifname "lo" tcp dport 9101 meta skuid != { 0, 905 } counter drop',
    'oifname "lo" tcp dport { 3000, 8428, 8686, 8880, 9059, 9100, 9121, 9428, 9598, 9630, 9854 } meta skuid != { 0, 905, 906, 907 } counter drop',
    'oifname "eth0" meta skuid { 903, 904, 905, 906, 907 } counter drop',
    'oifname "eth0" meta skuid 901 ip daddr @oss4 tcp dport 443 accept',
    'oifname "eth0" meta skuid 901 counter drop',
  ]);
  // Name resolution goes to single public resolvers, never to a range.
  const dns = /set dns4 \{ type ipv4_addr; elements = \{([^}]*)\}; \}/.exec(rules);
  const resolvers = string(dns?.[1]).split(',');
  for (const address of resolvers) expect(isIPv4(address.trim()), address).toBe(true);
  const forward = /chain forward \{([\s\S]*?)\n\s*\}/.exec(rules);
  const forwardBody = string(forward?.[1]).trim();
  expect(forwardBody.split(/\s*\n\s*/)).toEqual([
    'type filter hook forward priority filter - 10; policy accept;',
    'iifname "cprod-*" meta nfproto ipv6 counter drop',
    'oifname "cprod-*" meta nfproto ipv6 counter drop',
    'iifname "cprod-*" ct state established,related accept',
    'oifname "cprod-*" ct state established,related accept',
    'iifname "cprod-app" oifname "cprod-app" accept',
    'iifname "cprod-pay" oifname "cprod-pay" accept',
    'oifname "cprod-*" counter drop',
    'iifname "cprod-app" jump from_app',
    'iifname "cprod-pay" jump from_payout',
  ]);
  const chain = /chain from_payout \{([\s\S]*?)\n\s*\}/.exec(rules);
  const body = string(chain?.[1]).trim();
  const lines = body.split(/\s*\n\s*/);
  expect(lines).toEqual([
    'oifname != "eth0" counter drop',
    'ip saddr 10.78.41.20 ip daddr @payout4 tcp dport 443 accept',
    'ip saddr 10.78.41.20 ip daddr @kms4 tcp dport 443 accept',
    'ip saddr 10.78.41.20 ip daddr @dns4 meta l4proto { tcp, udp } th dport 53 accept',
    'counter drop',
  ]);
});

it.each(['payout4', 'kms4'])('[AC-B1-26c#52] D10 template starts %s empty', (name) => {
  const template = asset('infra/prod/firewall/couli-prod.nft.template').replace(/#.*$/gm, '');
  const sets = [...template.matchAll(new RegExp(`\\bset\\s+${name}\\s*\\{([^}]*)\\}`, 'g'))];
  expect(sets).toHaveLength(1);
  expect(string(sets[0]?.[1])).not.toMatch(/\belements\b/);
});

it('[AC-B1-26c#27] D10 no gateway by default, enabled gateway goes only into payout4', () => {
  const example = asset('infra/prod/firewall/firewall.env.example');
  expect(example).toMatch(/^PAYOUT_HOSTS=$/m);
  expect(example).toMatch(/^KMS_HOSTS=$/m);
  const closed = firewall()('refresh');
  expect(closed.status).toBe(0);
  expect(closed.calls).toBe('');
  const enabled = firewall('openapi.alipay.com')('refresh');
  expect(enabled.status).toBe(0);
  expect(enabled.calls).toContain('add element inet couli_prod_iso payout4 { 192.0.2.9 ');
  expect(enabled.calls).not.toMatch(/100\.100\.100\.200|kms4|oss4/);
});

const vpc = 'kms-vpc.cn-shanghai.aliyuncs.com';
const dedicated = 'kst-fixture.cryptoservice.kms.aliyuncs.com';
const oss = 'oss-cn-shanghai.aliyuncs.com';
const bucket = `bucket.${oss}`;
const gateway = 'openapi.alipay.com';

it.each(['example.invalid', 'www.alipay.com', bucket, vpc, dedicated])(
  '[AC-B1-26c#28] D10 rejects non-gateway PAYOUT_HOSTS name %s',
  (host) => {
    const { status, calls } = firewall(host)('refresh');
    expect(calls).not.toContain('add element');
    expect(status).not.toBe(0);
  },
);

it.each([bucket, gateway, 'kms.cn-shanghai.aliyuncs.com'])(
  '[AC-B1-26c#29] D10 BR-WDR-13 rejects %s outside private KMS',
  (host) => {
    const result = firewall('', host)('refresh');
    expect(result.calls).not.toContain('add element');
    expect(result.status).not.toBe(0);
  },
);

it.each([vpc, dedicated, gateway, 'example.invalid'])(
  '[AC-B1-26c#36] C8 rejects non-OSS name %s in OSS_HOSTS',
  (host) => {
    const result = firewall('', '', host)('refresh');
    expect(result.calls).not.toContain('add element');
    expect(result.status).not.toBe(0);
  },
);

it.each([
  ['kms4', vpc],
  ['kms4', dedicated],
  ['oss4', oss],
  ['oss4', bucket],
])('[AC-B1-26c#37] C8 only %s accepts %s', (set, host) => {
  const refresh = set === 'kms4' ? firewall('', host) : firewall('', '', host);
  const { status, calls } = refresh('refresh');
  expect(status).toBe(0);
  expect(calls).toContain(`resolve ${host}\n`);
  expect(calls).toContain(`add element inet couli_prod_iso ${set} { 192.0.2.9 `);
  expect(calls).not.toContain('100.100.100.200');
  for (const other of ['kms4', 'oss4', 'payout4']) {
    if (other !== set) expect(calls).not.toContain(other);
  }
});

it('[AC-B1-26c#30] D7 smoke and alert failures do not echo node credentials', () => {
  const { etc, stub, run } = nodeFixture();
  put(join(etc, 'app.env'), `CONFIG_SIGN_KEY_ID=fixture\nSMS_ACCESS_KEY_SECRET=${marker}\n`);
  put(join(etc, 'config-sign.pub.pem'), marker);
  put(join(etc, 'alert-webhook'), `https://example.invalid/${marker}`);
  stub(
    'docker',
    `case "$1" in
  ps) [[ "$*" == *"label=com.docker.compose.service=api" ]]; echo api ;;
  inspect) echo couli-prod-api:candidate ;;
  exec) exit 19 ;;
  *) exit 97 ;;
esac`,
  );
  expect(run('smoke.sh', ['candidate']).status).toBe(19);
  stub('runuser', 'exit 1');
  stub('curl', 'cat >/dev/null; exit 1');
  stub('df', 'echo "90%"');
  const check = run('check.sh', []);
  expect(check.status).toBe(1);
  expect(check.output).toContain('磁盘');
});
