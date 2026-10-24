import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GleifClient, GleifError } from '../src/gleif.ts';

// Responses recorded from api.gleif.org on 24 Oct 2026.
const fixture = (name: string) => readFileSync(new URL(`./fixtures/gleif/${name}.json`, import.meta.url), 'utf8');

function fakeGleif(routes: Record<string, string | number>) {
  const calls: string[] = [];
  const fetchFn = async (url: string) => {
    calls.push(url);
    const path = url.replace('https://api.gleif.org/api/v1', '');
    const route = routes[path];
    if (route === undefined) return new Response('{"errors":[{"status":"404"}]}', { status: 404 });
    return typeof route === 'number' ? new Response('error', { status: route }) : new Response(route);
  };
  return { calls, client: new GleifClient({ fetchFn }) };
}

test('reads a record, keeping alternative-language names for screening', async () => {
  const { client } = fakeGleif({ '/lei-records/549300WE6TAF5EEWQS81': fixture('record-sberbank') });
  const record = (await client.record('549300WE6TAF5EEWQS81'))!;
  assert.equal(record.legalName, 'Публичное акционерное общество "Сбербанк России"');
  assert.ok(record.otherNames.some((n) => n.name === 'Sberbank of Russia' && n.type === 'ALTERNATIVE_LANGUAGE_LEGAL_NAME'));
  assert.equal(record.jurisdiction, 'RU');
  assert.equal(record.entityStatus, 'ACTIVE');
});

test('keeps previous legal names', async () => {
  const { client } = fakeGleif({ '/lei-records/549300BKWHXYEXPV0328': fixture('record-sber-cib-uk') });
  const record = (await client.record('549300BKWHXYEXPV0328'))!;
  assert.deepEqual(record.otherNames, [{ name: 'TROIKA DIALOG (UK) LIMITED', type: 'PREVIOUS_LEGAL_NAME' }]);
  assert.equal(record.country, 'GB');
});

test('returns null for an unknown LEI', async () => {
  const { client } = fakeGleif({});
  assert.equal(await client.record('XXXXXXXXXXXXXXXXXX00'), null);
});

test('a reported parent is returned as a record', async () => {
  const { client } = fakeGleif({ '/lei-records/529900FIAMEJDQ8C9097/direct-parent': fixture('direct-parent-db-lux') });
  const link = await client.parent('529900FIAMEJDQ8C9097', 'direct');
  assert.equal(link.kind, 'parent');
  assert.equal(link.kind === 'parent' && link.record.legalName, 'DEUTSCHE BANK AKTIENGESELLSCHAFT');
});

test('no parent: the reporting exception explains why', async () => {
  const { client, calls } = fakeGleif({ '/lei-records/7LTWFZYICNSX8D621K86/direct-parent-reporting-exception': fixture('exception-db-ag') });
  assert.deepEqual(await client.parent('7LTWFZYICNSX8D621K86', 'direct'), { kind: 'exception', reason: 'NO_KNOWN_PERSON' });
  assert.equal(calls.length, 2, 'asks for the parent first, then the exception');
});

test('neither a parent nor an exception is reported', async () => {
  const { client } = fakeGleif({});
  assert.deepEqual(await client.parent('529900FIAMEJDQ8C9097', 'ultimate'), { kind: 'unreported' });
});

test('searches legal and other names, so an English name finds a Cyrillic legal name', async () => {
  const { client, calls } = fakeGleif({ '/lei-records?filter[entity.names]=sberbank%20of%20russia&page[size]=20': fixture('search-sberbank-of-russia') });
  const results = await client.search('sberbank of russia');
  assert.equal(results[0]!.lei, '549300WE6TAF5EEWQS81');
  assert.equal(results[0]!.legalName, 'Публичное акционерное общество "Сбербанк России"');
  assert.match(calls[0]!, /filter\[entity\.names\]=sberbank%20of%20russia/);
});

test('server errors and network failures raise GleifError', async () => {
  const { client } = fakeGleif({ '/lei-records/529900FIAMEJDQ8C9097': 503 });
  await assert.rejects(client.record('529900FIAMEJDQ8C9097'), GleifError);
  const offline = new GleifClient({ fetchFn: async () => Promise.reject(new TypeError('fetch failed')) });
  await assert.rejects(offline.record('529900FIAMEJDQ8C9097'), /GLEIF unreachable/);
});
