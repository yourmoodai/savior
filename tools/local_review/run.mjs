import {pathToFileURL} from 'node:url';
import {agent} from './agent.mjs';
import {assess} from './assess.mjs';
import {review_history} from './history.mjs';
import {snapshot,git} from './source.mjs';
import {get,gh,list,review_evidence} from './evidence.mjs';
import {app_client} from './github.mjs';
import receipt from './receipt.cjs';

const {repository,repo_id,app_id,is_review_bot,latest_reviews,check_name,receipt_id,marker}=receipt;
function current(pr,original) {
  if (pr.state!=='open' || pr.draft || pr.base.ref!=='main' || pr.base.repo.id!==repo_id ||
      pr.head.repo?.id!==repo_id || pr.base.sha!==original.base.sha || pr.head.sha!==original.head.sha)
    throw Error('PR is stale or ineligible');
}

function review_summary(result, pr) {
  const count=result.findings.length;
  let summary=`${result.coverage.length} files reviewed, ${count} finding${count===1?'':'s'}, ${result.prior.length} prior findings checked.`;
  const plain=value=>value.replace(/\s+/g,' ').replace(/[&<@>*_~|\[\]\\`#!]/g,c=>'&#'+c.charCodeAt(0)+';');
  const old=result.findings.some(f=>f.side==='old') && git(['merge-base',pr.base.sha,pr.head.sha]).trim();
  for (const finding of result.findings) {
    const sha=finding.side==='old' ? old : pr.head.sha;
    const path=finding.path.split('/').map(encodeURIComponent).join('/');
    const url=`https://github.com/${repository}/blob/${sha}/${path}#L${finding.line}`;
    const item=`\n\n- [${plain(finding.path)}:${finding.line}](<${url}>) — ${plain(finding.reason)}`;
    if (Buffer.byteLength(summary+item)>60_000) return summary+'\n\nThe full report contains the remaining findings.';
    summary+=item;
  }
  if (result.prior.length) {
    const lines=result.prior.map(row=>`- ${row.id}. ${row.status} — ${plain(row.reason)}`);
    const decisions='\n\n<details><summary>Prior findings checked</summary>\n\n'+lines.join('\n')+'\n\n</details>';
    if (Buffer.byteLength(summary+decisions)<=60_000) summary+=decisions;
  }
  return summary;
}

export async function complete({pr,agent,evidence,existing,inspect,write,refresh,reviews,checks}) {
  const id=evidence.maintainer
    ? receipt.maintainer_receipt_id(pr,evidence.maintainer,agent.identity)
    : receipt_id(pr,evidence.artifact.id,agent.identity);
  let check=existing.find(c=>c.external_id===id && c.app?.id===app_id && c.name===check_name &&
    c.head_sha===pr.head.sha && c.status==='completed' && ['success','failure'].includes(c.conclusion));
  let writer;
  if (!check) {
    const result=await inspect();
    const report=JSON.stringify({agent:agent.name,...result},null,2).replace(/[`<>&@]/g,
      c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
    const text='```json\n'+report+'\n```';
    if (Buffer.byteLength(text)>65_535) throw Error('report exceeds GitHub check output limit');
    const clean=result.verdict==='approve';
    const first=result.findings[0];
    const title=clean?'Approved':`Changes requested · ${first.path}:${first.line} · ${first.reason}`
      .replace(/\s+/g,' ').slice(0,255).replace(/[\uD800-\uDBFF]$/u,'');
    await refresh();
    writer=await write();
    check=await writer('/check-runs','POST',{name:check_name,head_sha:pr.head.sha,status:'completed',
      conclusion:clean?'success':'failure',external_id:id,output:{title,summary:review_summary(result,pr),text}});
  }
  const state=check.conclusion==='success'?'APPROVED':'CHANGES_REQUESTED';
  const stamp=marker(check);
  const competing=state==='APPROVED' ? await checks() : [];
  const history=await reviews();
  if (state==='APPROVED') receipt.assert_no_conflict(competing,history,pr);
  const latest=latest_reviews(history);
  const own=latest.find(r=>is_review_bot(r.user));
  if (state==='APPROVED' && latest.some(r=>r.state==='CHANGES_REQUESTED' &&
      (!is_review_bot(r.user) || r.commit_id===pr.head.sha))) throw Error('outstanding request for changes');
  const previous=/^<!-- savior-local-review:(\d+):/.exec(own?.body || '');
  if (previous && Number(previous[1])>check.id) throw Error('local review superseded');
  if (own?.body?.startsWith(stamp) && own.state==='DISMISSED') throw Error('local review dismissed');
  if (own?.state!==state || own.commit_id!==pr.head.sha || !own.body?.startsWith(stamp)) {
    await refresh();
    writer ||= await write();
    await writer('/pulls/'+pr.number+'/reviews','POST',{commit_id:pr.head.sha,
      event:state==='APPROVED'?'APPROVE':'REQUEST_CHANGES',body:stamp+'\n'+receipt.handoff_marker(pr)+'\n'+check.output.summary+'\n\n[Full review report]('+check.html_url+')'});
  }
  if (check.details_url!==check.html_url) {
    await refresh();
    writer ||= await write();
    const {title,summary,text}=check.output;
    await writer('/check-runs/'+check.id,'PATCH',{details_url:check.html_url,output:{title,summary,text}});
  }
  return check;
}

async function main() {
  const [number,name,...extra]=process.argv.slice(2);
  if (!/^[1-9]\d*$/.test(number) || extra.length) throw Error('usage: npm run review:local -- <pr> [agy|claude|codex]');
  const preferred=process.env.DEVELOPER_PROFILE==='yourmoodai' ? 'codex' : 'agy';
  const started=performance.now();
  const reviewer=agent(name || process.env.SAVIOR_REVIEW_AGENT || preferred);
  console.info(`reviewer setup ${Math.round(performance.now()-started)}ms`);
  const path='/pulls/'+number, pr=get(path);
  current(pr,pr);
  git(['fetch','--no-tags','origin','refs/heads/main','refs/pull/'+number+'/head']);
  if (git(['rev-parse','HEAD']).trim()!==pr.base.sha ||
      git(['status','--porcelain','--untracked-files=all','--','tools/local_review','tools/adversarial_reviewer','package.json']).trim())
    throw Error('run from a clean checkout of trusted main');
  const session_user=()=>JSON.parse(gh(['api','user']));
  const user=session_user();
  const permission=()=>get('/collaborators/'+encodeURIComponent(user.login)+'/permission');
  const maintainer=receipt.maintainer_session(pr,user,permission()) ? user : undefined;
  const evidence=review_evidence(pr,maintainer);
  const checks=()=>list('/commits/'+pr.head.sha+'/check-runs?filter=all&app_id='+app_id+'&per_page=100','check_runs');
  async function refresh() {
    current(get(path),pr);
    if (maintainer) {
      if (session_user().id!==user.id || !receipt.maintainer_session(pr,user,permission()))
        throw Error('maintainer permission changed');
    } else evidence.revalidate();
  }
  const reviews=()=>list(path+'/reviews?per_page=100');
  const check=await complete({pr,agent:reviewer,evidence,existing:checks(),checks,write:app_client.bind(null,true),refresh,reviews,
    inspect:()=>{
      const history=reviews();
      const source=snapshot(pr), claims=evidence.claims(history);
      const options={turns:reviewer.turns,resume:reviewer.resume,history:review_history(pr,history)};
      console.info(`evidence ready after ${Math.round(performance.now()-started)}ms`);
      return assess(source,claims,reviewer.infer,console.info,options);
    }});
  console.log(check.output.summary,check.html_url);
  if (check.conclusion!=='success') process.exitCode=1;
  await refresh();
  gh(['workflow','run','pr-controller.yml','--repo',repository,'--ref','main',
    '-f','pr_number='+number,'-f','local_check_id='+check.id]);
  console.log('requested reconciliation for PR #'+number);
}
if (import.meta.url===pathToFileURL(process.argv[1] || '').href)
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
