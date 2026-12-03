module.exports = async function authorize({github, context}) {
  if (context.ref !== 'refs/heads/main') throw Error('validation must be dispatched from main');
  const number = process.env.VALIDATION_PR;
  const {authorization, maintainer} = require('./review_policy.cjs');
  if (number) {
    if (!/^[1-9]\d*$/.test(number)) throw Error('invalid pr');
    const {data:pr} = await github.rest.pulls.get({...context.repo, pull_number:Number(number)});
    if (!(await authorization({github,context},pr)).authorized) throw Error('current maintainer authorization required');
    if (![pr.head.sha, pr.merge_commit_sha].includes(process.env.VALIDATION_TEST))
      throw Error('test revision does not match the authorized pull request');
    return;
  }
  if (process.env.VALIDATION_TEST && process.env.VALIDATION_TEST !== context.sha)
    throw Error('an explicit test revision requires a pull request');
  if (context.eventName === 'push') return;
  const {data:user} = await github.rest.users.getByUsername({username:context.actor});
  if (!await maintainer({github,context},user)) throw Error('manual main validation requires a maintainer');
};
