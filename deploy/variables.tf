variable "expected_account_id" {
  description = "AWS account selected for this deployment. The apply script reads this from STS."
  type        = string
  validation {
    condition     = can(regex("^[0-9]{12}$", var.expected_account_id))
    error_message = "expected_account_id must be a 12-digit AWS account ID."
  }
}

variable "aws_profile" {
  description = "Named AWS profile selected by the maintainer for this deployment."
  type        = string
  default     = null
}

variable "aws_region" {
  description = "AWS region for the artifact store S3 bucket."
  type        = string
  default     = "us-east-1"
}

variable "github_org" {
  description = "GitHub OIDC owner segment, either the organization name or name@owner_id for immutable subjects."
  type        = string

  validation {
    condition     = can(regex("^[A-Za-z0-9-]+(@[1-9][0-9]*)?$", var.github_org))
    error_message = "Use an organization name, optionally followed by @ and the numeric owner ID."
  }
}

variable "bucket_name" {
  description = "Globally unique S3 bucket name for CI artifact caching."
  type        = string

  validation {
    condition = (
      can(regex("^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$", var.bucket_name)) &&
      !strcontains(var.bucket_name, "..") &&
      !can(regex("^([0-9]{1,3}\\.){3}[0-9]{1,3}$", var.bucket_name)) &&
      !anytrue([for prefix in ["xn--", "sthree-", "amzn-s3-demo-"] : startswith(var.bucket_name, prefix)]) &&
      !anytrue([for suffix in ["-s3alias", "--ol-s3", ".mrap", "--x-s3", "--table-s3", "-an"] : endswith(var.bucket_name, suffix)])
    )
    error_message = "bucket_name must be a valid lowercase S3 bucket name."
  }
}

variable "expiration_days" {
  description = "Number of days after which cached objects automatically expire."
  type        = number
  default     = 30

  validation {
    condition     = floor(var.expiration_days) == var.expiration_days && var.expiration_days >= 1 && var.expiration_days <= 365
    error_message = "expiration_days must be between 1 and 365."
  }
}

variable "abort_incomplete_multipart_upload_days" {
  description = "Days after which incomplete multipart uploads are automatically aborted."
  type        = number
  default     = 1

  validation {
    condition     = floor(var.abort_incomplete_multipart_upload_days) == var.abort_incomplete_multipart_upload_days && var.abort_incomplete_multipart_upload_days >= 1 && var.abort_incomplete_multipart_upload_days <= 7
    error_message = "abort_incomplete_multipart_upload_days must be between 1 and 7."
  }
}

variable "role_name_prefix" {
  description = "IAM role name (or prefix when per-repository roles are enabled)."
  type        = string
  default     = "github-artifact-store"

  validation {
    condition     = can(regex("^[A-Za-z0-9_+=,.@-]{1,64}$", var.role_name_prefix))
    error_message = "role_name_prefix must be a valid IAM role name of at most 64 characters."
  }
}

variable "create_oidc_provider" {
  description = "Set true to manage the account's GitHub OIDC provider and keep it true while this state owns the provider. The default looks up an independently managed provider."
  type        = bool
  default     = false
}

variable "repositories" {
  description = "Repository subject segments (name or name@repo_id) for isolated roles. An empty set selects an organization-wide role."
  type        = set(string)
  default     = []

  validation {
    condition = alltrue([
      for repo in var.repositories : can(regex("^[A-Za-z0-9_.-]+(@[1-9][0-9]*)?$", repo))
    ])
    error_message = "Use one repository name per entry, optionally followed by @ and its numeric ID."
  }
  validation {
    condition     = length(distinct([for repo in var.repositories : lower(split("@", repo)[0])])) == length(var.repositories)
    error_message = "Repository names must be unique regardless of capitalization or numeric ID."
  }
}

variable "max_session_duration" {
  description = "Maximum STS session duration in seconds for assumed OIDC roles."
  type        = number
  default     = 3600
  validation {
    condition     = floor(var.max_session_duration) == var.max_session_duration && var.max_session_duration >= 3600 && var.max_session_duration <= 43200
    error_message = "max_session_duration must be a whole number of seconds between 3600 and 43200."
  }
}

variable "tags" {
  description = "Additional tags to apply to all managed AWS resources."
  type        = map(string)
  default     = {}
}
