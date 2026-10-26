# @counterproof/sdk

A TypeScript client for Counterproof, with no dependencies. It works in Node 22+, browsers, Deno and Bun.

```ts
import { CounterproofClient, checkSeal } from '@counterproof/sdk';

const cp = new CounterproofClient({ baseUrl: 'https://your-counterproof-host' });

const { pack, coverage, company } = await cp.check({ input: 'SBERBANK CIB (UK) LIMITED', type: 'entity' });
pack.verdict.label;    // 'REVIEW': its ultimate parent is on a sanctions list
pack.verdict.reasons;  // why, most severe first
coverage;              // what was checked, what was not and why

// Anyone holding the pack can check it was not edited, with no network call and no trust in the server:
(await checkSeal(pack)).ok;   // true

// Full verification: the seal, the list versions and each Telegraph purchase against the network's public record.
(await cp.verify(pack)).checks;
```

`check` takes `{ input, type?, dob?, nationality? }`:
- `input` is a name, vessel IMO number, company LEI or EVM wallet address.
- `type` is `individual`, `entity`, `vessel` or `aircraft`. Use `entity` for a company so its owners are followed.
- `dob` is `YYYY-MM-DD` or `YYYY`.
- `nationality` is a country name or ISO code.

Errors are thrown as `CounterproofError` with the API's `status` and `code`, for example `400 INVALID_DOB` or `503 LISTS_INCOMPLETE`.

Results describe what the official lists, the GLEIF register and the Ethereum chain contain. They are information for a compliance decision, not legal clearance.
