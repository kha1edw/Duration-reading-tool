// Probe a Chrome DevTools Protocol endpoint (/json/version) — used by the diagnose CLI
// to check for an attachable, already-running browser instance.
import { asRecord, errMsg, stringField } from './internal.js';

/** Result of probing a CDP endpoint's /json/version. */
export interface CdpProbe {
  ok: boolean;
  webSocketDebuggerUrl?: string;
  browser?: string;
  protocolVersion?: string;
  error?: string;
}

/** GET <baseUrl>/json/version and parse the browser/protocol/debugger fields. */
export async function probeCdp(
  baseUrl: string,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<CdpProbe> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 5000;
  const url = baseUrl.replace(/\/+$/, '') + '/json/version';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { signal: controller.signal });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const rec = asRecord(await res.json());
    const probe: CdpProbe = { ok: true };
    const ws = stringField(rec, 'webSocketDebuggerUrl');
    const browser = stringField(rec, 'Browser');
    const protocol = stringField(rec, 'Protocol-Version');
    if (ws !== undefined) probe.webSocketDebuggerUrl = ws;
    if (browser !== undefined) probe.browser = browser;
    if (protocol !== undefined) probe.protocolVersion = protocol;
    return probe;
  } catch (err) {
    return { ok: false, error: errMsg(err) };
  } finally {
    clearTimeout(timer);
  }
}
