// Executed from the trusted validation workflow, before any candidate build.
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');

module.exports = async function compilerCache(core) {
  const {RUNNER_TEMP, CACHE_BUCKET, CACHE_ROLE, CACHE_REGION, CACHE_KEY, GITHUB_REPOSITORY_ID} = process.env;
  const account = /^arn:aws:iam::(\d{12}):role\//.exec(CACHE_ROLE)?.[1];
  if (!account || !CACHE_BUCKET || !CACHE_REGION || !CACHE_KEY) return;
  const directory = fs.mkdtempSync(path.join(RUNNER_TEMP,'compiler-role-'));
  const file = path.join(directory,'token');
  try {
    fs.writeFileSync(file,await core.getIDToken('sts.amazonaws.com'),{mode:0o600});
    const env = {
      PATH:process.env.PATH, HOME:directory, AWS_REGION:CACHE_REGION,
      AWS_ROLE_ARN:'arn:aws:iam::'+account+':role/savior-compiled-reader',
      AWS_WEB_IDENTITY_TOKEN_FILE:file, AWS_EC2_METADATA_DISABLED:'true'
    };
    const key = 'compiled/savior@'+GITHUB_REPOSITORY_ID+'/v1/linux-x64/'+CACHE_KEY+'.tar.zst';
    const aws = args=>childProcess.execFileSync('aws',args,{env,encoding:'utf8',timeout:20000,stdio:['ignore','pipe','pipe']}).trim();
    aws(['s3api','head-object','--bucket',CACHE_BUCKET,'--key',key]);
    const url = aws(['s3','presign','s3://'+CACHE_BUCKET+'/'+key,'--expires-in','900']);
    core.setOutput('download',url);
  } catch {
    core.notice('compiler cache unavailable, using cold build');
  } finally {
    fs.rmSync(directory,{recursive:true,force:true});
  }
};
