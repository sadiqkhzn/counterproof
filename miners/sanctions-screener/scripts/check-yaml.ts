import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

// Mirrors the closed-set rules in docs/miners/yaml-config.md; the hosted validator is the final word.
const ROOT = new Set(['version', 'kind', 'id', 'slug', 'protocol', 'name', 'description', 'base_url', 'input_schema', 'output_schema', 'polling', 'cache_ttl_sec', 'rate_limit_per_sec', 'circuit_threshold', 'circuit_cooldown_seconds', 'docs', 'limitations', 'errors', 'auth', 'endpoints', 'semantics', 'on_chain', 'intent_mapping']);
const ENDPOINT = new Set(['path', 'external_path', 'method', 'description', 'intents', 'params', 'endpoint_base_url', 'content_type', 'multipart_fields', 'param_map']);
const SIGNAL = new Set(['confidence_field', 'label_field', 'reason_field']);
const NODE = process.env.TELEGRAPH_NODE_URL ?? 'https://devnode.telegraphprotocol.com';

type Endpoint = Record<string, unknown> & { intents?: string[]; description?: string };
type MinerYaml = Record<string, unknown> & {
  slug: string;
  base_url: string;
  endpoints: Endpoint[];
  semantics: { signal_mapping?: Record<string, string>; supported_intents: string[] };
};

const file = process.argv[2] ?? 'telegraph.yaml';
const doc = parse(readFileSync(file, 'utf8')) as MinerYaml;
const errors: string[] = [];
const warnings: string[] = [];

for (const key of Object.keys(doc)) if (!ROOT.has(key)) errors.push(`(root): Additional property ${key} is not allowed`);
for (const key of ['version', 'kind', 'id', 'slug', 'name', 'base_url']) if (!(key in doc)) errors.push(`(root): ${key} is required`);
if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(doc.slug)) errors.push('slug is not kebab-case');
if (!/^https?:\/\//.test(doc.base_url)) errors.push('base_url must start with http:// or https://');
if (doc.base_url.includes('example.com')) warnings.push('base_url is still the placeholder host');

doc.endpoints.forEach((endpoint, i) => {
  for (const key of Object.keys(endpoint)) if (!ENDPOINT.has(key)) errors.push(`endpoints.${i}: Additional property ${key} is not allowed`);
  if (!endpoint.description) errors.push(`endpoint ${i} has no description`);
  if (!endpoint.intents?.length) warnings.push(`endpoint ${String(endpoint.path)} declares no intents (fine for a utility endpoint)`);
  if (endpoint.intents?.length && !endpoint.params) warnings.push(`endpoint ${String(endpoint.path)} declares no params`);
  for (const intent of endpoint.intents ?? []) {
    if (!doc.semantics.supported_intents.includes(intent)) errors.push(`endpoint ${String(endpoint.path)} declares intent ${intent} not listed in semantics.supported_intents`);
  }
});
if (!doc.endpoints.some((e) => e.intents?.length)) errors.push('no endpoint declares any intents');
for (const key of Object.keys(doc.semantics.signal_mapping ?? {})) if (!SIGNAL.has(key)) errors.push(`semantics.signal_mapping: Additional property ${key} is not allowed`);

const live = (await (await fetch(`${NODE}/engine/v1/intents`)).json()) as { intents: { intent_id: string }[] };
const canonical = new Set(live.intents.map((i) => i.intent_id));
for (const intent of doc.semantics.supported_intents) if (!canonical.has(intent)) errors.push(`${intent} is not a canonical intent on ${NODE}`);

console.log(errors.length ? `ERRORS:\n  ${errors.join('\n  ')}` : 'ERRORS: none');
if (warnings.length) console.log(`WARNINGS:\n  ${warnings.join('\n  ')}`);
process.exitCode = errors.length ? 1 : 0;
