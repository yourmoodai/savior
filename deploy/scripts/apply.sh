#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
TFVARS_FILE="${1:-${DEPLOY_DIR}/local.tfvars}"

if [[ -n "${CI:-}" ]]; then
  echo "error: deploy/scripts/apply.sh is maintainer-only and must not run in ci" >&2
  exit 1
fi

for cmd in tofu aws git jq; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "error: required command not found: ${cmd}" >&2
    exit 1
  fi
done

if [[ -L "$TFVARS_FILE" ]]; then
  echo "error: select the variables file itself instead of a symbolic link" >&2
  exit 1
fi
if [[ ! -f "$TFVARS_FILE" ]]; then
  echo "error: tfvars file not found: ${TFVARS_FILE}" >&2
  echo "copy deploy/terraform.tfvars.example to deploy/local.tfvars and populate it locally." >&2
  exit 1
fi

TFVARS_FILE="$(cd -- "$(dirname -- "$TFVARS_FILE")" && pwd -P)/$(basename -- "$TFVARS_FILE")"
shopt -s dotglob nullglob
for automatic in "$DEPLOY_DIR"/terraform.tfvars{,.json} "$DEPLOY_DIR"/*.auto.tfvars{,.json}; do
  if [[ -f "$automatic" && ! "$automatic" -ef "$TFVARS_FILE" ]]; then
    echo "error: remove the unselected automatic variable file: $automatic" >&2
    exit 1
  fi
done
: "${AWS_PROFILE:?set AWS_PROFILE to the intended account profile}"
: "${AWS_REGION:?set AWS_REGION to the intended region}"
if [[ ! "$AWS_REGION" =~ ^[a-z0-9-]+$ || "${TF_WORKSPACE:-default}" != default ]]; then
  echo "error: use a valid aws region and the default local workspace" >&2
  exit 1
fi

export TF_WORKSPACE=default
echo "active aws identity:"
identity="$(aws sts get-caller-identity --profile "$AWS_PROFILE" --region "$AWS_REGION" --query '[Account,Arn]' --output text)"
read -r account arn <<< "$identity"
[[ "$account" =~ ^[0-9]{12}$ && -n "$arn" ]] || { echo "error: invalid aws caller identity" >&2; exit 1; }
printf '%s\n' "$arn"
STATE_FILE="${TFVARS_FILE}.${account}.${AWS_REGION}.tfstate"
check_state_paths() {
  if [[ -L "$STATE_FILE" || -L "$STATE_FILE.backup" ]]; then
    echo "error: deployment state and backup paths must not be symbolic links" >&2
    exit 1
  fi
}
check_state_paths
vars_dir="$(dirname -- "$TFVARS_FILE")"
if discovery="$(LC_ALL=C git -C "$vars_dir" rev-parse --is-inside-work-tree 2>&1)"; then
  for private_file in "$TFVARS_FILE" "$STATE_FILE" "$STATE_FILE.backup"; do
    if ! git -C "$vars_dir" check-ignore -q -- "$(basename -- "$private_file")"; then
      echo "error: use a gitignored location for deployment variables, state and backups" >&2
      exit 1
    fi
  done
elif [[ "$discovery" != "fatal: not a git repository (or any of the parent directories): .git" &&
        "$discovery" != "fatal: not a git repository (or any parent up to mount point "* ]]; then
  printf 'error: could not inspect deployment file location: %s\n' "$discovery" >&2
  exit 1
fi
if [[ -e "$DEPLOY_DIR/terraform.tfstate" ]]; then
  echo "error: migrate the existing default state to its deployment state file before continuing" >&2
  exit 1
fi
umask 077

echo
echo "Formatting and initializing OpenTofu..."
find "$DEPLOY_DIR" -type d \( -name .terraform -o -name .git \) -prune -o \
  -type f \( -name '*.tf' -o -name '*.tofu' -o -name '*.tftest.hcl' -o -name '*.tofutest.hcl' \) \
  -exec tofu fmt -check {} +
tofu -chdir="$DEPLOY_DIR" init -upgrade=false
tofu -chdir="$DEPLOY_DIR" validate

PLAN_FILE="$(mktemp "${DEPLOY_DIR}/tfplan.XXXXXXXX")"
trap 'rm -f "$PLAN_FILE"' EXIT

echo
echo "Planning infrastructure changes..."
tofu -chdir="$DEPLOY_DIR" plan -state="$STATE_FILE" -var-file="$TFVARS_FILE" \
  -var="aws_profile=$AWS_PROFILE" -var="aws_region=$AWS_REGION" -var="expected_account_id=$account" -out="$PLAN_FILE"

echo
read -r -p "Apply this plan? Type 'apply' to continue: " confirm
if [[ "$confirm" != "apply" ]]; then
  echo "aborted without applying."
  exit 0
fi

check_state_paths
bucket_plan="$(tofu -chdir="$DEPLOY_DIR" show -json "$PLAN_FILE" | jq -er '
  .resource_changes[] | select(.address == "aws_s3_bucket.artifact_store") | .change |
  [(if (.actions | index("create")) then "create" else "existing" end), (.after.bucket // error("missing planned bucket name"))] | @tsv')"
read -r bucket_action bucket <<< "$bucket_plan"
if [[ "$bucket_action" == create ]]; then
  owned="$(aws s3api list-buckets --profile "$AWS_PROFILE" --region "$AWS_REGION" \
    --prefix "$bucket" --query 'Buckets[].Name' --output json)"
  exists="$(jq -er --arg bucket "$bucket" '
    if type == "array" then index($bucket) != null | tostring else error("invalid bucket inventory") end' <<<"$owned")"
  if [[ "$exists" == true ]]; then
    echo "error: bucket already exists in this account; import it intentionally before applying its lifecycle policy" >&2
    exit 1
  fi
else
  versioning="$(aws s3api get-bucket-versioning --profile "$AWS_PROFILE" --region "$AWS_REGION" \
    --bucket "$bucket" --expected-bucket-owner "$account" --query 'Status || `"Unversioned"`' --output text)"
  if [[ "$versioning" != Unversioned ]]; then
    echo "error: deployment requires a bucket that has never enabled versioning" >&2
    exit 1
  fi
fi
tofu -chdir="$DEPLOY_DIR" apply -state="$STATE_FILE" "$PLAN_FILE"
