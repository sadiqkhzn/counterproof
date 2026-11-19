import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { BalanceReader, BalInputError as GasInputError } from './bal.ts';
const reader = new BalanceReader();
function send(res: ServerResponse, code: number, body: unknown) { const b = JSON.stringify(body); res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(b) }); res.end(b); }
export function createHandler() {
  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let url: URL; try { url = new URL(req.url ?? '/', 'http://localhost'); } catch { send(res, 400, { error: { code: 'BAD_TARGET', message: 'bad path' } }); return; }
    if (url.pathname === '/healthz') { send(res, 200, { ok: true }); return; }
    if (url.pathname === '/telegraph.yaml') { try { const y = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'telegraph.yaml')); res.writeHead(200, { 'content-type': 'text/yaml' }); res.end(y); } catch { send(res, 404, { error: { code: 'NO_YAML', message: 'yaml not found' } }); } return; }
    if (url.pathname === '/balance' && (req.method === 'GET' || req.method === 'POST')) {
      try { send(res, 200, await reader.balance(url.searchParams.get("address"), url.searchParams.get("chain"))); }
      catch (e) { if (e instanceof GasInputError) send(res, 400, { error: { code: e.code, message: e.message } }); else send(res, 502, { error: { code: 'UPSTREAM', message: (e as Error).message } }); }
      return;
    }
    send(res, 404, { error: { code: 'NOT_FOUND', message: 'use GET /balance?address=0x..&chain=ethereum or GET /healthz' } });
  };
}
if (process.env.VERCEL !== '1') { const p = Number(process.env.PORT ?? 8080); createServer(createHandler()).listen(p, () => console.log(`wallet-balance miner on :${p}`)); }
export default createHandler();
