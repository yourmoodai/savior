const reasons = {
  planning_failed:'Review blocked: no complete evidence plan fits. Inspect planning-failure.json and context gaps in the manifest. Qualification and spending cannot repair missing context.',
  draft:'Review not performed: this PR is a draft. Mark it ready for review to start the eligibility checks.',
  author_unauthorized:'Review not performed: a human maintainer must approve this revision before costly validation and automated review.',
  disabled:'Review not performed: the Bedrock reviewer is disabled.',
  spending_unresolved:'Review blocked: earlier spending is missing or unattributed. Reconcile the ledger before new inference. A waiver cannot repair spending evidence.',
  cost_limit:'Hosted review reached its spending limit. Awaiting local review.',
  qualification_required:'Hosted review paused: the configured model routing is not yet qualified. Run routing qualification or a local review.',
  budget_exhausted:'Review stopped at its spending limit. Coverage is incomplete.',
  invalid_model_request:'Bedrock rejected the model request (ValidationException). Check the model-specific inference parameters before retrying.',
  qualification_failed:'Review not performed: live model qualification failed.',
  infrastructure_failed:'Review unavailable: an infrastructure prerequisite failed. Inspect the linked workflow; this is not a code finding.',
  quote_stale:'Waiver rejected: the revision or cost evidence changed. Request a fresh review run.',
  quote_unavailable:'Waiver rejected: no current cost-block artifact is available. Request a fresh review run.',
  untrusted_quote:'Waiver rejected: cost evidence did not come from the trusted review workflow.',
  invalid_approval_event:'Waiver rejected: only a newly created human PR comment can waive review.',
  unsupported_pricing:'Review blocked: model pricing is missing, invalid, or older than 90 days.',
  quote_expired_or_invalid:'Waiver rejected: cost evidence is expired or invalid. Request a fresh review run.',
  approval_edited:'Waiver rejected: comments must be newly created and unedited.',
  approval_deleted:'Waiver rejected: the comment was deleted before execution.',
  approval_unauthorized:'Waiver rejected: only repository admins can waive automated review.',
  invalid_approval_command:'Waiver rejected: use /savior review skip <full-head-sha>. Comments cannot increase spending limits.',
  changes_requested:'Waiver rejected: an outstanding request for changes must be resolved or dismissed by an authorized reviewer.',
  pr_not_ready:'Review not performed: the PR must be open, ready for review, and target the default branch.',
};
const usd = (n, round=Math.floor) => '$'+(round(n/1e7)/100).toFixed(2);
function blocking_allowances(quote) {
  const reserved = quote.next_call_reserved_nanodollars;
  const exact = n => '$' + (n / 1e9).toFixed(9).replace(/0+$/, '').replace(/\.$/, '.00');
  const limits = [['Shared pilot', 'pilot'], ['PR', 'pr'], ['Daily', 'daily']];
  return limits.flatMap(([label, key]) => {
    const remaining = quote.policy[key + '_remaining_nanodollars'];
    return Number.isSafeInteger(remaining) && reserved > remaining
      ? [`${label} allowance has ${exact(remaining)} left. The next call requires ${exact(reserved)} (short by ${exact(reserved - remaining)}).`]
      : [];
  }).join(' ');
}
function render(reason, quote, budget, report) {
  const lines = [];
  if (reason === 'cost_limit' && quote?.policy) {
    const p=quote.policy, reserved=quote.next_call_reserved_nanodollars;
    lines.push('### Hosted review paused', '', blocking_allowances(quote), '',
      '| Allowance | Available | Limit | Next call |','| --- | ---: | ---: | --- |');
    for (const [label,key] of [['Pull request','pr'],['UTC day','daily'],['Shared pilot','pilot']]) {
      const left=p[key+'_remaining_nanodollars'], cap=p[key+'_limit_nanodollars'];
      if (Number.isSafeInteger(left))
        lines.push(`| ${label} | ${usd(left)} | ${Number.isSafeInteger(cap) ? usd(cap) : '—'} | ${left<reserved ? 'Short' : 'Covered'} |`);
    }
    lines.push('', `Next-call reservation: ${usd(reserved,Math.ceil)}. The daily allowance resets at midnight UTC.`);
    if (reserved>p.pr_remaining_nanodollars && reserved<=p.daily_remaining_nanodollars &&
        (p.pilot_remaining_nanodollars===undefined || reserved<=p.pilot_remaining_nanodollars)) {
      const needed=(p.pr_committed_nanodollars ?? (p.pr_limit_nanodollars-p.pr_remaining_nanodollars))+reserved;
      if (needed<=11e9) lines.push('', `A maintainer can [run PR validation](https://github.com/${quote.binding.repository}/actions/workflows/pr-validation.yml) on \`main\` with \`pr_budget_usd\` set to **${usd(needed,Math.ceil).slice(1)}** or more for this revision.`);
    }
    lines.push('', `For local review, run \`npm run review:local -- ${quote.binding.pr}\` from the trusted base.`,
      '', '<details><summary>Cost estimates</summary>', '',
      `Whole-plan worst-case projection (informational): ${usd(quote.projected_nanodollars,Math.ceil)}.`);
  } else if (reason === 'qualification_required' && quote) {
    lines.push('### Hosted review paused', '',
      'The configured Bedrock routing has no cached qualification record for this assessment fingerprint. Ordinary PR runs do not spend PR allowance on 33-batch routing qualification.',
      '', `For local review, run \`npm run review:local -- ${quote.binding.pr}\` from the trusted base.`,
      `To qualify the routing in CI, [run PR validation](https://github.com/${quote.binding.repository}/actions/workflows/pr-validation.yml) on \`main\` with \`qualify_routing\` enabled.`,
      '', '<details><summary>PR cost estimates (excluding routing qualification)</summary>', '',
      `PR whole-plan worst-case projection (informational): ${usd(quote.projected_nanodollars,Math.ceil)}.`);
  } else lines.push(reasons[reason] || reasons.infrastructure_failed);
  if (reason === 'invalid_model_request' && ['temperature','topP','maxTokens','stopSequences'].includes(report?.invalid_request_field))
    lines.push('Unsupported parameter: ' + report.invalid_request_field + '.');
  const sizing = report?.review_sizing || quote?.review_sizing;
  if (sizing) {
    for (const strategy of ['baseline','adaptive']) {
      const plan = sizing[strategy];
      if (Number.isSafeInteger(plan?.first_pass_nanodollars) && plan.first_pass_nanodollars >= 0)
        lines.push(`${strategy} first pass, ${plan.chunks} chunks: ${usd(plan.first_pass_nanodollars,Math.ceil)} (byte-based estimate, excluding qualification, verification and retries; ${plan.complete_evidence ? 'complete' : 'incomplete'} evidence).`);
    }
  }
  if ((reason === 'cost_limit' && quote?.policy) || (reason === 'qualification_required' && quote)) lines.push('','</details>');
  if (Number.isInteger(report?.total_chunks)) lines.push(`Coverage: ${report.completed_chunks || 0}/${report.total_chunks} chunks. Partial results remain in the report artifact.`);
  return lines.join('\n');
}
function failure(reason, report) {
  const code = Object.hasOwn(reasons, reason) ? reason : 'infrastructure_failed';
  const detail = code === 'planning_failed' && typeof report?.planning_failure === 'string'
    ? report.planning_failure.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 900)
    : '';
  return `adversarial review blocked (${code}): ${detail || 'inspect the review status and report artifact'}`;
}
module.exports = {render,reasons,usd,failure,blocking_allowances};
