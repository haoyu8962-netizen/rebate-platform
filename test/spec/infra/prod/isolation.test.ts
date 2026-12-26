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
import { marker, nodeFixture, put, read } from './kit.ts';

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
      const full = mount.replace(/\$\{COULI_PROD_DATA:[^}]*\}/, '/data/couli-prod');
      return string(full.split(':/')[0]);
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

it('[AC-B1-26c#23] D8 both prod projects isolate host resources from staging', () => {
  const staging = compose('staging');
  const app = compose('prod');
  const data = compose('prod/data');
  expect(app.project).not.toBe(data.project);
  expect(app.networkNames.sort()).toEqual(data.networkNames.sort());
  expect(new Set(app.networkNames).size).toBe(2);
  const slices = staging.all.map((service) => String(service.cgroup_parent ?? 'couli.slice'));
  for (const stack of [app, data]) {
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
      if (stack === app || service.user !== undefined) {
        expect(uid(service)).toMatch(/^[1-9]\d*$/);
        expect(staging.all.map(uid)).not.toContain(uid(service));
      }
    }
  }
  for (const network of Object.values(data.networks)) {
    const ipam = record(record(network).ipam);
    for (const item of list(ipam.config)) {
      expect(record(item).subnet).not.toBe('10.78.16.0/24');
    }
  }
});

it('[AC-B1-26c#24] D1/D2/D10 each uid sees only its own read-only secrets and env', () => {
  const { services } = compose('prod');
  noInlineCredentials(asset('infra/prod/compose.yaml'));
  noInlineCredentials(asset('infra/prod/data/compose.yaml'));
  expect(Object.keys(services).sort()).toEqual([...ENTRIES].sort());
  const payoutUid = uid(record(services.payout));
  for (const name of ENTRIES) {
    const service = record(services[name]);
    const pay = name === 'payout';
    expect(uid(service) === payoutUid).toBe(pay);
    const env = environment(service.environment);
    expect(env.APP_ENV).toBe('prod');
    const base = '/etc/couli-prod/';
    const envPath = base + (pay ? 'payout.env' : 'app.env');
    expect(envFiles(service.env_file).map(nodePath)).toEqual([envPath]);
    const mounts = list(service.volumes).map(record);
    const sources = mounts.map((mount) => {
      expect(mount.read_only).toBe(true);
      return nodePath(string(mount.source));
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

it('[AC-B1-26c#25] D10 BR-WDR-13 one unpublished payout shares a bridge only with PG', () => {
  const app = compose('prod');
  const data = compose('prod/data');
  const pay = record(app.services.payout);
  expect(pay.ports ?? []).toEqual([]);
  expect(pay.network_mode).toBeUndefined();
  expect(pay.scale ?? 1).toBe(1);
  expect(record(pay.deploy ?? {}).replicas ?? 1).toBe(1);
  const networks = record(pay.networks);
  expect(Object.keys(networks)).toEqual(['payout']);
  expect(record(networks.payout).ipv4_address).toBe('10.78.41.20');
  const bridge = record(data.networks.payout);
  expect(record(bridge.driver_opts)['com.docker.network.bridge.name']).toBe('cprod-pay');
  expect(record(app.networks.payout).name).toBe(bridge.name);
  for (const [key, value] of Object.entries({ ...app.services, ...data.services })) {
    const attached = record(value).networks;
    const names = Array.isArray(attached) ? attached : Object.keys(record(attached));
    expect(names.includes('payout')).toBe(key === 'pg' || key === 'payout');
  }
  expect(data.services.pg).toBeDefined();
  expect(data.services.redis).toBeDefined();
});

function firewall(gateway = '', kms = '') {
  const { stub, etc, run, trace } = nodeFixture();
  put(
    join(etc, 'firewall.env'),
    `WAN_IF=eth0
WEB_USER=fixture
SELF_IPS=192.0.2.1
KMS_HOSTS=${kms}
OSS_HOSTS=
PAYOUT_HOSTS=${gateway}
`,
  );
  stub('id', '[[ "$*" == "-u fixture" ]]; echo 900');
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

it.each(['example.invalid', 'www.alipay.com', 'bucket.oss-cn-shanghai.aliyuncs.com'])(
  '[AC-B1-26c#28] D10 rejects non-gateway PAYOUT_HOSTS name %s',
  (host) => {
    const { status, calls } = firewall(host)('refresh');
    expect(calls).not.toContain('add element');
    expect(status).not.toBe(0);
  },
);

it.each(['bucket.oss-cn-shanghai.aliyuncs.com', 'kms.cn-shanghai.aliyuncs.com'])(
  '[AC-B1-26c#29] D10 BR-WDR-13 rejects %s outside private KMS',
  (host) => {
    const result = firewall('', host)('refresh');
    expect(result.calls).not.toContain('add element');
    expect(result.status).not.toBe(0);
  },
);

it('[AC-B1-26c#30] D7 smoke and alert failures do not echo node credentials', () => {
  const { etc, stub, run } = nodeFixture();
  put(join(etc, 'app.env'), `CONFIG_SIGN_KEY_ID=fixture\nSMS_ACCESS_KEY_SECRET=${marker}\n`);
  put(join(etc, 'config-sign.pub.pem'), marker);
  put(join(etc, 'alert-webhook'), `https://example.invalid/${marker}`);
  stub(
    'docker',
    `case "$1" in
  ps) echo api ;;
  inspect) echo couli-api:candidate ;;
  exec) exit 19 ;;
  *) exit 97 ;;
esac`,
  );
  expect(run('smoke.sh', ['candidate']).status).toBe(19);
  stub('curl', 'cat >/dev/null; exit 1');
  stub('df', 'echo "90%"');
  const check = run('check.sh', []);
  expect(check.status).toBe(1);
  expect(check.output).toContain('磁盘');
});
