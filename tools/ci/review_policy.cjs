const {latest_reviews} = require('../local_review/receipt.cjs');
const {applicable} = require('../adversarial_reviewer/codeowners.cjs');

async function* request_pages(list, args, request) {
  for (let page=1; ; page++) {
    request.signal.throwIfAborted();
    const {data, headers} = await list({...args, page, per_page:100, request});
    yield data;
    if (!headers.link?.includes('rel="next"')) return;
  }
}

async function maintainer({github, context, options}, user) {
  if (user?.type !== 'User') return false;
  try {
    const {data} = await github.rest.repos.getCollaboratorPermissionLevel({...context.repo, username:user.login, ...options});
    return ['admin', 'maintain'].includes(data.role_name || data.permission);
  } catch (error) {
    if (error.status === 404) return false;
    throw error;
  }
}

async function ownership({github, context, options}, pr) {
  let source = '';
  for (const path of ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS']) {
    try {
      const {data} = await github.rest.repos.getContent({...context.repo, path, ref:pr.base.sha, ...options});
      if (data.type !== 'file' || data.encoding !== 'base64' || data.size >= 3_000_000)
        throw Error('invalid base codeowners'); // 3 MB GitHub limit.
      source = Buffer.from(data.content, 'base64').toString('utf8');
      break;
    } catch (error) { if (error.status !== 404) throw error; }
  }
  const pull = {...context.repo, pull_number:pr.number, per_page:100};
  const files = options?.request
    ? (await Array.fromAsync(request_pages(github.rest.pulls.listFiles, pull, options.request))).flat()
    : await github.paginate(github.rest.pulls.listFiles, pull);
  if (files.length !== pr.changed_files) throw Error('incomplete changed files');
  return files.flatMap(file=>[file.filename, ...(file.previous_filename ? [file.previous_filename] : [])])
    .map(path=>applicable(source, [path])).filter(owners=>owners.length);
}

async function owns({github, options}, user, owner) {
  const [org, team_slug] = owner.slice(1).split('/');
  if (!team_slug) return org.toLowerCase() === user.login.toLowerCase();
  try {
    const {data} = await github.rest.teams.getMembershipForUserInOrg({org, team_slug, username:user.login, ...options});
    return data.state === 'active';
  } catch (error) {
    if (error.status === 404) return false;
    throw error;
  }
}

async function authorization(args, pr, current_reviews) {
  if (pr.state !== 'open' || pr.draft || pr.base.ref !== 'main' ||
      pr.base.repo?.full_name !== `${args.context.repo.owner}/${args.context.repo.repo}`)
    return {authorized:false, reason:'pull request is closed, draft, or targets another repository'};
  const author_is_maintainer = await maintainer(args, pr.user);
  const reviews = current_reviews ?? latest_reviews(await args.github.paginate(args.github.rest.pulls.listReviews,
    {...args.context.repo, pull_number:pr.number, per_page:100}));
  const approved = [];
  for (const review of reviews) {
    if (review.user?.id === pr.user.id || review.user?.login === pr.user.login) continue;
    if (!await maintainer(args, review.user)) continue;
    if (review.state === 'CHANGES_REQUESTED') return {authorized:false, reason:'maintainer requested changes'};
    if (review.state === 'APPROVED' && review.commit_id === pr.head.sha) approved.push(review);
  }
  const reviewed_at = Math.max(0, ...approved.map(review=>Date.parse(review.submitted_at) || 0));
  if (author_is_maintainer) return {authorized:true, mode:'maintainer', reviewed_at};
  if (!approved.length) return {authorized:false, approval_needed:'maintainer', reason:'awaiting maintainer approval of this revision'};
  for (const owners of await ownership(args, pr)) {
    let covered = false;
    for (const review of approved) {
      for (const owner of owners) if (await owns(args, review.user, owner)) covered = true;
    }
    if (!covered) return {authorized:false, approval_needed:'codeowner', reason:'awaiting approval from the applicable maintainer codeowner'};
  }
  return {authorized:true, mode:'contributor', reviewed_at};
}

module.exports = {maintainer, authorization, request_pages};
