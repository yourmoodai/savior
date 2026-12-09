#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
TFVARS_FILE="${1:-${DEPLOY_DIR}/local.tfvars}"

if [[ -n "${CI:-}" ]]; then
  echo "error: deploy/scripts/apply.sh is maintainer-only and must not run in ci" >&2
  exit 1
fi

for cmd in tofu aws; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "error: required command not found: ${cmd}" >&2
    exit 1
  fi
done

if [[ ! -f "$TFVARS_FILE" ]]; then
  echo "error: tfvars file not found: ${TFVARS_FILE}" >&2
  echo "copy deploy/terraform.tfvars.example to deploy/local.tfvars and populate it locally." >&2
  exit 1
fi

TFVARS_FILE="$(cd -- "$(dirname -- "$TFVARS_FILE")" && pwd -P)/$(basename -- "$TFVARS_FILE")"
: "${AWS_PROFILE:?set AWS_PROFILE to the intended account profile}"
: "${AWS_REGION:?set AWS_REGION to the intended region}"

echo "active aws identity:"
aws sts get-caller-identity --output table

echo
echo "Formatting and initializing OpenTofu..."
tofu -chdir="$DEPLOY_DIR" fmt -check -recursive
tofu -chdir="$DEPLOY_DIR" init -upgrade=false
tofu -chdir="$DEPLOY_DIR" validate

PLAN_FILE="$(mktemp "${DEPLOY_DIR}/tfplan.XXXXXXXX")"
trap 'rm -f "$PLAN_FILE"' EXIT

echo
echo "Planning infrastructure changes..."
tofu -chdir="$DEPLOY_DIR" plan -var-file="$TFVARS_FILE" -var="aws_region=$AWS_REGION" -out="$PLAN_FILE"

echo
read -r -p "Apply this plan? Type 'apply' to continue: " confirm
if [[ "$confirm" != "apply" ]]; then
  echo "aborted without applying."
  exit 0
fi

tofu -chdir="$DEPLOY_DIR" apply "$PLAN_FILE"
