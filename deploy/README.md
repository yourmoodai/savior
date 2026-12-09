# CI Artifact Store Infrastructure (OpenTofu)

This directory contains a generic, parameterized OpenTofu module that provisions:

- An encrypted, private S3 bucket for GitHub Actions artifact caching (`SSE-S3`, Block Public Access, versioning disabled).
- A lifecycle rule expiring cached objects after `expiration_days` (default `30` days) and aborting incomplete multipart uploads after `1` day.
- GitHub OIDC IAM role(s) trusting `token.actions.githubusercontent.com` with least-privilege S3 access (`GetObject`, `PutObject`, `AbortMultipartUpload`, `ListBucket`).

## Security & Operational Rules

- **No secrets or account-specific values in git**: `deploy/*.tfvars` (other than `terraform.tfvars.example`), `.terraform/`, `tfplan`, and `*.tfstate*` are gitignored.
- **Local checks**: Run `tofu fmt -check -recursive deploy`, `tofu -chdir=deploy init -backend=false`, `tofu -chdir=deploy validate`, and `tofu -chdir=deploy test`. Run `tflint --chdir=deploy --init` and `tflint --chdir=deploy` to lint the module. A maintainer applies changes from a workstation via `deploy/scripts/apply.sh`.
- **PR scope**: Submit changes under `deploy/` separately from application changes. The companion deploy-check workflow and boundary enforcement are tracked in [PR #84](https://github.com/yourmoodai/savior/pull/84).

## Local Usage

Choose the AWS profile and region for the deployment, then run the script from
the repository root. It displays the caller identity and asks for confirmation
after planning. An optional tfvars path is relative to the caller's directory.
Set `create_oidc_provider = true` in the tfvars file if the module must create
and own the account's GitHub OIDC provider. Keep it true while this state owns
the provider. The default looks up a provider managed elsewhere. To transfer
ownership, back up the state, import the existing provider ARN into the receiving
state, then remove `aws_iam_openid_connect_provider.github[0]` from this state
without destroying the provider. Set the flag to false and verify that both
plans preserve the provider before applying either plan.

```bash
export AWS_PROFILE=your-deployment-profile
export AWS_REGION=us-east-1
cp deploy/terraform.tfvars.example deploy/local.tfvars
# Edit deploy/local.tfvars with real values (gitignored)
./deploy/scripts/apply.sh
```

Use one tfvars file per store. The script keeps its local state beside that
file as `<tfvars-path>.<account>.<region>.tfstate`. Inside a Git worktree,
use a location that ignores both the variables and the generated state files.
Back the state up securely and
move it with the tfvars file when renaming or relocating a deployment. Use
the default OpenTofu workspace. Each store needs a distinct IAM role name
prefix in the same account. The script uses `jq` to inspect the saved plan.
When creating a bucket it needs `s3:ListAllMyBuckets` to check for an existing
bucket of the same name. Intentional adoption requires importing the existing
bucket into the selected deployment state and reviewing its lifecycle changes.
Existing stores must never have enabled versioning. The script checks this
with `s3:GetBucketVersioning` before applying changes to a managed bucket.

The writer roles accept GitHub OIDC subjects for `refs/heads/main`. Set
`github_org` to the owner segment used in your tokens. For immutable subjects
this is `owner@owner_id`. For an isolated role, add `repo@repo_id` to
`repositories`. Its keys go under `repo@repo_id/`, so a repository recreated
under the same name gets its own objects and IAM role. The physical role
name includes the same repository segment, including its ID when present.
Legacy subjects use plain owner and repository names with a `repo/` prefix.

Set the GitHub Actions variable `ARTIFACT_STORE_BUCKET` to the `bucket_name`
output. With an empty repository set, use `org_role_arn` for the organization
variable `ARTIFACT_STORE_ROLE_ARN`. With isolated roles, set that variable on
each repository using its entry in `repo_role_arns`.
