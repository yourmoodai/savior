import receipt from './receipt.cjs';

const history_limit = 48 * 1024; // 48 KiB of optional history per packet.
const summary_limit = 4096;

export function review_history(pr, reviews) {
  const rounds = [];
  const seen = new Set();
  for (const review of [...reviews].sort((a,b)=>b.id-a.id)) {
    if (!receipt.is_review_bot(review.user) || !['APPROVED','CHANGES_REQUESTED','DISMISSED'].includes(review.state)) continue;
    const match = /^<!-- savior-local-review:([1-9]\d*):[a-f0-9]{64} -->\n<!-- code-review-handoff:(\d+):(\d+):([a-f0-9]{40}):([a-f0-9]{40}) -->\n/.exec(review.body || '');
    if (!match || match[2]!==String(receipt.repo_id) || match[3]!==String(pr.number) ||
        match[5]!==review.commit_id || seen.has(match[1])) continue;
    seen.add(match[1]);
    const summary = review.body.slice(match[0].length)
      .replace(/\n\n\[Full review report\]\([^\n]*\)\s*$/, '')
      .replace(/^- \[([^\n]+?)\]\(<https:\/\/github\.com\/[^\n>]+>\) — /gm, '- $1 — ')
      .replace(/&#(\d{1,3});/g, (original,code)=>Number(code)>=32 && Number(code)<=126 ? String.fromCharCode(Number(code)) : original);
    rounds.push({review:review.id,base:match[4],head:match[5],state:review.state,
      summary:summary.slice(0,summary_limit).toWellFormed(),truncated:summary.length>summary_limit});
  }
  return rounds;
}

export function fit_history(rounds, available) {
  if (!rounds.length) return;
  const history={total:rounds.length,newest_first:[]};
  let remaining=Math.min(history_limit,available)-Buffer.byteLength(JSON.stringify(history));
  if (remaining<0) return;
  for (const round of rounds) {
    const size=Buffer.byteLength(JSON.stringify(round))+(history.newest_first.length ? 1 : 0);
    if (size>remaining) break;
    history.newest_first.push(round);
    remaining-=size;
  }
  return history;
}
