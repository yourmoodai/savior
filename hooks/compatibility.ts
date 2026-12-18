import {catalog} from './compatibility-catalog.js';

export function select_adapter(version: unknown, adapters = catalog.adapters) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) return null;
  const matches = adapters.filter(adapter => adapter.client_versions.includes(version));
  return matches.length === 1 ? matches[0]! : null;
}

export class ClientCompatibility {
  status = 'client compatibility unverified; supported submissions are blocked';
  private pending: Promise<boolean> | undefined;
  send_once: typeof catalog.adapters[number]['send_once'] | 'unknown' = 'unknown';

  reset() { this.pending = undefined; this.send_once = 'unknown'; }

  async authorize_send_once(version: () => Promise<{version: string}>): Promise<'qualified' | 'unqualified'> {
    try {
      const adapter = select_adapter((await version()).version);
      // Qualification includes the consent API, draft lifecycle and receiver
      // evidence on every platform advertised by this adapter.
      if (adapter && ['composer_2_1_334', 'composer_2_1_337'].includes(adapter.id) && adapter.send_once === 'qualified') return 'qualified';
    } catch {}
    return 'unqualified';
  }

  check(version: () => Promise<{version: string}>) {
    // A session keeps its selected API contract. Unknown clients never fall
    // through to a nearby version or a different adapter's hooks.
    this.pending ??= (async () => {
      try {
        const adapter = select_adapter((await version()).version);
        if (adapter?.entry === 'hooks/register.tsx' && adapter.draft_recovery === 'host') {
          this.send_once = adapter.send_once;
          this.status = 'claude client version matched';
          return true;
        }
      } catch {}
      this.status = 'unsupported claude client; use a qualified Savior adapter before submitting';
      return false;
    })();
    return this.pending;
  }
}
