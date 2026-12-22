const deadline_ms = 10 * 60_000;
const invocation_ms = 180_000;
const turn_limit = 32;
export const packet_limit = 512 * 1024; // 512 KiB of serialized evidence.
export const opening_target = packet_limit - 128 * 1024; // Leave 128 KiB for follow-up evidence.

export function review_budget(progress, now = () => performance.now()) {
  const start = now();
  let turns = 0;
  let sessions = 0;
  let input_bytes = 0;
  function remaining() {
    const ms = Math.floor(deadline_ms - (now() - start));
    if (ms <= 0) throw Error('review incomplete: ten-minute inference deadline reached');
    return ms;
  }
  function admit(count) {
    if (!Number.isSafeInteger(count) || count < 1 || turns + count > turn_limit) {
      progress(`review stopped: ${turns} turns used, ${count} needed, ${turn_limit} available in total`);
      throw Error('review incomplete: plan exceeds 32 provider turns');
    }
    remaining();
  }
  function reserve(count, bytes) {
    admit(count);
    turns += count;
    sessions++;
    input_bytes += bytes;
    progress(`review session ${sessions}, ${turns}/${turn_limit} turns reserved, ${bytes} bytes, ${Math.ceil(remaining()/1000)}s left`);
    return Math.min(invocation_ms,remaining());
  }
  function usage() {
    return {sessions,turns,input_bytes,elapsed_ms:Math.round(now()-start)};
  }
  return {remaining, admit, reserve, usage};
}
