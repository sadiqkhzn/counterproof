import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Enricher, EnrichInputError } from '../src/enrich.ts';
import { SecResolver } from '../src/sec.ts';

// Deterministic fake upstreams (Wikidata + GLEIF) so the test never touches the network.
function fakeFetch(): (url: string) => Promise<unknown> {
  return async (url: string) => {
    if (url.includes('wbsearchentities')) {
      return { search: [{ id: 'Q312', label: 'Apple Inc.', description: 'American multinational technology company' }] };
    }
    if (url.includes('wbgetentities')) {
      if (url.includes('ids=Q312')) {
        return { entities: { Q312: {
          labels: { en: { value: 'Apple Inc.' } },
          claims: {
            P856: [{ mainsnak: { datavalue: { value: 'https://www.apple.com/' } } }],
            P1448: [{ mainsnak: { datavalue: { value: { text: 'Apple Inc.' } } } }],
            P452: [{ mainsnak: { datavalue: { value: { id: 'Q880371' } } } }],
            P159: [{ mainsnak: { datavalue: { value: { id: 'Q189471' } } } }],
            P1128: [
              { mainsnak: { datavalue: { value: { amount: '+147000' } } }, qualifiers: { P585: [{ datavalue: { value: { time: '+2021-00-00T00:00:00Z' } } }] } },
              { mainsnak: { datavalue: { value: { amount: '+164000' } } }, qualifiers: { P585: [{ datavalue: { value: { time: '+2022-00-00T00:00:00Z' } } }] } },
            ],
          },
        } } };
      }
      // reference labels (industry Q880371, HQ Q189471)
      return { entities: {
        Q880371: { labels: { en: { value: 'software industry' } } },
        Q189471: { labels: { en: { value: 'Cupertino' } } },
      } };
    }
    if (url.includes('/lei-records/')) {
      return { data: { attributes: { lei: 'HWUPKR0MPOU8FGXBT394', entity: { legalName: { name: 'Apple Inc.' }, jurisdiction: 'US-CA', status: 'ACTIVE', legalForm: { id: 'H1UM' }, headquartersAddress: { city: 'Cupertino', country: 'US' } }, registration: { status: 'ISSUED' } } } };
    }
    if (url.includes('filter')) {
      return { data: [{ attributes: { lei: 'HWUPKR0MPOU8FGXBT394', entity: { legalName: { name: 'Apple Inc.' }, jurisdiction: 'US-CA', status: 'ACTIVE', legalForm: { id: 'H1UM' }, headquartersAddress: { city: 'Cupertino', country: 'US' } }, registration: { status: 'ISSUED' } } }] };
    }
    return {};
  };
}

// A SEC resolver that finds nothing (its ticker index is empty), so the graph/register values stand.
const noSec = () => new SecResolver(async () => ({}));

// A SEC resolver that recognises Apple as a filer and returns EDGAR's authoritative fields.
function secFetch(): (url: string) => Promise<unknown> {
  return async (url: string) => {
    if (url.includes('company_tickers.json')) {
      return { '0': { cik_str: 320193, ticker: 'AAPL', title: 'Apple Inc.' } };
    }
    if (url.includes('/submissions/CIK')) {
      return { name: 'Apple Inc.', sicDescription: 'Electronic Computers', tickers: ['AAPL'],
        addresses: { business: { city: 'CUPERTINO', stateOrCountryDescription: 'CA' } } };
    }
    return {};
  };
}

test('resolves the real company (knowledge graph) then attaches the registered identity', async () => {
  const e = new Enricher(fakeFetch(), noSec());
  const r = await e.enrich({ name: 'Apple' });
  assert.equal(r.found, true);
  assert.equal(r.company, 'Apple Inc.');
  assert.equal(r.domain, 'apple.com'); // www. stripped, path dropped
  assert.equal(r.industry, 'software industry');
  assert.equal(r.headquarters, 'Cupertino');
  assert.equal(r.employee_count, 164000); // latest by point-in-time qualifier, not the 2021 value
  assert.equal(r.lei, 'HWUPKR0MPOU8FGXBT394');
  assert.equal(r.jurisdiction, 'US-CA');
  assert.equal(r.status, 'ACTIVE');
  assert.equal(r.confidence, 0.9); // graph + registry agree
  assert.match(r.summary, /Apple Inc\./);
  assert.match(r.summary, /164,000/);
  assert.match(r.summary, /LEI HWUPKR0MPOU8FGXBT394/);
});

test('SEC EDGAR overrides industry and headquarters for a US filer', async () => {
  const e = new Enricher(fakeFetch(), new SecResolver(secFetch()));
  const r = await e.enrich({ name: 'Apple' });
  assert.equal(r.industry, 'Electronic Computers'); // SIC description, not the Wikidata label
  assert.equal(r.headquarters, 'Cupertino, CA'); // EDGAR business address, city title-cased + region
  assert.equal(r.confidence, 0.95); // SEC filer corroborated by graph/register
  assert.match(r.source, /SEC EDGAR/);
});

test('reads a company name out of a full question', async () => {
  const e = new Enricher(fakeFetch(), noSec());
  const r = await e.enrich({ question: 'Enrich the business identity of Apple' });
  assert.equal(r.company, 'Apple Inc.');
  assert.equal(r.domain, 'apple.com');
});

test('a direct LEI read scores higher confidence', async () => {
  const e = new Enricher(fakeFetch(), noSec());
  const r = await e.enrich({ lei: 'HWUPKR0MPOU8FGXBT394' });
  assert.equal(r.lei, 'HWUPKR0MPOU8FGXBT394');
  assert.equal(r.confidence, 0.95);
});

test('rejects an empty request', async () => {
  const e = new Enricher(fakeFetch(), noSec());
  await assert.rejects(() => e.enrich({}), (err: unknown) => err instanceof EnrichInputError && (err as EnrichInputError).code === 'MISSING_SUBJECT');
});

// --- Registry entity-resolution hardening (the "Citigroup Congo" / South-African "Siemens" bug) ---

// A company item that carries its authoritative LEI(s) in the graph (Wikidata P1278) and a country.
function wdWithLeis(label: string, countryQid: string, alpha2: string, leis: string[]): (url: string) => Promise<unknown> {
  return async (url: string) => {
    if (url.includes('wbsearchentities')) return { search: [{ id: 'Q900' }] };
    if (url.includes('wbgetentities')) {
      if (url.includes('ids=Q900')) {
        return { entities: { Q900: { labels: { en: { value: label } }, claims: {
          P856: [{ mainsnak: { datavalue: { value: `https://www.${label.toLowerCase().replace(/[^a-z]/g, '')}.com/` } } }],
          P17: [{ mainsnak: { datavalue: { value: { id: countryQid } } } }],
          P1278: leis.map((l) => ({ mainsnak: { datavalue: { value: l } } })),
        } } } };
      }
      return { entities: { [countryQid]: { claims: { P297: [{ mainsnak: { datavalue: { value: alpha2 } } }] } } } };
    }
    return {};
  };
}

test('prefers the active, in-country entity among the graph LEIs (P1278)', async () => {
  const leiFetch = (base: (u: string) => Promise<unknown>) => async (url: string) => {
    if (url.includes('/lei-records/LEIZA000000000000000')) {
      return { data: { attributes: { lei: 'LEIZA000000000000000', entity: { legalName: { name: 'Siemens' }, jurisdiction: 'ZA', status: 'ACTIVE', legalForm: { id: 'XXXX' } } } } };
    }
    if (url.includes('/lei-records/W38RGI023J3WT1HWRP32')) {
      return { data: { attributes: { lei: 'W38RGI023J3WT1HWRP32', entity: { legalName: { name: 'Siemens Aktiengesellschaft' }, jurisdiction: 'DE', status: 'ACTIVE', legalForm: { id: 'XTIQ' } } } } };
    }
    return base(url);
  };
  const base = wdWithLeis('Siemens', 'Q183', 'DE', ['LEIZA000000000000000', 'W38RGI023J3WT1HWRP32']);
  const e = new Enricher(leiFetch(base), noSec());
  const r = await e.enrich({ name: 'Siemens AG' });
  assert.equal(r.lei, 'W38RGI023J3WT1HWRP32'); // the German parent, not the South-African namesake
  assert.equal(r.legal_name, 'Siemens Aktiengesellschaft');
  assert.equal(r.jurisdiction, 'DE');
  assert.equal(r.confidence, 0.95); // graph-authoritative LEI
});

test('name search picks the in-country entity over a foreign namesake', async () => {
  const base = wdWithLeis('Citigroup', 'Q30', 'US', []); // no P1278 -> falls back to name search
  const withFilter = (url: string) => {
    if (url.includes('filter')) {
      return Promise.resolve({ data: [
        { attributes: { lei: 'LEICD000000000000000', entity: { legalName: { name: 'CITIGROUP CONGO' }, jurisdiction: 'CD', status: 'ACTIVE', category: 'GENERAL' } } },
        { attributes: { lei: '6SHGI4ZSSLCXXQSBB395', entity: { legalName: { name: 'CITIGROUP INC.' }, jurisdiction: 'US-DE', status: 'ACTIVE', category: 'GENERAL' } } },
      ] });
    }
    return base(url);
  };
  const e = new Enricher(withFilter, noSec());
  const r = await e.enrich({ name: 'Citigroup Inc.' });
  assert.equal(r.lei, '6SHGI4ZSSLCXXQSBB395'); // never "Citigroup Congo"
  assert.equal(r.jurisdiction, 'US-DE');
});

test('reports no registry identity rather than a wrong-country namesake', async () => {
  const base = wdWithLeis('Globex', 'Q30', 'US', []); // US company, no P1278
  const withFilter = (url: string) => {
    if (url.includes('filter')) {
      // Only a foreign namesake that adds its own significant word exists in the register.
      return Promise.resolve({ data: [
        { attributes: { lei: 'LEICD111111111111111', entity: { legalName: { name: 'GLOBEX CONGO MINING' }, jurisdiction: 'CD', status: 'ACTIVE', category: 'GENERAL' } } },
      ] });
    }
    return base(url);
  };
  const e = new Enricher(withFilter, noSec());
  const r = await e.enrich({ name: 'Globex' });
  assert.equal(r.found, true); // the company profile still resolved from the graph
  assert.equal(r.company, 'Globex');
  assert.equal(r.lei, null); // but no false registry identity is attached
  assert.equal(r.jurisdiction, null);
  assert.equal(r.legal_name, null);
  assert.doesNotMatch(r.summary, /LEI /);
});
